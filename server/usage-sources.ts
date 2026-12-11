import { resolve } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { ProviderLaunch } from "@getpaseo/plugin/server/provider";
import { hashAccountKey, type UsageAccount, type UsageScope } from "@getpaseo/plugin/server/usage";
import { CLAUDE_USAGE_SOURCE, type Provider } from "../shared/accounts.ts";

const ANTIGRAVITY_USAGE_SOURCE = "multi-account-antigravity";

// Paseo's built-in usage sources, copied by scripts/vendor-paseo-usage.sh, so an added account's
// card reads exactly like the primary's.
import { Usage as AntigravityUsage } from "./vendor/antigravity/usage.ts";
import { discover as discoverClaude, fetchUsage as fetchClaudeUsage } from "./vendor/claude/server/usage.ts";
import { inputSchema as claudeInput } from "./vendor/claude/shared/input.ts";

/** The time the Claude source measures with. Tests replace the system clock. */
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
 * When the Claude source hides an added account's card because Paseo's own Claude card shows that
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
  /** The launch of an Antigravity session on the added account in `dir`. */
  antigravityLaunch(dir: string): ProviderLaunch;
  antigravityEmail(dir: string): Promise<string | null>;
  /** The Claude source's clock; the system clock when left out. */
  clock?: UsageClock;
  /** Replaces `HIDE_TIMING.settleMs`. */
  settleMs?: number;
  /** Replaces `HIDE_TIMING.hideWindowMs`. */
  hideWindowMs?: number;
}

/**
 * The login directory a Claude session's launch names, as an absolute path; null for another
 * provider's session and for one on the default directory.
 */
function claudeSessionDir(scope: Extract<UsageScope, { kind: "session" }>): string | null {
  const dir = scope.provider === "claude" ? scope.env.CLAUDE_CONFIG_DIR : undefined;
  return dir ? resolve(dir) : null;
}

/**
 * Usage cards for the added Claude and Antigravity accounts. For a whole host Paseo's own sources
 * find only the login of each provider's configured launch, which is the primary account; an added
 * account is chosen per session by this plugin's open hook, so no provider configuration points at it.
 */
export function registerUsageSources(server: PluginServerContext, options: UsageSourceOptions): void {
  const clock = options.clock ?? systemClock;
  const settleMs = options.settleMs ?? HIDE_TIMING.settleMs;
  const hideWindowMs = options.hideWindowMs ?? HIDE_TIMING.hideWindowMs;

  // Paseo's own Claude card adds a session's login only for an agent a client listed usage for by
  // id, which the app does while the session's context details are open. For exactly those agents
  // Paseo sends every usage source a session-scope call with the session's launch environment.
  // Such a call naming an added account's directory therefore means that Paseo shows that login.
  // Report ids include the source id, so this source's card would show it a second time.
  /**
   * The login directories such calls named, each with the time of the last one. Recorded as the
   * call arrives, whatever the directory; a listing asks only about the added accounts'.
   */
  const paseoAskedAt = new Map<string, number>();
  const forgetAfterHideWindow = () => {
    const now = clock.now();
    for (const [dir, askedAt] of paseoAskedAt) if (now - askedAt >= hideWindowMs) paseoAskedAt.delete(dir);
  };

  // Claude: the built-in discovery, run as if CLAUDE_CONFIG_DIR named the account. Without a launch
  // in the scope it reads that env. Its Pi and OMP logins are the built-in source's to show.
  server.registerUsageSource({
    id: CLAUDE_USAGE_SOURCE,
    label: "Claude",
    icon: "server/vendor/claude/icon.svg",
    providers: ["claude"],
    input: claudeInput,
    discover: async (scope): Promise<UsageAccount[]> => {
      if (scope.kind === "session") {
        const dir = claudeSessionDir(scope);
        if (dir) paseoAskedAt.set(dir, clock.now());
        return [];
      }
      await clock.wait(settleMs);
      forgetAfterHideWindow();
      const dirs = (await options.addedDirs("claude")).filter((dir) => !paseoAskedAt.has(resolve(dir)));
      const found = await Promise.all(
        dirs.map((dir) => discoverClaude({ kind: "global" }, { env: { ...process.env, CLAUDE_CONFIG_DIR: dir }, home: options.home })),
      );
      return found.flat().filter((account) => account.harness === "Claude");
    },
    fetch: (input) => fetchClaudeUsage(claudeInput.parse(input)),
  });

  // Antigravity: the built-in source, handed the launch of a session on the account. It keys an
  // account by login directory, which that launch does not name, so the key is set here the way
  // Paseo keys the primary account.
  const { provider: _builtinProvider, ...usage } = new AntigravityUsage().registration();
  server.registerUsageSource({
    ...usage,
    id: ANTIGRAVITY_USAGE_SOURCE,
    icon: "server/vendor/antigravity/icon.svg",
    providers: ["antigravity"],
    discover: async (scope): Promise<UsageAccount[]> => {
      if (scope.kind !== "global") return [];
      const found = await Promise.all(
        (await options.addedDirs("antigravity")).map(async (dir) => {
          const email = await options.antigravityEmail(dir);
          const accounts = await usage.discover({ kind: "global", launch: options.antigravityLaunch(dir) });
          return accounts.map((account) => ({
            ...account,
            key: hashAccountKey(`${dir}/antigravity-cli`),
            harness: "Antigravity",
            provider: "antigravity",
            ...(email ? { label: email } : {}),
          }));
        }),
      );
      return found.flat();
    },
  });
}
