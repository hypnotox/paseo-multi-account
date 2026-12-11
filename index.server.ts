import { homedir } from "node:os";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { antigravityHarness } from "./server/antigravity.ts";
import { claudeHarness } from "./server/claude.ts";
import { type AccountHarness, expandHome } from "./server/harness.ts";
import { createMirrors } from "./server/mirror-runner.ts";
import { registerUsageSources } from "./server/usage-sources.ts";
import {
  ACCOUNT_KEY,
  type Account,
  type AccountSettings,
  accountInfoRpc,
  accountSettings,
  accountSettingsFeed,
  accountsOf,
  DEFAULT_SETTINGS,
  defaultAccount,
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
  const harnesses: Record<Provider, AccountHarness> = { claude: claudeHarness(home), antigravity };
  const mirrors = createMirrors(harnesses, warn);

  const settings = server.registerSettings(accountSettings);
  const readSettings = async (): Promise<AccountSettings> => {
    const state = await settings.read();
    return state.status === "ready" ? state.values : DEFAULT_SETTINGS;
  };
  /** The account's own directory as an absolute path; null for the primary. */
  const dirOf = (account: Account) => (account.dir === null ? null : expandHome(account.dir, home));
  const addedDirs = (values: AccountSettings, provider: Provider) => values[provider].added.map((account) => expandHome(account.dir, home));

  // An added account's directory gets its links when the account is configured, so they exist
  // before its first sign-in, and again at every open of a session on it.
  const mirrorAll = (values: AccountSettings) => {
    for (const provider of PROVIDERS) for (const dir of addedDirs(values, provider)) void mirrors.run(provider, dir);
  };
  readSettings().then(mirrorAll, (err: unknown) =>
    warn("reading the settings at start failed; accounts are mirrored when sessions open", err),
  );

  /** The settings of the latest change, so a new subscriber cannot get an older state after it. */
  let latest: AccountSettings | null = null;
  const feeds = new Set<(values: AccountSettings) => void>();
  const removeSettings = settings.subscribe((state) => {
    if (state.status !== "ready") return;
    latest = state.values;
    mirrorAll(state.values);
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

  const usage = registerUsageSources(server, {
    home,
    addedDirs: async (provider) => addedDirs(await readSettings(), provider),
    antigravityLaunch: antigravity.directLaunch,
    antigravityEmail: antigravity.email,
  });
  /** Tells the usage source which login a Claude session runs on, so it does not show it twice. */
  const noteSession = (agentId: string, provider: string, account: Account) => {
    if (provider === "claude") usage.noteClaudeSession(agentId, dirOf(account));
  };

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
    const dir = dirOf(account);
    if (request.purpose === "interactive") {
      noteSession(request.agentId, provider, account);
      if (dir) await mirrors.run(provider, dir);
    }
    return { ...request, ...harnesses[provider].launch(request.env, dir, addedDirs(values, provider)) };
  });

  const removeTurn = server.addHook("agent.turn.before", async ({ agent }) => {
    if (!isAccountProvider(agent.provider)) return;
    noteSession(
      agent.id,
      agent.provider,
      resolveAccount(await readSettings(), agent.provider, recordedAccount(agent.metadata, agent.provider)),
    );
  });
  const forget = async ({ agent }: { agent: { id: string } }) => usage.noteClaudeSession(agent.id, null);
  const removeClose = server.addHook("agent.close.after", forget);
  const removeArchive = server.addHook("agent.archive.after", forget);

  // A paseo-continuity handoff successor stays on its predecessor's account. The predecessor is
  // still live here, and setting the account now lets the first open use it.
  const removeInherit = server.addHook("agent.create.before", async ({ request }, { paseo }) => {
    // Paseo accepts "provider/model" as the provider; paseo-continuity creates successors that way.
    const provider = request.config.provider.split("/")[0];
    const metadata = request.metadata ?? {};
    const predecessor = metadata[PREDECESSOR_KEY];
    if (!isAccountProvider(provider) || typeof predecessor !== "string") return;
    if (recordedAccount(metadata, provider) !== null) return;
    try {
      const result = await paseo.agents.ref(predecessor).refresh();
      const account = recordedAccount(result?.agent.metadata, provider);
      if (account === null) return;
      return { ...request, metadata: { ...metadata, [ACCOUNT_KEY[provider]]: account } };
    } catch (err) {
      warn(`reading handoff predecessor ${predecessor} failed; using the default account`, err);
      return;
    }
  });

  // A session created without a pick keeps the default it started with, even if the default changes.
  const removeCreate = server.addHook("agent.create.after", async ({ agent }, { paseo }) => {
    const provider = agent.provider;
    if (!isAccountProvider(provider) || recordedAccount(agent.metadata, provider) !== null) return;
    const account = defaultAccount(await readSettings(), provider);
    await paseo.agents.ref(agent.id).setMetadata({ [ACCOUNT_KEY[provider]]: account.id });
  });

  server.handle(accountInfoRpc, async ({ provider, withUsage }) => {
    const harness = harnesses[provider];
    const accounts = accountsOf(await readSettings(), provider).map(async (account) => {
      const dir = dirOf(account);
      return {
        id: account.id,
        email: await harness.email(dir),
        ...(withUsage && harness.usage ? { usage: await harness.usage(dir) } : {}),
        signIn: dir ? harness.signInCommand(dir) : null,
        issues: dir ? await mirrors.run(provider, dir) : [],
      };
    });
    return { accounts: await Promise.all(accounts) };
  });

  return () => {
    void removeSettings();
    removeOpen();
    removeInherit();
    removeCreate();
    removeTurn();
    removeClose();
    removeArchive();
  };
}
