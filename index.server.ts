import { homedir } from "node:os";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { accountDirectories } from "./server/account-directories.ts";
import { antigravityHarness } from "./server/antigravity.ts";
import { claudeHarness } from "./server/claude.ts";
import { codexHarness } from "./server/codex.ts";
import { type AccountHarness, expandHome } from "./server/harness.ts";
import { createMirrors } from "./server/mirror-runner.ts";
import { registerUsageSources } from "./server/usage-sources.ts";
import {
  ACCOUNT_KEY,
  type AccountSettings,
  accountInfoRpc,
  accountSettings,
  accountSettingsFeed,
  accountsOf,
  DEFAULT_SETTINGS,
  isAccountProvider,
  PROVIDERS,
  type Provider,
  recordedAccount,
  resolveAccount,
} from "./shared/accounts.ts";

// paseo-continuity's public metadata key on a handoff successor: the predecessor's agent id.
const PREDECESSOR_KEY = "paseo-continuity.predecessor";

const warn = (message: string, cause?: unknown) => console.warn(`[multi-account] ${message}`, ...(cause === undefined ? [] : [cause]));

export default function contribute(server: PluginServerContext) {
  const home = homedir();
  const antigravity = antigravityHarness(home);
  const harnesses: Record<Provider, AccountHarness> = { claude: claudeHarness(home), antigravity, codex: codexHarness(home) };
  const mirrors = createMirrors(harnesses, warn);

  const settings = server.registerSettings(accountSettings);
  const readSettings = async (): Promise<AccountSettings> => {
    const state = await settings.read();
    return state.status === "ready" ? state.values : DEFAULT_SETTINGS;
  };
  const directoriesOf = (values: AccountSettings, provider: Provider) =>
    accountDirectories(home, harnesses[provider].primaryDir, values[provider].added);

  /** The settings of the latest change, so a new subscriber cannot get an older state after it. */
  let latest: AccountSettings | null = null;

  // Mirror a new account before its first sign-in. Directory conflicts are reported by accounts.info.
  const mirrorAll = async (values: AccountSettings) => {
    await Promise.all(
      PROVIDERS.map(async (provider) => {
        const directories = await directoriesOf(values, provider);
        if (latest !== null && latest !== values) return;
        for (const { dir, issue } of directories.values()) {
          if (!issue) void mirrors.run(provider, dir);
        }
      }),
    );
  };
  void readSettings()
    .then(mirrorAll)
    .catch((err: unknown) => warn("could not mirror accounts at start", err));

  const feeds = new Set<(values: AccountSettings) => void>();
  const removeSettings = settings.subscribe((state) => {
    if (state.status !== "ready") return;
    latest = state.values;
    void mirrorAll(state.values).catch((err: unknown) => warn("could not mirror accounts after a settings change", err));
    for (const push of feeds) push(state.values);
  });
  // Not async: a promise returned here would close the subscription as soon as it settles.
  server.handle(accountSettingsFeed, (_input, { push, signal }) => {
    const send = (values: AccountSettings) => void push(values);
    feeds.add(send);
    signal.addEventListener("abort", () => feeds.delete(send), { once: true });
    if (latest) send(latest);
    else void readSettings().then((values) => send(latest ?? values));
  });

  registerUsageSources(server, {
    home,
    addedDirs: async (provider) => {
      const directories = await directoriesOf(await readSettings(), provider);
      return [...directories.values()].filter(({ issue }) => !issue).map(({ dir }) => dir);
    },
    antigravityLaunch: antigravity.directLaunch,
    antigravityEmail: antigravity.email,
  });

  // Every open of a session (create, resume, reload) picks its login here. Paseo lets this hook
  // change env and wrap, but not metadata.
  const removeOpen = server.addHook("agent.open.before", async ({ request }) => {
    const provider = request.provider;
    if (!isAccountProvider(provider)) return;
    const values = await readSettings();
    const recorded = recordedAccount(request.metadata, provider);
    const account = resolveAccount(values, provider, recorded);
    if (recorded !== null && recorded !== account.id) {
      warn(`agent ${request.agentId} is recorded on ${provider} account ${recorded}, which is not configured; using account ${account.id}`);
    }
    const directories = await directoriesOf(values, provider);
    const directory = directories.get(account.id);
    if (directory?.issue) throw new Error(directory.issue);
    const dir = directory?.dir ?? null;
    if (dir && request.purpose === "interactive") await mirrors.run(provider, dir);
    // Include old launch spellings when clearing an inherited account directory on the primary.
    const addedDirs = [
      ...values[provider].added.map((added) => expandHome(added.dir, home)),
      ...[...directories.values()].map(({ dir }) => dir),
    ];
    return { ...request, ...harnesses[provider].launch(request.env, dir, addedDirs) };
  });

  // Record the choice before the first open so a change of default cannot separate launch from metadata.
  const removeCreate = server.addHook("agent.create.before", async ({ request }, { paseo }) => {
    // Paseo accepts "provider/model" as the provider; paseo-continuity creates successors that way.
    const provider = request.config.provider.split("/")[0];
    const metadata = request.metadata ?? {};
    if (!isAccountProvider(provider) || recordedAccount(metadata, provider) !== null) return;

    let inherited: string | null = null;
    const predecessor = metadata[PREDECESSOR_KEY];
    if (typeof predecessor === "string") {
      try {
        const result = await paseo.agents.ref(predecessor).refresh();
        inherited = recordedAccount(result?.agent.metadata, provider);
      } catch (err) {
        warn(`reading handoff predecessor ${predecessor} failed; using the default account`, err);
      }
    }
    const account = resolveAccount(await readSettings(), provider, inherited).id;
    return { ...request, metadata: { ...metadata, [ACCOUNT_KEY[provider]]: account } };
  });

  server.handle(accountInfoRpc, async ({ provider, withUsage }) => {
    const harness = harnesses[provider];
    const values = await readSettings();
    const directories = await directoriesOf(values, provider);
    const accounts = accountsOf(values, provider).map(async (account) => {
      const directory = directories.get(account.id);
      if (directory?.issue) return { id: account.id, email: null, signIn: null, blocked: true, issues: [directory.issue] };
      const dir = directory?.dir ?? null;
      const email = await harness.email(dir);
      return {
        id: account.id,
        email,
        // A signed-out login has no usage to show; asking would only cache its error past the sign-in.
        ...(withUsage && email && harness.usage ? { usage: await harness.usage(dir) } : {}),
        signIn: dir ? harness.signInCommand(dir) : null,
        blocked: false,
        issues: dir ? await mirrors.run(provider, dir) : [],
      };
    });
    return { accounts: await Promise.all(accounts) };
  });

  return () => {
    void removeSettings();
    removeOpen();
    removeCreate();
  };
}
