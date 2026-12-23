import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import type { ProviderLaunch } from "@getpaseo/plugin/server/provider";
import type { AccountUsage, UsageWindow } from "../shared/accounts.ts";
import { type AccountHarness, type Env, shellWord } from "./harness.ts";
import { type MirrorEntry, mirrorEntries } from "./mirror.ts";

const run = promisify(execFile);

/**
 * The OS keyring has one agy slot, which holds the primary account. With an SSH variable set, agy
 * 1.5 signs in from the token file in its data directory instead. The value is a well-formed
 * `SSH_CONNECTION`, so tools that parse it do not choke, and lets a launch recognise its own.
 */
const SSH_MARKER = "127.0.0.1 0 127.0.0.1 0";

/**
 * What an added account's data directory shares with the primary's: settings, global instructions,
 * MCP servers, plugins and projects under `config/`, and the conversations with what agy keeps per
 * conversation. The token, logs, caches, summary databases, updater and daemon state stay the
 * account's own. agy rewrites files by rename, which turns a link into a copy.
 */
const SHARED: readonly MirrorEntry[] = [
  { path: "config" },
  { path: "GEMINI.md" },
  ...["brain", "conversations", "annotations", "implicit", "presence", "mcp", "plugin_data", "keybindings.json"].map((name) => ({
    path: join("antigravity-cli", name),
  })),
  ...["settings.json", "history.jsonl"].map((name) => ({ path: join("antigravity-cli", name), replaceFile: true })),
];

/** CLI-local skills: every entry under `antigravity-cli/skills/` except hidden entries. */
async function skillEntries(primaryDir: string): Promise<MirrorEntry[]> {
  const names = await readdir(join(primaryDir, "antigravity-cli", "skills")).catch(() => []);
  return names.filter((name) => !name.startsWith(".")).map((name) => ({ path: join("antigravity-cli", "skills", name) }));
}

/** The arguments that point agy at an added account's data directory; they follow `agy` itself. */
const dirArgs = (dir: string | null) => (dir ? [`--gemini_dir=${dir}`] : []);

function accountEnv(env: Env, dir: string | null): Env {
  const next = { ...env };
  if (dir) next.SSH_CONNECTION = SSH_MARKER;
  else if (next.SSH_CONNECTION === SSH_MARKER) delete next.SSH_CONNECTION;
  return next;
}

interface AgyUsage {
  status: string;
  error?: string;
  response?: string;
  command?: {
    data?: {
      groups?: {
        name: string;
        buckets: { window: string; remaining_fraction?: number | null; reset_time?: string | null; disabled?: boolean }[];
      }[];
    };
  };
}

function toneOf(used: number): UsageWindow["tone"] {
  return used >= 90 ? "danger" : used >= 70 ? "warning" : "default";
}

/** The usage windows in the output of `agy -p /usage --output-format json`. */
export function parseAgyUsage(stdout: string): AccountUsage {
  const data = JSON.parse(stdout) as AgyUsage;
  if (data.status !== "SUCCESS") return { windows: [], error: data.error || data.response || data.status };
  const windows = (data.command?.data?.groups ?? []).flatMap((group) => {
    const groupLabel = group.name.replace(/\s*models$/i, "").trim();
    return group.buckets.flatMap((bucket): UsageWindow[] => {
      if (bucket.disabled || bucket.remaining_fraction == null) return [];
      const used = Math.round((1 - bucket.remaining_fraction) * 100);
      const period = bucket.window.toLowerCase() === "weekly" ? "Weekly" : bucket.window;
      // agy reports the Unix epoch as the reset time of a window nobody has used yet.
      const resetsAt = bucket.reset_time && Date.parse(bucket.reset_time) > 0 ? bucket.reset_time : null;
      return [{ label: `${groupLabel} · ${period}`, usedPct: used, resetsAt, tone: toneOf(used) }];
    });
  });
  return { windows, error: null };
}

// Opening the account list asks for usage. Each agy run is slow, can fail, and refreshes the quota
// on Google's side, so a result is kept for a few minutes, a failure for a shorter time.
const USAGE_TTL_MS = 5 * 60_000;
const USAGE_ERROR_TTL_MS = 2 * 60_000;

/** Antigravity's CLI plus the launch Paseo's own usage source needs to report an added account. */
export interface AntigravityHarness extends AccountHarness {
  usage(dir: string | null, email?: string | null): Promise<AccountUsage>;
  /** Evicts cached usage for every directory not in `keepDirs` (`""` stands for the primary). */
  pruneUsage(keepDirs: ReadonlySet<string>): void;
  /** The launch of a session on an added account, without the shell wrap an open hook needs. */
  directLaunch(dir: string): ProviderLaunch;
}

