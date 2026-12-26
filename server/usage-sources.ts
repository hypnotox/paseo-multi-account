import { join, resolve } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { ProviderLaunch } from "@getpaseo/plugin/server/provider";
import { hashAccountKey, type UsageAccount } from "@getpaseo/plugin/server/usage";
import { ANTIGRAVITY_USAGE_SOURCE, CLAUDE_USAGE_SOURCE, CODEX_USAGE_SOURCE, type Provider } from "../shared/accounts.ts";

// Paseo's built-in usage sources, copied by scripts/vendor-paseo-usage.sh, so an added account's
// card reads exactly like the primary's.
import { Usage as AntigravityUsage } from "./vendor/antigravity/usage.ts";
import { discover as discoverClaude, fetchUsage as fetchClaudeUsage } from "./vendor/claude/server/usage.ts";
import { inputSchema as claudeInput } from "./vendor/claude/shared/input.ts";
import { discover as discoverCodex, fetchUsage as fetchCodexUsage } from "./vendor/codex/server/usage.ts";
import { inputSchema as codexInput } from "./vendor/codex/shared/input.ts";

/** The clock for session hide windows. Tests replace the system clock. */
interface UsageClock {
  /** The current time in milliseconds. */
  now(): number;
  /** Resolves `ms` milliseconds from now. */
  wait(ms: number): Promise<void>;
}

const systemClock: UsageClock = {
  now: Date.now,
  wait: (ms) => new Promise((done) => setTimeout(done, ms)),
};

/**
 * When an added-account source hides a card because Paseo's own built-in card already shows that
 * login. The numbers follow from how Paseo's usage service calls a source, as read in the daemon
 * of Paseo 0.20.3 and 0.21.1:
 *
 * - One listing pass sends a source its global-scope call and right after it, in the same
 *   synchronous loop, one session-scope call per agent a client listed usage for by id. They
 *   arrive milliseconds apart, so a global-scope call that waits `settleMs` has seen the
 *   session-scope calls of its pass.
 * - Paseo 0.21.1 answers a repeated call of the same source and scope from a cache for 60 s (0.20.3
 *   has no cache). A later pass can therefore repeat the global-scope call while the session-scope
 *   call does not arrive. `hideWindowMs` outlasts that cache, so the card stays hidden meanwhile.
 */
const HIDE_TIMING = { settleMs: 300, hideWindowMs: 120_000 };

export interface UsageSourceOptions {
  home: string;
  /** The directories of the provider's added accounts as currently configured. */
  addedDirs(provider: Provider): Promise<string[]>;
  /** Present only for the exact Core command, which Paseo treats as an opaque wrapper. */
  sharedCodex?(): Promise<{ env: Record<string, string>; primary: string | undefined } | undefined>;
  /** The launch of an Antigravity session on the added account in `dir`. */
  antigravityLaunch(dir: string): ProviderLaunch;
  antigravityEmail(dir: string): Promise<string | null>;
  /** The clock used for session-scope hide windows; the system clock when left out. */
  clock?: UsageClock;
  /** Replaces `HIDE_TIMING.settleMs`. */
  settleMs?: number;
  /** Replaces `HIDE_TIMING.hideWindowMs`. */
  hideWindowMs?: number;
}

/**
 * Tracks login directories that Paseo's built-in source is already showing via session-scope
 * discovery (for agents whose context details are open), so this plugin's own source does not
 * duplicate their cards.
 */
function createSessionHideTracker(clock: UsageClock, settleMs: number, hideWindowMs: number) {
  const askedAt = new Map<string, number>();
  return {
    record(dir: string) {
      askedAt.set(resolve(dir), clock.now());
    },
    prune(keepDirs: ReadonlySet<string> | undefined) {
      if (!keepDirs) return;
      const resolvedKeep = new Set([...keepDirs].map((dir) => resolve(dir)));
      for (const dir of askedAt.keys()) if (!resolvedKeep.has(dir)) askedAt.delete(dir);
    },
    async visible(dirs: () => Promise<string[]>): Promise<string[]> {
      await clock.wait(settleMs);
      const now = clock.now();
      for (const [dir, at] of askedAt) if (now - at >= hideWindowMs) askedAt.delete(dir);
      return (await dirs()).filter((dir) => !askedAt.has(resolve(dir)));
    },
  };
}

