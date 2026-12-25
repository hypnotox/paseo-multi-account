import { errorMessage } from "paseo-plugin-core";
import type { z } from "zod";
import type { Account, accountInfoRpc, Provider } from "../shared/accounts.ts";

/** What the host reports about one configured account (email, CLI commands, and mirror status). */
export interface AccountDetails {
  email: string | null;
  /** The shell command that signs the account in. Null for a blocked account. */
  signIn: string | null;
  /** The shell command that starts the harness on the account. Null for a blocked account. */
  launch: string | null;
  /** True when the account's directory conflicts with another account's and cannot be used. */
  blocked: boolean;
  /** Directory conflicts or entries the account cannot share with the primary. */
  issues: string[];
}

/** Details by account id. */
export type AccountsDetailsMap = Readonly<Record<string, AccountDetails>>;
export type InfoRpc = (input: z.input<typeof accountInfoRpc.input>) => Promise<z.infer<typeof accountInfoRpc.output>>;

export interface AccountDetailsSnapshot {
  /** By account id; null before anything loaded for the current host and configured directories. */
  readonly accounts: AccountsDetailsMap | null;
  /** A load runs, the first one or a refresh. */
  readonly loading: boolean;
  /** Why the last load failed; matching accounts stay as they were. */
  readonly error: string | null;
}

export interface AccountDetailsEntry {
  subscribe(listener: () => void): () => void;
  getSnapshot(configured: string): AccountDetailsSnapshot;
  sync(configured: string, info: InfoRpc, options?: { reloadOnMount?: boolean }): void;
  refresh(configured: string, info: InfoRpc): void;
}

export interface AccountDetailsStoreOptions {
  readonly ttlMs?: number;
  readonly now?: () => number;
}

const DEFAULT_TTL_MS = 5 * 60_000;
const cacheKey = (hostId: string, provider: Provider) => `${hostId}\n${provider}`;

/** Canonical order-independent signature of configured account directories and enabled flags. */
export function configuredSignature(accounts: readonly Account[]): string {
  return [...accounts]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((account) => `${account.id}=${account.dir ?? ""}:${account.disabled ? 0 : 1}`)
    .join("\n");
}

async function fetchDetails(provider: Provider, info: InfoRpc): Promise<AccountsDetailsMap> {
  const { accounts } = await info({ provider });
  const result: Record<string, AccountDetails> = {};
  for (const { id, email, signIn, launch, blocked, issues } of accounts) {
    result[id] = { email, signIn, launch, blocked, issues };
  }
  return result;
}

/**
 * Pure per-`(hostId, provider)` store for `accounts.info` details. Isolates cached logins,
 * in-flight loading flags, errors, and refresh triggers across hosts and configured directory sets.
 */
export function createAccountDetailsStore(options: AccountDetailsStoreOptions = {}) {
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const now = options.now ?? Date.now;

  interface InternalEntry {
    readonly publicEntry: AccountDetailsEntry;
    triggerRefresh(): void;
  }

  const entries = new Map<string, InternalEntry>();

  function createEntry(provider: Provider): InternalEntry {
    let cached: { at: number; configured: string; accounts: AccountsDetailsMap } | null = null;
    let latestConfigured: string | null = null;
    let errorState: { configured: string; message: string } | null = null;
    let pending: { configured: string; token: symbol } | null = null;
    let lastSync: { configured: string; info: InfoRpc } | null = null;
    const listeners = new Set<() => void>();
    const snapshotCache = new Map<string, AccountDetailsSnapshot>();

    function notify() {
      snapshotCache.clear();
      for (const listener of listeners) listener();
    }

    function load(configured: string, info: InfoRpc) {
      latestConfigured = configured;
      if (pending && pending.configured === configured) return;
      const token = Symbol("details-load");
      pending = { configured, token };
      if (errorState && errorState.configured === configured) {
        errorState = null;
      }
      notify();

      void fetchDetails(provider, info)
        .then(
          (accounts) => {
            if (pending?.token !== token || latestConfigured !== configured) return;
            cached = { at: now(), configured, accounts };
            errorState = null;
          },
          (err: unknown) => {
            if (pending?.token !== token || latestConfigured !== configured) return;
            errorState = { configured, message: errorMessage(err) };
          },
        )
        .finally(() => {
          if (pending?.token !== token) return;
          pending = null;
          notify();
        });
    }

    const publicEntry: AccountDetailsEntry = {
      subscribe(listener) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },

      getSnapshot(configured) {
        let snapshot = snapshotCache.get(configured);
        if (!snapshot) {
          snapshot = {
            accounts: cached && cached.configured === configured ? cached.accounts : null,
            loading: pending?.configured === configured,
            error: errorState && errorState.configured === configured ? errorState.message : null,
          };
          snapshotCache.set(configured, snapshot);
        }
        return snapshot;
      },

      sync(configured, info, syncOptions) {
        lastSync = { configured, info };
        latestConfigured = configured;
        const fresh = !syncOptions?.reloadOnMount && cached !== null && cached.configured === configured && now() - cached.at < ttlMs;
        if (fresh) {
          if (errorState && errorState.configured === configured) {
            errorState = null;
            notify();
          }
          return;
        }
        load(configured, info);
      },

      refresh(configured, info) {
        lastSync = { configured, info };
        load(configured, info);
      },
    };

    return {
      publicEntry,
      triggerRefresh() {
        if (cached) cached = { ...cached, at: 0 };
        if (listeners.size > 0 && lastSync) {
          load(lastSync.configured, lastSync.info);
        }
      },
    };
  }

  function getInternal(hostId: string, provider: Provider): InternalEntry {
    const key = cacheKey(hostId, provider);
    let entry = entries.get(key);
    if (!entry) {
      entry = createEntry(provider);
      entries.set(key, entry);
    }
    return entry;
  }

  return {
    get(hostId: string, provider: Provider): AccountDetailsEntry {
      return getInternal(hostId, provider).publicEntry;
    },
    triggerRefresh(hostId: string, provider: Provider): void {
      entries.get(cacheKey(hostId, provider))?.triggerRefresh();
    },
  };
}
