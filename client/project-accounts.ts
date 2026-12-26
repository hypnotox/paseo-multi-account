import {
  ACCOUNT_KEY,
  type AccountSettings,
  accountName,
  enabledAccountsOf,
  PROVIDERS,
  type Provider,
  resolveDraftAccount,
} from "../shared/accounts";

type Choice = { provider: string; id: string; label: string };
interface Bridge {
  accounts: Map<string, readonly Choice[]>;
  projects: Map<string, symbol>;
  listeners: Set<() => void>;
}

// Each plugin can load first. Neither owns the other plugin's entries.
const key = Symbol.for("paseo.better-projects.accounts.v1");
function bridge(): Bridge {
  const root = globalThis as typeof globalThis & { [key]?: Bridge };
  root[key] ??= { accounts: new Map(), projects: new Map(), listeners: new Set() };
  return root[key];
}

export function hasProjects(hostId: string): boolean {
  return bridge().projects.has(hostId);
}

export function subscribeProjects(listener: () => void): () => void {
  const { listeners } = bridge();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function createAccountPublisher(getHostId: () => Promise<string>) {
  const { accounts, listeners } = bridge();
  let resolving: Promise<string> | undefined;
  let hostId: string | undefined;
  let published: readonly Choice[] | undefined;
  let stopped = false;

  return {
    async publish(settings: AccountSettings) {
      // The settings subscription replays after reconnect. Retry a failed host lookup then.
      try {
        resolving ??= getHostId();
        hostId = await resolving;
      } catch (error) {
        resolving = undefined;
        if (!stopped) console.warn("[multi-account] could not identify host for Better Projects", error);
        return;
      }
      if (stopped) return;
      published = PROVIDERS.flatMap((provider) =>
        enabledAccountsOf(settings, provider).map((account) => ({ provider, id: account.id, label: accountName(account) })),
      );
      accounts.set(hostId, published);
      for (const listener of listeners) listener();
    },
    dispose() {
      stopped = true;
      if (!hostId || !published || accounts.get(hostId) !== published) return;
      accounts.delete(hostId);
      for (const listener of listeners) listener();
    },
  };
}

/** The composer does not know which project default the daemon will apply. */
export function draftSelection(settings: AccountSettings, provider: Provider, recorded: string | null, projects: boolean) {
  const enabled = enabledAccountsOf(settings, provider);
  const current = projects ? (enabled.find((item) => item.id === recorded) ?? null) : resolveDraftAccount(settings, provider, recorded);
  return {
    enabled,
    current,
    patch(id: string | null) {
      if (id === (projects ? recorded : current?.id)) return null;
      return { [ACCOUNT_KEY[provider]]: id };
    },
  };
}