export interface UsageSourcesHandle {
  /** Evicts session-hide tracker and discovered-key entries for removed or disabled directories. */
  prune(keepDirs: Partial<Record<Provider, ReadonlySet<string>>>): void;
  /** Account keys previously observed for an added directory during `discover()`, for exact reconciliation. */
  discoveredKeysFor(provider: Provider, dir: string): string[];
}

/** Copies `process.env` without undefined values for `UsageScope` session environments. */
function definedEnv(source: NodeJS.ProcessEnv): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) if (value !== undefined) result[key] = value;
  return result;
}

/**
 * Usage cards for added accounts and for primary Codex behind Core. Normally Paseo's own
 * sources find only the login of each provider's configured launch, which is the primary account;
 * an added account is chosen per session by this plugin's open hook, so no provider configuration
 * points at it.
 */
export function registerUsageSources(server: PluginServerContext, options: UsageSourceOptions): UsageSourcesHandle {
  const clock = options.clock ?? systemClock;
  const settleMs = options.settleMs ?? HIDE_TIMING.settleMs;
  const hideWindowMs = options.hideWindowMs ?? HIDE_TIMING.hideWindowMs;
  /** Maps `resolvedDir -> Set<accountKey>` for keys observed when discovering added accounts. */
  const discoveredByDir: Record<Provider, Map<string, Set<string>>> = {
    claude: new Map(),
    antigravity: new Map(),
    codex: new Map(),
  };
  /** Monotonic prune epoch per provider so a delayed `discover()` cannot repopulate a pruned directory. */
  const pruneEpoch: Record<Provider, number> = { claude: 0, antigravity: 0, codex: 0 };
  const recordDiscovered = (provider: Provider, dir: string, accounts: readonly UsageAccount[], epoch: number) => {
    if (pruneEpoch[provider] !== epoch) return;
    const resolved = resolve(dir);
    if (!accounts.length) {
      discoveredByDir[provider].delete(resolved);
      return;
    }
    discoveredByDir[provider].set(resolved, new Set(accounts.map((account) => account.key)));
  };
  const pruneDiscovered = (provider: Provider, keepDirs: ReadonlySet<string> | undefined) => {
    if (!keepDirs) return;
    pruneEpoch[provider] += 1;
    const resolvedKeep = new Set([...keepDirs].map((dir) => resolve(dir)));
    for (const dir of discoveredByDir[provider].keys()) {
      if (!resolvedKeep.has(dir)) discoveredByDir[provider].delete(dir);
    }
  };

  // Claude: the built-in discovery, run as if CLAUDE_CONFIG_DIR named the account. Without a launch
  // in the scope it reads that env. Its Pi and OMP logins are the built-in source's to show.
  const claudeHidden = createSessionHideTracker(clock, settleMs, hideWindowMs);
  server.registerUsageSource({
    id: CLAUDE_USAGE_SOURCE,
    label: "Claude",
    icon: "server/vendor/claude/icon.svg",
    providers: ["claude"],
    input: claudeInput,
    discover: async (scope): Promise<UsageAccount[]> => {
      if (scope.kind === "session") {
        if (scope.provider === "claude" && scope.env.CLAUDE_CONFIG_DIR) claudeHidden.record(scope.env.CLAUDE_CONFIG_DIR);
        return [];
      }
      const epoch = pruneEpoch.claude;
      const dirs = await claudeHidden.visible(() => options.addedDirs("claude"));
      const found = await Promise.all(
        dirs.map(async (dir) => {
          const accounts = (
            await discoverClaude({ kind: "global" }, { env: { ...process.env, CLAUDE_CONFIG_DIR: dir }, home: options.home })
          ).filter((account) => account.harness === "Claude");
          recordDiscovered("claude", dir, accounts, epoch);
          return accounts;
        }),
      );
      return found.flat();
    },
    fetch: (input) => fetchClaudeUsage(claudeInput.parse(input)),
  });

  // Codex: session-scope discovery reads only `CODEX_HOME/auth.json` (global-scope discovery would
  // also re-scan `~/.codex`, OpenCode and Pi on every added account, which belong to Paseo's own source).
  const codexHidden = createSessionHideTracker(clock, settleMs, hideWindowMs);
  server.registerUsageSource({
    id: CODEX_USAGE_SOURCE,
    label: "Codex",
    icon: "server/vendor/codex/icon.svg",
    providers: ["codex"],
    input: codexInput,
    discover: async (scope): Promise<UsageAccount[]> => {
      if (scope.kind === "session") {
        if (scope.provider === "codex" && scope.env.CODEX_HOME) codexHidden.record(scope.env.CODEX_HOME);
        return [];
      }
      const epoch = pruneEpoch.codex;
      // Core suppresses built-in session discovery too. Ignore even a cached hide from a previous direct launch.
      const shared = options.sharedCodex && (await options.sharedCodex());
      const added = shared ? await options.addedDirs("codex") : await codexHidden.visible(() => options.addedDirs("codex"));
      const baseEnv = { ...definedEnv(process.env), ...shared?.env };
      // Never redirect the primary to a different profile. Let vendored session discovery
      // enforce the Codex token, API key and base URL guards for each individual directory.
      const profile = baseEnv.CODEX_HOME || join(baseEnv.HOME || baseEnv.USERPROFILE || options.home, ".codex");
      const dirs = shared?.primary && resolve(profile) === resolve(shared.primary) ? [shared.primary, ...added] : added;
      const found = await Promise.all(
        dirs.map(async (dir) => {
          const accounts = (
            await discoverCodex({ kind: "session", provider: "codex", env: { ...baseEnv, HOME: options.home, CODEX_HOME: dir } })
          ).filter((account) => account.harness === "Codex");
          if (dir !== shared?.primary) recordDiscovered("codex", dir, accounts, epoch);
          return accounts;
        }),
      );
      return found.flat();
    },
    fetch: (input) => fetchCodexUsage(codexInput.parse(input)),
  });

  // Only the dedicated command gives Paseo's usage source the added account's directory.
  // A wrapped session still needs our direct launch and directory key.
  const antigravityHidden = createSessionHideTracker(clock, settleMs, hideWindowMs);
  const { provider: _builtinProvider, ...usage } = new AntigravityUsage().registration();
  server.registerUsageSource({
    ...usage,
    id: ANTIGRAVITY_USAGE_SOURCE,
    icon: "server/vendor/antigravity/icon.svg",
    providers: ["antigravity"],
    discover: async (scope): Promise<UsageAccount[]> => {
      if (scope.kind === "session") {
        const dir = scope.env.PASEO_MULTI_ACCOUNT_AGY_DIR;
        if (scope.provider === "antigravity" && dir && scope.env.ANTIGRAVITY_HOME === join(dir, "antigravity-cli")) {
          antigravityHidden.record(dir);
        }
        return [];
      }
      const epoch = pruneEpoch.antigravity;
      const dirs = await antigravityHidden.visible(() => options.addedDirs("antigravity"));
      const found = await Promise.all(
        dirs.map(async (dir) => {
          const email = await options.antigravityEmail(dir);
          const accounts = await usage.discover({ kind: "global", launch: options.antigravityLaunch(dir) });
          const mapped = accounts.map((account) => ({
            ...account,
            key: hashAccountKey(resolve(join(dir, "antigravity-cli"))),
            harness: "Antigravity",
            provider: "antigravity",
            ...(email ? { label: email } : {}),
          }));
          recordDiscovered("antigravity", dir, mapped, epoch);
          return mapped;
        }),
      );
      return found.flat();
    },
  });

  return {
    prune(keepDirs) {
      claudeHidden.prune(keepDirs.claude);
      antigravityHidden.prune(keepDirs.antigravity);
      codexHidden.prune(keepDirs.codex);
      pruneDiscovered("claude", keepDirs.claude);
      pruneDiscovered("antigravity", keepDirs.antigravity);
      pruneDiscovered("codex", keepDirs.codex);
    },
    discoveredKeysFor(provider, dir) {
      return [...(discoveredByDir[provider].get(resolve(dir)) ?? [])];
    },
  };
}
