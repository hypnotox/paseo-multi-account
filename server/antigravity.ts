import { readdir, readFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import type { ProviderLaunch } from "@getpaseo/plugin/server/provider";
import { type AccountHarness, type Env, hashKey, shellWord } from "./harness.ts";
import { type MirrorEntry, mirrorEntries } from "./mirror.ts";

/**
 * The OS keyring has one agy slot, which holds the primary account. With an SSH variable set, agy
 * 1.5 signs in from the token file in its data directory instead. The value is a well-formed
 * `SSH_CONNECTION`, so tools that parse it do not choke, and lets a launch recognise its own.
 */
const SSH_MARKER = "127.0.0.1 0 127.0.0.1 0";

/**
 * Optional Paseo provider command. A per-session wrap disables Paseo's transcript observer.
 * Keep `acp` separate: Paseo replaces it with `--version` or `-p /usage` for its own probes.
 * Paseo uses ANTIGRAVITY_HOME for both transcript discovery and the usage account key.
 * Consume it here so agy and its child processes only see the usual directory flag.
 */
export function antigravityCommand(executable = "agy") {
  return [
    "/bin/sh",
    "-c",
    'if [ -n "$PASEO_MULTI_ACCOUNT_AGY_DIR" ]; then set -- "--gemini_dir=$PASEO_MULTI_ACCOUNT_AGY_DIR" "$@"; unset ANTIGRAVITY_HOME; fi; unset PASEO_MULTI_ACCOUNT_AGY_DIR; exec "$0" "$@"',
    executable,
    "acp",
  ] as const;
}

export const ANTIGRAVITY_COMMAND = antigravityCommand();

function usesAccountLauncher(command: unknown): boolean {
  if (!Array.isArray(command) || command[0] !== ANTIGRAVITY_COMMAND[0]) return false;
  // Only the shell's $0 may vary. Compare the entire command, including the script and final acp.
  const executable: unknown = command[3];
  const expected = typeof executable === "string" && isAbsolute(executable) ? antigravityCommand(executable) : ANTIGRAVITY_COMMAND;
  if (command.length === expected.length && expected.every((part, i) => command[i] === part)) return true;
  throw new Error("Unrecognized Antigravity shell launcher. Restore the multi-account command or use the default agy command.");
}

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
  const previous = next.PASEO_MULTI_ACCOUNT_AGY_DIR;
  if (previous && next.ANTIGRAVITY_HOME === join(previous, "antigravity-cli")) delete next.ANTIGRAVITY_HOME;
  delete next.PASEO_MULTI_ACCOUNT_AGY_DIR;
  if (dir) next.SSH_CONNECTION = SSH_MARKER;
  else if (next.SSH_CONNECTION === SSH_MARKER) delete next.SSH_CONNECTION;
  return next;
}

/** Paseo needs the account home for observation. Only the directory flag should reach agy. */
export function antigravityProviderLaunch(env: Env, dir: string) {
  return {
    env: { ...accountEnv(env, dir), PASEO_MULTI_ACCOUNT_AGY_DIR: dir, ANTIGRAVITY_HOME: join(dir, "antigravity-cli") },
    args: dirArgs(dir),
    unset: ["PASEO_MULTI_ACCOUNT_AGY_DIR", "ANTIGRAVITY_HOME"],
  };
}

/** Antigravity's CLI plus the launch Paseo's own usage source needs to report an added account. */
export interface AntigravityHarness extends AccountHarness {
  launch(env: Env, dir: string | null, addedDirs: readonly string[], command?: unknown): ReturnType<AccountHarness["launch"]>;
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

  const launchCommand = (dir: string | null) =>
    dir ? `env SSH_CONNECTION=${shellWord(SSH_MARKER)} agy --gemini_dir=${shellWord(dir)}` : "agy";

  return {
    primaryDir,

    launch(env, dir, _addedDirs, command) {
      if (dir && usesAccountLauncher(command)) return { env: antigravityProviderLaunch(env, dir).env };
      const next = accountEnv(env, dir);
      if (!dir) return { env: next };
      // Paseo starts the harness as [...wrap, command, ...args], so the shell gets $0 = the data
      // directory and $1 = agy, then agy's arguments; the flag has to follow `agy` itself.
      const wrap = ["/bin/sh", "-c", 'dir=$0; cmd=$1; shift; exec "$cmd" --gemini_dir="$dir" "$@"', dir] as const;
      return { env: next, wrap };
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

    async usageKeys(dir) {
      if (dir) return { explicit: [hashKey(resolve(join(dir, "antigravity-cli")))], fallback: [] };
      const defaultPath = resolve(join(primaryDir, "antigravity-cli"));
      const envHome = process.env.ANTIGRAVITY_HOME?.trim();
      const keys = new Set<string>();
      if (envHome) keys.add(hashKey(resolve(envHome)));
      keys.add(hashKey(defaultPath));
      return { explicit: [...keys], fallback: [] };
    },

    signInCommand: (dir) => {
      const base = launchCommand(dir);
      return `${base} logout && ${base} login`;
    },

    launchCommand,
  };
}