/**
 * Antigravity's CLI `agy`: an account is a data directory, chosen with `--gemini_dir`. The primary
 * is `~/.gemini`, signed in through the OS keyring; an added account signs in from a token file in
 * its own directory.
 */
export function antigravityHarness(home: string): AntigravityHarness {
  const primaryDir = join(home, ".gemini");
  const usageCache = new Map<string, { at: number; ttl: number; email: string | null; value: Promise<AccountUsage> }>();
  const lastGoodUsage = new Map<string, { at: number; email: string | null; windows: UsageWindow[] }>();
  const cacheKey = (dir: string | null) => (dir ? resolve(dir) : "");

  /** Runs `agy -p /usage` for the account. */
  async function fetchUsage(dir: string | null): Promise<AccountUsage> {
    const args = [...dirArgs(dir), "-p", "/usage", "--output-format", "json"];
    try {
      const { stdout } = await run("agy", args, { env: accountEnv(process.env as Env, dir), timeout: 20_000, maxBuffer: 1 << 20 });
      return parseAgyUsage(stdout);
    } catch (err) {
      const stdout = (err as { stdout?: string }).stdout ?? "";
      return { windows: [], error: /sign in/i.test(stdout) ? "Not signed in" : "agy usage failed" };
    }
  }

  const launchCommand = (dir: string | null) =>
    dir ? `env SSH_CONNECTION=${shellWord(SSH_MARKER)} agy --gemini_dir=${shellWord(dir)}` : "agy";

  return {
    primaryDir,

    launch(env, dir) {
      if (!dir) return { env: accountEnv(env, null) };
      // Paseo starts the harness as [...wrap, command, ...args], so the shell gets $0 = the data
      // directory and $1 = agy, then agy's arguments; the flag has to follow `agy` itself.
      const wrap = ["/bin/sh", "-c", 'dir=$0; cmd=$1; shift; exec "$cmd" --gemini_dir="$dir" "$@"', dir] as const;
      return { env: accountEnv(env, dir), wrap };
    },

    directLaunch: (dir) => ({ command: "agy", args: [...dirArgs(dir), "acp"], env: accountEnv(process.env as Env, dir) }),

    async mirror(dir) {
      return mirrorEntries(primaryDir, dir, [...SHARED, ...(await skillEntries(primaryDir))]);
    },

    /** From the newest log in the account's own log directory that names the signed-in login. */
    async email(dir) {
      const logDir = join(dir ?? primaryDir, "antigravity-cli", "log");
      try {
        const logs = (await readdir(logDir))
          .filter((name) => name.endsWith(".log"))
          .sort()
          .reverse();
        for (const name of logs.slice(0, 10)) {
          const text = await readFile(join(logDir, name), "utf8");
          const last = [...text.matchAll(/authenticated successfully as (\S+@\S+)/g)].at(-1);
          if (last?.[1]) return last[1];
        }
      } catch {}
      return null;
    },

    signInCommand: (dir) => {
      const base = launchCommand(dir);
      return `${base} logout && ${base} login`;
    },

    launchCommand,

    /** A failed refresh still shows the last good windows for the same login, with the error and their time. */
    usage(dir, email = null) {
      const key = cacheKey(dir);
      const hit = usageCache.get(key);
      if (hit && hit.email === email && Date.now() - hit.at < hit.ttl) return hit.value;
      if (lastGoodUsage.get(key)?.email !== email) lastGoodUsage.delete(key);
      const entry: { at: number; ttl: number; email: string | null; value: Promise<AccountUsage> } = {
        at: Date.now(),
        ttl: USAGE_TTL_MS,
        email,
        value: Promise.resolve({ windows: [], error: null }),
      };
      entry.value = fetchUsage(dir).then((result) => {
        if (usageCache.get(key) !== entry) return result;
        if (!result.error) {
          lastGoodUsage.set(key, { at: Date.now(), email, windows: result.windows });
          return result;
        }
        entry.ttl = USAGE_ERROR_TTL_MS;
        const good = lastGoodUsage.get(key);
        if (!good || good.email !== email) return result;
        const time = new Date(good.at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
        return { windows: good.windows, error: `${result.error}; showing usage from ${time}` };
      });
      usageCache.set(key, entry);
      return entry.value;
    },

    pruneUsage(keepDirs) {
      const keep = new Set([...keepDirs].map((dir) => (dir === "" ? "" : resolve(dir))));
      for (const map of [usageCache, lastGoodUsage]) {
        for (const key of map.keys()) {
          if (!keep.has(key)) map.delete(key);
        }
      }
    },
  };
}
