import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { subscription } from "paseo-plugin-core";
import { predecessorOf } from "paseo-plugin-core/contracts/continuity";
import { usesProviderCommand, withLaunch } from "paseo-plugin-core/launch";
import { createAdapter } from "paseo-plugin-core/runtime";
import { z } from "zod";
import { accountDirectories, removeAddedAccountDirectory } from "./server/account-directories.ts";
import { antigravityHarness, antigravityProviderLaunch } from "./server/antigravity.ts";
import { claudeHarness } from "./server/claude.ts";
import { codexHarness } from "./server/codex.ts";
import { type AccountHarness, expandHome } from "./server/harness.ts";
import { createMirrors, mirrorKey } from "./server/mirror-runner.ts";
import type { ManagedUsageSlot } from "./server/reconcile-usage.ts";
import { createUsageService, defaultUsageCliRunner } from "./server/usage-cli.ts";
import { registerUsageSources } from "./server/usage-sources.ts";
import {
  ACCOUNT_KEY,
  type AccountSettings,
  accountInfoRpc,
  accountSettings,
  accountSettingsFeed,
  accountsOf,
  cleanupAccountRpc,
  DEFAULT_SETTINGS,
  defaultAccount,
  enabledAccountsOf,
  isAccountProvider,
  PROVIDER_LABEL,
  PROVIDERS,
  type Provider,
  projectAccountHint,
  recordedAccount,
  resolveAccount,
} from "./shared/accounts.ts";
import { listUsageRpc, refreshUsageRpc, usagePinSettings } from "./shared/usage.ts";
import { usageDisplaySettings } from "./shared/usage-display.ts";

const PLUGIN_ID = "hypnotox-multi-account";
const MAX_REMOVED_DIRS = 64;

const warn = (message: string, cause?: unknown) => console.warn(`[multi-account] ${message}`, ...(cause === undefined ? [] : [cause]));
const accountKey = (provider: Provider, id: string) => `${provider}:${id}`;

async function hasLiveAgentOnAccount(paseo: PluginHandlerContext["paseo"], provider: Provider, accountId: string): Promise<boolean> {
  let includeBackground = true;
  let cursor: string | undefined;
  for (;;) {
    let page: Awaited<ReturnType<PluginHandlerContext["paseo"]["agents"]["list"]>>;
    try {
      const pageArg = cursor ? { limit: 200, cursor } : { limit: 200 };
      page = await paseo.agents.list(includeBackground ? { page: pageArg, filter: { includeBackground: true } } : { page: pageArg });
    } catch (err) {
      if (!includeBackground) throw err;
      includeBackground = false;
      cursor = undefined;
      continue;
    }
    for (const { agent } of page.entries) {
      if (
        !agent.archivedAt &&
        agent.status !== "closed" &&
        agent.provider === provider &&
        recordedAccount(agent.metadata, provider) === accountId
      ) {
        return true;
      }
    }
    if (!page.pageInfo.hasMore || !page.pageInfo.nextCursor) return false;
    cursor = page.pageInfo.nextCursor;
  }
}

export default createAdapter({ id: PLUGIN_ID, report: (error) => warn("shared runtime unavailable", error) }, registerAccounts);

// Paseo 0.22.4 strips launch from third-party discovery scopes. Discovery can precede
// any hook or RPC with a Paseo handle, so read the same config the Core installer edits.
const codexProvider = z.object({ command: z.array(z.string()), env: z.record(z.string(), z.string()).optional() });

async function sharedCodexEnv(home: string) {
  const daemonHome = process.env.PASEO_HOME?.trim() || join(home, ".paseo");
  try {
    const config = JSON.parse(await readFile(join(daemonHome, "config.json"), "utf8"));
    const provider = codexProvider.parse(config?.agents?.providers?.codex);
    if (usesProviderCommand("codex", provider.command)) return provider.env ?? {};
  } catch {
    // Missing config, invalid settings or an incompatible Core command: leave primary discovery to Paseo.
  }
  return undefined;
}

