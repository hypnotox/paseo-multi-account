import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { syncProfile } from "./claude-profile.ts";
import { type AccountHarness, hashKey, shellWord } from "./harness.ts";
import { type MirrorEntry, mirrorEntries } from "./mirror.ts";

const entries = (names: readonly string[], options: Omit<MirrorEntry, "path"> = {}, parent = ""): MirrorEntry[] =>
  names.map((name) => ({ path: join(parent, name), ...options }));

/**
 * What an added account's directory shares with the primary's. Credentials, `.claude.json`,
 * `sessions/`, `plugins/store/`, policy and remote-settings files stay the account's own.
 */
const SHARED: readonly MirrorEntry[] = [
  // Configuration.
  ...entries(["CLAUDE.md", "settings.json", "keybindings.json", "hooks", "agents", "agent-memory", "commands", "output-styles", "rules"]),
  // Plugins. `plugins/` itself stays a real directory, and so does `plugins/synced/`, which is keyed
  // by account. Claude Code rewrites the registry files by rename, which turns a link into a copy.
  ...entries(["cache", "marketplaces", "data"], {}, "plugins"),
  ...entries(["installed_plugins.json", "known_marketplaces.json", "blocklist.json"], { replaceFile: true }, "plugins"),
  // Conversations and what Claude Code keeps per conversation, so a session continues on another account.
  ...entries(["projects", "file-history", "session-env", "shell-snapshots", "todos", "tasks", "plans", "paste-cache"], { createDir: true }),
  ...entries(["history.jsonl"]),
];

/**
 * Local skills: every entry except `synced/`, which holds the claude.ai skills of one account, and
 * hidden entries such as Claude Code's `.trash`.
 */
async function skillEntries(primaryDir: string): Promise<MirrorEntry[]> {
  const names = await readdir(join(primaryDir, "skills")).catch(() => []);
  return entries(
    names.filter((name) => name !== "synced" && !name.startsWith(".")),
    {},
    "skills",
  );
}

/**
 * Claude Code: an account is a config directory, chosen with `CLAUDE_CONFIG_DIR`. The primary is
 * `~/.claude`, whose profile is `~/.claude.json`; an added account keeps its profile inside its
 * directory.
 */
export function claudeHarness(home: string): AccountHarness {
  const primaryDir = join(home, ".claude");
  const profileOf = (dir: string | null) => join(dir ?? home, ".claude.json");

  return {
    primaryDir,

    launch(env, dir, addedDirs) {
      const next = { ...env };
      if (dir) next.CLAUDE_CONFIG_DIR = dir;
      else if (next.CLAUDE_CONFIG_DIR !== undefined && addedDirs.includes(next.CLAUDE_CONFIG_DIR)) delete next.CLAUDE_CONFIG_DIR;
      return { env: next };
    },

    async mirror(dir) {
      return mirrorEntries(primaryDir, dir, [...SHARED, ...(await skillEntries(primaryDir))], () =>
        syncProfile(profileOf(null), profileOf(dir)),
      );
    },

    async email(dir) {
      try {
        const profile: unknown = JSON.parse(await readFile(profileOf(dir), "utf8"));
        const email = (profile as { oauthAccount?: { emailAddress?: unknown } } | null)?.oauthAccount?.emailAddress;
        return typeof email === "string" ? email : null;
      } catch {
        return null;
      }
    },

    async usageKeys(dir) {
      const explicit: string[] = [];
      try {
        const profile: unknown = JSON.parse(await readFile(profileOf(dir), "utf8"));
        const oauth = (profile as { oauthAccount?: { accountUuid?: unknown; organizationUuid?: unknown } } | null)?.oauthAccount;
        if (
          typeof oauth?.accountUuid === "string" &&
          oauth.accountUuid &&
          typeof oauth?.organizationUuid === "string" &&
          oauth.organizationUuid
        ) {
          explicit.push(`${oauth.accountUuid}.${oauth.organizationUuid}`);
        }
      } catch {}
      const target = resolve(dir ?? primaryDir);
      const fallback = [hashKey(JSON.stringify({ store: "claude", path: join(target, ".credentials.json") }))];
      return { explicit, fallback };
    },

    signInCommand: (dir) => (dir ? `env CLAUDE_CONFIG_DIR=${shellWord(dir)} claude auth login` : "claude auth login"),

    launchCommand: (dir) => (dir ? `env CLAUDE_CONFIG_DIR=${shellWord(dir)} claude` : "claude"),
  };
}
