import { lstat, readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { codexWrap } from "./codex-launch.ts";
import { type AccountHarness, hashKey, shellWord } from "./harness.ts";
import { type MirrorEntry, mirrorEntries } from "./mirror.ts";

const entries = (names: readonly string[], options: Omit<MirrorEntry, "path"> = {}, parent = ""): MirrorEntry[] =>
  names.map((name) => ({ path: join(parent, name), ...options }));

/**
 * What an added Codex account's directory shares with the primary's. `auth.json`,
 * `installation_id`, `skills/.system/`, `app-server-daemon/`, most of `.tmp/`, `log/` and caches stay the
 * account's own. SQLite state databases are shared directly through `CODEX_SQLITE_HOME` rather than
 * symlinked, so SQLite WAL/SHM sidecar files stay beside the primary's databases.
 */
const SHARED: readonly MirrorEntry[] = [
  // Configuration, instructions, hooks, memories, themes, rules, prompts and plugins.
  ...entries([
    "AGENTS.md",
    "AGENTS.override.md",
    "config.toml",
    "hooks.json",
    "hooks",
    "agents",
    "memories",
    "themes",
    "rules",
    "prompts",
    "plugins",
  ]),
  // Conversations and prompt history, created up front so rollouts are shared from the start.
  ...entries(["sessions", "archived_sessions"], { createDir: true }),
  ...entries(["history.jsonl"]),
];

/** Local skills: every entry except hidden ones such as Codex's bundled `.system/`. */
async function skillEntries(primaryDir: string): Promise<MirrorEntry[]> {
  const names = await readdir(join(primaryDir, "skills")).catch(() => []);
  return entries(
    names.filter((name) => !name.startsWith(".")),
    {},
    "skills",
  );
}

/** Decodes only the payload segment of a JWT locally to read its non-secret profile claims. */
function jwtClaims(token: unknown): Record<string, unknown> | null {
  if (typeof token !== "string") return null;
  const payload = token.split(".")[1];
  if (!payload) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function claimEmail(claims: Record<string, unknown> | null): string | null {
  if (!claims) return null;
  const profile = claims["https://api.openai.com/profile"];
  const nested = profile && typeof profile === "object" ? (profile as Record<string, unknown>).email : null;
  if (typeof nested === "string" && nested.length > 0) return nested;
  const direct = claims.email;
  return typeof direct === "string" && direct.length > 0 ? direct : null;
}

function claimAccountId(claims: Record<string, unknown> | null, allowDirect: boolean): string | null {
  if (!claims) return null;
  const auth = claims["https://api.openai.com/auth"];
  const nested = auth && typeof auth === "object" ? (auth as Record<string, unknown>).chatgpt_account_id : null;
  if (typeof nested === "string" && nested.length > 0) return nested;
  if (!allowDirect) return null;
  const direct = claims.chatgpt_account_id;
  return typeof direct === "string" && direct.length > 0 ? direct : null;
}

/**
 * OpenAI Codex CLI: an account is a `CODEX_HOME` directory. The primary is `~/.codex`; added
 * accounts share the primary's configuration, rollouts and SQLite state home (`CODEX_SQLITE_HOME`)
 * while keeping their own `auth.json` login and daemon/runtime state.
 */
export function codexHarness(home: string): AccountHarness {
  const primaryDir = join(home, ".codex");

  return {
    primaryDir,

    launch(env, dir, addedDirs) {
      const next = { ...env };
      if (dir) {
        next.CODEX_HOME = dir;
        if (!next.CODEX_SQLITE_HOME) next.CODEX_SQLITE_HOME = primaryDir;
        return { env: next, wrap: codexWrap(primaryDir) };
      } else {
        if (next.CODEX_HOME !== undefined && addedDirs.includes(next.CODEX_HOME)) delete next.CODEX_HOME;
        if (next.CODEX_SQLITE_HOME === primaryDir) delete next.CODEX_SQLITE_HOME;
      }
      return { env: next };
    },

    async mirror(dir) {
      const shared = [...SHARED, ...(await skillEntries(primaryDir))];
      // Never create a nested link through a redirected runtime directory.
      const tmp = join(dir, ".tmp");
      const redirected = await lstat(tmp).then(
        (stat) => stat.isSymbolicLink(),
        (err: NodeJS.ErrnoException) => err.code !== "ENOENT",
      );
      if (!redirected) shared.push({ path: ".tmp/bundled-marketplaces" });
      const issues = await mirrorEntries(primaryDir, dir, shared);
      if (redirected) issues.push(`${tmp} must be a private directory to share bundled marketplaces`);
      return issues;
    },

    async email(dir) {
      try {
        const auth: unknown = JSON.parse(await readFile(join(dir ?? primaryDir, "auth.json"), "utf8"));
        const tokens = (auth as { tokens?: { access_token?: unknown; id_token?: unknown } } | null)?.tokens;
        return claimEmail(jwtClaims(tokens?.access_token)) ?? claimEmail(jwtClaims(tokens?.id_token));
      } catch {
        return null;
      }
    },

    async usageKeys(dir) {
      let primaryKey: string | null = null;
      const authPath = join(resolve(dir ?? primaryDir), "auth.json");
      try {
        const auth: unknown = JSON.parse(await readFile(authPath, "utf8"));
        const tokens = (auth as { tokens?: { account_id?: unknown; access_token?: unknown; id_token?: unknown } } | null)?.tokens;
        // Exact precedence chain matching Paseo's built-in Codex usage source (`accountIdentity`).
        primaryKey =
          (typeof tokens?.account_id === "string" && tokens.account_id ? tokens.account_id : null) ??
          claimAccountId(jwtClaims(tokens?.access_token), true) ??
          claimAccountId(jwtClaims(tokens?.id_token), false);
      } catch {}
      const fallback = [hashKey(JSON.stringify({ store: "codex", path: authPath }))];
      return { explicit: primaryKey ? [primaryKey] : [], fallback };
    },

    signInCommand: (dir) => (dir ? `env CODEX_HOME=${shellWord(dir)} codex login` : "codex login"),

    launchCommand: (dir) => (dir ? `env CODEX_HOME=${shellWord(dir)} CODEX_SQLITE_HOME=${shellWord(primaryDir)} codex` : "codex"),
  };
}