function registerAccounts(server: PluginServerContext) {
  const home = homedir();
  const antigravity = antigravityHarness(home);
  const harnesses: Record<Provider, AccountHarness> = { claude: claudeHarness(home), antigravity, codex: codexHarness(home) };
  const mirrors = createMirrors(harnesses, warn);

  /** Currently configured added account directories by `${provider}:${id}`. */
  const knownDirs = new Map<string, string>();
  /** Recently removed added account directories so `accounts.cleanup` never accepts client-supplied paths. */
  const removedDirs = new Map<string, string>();

  const recordConfigured = (values: AccountSettings) => {
    const current = new Map<string, string>();
    for (const provider of PROVIDERS) {
      for (const added of values[provider].added) {
        current.set(accountKey(provider, added.id), added.dir);
      }
    }
    for (const [key, dir] of knownDirs) {
      if (!current.has(key)) {
        removedDirs.delete(key);
        removedDirs.set(key, dir);
        if (removedDirs.size > MAX_REMOVED_DIRS) {
          const oldest = removedDirs.keys().next().value;
          if (oldest !== undefined) removedDirs.delete(oldest);
        }
        knownDirs.delete(key);
      }
    }
    for (const [key, dir] of current) {
      knownDirs.set(key, dir);
      removedDirs.delete(key);
    }
  };

  /** Monotonic count of `settings.subscribe` pushes so a stale `settings.read()` cannot overwrite newer state. */
  let subscribeSeq = 0;

  const settings = server.registerSettings(accountSettings);
  server.registerSettings(usagePinSettings);
  server.registerSettings(usageDisplaySettings);

  const readSettings = async (): Promise<AccountSettings> => {
    const seqBefore = subscribeSeq;
    const state = await settings.read();
    if (subscribeSeq !== seqBefore && latest !== null) return latest;
    if (state.status !== "ready") return DEFAULT_SETTINGS;
    recordConfigured(state.values);
    return state.values;
  };
  const directoriesOf = (values: AccountSettings, provider: Provider) =>
    accountDirectories(home, harnesses[provider].primaryDir, values[provider].added);
  const isMirrorEligible = async (provider: Provider, dir: string, allowDisabled: boolean): Promise<boolean> => {
    const values = await readSettings();
    const disabled = new Set(values[provider].added.filter((account) => account.disabled).map((account) => account.id));
    const directories = await directoriesOf(values, provider);
    const target = resolve(dir);
    for (const [id, entry] of directories) {
      if (resolve(entry.dir) === target && !entry.issue && (allowDisabled || !disabled.has(id))) return true;
    }
    return false;
  };

  const usageSources = registerUsageSources(server, {
    home,
    sharedCodex: async () => {
      const env = await sharedCodexEnv(home);
      if (!env) return undefined;
      const primary = (await readSettings()).codex.primaryDisabled ? undefined : harnesses.codex.primaryDir;
      return { env, primary };
    },
    addedDirs: async (provider) => {
      const values = await readSettings();
      const disabled = new Set(values[provider].added.filter((account) => account.disabled).map((account) => account.id));
      const directories = await directoriesOf(values, provider);
      return [...directories.entries()].filter(([id, { issue }]) => !issue && !disabled.has(id)).map(([, { dir }]) => dir);
    },
    antigravityLaunch: antigravity.directLaunch,
    antigravityEmail: antigravity.email,
  });

  const resolveManagedSlots = async (): Promise<ManagedUsageSlot[]> => {
    const values = await readSettings();
    const perProvider = await Promise.all(
      PROVIDERS.map(async (provider): Promise<ManagedUsageSlot[]> => {
        const harness = harnesses[provider];
        const directories = await directoriesOf(values, provider);
        const accounts = accountsOf(values, provider);
        const slots = await Promise.all(
          accounts.map(async (account): Promise<ManagedUsageSlot | null> => {
            const directory = directories.get(account.id);
            if (directory?.issue) return null;
            const dir = directory?.dir ?? null;
            const resolvedDir = resolve(dir ?? harness.primaryDir);
            const [email, localKeys] = await Promise.all([harness.email(dir), harness.usageKeys(dir)]);
            const discovered = dir ? usageSources.discoveredKeysFor(provider, resolvedDir) : [];
            const fallbackKeys = new Set<string>(localKeys.fallback);
            const explicitKeys = new Set<string>(localKeys.explicit);
            const discoveredKeys = new Set<string>();
            for (const key of discovered) {
              if (!fallbackKeys.has(key) && !explicitKeys.has(key)) discoveredKeys.add(key);
            }
            return {
              provider,
              accountId: account.id,
              dir: resolvedDir,
              disabled: account.disabled,
              email,
              explicitKeys,
              discoveredKeys,
              fallbackKeys,
            };
          }),
        );
        return slots.filter((slot): slot is ManagedUsageSlot => slot !== null);
      }),
    );
    return perProvider.flat();
  };

  const usageService = createUsageService({
    run: defaultUsageCliRunner(),
    resolveSlots: resolveManagedSlots,
  });

  const pruneCaches = (values: AccountSettings) => {
    const mirrorKeep = new Set<string>();
    const antigravityKeep = new Set<string>();
    const claudeKeep = new Set<string>();
    const codexKeep = new Set<string>();

    for (const provider of PROVIDERS) {
      for (const added of values[provider].added) {
        if (added.disabled) continue;
        const dir = resolve(expandHome(added.dir, home));
        mirrorKeep.add(mirrorKey(provider, dir));
        if (provider === "antigravity") antigravityKeep.add(dir);
        else if (provider === "claude") claudeKeep.add(dir);
        else codexKeep.add(dir);
      }
    }
    mirrors.prune(mirrorKeep);
    usageSources.prune({ claude: claudeKeep, antigravity: antigravityKeep, codex: codexKeep });
  };

  /** The settings of the latest change, so a new subscriber cannot get an older state after it. */
  let latest: AccountSettings | null = null;

  // Mirror enabled accounts before their first sign-in. Directory conflicts are reported by accounts.info.
  const mirrorAll = async (values: AccountSettings) => {
    await Promise.all(
      PROVIDERS.map(async (provider) => {
        const disabled = new Set(values[provider].added.filter((account) => account.disabled).map((account) => account.id));
        const directories = await directoriesOf(values, provider);
        if (latest !== null && latest !== values) return;
        for (const [id, { dir, issue }] of directories) {
          if (!issue && !disabled.has(id)) void mirrors.run(provider, dir, () => isMirrorEligible(provider, dir, false));
        }
      }),
    );
  };
  void readSettings()
    .then((values) => {
      if (latest === null) latest = values;
      return mirrorAll(latest);
    })
    .catch((err: unknown) => warn("could not mirror accounts at start", err));

  const feeds = new Set<(values: AccountSettings) => void>();
  const removeSettings = settings.subscribe((state) => {
    if (state.status !== "ready") return;
    subscribeSeq += 1;
    latest = state.values;
    recordConfigured(state.values);
    pruneCaches(state.values);
    usageService.invalidate();
    void mirrorAll(state.values).catch((err: unknown) => warn("could not mirror accounts after a settings change", err));
    for (const push of feeds) push(state.values);
  });
  server.handle(accountSettingsFeed, (_input, { push, signal }) =>
    subscription(signal, () => {
      const send = (values: AccountSettings) => void push(values);
      feeds.add(send);
      if (latest) send(latest);
      else
        void readSettings()
          .then((values) => {
            if (!signal.aborted) send(latest ?? values);
          })
          .catch((error: unknown) => {
            if (!signal.aborted && !latest) warn("could not load initial account settings", error);
          });
      return () => feeds.delete(send);
    }),
  );

  // Every open of a session (create, resume, reload) picks its login here. Paseo lets this hook
  // change env and wrap, but not metadata.
  const removeOpen = server.addHook("agent.open.before", async ({ request }, { paseo }) => {
    const provider = request.provider;
    if (!isAccountProvider(provider)) return;
    const values = await readSettings();
    const recorded = recordedAccount(request.metadata, provider);
    const account = resolveAccount(values, provider, recorded);
    if (!account) throw new Error(`All ${PROVIDER_LABEL[provider]} accounts are disabled.`);
    if (recorded !== null && recorded !== account.id) {
      warn(`agent ${request.agentId} is recorded on ${provider} account ${recorded}, which is not configured; using account ${account.id}`);
    }
    const directories = await directoriesOf(values, provider);
    const directory = directories.get(account.id);
    if (directory?.issue) throw new Error(directory.issue);
    const dir = directory?.dir ?? null;
    if (dir && request.purpose === "interactive") await mirrors.run(provider, dir, () => isMirrorEligible(provider, dir, true));
    const env = withLaunch(request.env, PLUGIN_ID);
    const command = dir && provider !== "claude" ? (await paseo.config.get()).config.providers[provider]?.command : undefined;
    if (provider === "antigravity" && dir) {
      if (usesProviderCommand(provider, command)) {
        const { env: selected, ...launch } = antigravityProviderLaunch(env, dir);
        return { ...request, env: withLaunch(selected, PLUGIN_ID, launch) };
      }
      return { ...request, ...antigravity.launch(env, dir, [], command) };
    }
    // Include old launch spellings (and disabled added accounts) when clearing an inherited directory on the primary.
    const addedDirs = [
      ...values[provider].added.map((added) => expandHome(added.dir, home)),
      ...[...directories.values()].map(({ dir }) => dir),
    ];
    const launch = harnesses[provider].launch(env, dir, addedDirs);
    if (provider === "codex" && launch.wrap && usesProviderCommand(provider, command)) {
      return { ...request, env: withLaunch(launch.env, PLUGIN_ID, { prefix: launch.wrap }) };
    }
    return { ...request, ...launch };
  });

  // Record the choice before the first open so a change of default cannot separate launch from metadata.
  const removeCreate = server.addHook("agent.create.before", async ({ request }, { paseo }) => {
    // Paseo accepts "provider/model" as the provider; paseo-continuity creates successors that way.
    const provider = request.config.provider.split("/")[0];
    const { "paseo-better-projects.account": hint, ...metadata } = request.metadata ?? {};
    if (!isAccountProvider(provider)) return hint === undefined ? undefined : { ...request, metadata };

    const values = await readSettings();
    const fallback = defaultAccount(values, provider);
    if (!fallback) throw new Error(`All ${PROVIDER_LABEL[provider]} accounts are disabled.`);
    const enabled = enabledAccountsOf(values, provider);
    const find = (id: unknown) => enabled.find((account) => account.id === id);
    const recorded = recordedAccount(metadata, provider);
    let account = find(recorded);
    if (account && hint === undefined) return;

    const project = request.config.internal || hint === undefined ? undefined : projectAccountHint.safeParse(hint).data;
    const projectId = project?.provider === provider ? project.id : undefined;
    // Without a project hint, a stale draft pick keeps its standalone fallback.
    if (recorded !== null && !account && !projectId) account = fallback;
    const predecessor = predecessorOf({ metadata });
    if (!account && predecessor !== null) {
      try {
        const result = await paseo.agents.ref(predecessor).refresh();
        account = find(recordedAccount(result?.agent.metadata, provider));
      } catch (err) {
        warn(`reading handoff predecessor ${predecessor} failed; using account defaults`, err);
      }
    }
    return { ...request, metadata: { ...metadata, [ACCOUNT_KEY[provider]]: (account ?? find(projectId) ?? fallback).id } };
  });

  server.handle(accountInfoRpc, async ({ provider }) => {
    const harness = harnesses[provider];
    const values = await readSettings();
    const directories = await directoriesOf(values, provider);
    const accounts = accountsOf(values, provider).map(async (account) => {
      const directory = directories.get(account.id);
      if (directory?.issue) {
        return { id: account.id, email: null, signIn: null, launch: null, blocked: true, issues: [directory.issue] };
      }
      const dir = directory?.dir ?? null;
      const [issues, email] = await Promise.all([
        dir && !account.disabled ? mirrors.run(provider, dir, () => isMirrorEligible(provider, dir, false)) : Promise.resolve([]),
        harness.email(dir),
      ]);
      return {
        id: account.id,
        email,
        signIn: harness.signInCommand(dir),
        launch: harness.launchCommand(dir),
        blocked: false,
        issues,
      };
    });
    return { accounts: await Promise.all(accounts) };
  });

  server.handle(listUsageRpc, () => usageService.list());
  server.handle(refreshUsageRpc, ({ key }) => usageService.refresh(key));

  server.handle(cleanupAccountRpc, async ({ provider, accountId }, { paseo }) => {
    const values = await readSettings();
    if (values[provider].added.some((added) => added.id === accountId)) {
      throw new Error(`Account ${accountId} is still configured; remove it from settings before deleting its directory.`);
    }
    const key = accountKey(provider, accountId);
    const dir = removedDirs.get(key);
    if (!dir) {
      throw new Error(`No recently removed directory is known for ${PROVIDER_LABEL[provider]} account ${accountId}.`);
    }
    const resolvedDir = resolve(expandHome(dir, home));
    return await mirrors.exclusive(provider, resolvedDir, async () => {
      const current = await readSettings();
      if (current[provider].added.some((added) => added.id === accountId)) {
        throw new Error(`Account ${accountId} was added again; refusing to delete its directory.`);
      }
      if (await hasLiveAgentOnAccount(paseo, provider, accountId)) {
        throw new Error(
          `Cannot delete ${dir}: a live ${PROVIDER_LABEL[provider]} session is still using account ${accountId}. Close or move it first.`,
        );
      }
      const primaryDirs = PROVIDERS.map((p) => harnesses[p].primaryDir);
      const protectedDirs = PROVIDERS.flatMap((p) => current[p].added.map((added) => added.dir));
      const removed = await removeAddedAccountDirectory({ home, dir, primaryDirs, protectedDirs });
      removedDirs.delete(key);
      pruneCaches(current);
      return { removed };
    });
  });

  return () => {
    void removeSettings();
    removeOpen();
    removeCreate();
  };
}
