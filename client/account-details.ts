import { useRpc } from "@getpaseo/plugin/client";
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { type Account, accountInfoRpc, type Provider } from "../shared/accounts";
import { type AccountDetails, type AccountDetailsSnapshot, configuredSignature, createAccountDetailsStore } from "./account-details-core";

export type { AccountDetails };

const store = createAccountDetailsStore();

/**
 * Marks the cached `(hostId, provider)` details stale without wiping displayed values, and
 * triggers a fresh `accounts.info` load for any mounted consumer.
 */
export function triggerAccountDetailsRefresh(hostId: string, provider: Provider): void {
  store.triggerRefresh(hostId, provider);
}

export interface AccountDetailsState extends AccountDetailsSnapshot {
  /** Loads the details again however fresh the cached ones are. */
  refresh(): void;
}

/**
 * Host details for a managed provider's configured accounts: email, sign-in/launch commands, and
 * mirror issues (asking also re-mirrors enabled added directories). Usage comes separately from
 * the shared usage store. Isolated per `(hostId, provider)` so changing hosts or slot directories
 * never briefly displays another host's email, command, or error.
 */
export function useAccountDetails(
  hostId: string,
  provider: Provider,
  accounts: readonly Account[],
  { reloadOnMount = false }: { reloadOnMount?: boolean } = {},
): AccountDetailsState {
  const info = useRpc(accountInfoRpc);
  const configured = configuredSignature(accounts);
  const entry = store.get(hostId, provider);

  const subscribe = useCallback((listener: () => void) => entry.subscribe(listener), [entry]);
  const getSnapshot = useCallback(() => entry.getSnapshot(configured), [entry, configured]);
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  useEffect(() => {
    entry.sync(configured, info, { reloadOnMount });
  }, [entry, configured, info, reloadOnMount]);

  const refresh = useCallback(() => {
    entry.refresh(configured, info);
  }, [entry, configured, info]);

  return { ...snapshot, refresh };
}
