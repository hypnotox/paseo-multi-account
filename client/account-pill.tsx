import {
  type PluginButtonContentProps,
  type PluginButtonIconProps,
  type PluginButtonRegistration,
  type PluginClientContext,
  useAgent,
  usePaseo,
  useSettings,
} from "@getpaseo/plugin/client";
import { Icon, Loading, useToast } from "@getpaseo/plugin/client/ui";
import { errorMessage } from "paseo-plugin-core";
import { useState } from "react";
import {
  ACCOUNT_KEY,
  type Account,
  type AccountSettings,
  accountColor,
  accountName,
  accountSettings,
  accountSettingsFeed,
  CAN_SWITCH_RUNNING,
  DEFAULT_SETTINGS,
  enabledAccountsOf,
  isAccountProvider,
  PROVIDER_LABEL,
  type Provider,
  recordedAccount,
  resolveAccount,
  showSessionPill,
} from "../shared/accounts";
import { AccountList } from "./account-list";
import { createAccountPublisher } from "./project-accounts";

/**
 * The account pill above the input of each running session whose provider has more than one
 * account. Pills are registered per agent from a live agent list held by the plugin itself, not
 * from a composer item: on a phone a composer item mounts only while the composer's overflow sheet
 * is open.
 */

/** Paseo's agent-list update; plugins may not import `@getpaseo/client` itself, even for types. */
type PaseoAgentUpdate = Parameters<Parameters<PluginClientContext["paseo"]["agents"]["subscribe"]>[0]>[0];
type AgentSnapshot = Extract<PaseoAgentUpdate, { kind: "upsert" }>["agent"];

interface PillSpec {
  workspaceId: string;
  provider: Provider;
  /** The id of the account the session runs on. */
  account: string;
  /** The account's name, which the pill shows. */
  name: string;
}

interface Entry {
  spec: PillSpec;
  registration: PluginButtonRegistration;
}

/** The icon reads the colour settings itself, so a colour change shows without re-registering. */
function AccountPillIcon({ spec, size }: { spec: PillSpec; size: number }) {
  const state = useSettings(accountSettings);
  const settings = state.status === "ready" ? state.values : DEFAULT_SETTINGS;
  const resolved = resolveAccount(settings, spec.provider, spec.account);
  if (!resolved) return null;
  return <Icon name="UserRound" size={size} color={accountColor(resolved)} />;
}

function pillButton(spec: PillSpec) {
  return {
    title: `${PROVIDER_LABEL[spec.provider]} account`,
    label: spec.name,
    icon: ({ size }: PluginButtonIconProps) => <AccountPillIcon spec={spec} size={size} />,
  };
}

/** Registers a pill for every live agent of an account provider until the returned stop runs. */
export function startPills(client: PluginClientContext): () => void {
  const entries = new Map<string, Entry>();
  /** The live agents of account providers, kept so a settings change can place their pills again. */
  const agents = new Map<string, AgentSnapshot>();
  // Until the host's settings arrive no provider has a choice of accounts, so no pill shows.
  let settings: AccountSettings = DEFAULT_SETTINGS;
  let stopped = false;
  let releaseAgents: (() => void) | null = null;

  const remove = (agentId: string) => {
    entries.get(agentId)?.registration.remove();
    entries.delete(agentId);
  };

  const specOf = (agent: AgentSnapshot): PillSpec | null => {
    if (!agent.workspaceId || !isAccountProvider(agent.provider)) return null;
    const account = resolveAccount(settings, agent.provider, recordedAccount(agent.metadata, agent.provider));
    if (!account || !showSessionPill(settings, agent.provider, account)) return null;
    return { workspaceId: agent.workspaceId, provider: agent.provider, account: account.id, name: accountName(account) };
  };

  const place = (agent: AgentSnapshot) => {
    const spec = specOf(agent);
    const existing = entries.get(agent.id);
    if (!spec) return remove(agent.id);
    if (existing && existing.spec.workspaceId === spec.workspaceId) {
      if (existing.spec.provider !== spec.provider || existing.spec.account !== spec.account || existing.spec.name !== spec.name) {
        existing.registration.update(pillButton(spec));
        existing.spec = spec;
      }
      return;
    }
    if (existing) remove(agent.id);
    const registration = client.addComposerPill({
      id: "account",
      workspaceId: spec.workspaceId,
      agentId: agent.id,
      button: { ...pillButton(spec), behavior: { kind: "popover", Content: AccountPopover } },
    });
    entries.set(agent.id, { spec, registration });
  };

  const forget = (agentId: string) => {
    agents.delete(agentId);
    remove(agentId);
  };

  const apply = (update: PaseoAgentUpdate) => {
    if (stopped) return;
    if (update.kind === "remove") return forget(update.agentId);
    const agent = update.agent;
    if (agent.archivedAt || agent.status === "closed" || !isAccountProvider(agent.provider)) return forget(agent.id);
    agents.set(agent.id, agent);
    place(agent);
  };

  // Paseo re-subscribes after a reconnect, and the host sends the settings again.
  const publisher = createAccountPublisher(async () => (await client.paseo.hosts.list()).self.serverId);
  const releaseSettings = client.subscribe(
    accountSettingsFeed,
    {},
    (values) => {
      if (stopped) return;
      settings = values;
      void publisher.publish(values);
      for (const agent of agents.values()) place(agent);
    },
    { onClosed: publisher.dispose },
  );

  (async () => {
    // Updates reach a client only while it holds an agent-list subscription.
    const first = await client.paseo.agents.list({ subscribe: {} });
    const unsubscribe = client.paseo.agents.subscribe(apply);
    releaseAgents = () => {
      unsubscribe();
      void first.subscription.release();
    };
    if (stopped) return releaseAgents();
    let page: Pick<typeof first, "entries" | "pageInfo"> = first;
    for (;;) {
      for (const { agent } of page.entries) apply({ kind: "upsert", agent });
      const cursor = page.pageInfo.nextCursor;
      if (!page.pageInfo.hasMore || !cursor || stopped) break;
      page = await client.paseo.agents.list({ page: { limit: 200, cursor } });
    }
  })().catch((err: unknown) => {
    console.warn(`[multi-account] account pills unavailable: ${errorMessage(err)}`);
  });

  return () => {
    stopped = true;
    releaseSettings();
    publisher.dispose();
    releaseAgents?.();
    for (const entry of entries.values()) entry.registration.remove();
    entries.clear();
    agents.clear();
  };
}

