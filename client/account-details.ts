import { useRpc } from "@getpaseo/plugin/client";
import { useCallback, useEffect, useState } from "react";
import type { z } from "zod";
import { type Account, accountInfoRpc, type Provider } from "../shared/accounts";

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
type Accounts = Readonly<Record<string, AccountDetails>>;
type InfoRpc = (input: z.input<typeof accountInfoRpc.input>) => Promise<z.infer<typeof accountInfoRpc.output>>;

const DETAILS_TTL_MS = 5 * 60_000;
const cacheKey = (hostId: string, provider: Provider) => `${hostId}\n${provider}`;

/** Canonical order-independent signature of configured account directories and enabled flags. */
function configuredSignature(accounts: readonly Account[]): string {
  return [...accounts]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((account) => `${account.id}=${account.dir ?? ""}:${account.disabled ? 0 : 1}`)
    .join("\n");
}

/** Cached per `(hostId, provider)` for the app's lifetime so reopening pickers shows logins immediately. */
const detailsCache = new Map<string, { at: number; configured: string; accounts: Accounts }>();
const latestConfigured = new Map<string, string>();
const pendingDetails = new Map<string, Promise<Accounts>>();
const refreshListeners = new Map<string, Set<() => void>>();

async function fetchDetails(provider: Provider, info: InfoRpc): Promise<Accounts> {
  const { accounts } = await info({ provider });
  const result: Record<string, AccountDetails> = {};
  for (const { id, email, signIn, launch, blocked, issues } of accounts) {
    result[id] = { email, signIn, launch, blocked, issues };
  }
  return result;
}

function loadDetails(hostId: string, provider: Provider, configured: string, info: InfoRpc): Promise<Accounts> {
  const scopeKey = cacheKey(hostId, provider);
  const reqKey = `${scopeKey}\n${configured}`;
  let pending = pendingDetails.get(reqKey);
  if (!pending) {
    pending = fetchDetails(provider, info)
      .then((accounts) => {
        if (latestConfigured.get(scopeKey) === configured) {
          detailsCache.set(scopeKey, { at: Date.now(), configured, accounts });
        }
        return accounts;
      })
      .finally(() => pendingDetails.delete(reqKey));
    pendingDetails.set(reqKey, pending);
  }
  return pending;
}

/**
 * Marks the cached `(hostId, provider)` details stale without wiping displayed values, and
 * triggers a fresh `accounts.info` load for any mounted consumer.
 */
export function triggerAccountDetailsRefresh(hostId: string, provider: Provider): void {
  const scopeKey = cacheKey(hostId, provider);
  const existing = detailsCache.get(scopeKey);
  if (existing) detailsCache.set(scopeKey, { ...existing, at: 0 });
  const listeners = refreshListeners.get(scopeKey);
  if (listeners) {
    for (const notify of listeners) notify();
  }
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export interface AccountDetailsState {
  /** By account id; null before anything loaded for the current host and configured directories. */
  accounts: Accounts | null;
  /** A load runs, the first one or a refresh. */
  loading: boolean;
  /** Why the last load failed; matching accounts stay as they were. */
  error: string | null;
  /** Loads the details again however fresh the cached ones are. */
  refresh(): void;
}

/**
 * Host details for a managed provider's configured accounts: email, sign-in/launch commands, and
 * mirror issues (asking also re-mirrors enabled added directories). Usage comes separately from
 * the shared usage store. Tagged by `(scopeKey, configured)` so host switches or slot directory
 * changes never briefly display a previous account's email or command.
 */
export function useAccountDetails(
  hostId: string,
  provider: Provider,
  accounts: readonly Account[],
  { reloadOnMount = false }: { reloadOnMount?: boolean } = {},
): AccountDetailsState {
  const info = useRpc(accountInfoRpc);
  const scopeKey = cacheKey(hostId, provider);
  const configured = configuredSignature(accounts);
  const [state, setState] = useState<{ scopeKey: string; configured: string; accounts: Accounts } | null>(() => {
    const cached = detailsCache.get(scopeKey);
    return cached && cached.configured === configured ? { scopeKey, configured, accounts: cached.accounts } : null;
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshes, setRefreshes] = useState(reloadOnMount ? 1 : 0);

  const refresh = useCallback(() => {
    setRefreshes((count) => count + 1);
  }, []);

  useEffect(() => {
    let set = refreshListeners.get(scopeKey);
    if (!set) {
      set = new Set();
      refreshListeners.set(scopeKey, set);
    }
    set.add(refresh);
    return () => {
      set.delete(refresh);
      if (set.size === 0) refreshListeners.delete(scopeKey);
    };
  }, [scopeKey, refresh]);

  useEffect(() => {
    let live = true;
    latestConfigured.set(scopeKey, configured);
    const cached = detailsCache.get(scopeKey);
    const matchingCache = cached && cached.configured === configured ? cached : null;
    if (matchingCache) {
      setState({ scopeKey, configured, accounts: matchingCache.accounts });
    }
    const fresh = refreshes === 0 && matchingCache !== null && Date.now() - matchingCache.at < DETAILS_TTL_MS;
    setLoading(!fresh);
    if (fresh) return;
    setError(null);
    loadDetails(hostId, provider, configured, info)
      .then(
        (loaded) => {
          if (live) setState({ scopeKey, configured, accounts: loaded });
        },
        (err: unknown) => {
          if (live) setError(errorText(err));
        },
      )
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [configured, hostId, info, provider, refreshes, scopeKey]);

  const cachedNow = detailsCache.get(scopeKey);
  const activeAccounts =
    state && state.scopeKey === scopeKey && state.configured === configured
      ? state.accounts
      : cachedNow && cachedNow.configured === configured
        ? cachedNow.accounts
        : null;

  return { accounts: activeAccounts, loading, error, refresh };
}
