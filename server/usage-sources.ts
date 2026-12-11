import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { ProviderLaunch } from "@getpaseo/plugin/server/provider";
import { hashAccountKey, type UsageAccount } from "@getpaseo/plugin/server/usage";
import { CLAUDE_USAGE_SOURCE, type Provider } from "../shared/accounts.ts";

const ANTIGRAVITY_USAGE_SOURCE = "multi-account-antigravity";

// Paseo's built-in usage sources, copied by scripts/vendor-paseo-usage.sh, so an added account's
// card reads exactly like the primary's.
import { Usage as AntigravityUsage } from "./vendor/antigravity/usage.ts";
import { discover as discoverClaude, fetchUsage as fetchClaudeUsage } from "./vendor/claude/server/usage.ts";
import { inputSchema as claudeInput } from "./vendor/claude/shared/input.ts";

export interface UsageSources {
  /**
   * Records the directory of the added account an open Claude session runs on; null when it runs
   * on the primary account or is gone. A plugin reload forgets the sessions until their next turn.
   */
  noteClaudeSession(agentId: string, dir: string | null): void;
}

export interface UsageSourceOptions {
  home: string;
  /** The directories of the provider's added accounts as currently configured. */
  addedDirs(provider: Provider): Promise<string[]>;
  /** The launch of an Antigravity session on the added account in `dir`. */
  antigravityLaunch(dir: string): ProviderLaunch;
  antigravityEmail(dir: string): Promise<string | null>;
}

/**
 * Usage cards for the added Claude and Antigravity accounts. Paseo's own sources find only the
 * login of each provider's configured launch, which is the primary account; an added account is
 * chosen per session by this plugin's open hook, so no provider configuration points at it.
 */
export function registerUsageSources(server: PluginServerContext, options: UsageSourceOptions): UsageSources {
  // Paseo's own Claude card adds the login of a loaded session the app asked about, so it shows an
  // added account while a session on it is open. Report ids include the source id, so this
  // source's card for the same login would show it twice; it stays away meanwhile.
  const claudeSessions = new Map<string, string>();
  const shownByPaseo = (dir: string) => [...claudeSessions.values()].includes(dir);

  // Claude: the built-in discovery, run as if CLAUDE_CONFIG_DIR named the account. Without a launch
  // in the scope it reads that env. Its Pi and OMP logins are the built-in source's to show.
  server.registerUsageSource({
    id: CLAUDE_USAGE_SOURCE,
    label: "Claude",
    icon: "server/vendor/claude/icon.svg",
    providers: ["claude"],
    input: claudeInput,
    discover: async (scope): Promise<UsageAccount[]> => {
      if (scope.kind !== "global") return [];
      const dirs = (await options.addedDirs("claude")).filter((dir) => !shownByPaseo(dir));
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

  return {
    noteClaudeSession(agentId, dir) {
      if (dir) claudeSessions.set(agentId, dir);
      else claudeSessions.delete(agentId);
    },
  };
}