/** The pill's popover: every account with its details; pressing another moves the session. */
function AccountPopover(props: PluginButtonContentProps) {
  const agentId = props.context === "agent" ? props.agentId : null;
  const agent = useAgent(agentId ?? "");
  const settingsState = useSettings(accountSettings);
  const settings = settingsState.status === "ready" ? settingsState.values : DEFAULT_SETTINGS;
  const paseo = usePaseo();
  const toast = useToast();
  const [switching, setSwitching] = useState<Account | null>(null);
  if (!agent || !isAccountProvider(agent.provider)) return <Loading />;

  const provider = agent.provider;
  const key = ACCOUNT_KEY[provider];
  const currentAccount = resolveAccount(settings, provider, recordedAccount(agent.metadata, provider));
  if (!currentAccount) return <Loading />;
  const current = currentAccount.id;
  const enabledTargets = enabledAccountsOf(settings, provider);
  const running = agent.status === "running";
  const canSwitch = CAN_SWITCH_RUNNING[provider];

  const pick = (target: Account) => {
    if (!canSwitch || target.disabled || target.id === current || switching) return props.close();
    setSwitching(target);
    const handle = paseo.agents.ref(agent.id);
    (async () => {
      await handle.setMetadata({ [key]: target.id });
      try {
        await handle.reload();
      } catch (err) {
        // Keep the pill truthful: the session still runs on the previous account.
        await handle.setMetadata({ [key]: current }).catch(() => {});
        throw err;
      }
      toast.show(`Session moved to ${accountName(target)}.`);
      props.close();
    })().catch((err: unknown) => {
      setSwitching(null);
      toast.error(`Account switch failed: ${errorMessage(err)}`);
    });
  };

  const hasOtherEnabled = enabledTargets.some((target) => target.id !== current);
  const note = !canSwitch
    ? `Running ${PROVIDER_LABEL[provider]} sessions stay on their starting account. Start a new session to use another account.`
    : running
      ? "Stop the running turn to switch accounts."
      : switching
        ? `Moving to ${accountName(switching)}…`
        : enabledTargets.length === 0
          ? "No accounts are enabled. Manage accounts on the Accounts page."
          : !hasOtherEnabled
            ? "Only one account is enabled. Manage accounts on the Accounts page."
            : currentAccount.disabled
              ? "This account is disabled. Pick an enabled account to move this session."
              : "Switching reopens the session; the conversation continues.";
  return (
    <AccountList
      theme={props.theme}
      hostId={props.host.id}
      provider={provider}
      settings={settings}
      current={current}
      note={note}
      disabled={!canSwitch || running || switching !== null}
      onPick={pick}
    />
  );
}
