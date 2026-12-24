import { useRpc, useSettings } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { type AccountSettings, accountSettings, accountsOf, DEFAULT_SETTINGS, PROVIDERS } from "../shared/accounts";
import { managedSlotNumbers, readingDisplayName, visibleUsage } from "../shared/reconcile";
import {
  ACCOUNT_UNAVAILABLE_ERROR,
  arrange,
  defaultPins,
  listUsageRpc,
  type Reading,
  refreshUsageRpc,
  usagePinSettings,
} from "../shared/usage";
import { useProviderEnabled } from "./provider-enabled";
import { createUsageStoreRegistry } from "./usage-store-core";

const registry = createUsageStoreRegistry();

/** Minimum target identity needed to refresh one account reading and label any toast. */
export type RefreshTarget = Pick<Reading, "key" | "provider" | "title" | "number" | "accountId">;

function activeAccountSignature(settings: AccountSettings, enabled: ReadonlyMap<string, boolean> | null): string {
  return PROVIDERS.map(
    (provider) =>
      `${provider}:${enabled?.get(provider) === false ? 0 : 1}:${accountsOf(settings, provider)
        .filter((a) => !a.disabled)
        .map((a) => `${a.id}@${a.dir ?? ""}`)
        .join(",")}`,
  ).join("|");
}

/**
 * Subscribes a React component to the shared host usage store (polling every 60s only while at
 * least one consumer is mounted). Use this directly when you only need live readings & refresh
 * without pin/provider settings (e.g. the composer account picker).
 */
export function useHostUsage(hostId: string) {
  const read = useRpc(listUsageRpc);
  const refresh = useRpc(refreshUsageRpc);
  const [token] = useState(() => Symbol("usage-handles"));

  const subscribe = useCallback((listener: () => void) => registry.get(hostId).subscribe(listener), [hostId]);
  const getSnapshot = useCallback(() => registry.get(hostId).getSnapshot(), [hostId]);
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  useEffect(() => registry.get(hostId).registerHandles(token, { read, refresh }), [hostId, token, read, refresh]);

  const refreshAccount = useCallback((key: string) => registry.get(hostId).refreshAccount(key), [hostId]);
  const refreshAll = useCallback(() => registry.get(hostId).refreshAll(), [hostId]);

  return {
    reports: snapshot.reports,
    failed: snapshot.failed,
    errorMessage: snapshot.errorMessage,
    refreshingKeys: snapshot.refreshingKeys,
    refreshingAll: snapshot.refreshingAll,
    refreshAccount,
    refreshAll,
  };
}

/**
 * Full usage + account + pin + provider-visibility hook shared by the sidebar summary and the
 * unified Accounts screen. Immediately polls (or queues a follow-up poll) when enabled managed
 * accounts change, reserves all configured managed slot numbers, and marks readings stale if a
 * background poll fails while preserving last-known percentages.
 */
export function useUsage(hostId: string) {
  const hostUsage = useHostUsage(hostId);
  const providerState = useProviderEnabled();
  const pinConfig = useSettings(usagePinSettings);
  const accountConfig = useSettings(accountSettings);

  const accounts: AccountSettings = accountConfig.status === "ready" ? accountConfig.values : DEFAULT_SETTINGS;
  const readyForWatch = accountConfig.status === "ready" && providerState.enabled !== null;
  const signature = readyForWatch ? activeAccountSignature(accounts, providerState.enabled) : null;
  const prevSigRef = useRef<{ hostId: string; signature: string } | null>(null);

  useEffect(() => {
    if (signature === null) return;
    const prev = prevSigRef.current;
    prevSigRef.current = { hostId, signature };
    if (prev && prev.hostId === hostId && prev.signature !== signature) {
      registry.get(hostId).pollNow();
    }
  }, [hostId, signature]);

  const savedPins = pinConfig.status === "ready" ? pinConfig.values.pins : null;
  const baseReports = hostUsage.reports ?? [];
  const annotatedReports = hostUsage.failed ? baseReports.map((r) => ({ ...r, stale: true })) : baseReports;
  const rows = arrange(annotatedReports, savedPins, managedSlotNumbers(accounts));
  const allPins = savedPins ?? defaultPins(rows);
  const order = pinConfig.status === "ready" ? pinConfig.values.order : [];
  const loading = providerState.enabled === null || (hostUsage.reports === null && !hostUsage.failed);
  const usageError = hostUsage.failed ? (hostUsage.errorMessage ?? "Usage unavailable") : null;
  const configError =
    pinConfig.status === "invalid" || pinConfig.status === "error" ? "Cannot load shared pins" : (pinConfig.saveError ?? null);

  const visible = providerState.enabled === null ? { rows: [], pins: [] } : visibleUsage(rows, allPins, providerState.enabled, accounts);

  return {
    pinConfig,
    accountConfig,
    accounts,
    providerState,
    overviewRows: rows,
    rows: visible.rows,
    pins: visible.pins,
    allPins,
    order,
    loading,
    usageError,
    configError,
    refreshingKeys: hostUsage.refreshingKeys,
    refreshingAll: hostUsage.refreshingAll,
    refreshAccount: hostUsage.refreshAccount,
    refreshAll: hostUsage.refreshAll,
  };
}

/** Wraps single-account refresh with warning/error toasts naming the configured account label. */
export function useRefreshWithToast(refreshAccount: (key: string) => Promise<Reading | undefined>, settings: AccountSettings) {
  const toast = useToast();
  return useCallback(
    async (account: RefreshTarget, options?: { silentOffline?: boolean }) => {
      const label = readingDisplayName(account, settings);
      try {
        const updated = await refreshAccount(account.key);
        if (updated && (updated.status === "error" || updated.status === "unavailable")) {
          const detail = updated.statusDetail ?? (updated.status === "error" ? "Refresh failed" : "Unavailable");
          toast.show(`${label}: ${detail}`, { variant: "warning" });
        }
      } catch (err) {
        const isOffline = err instanceof Error && err.message === ACCOUNT_UNAVAILABLE_ERROR;
        if (isOffline && options?.silentOffline) return;
        toast.error(isOffline ? `${label} is offline` : `Couldn't refresh ${label}`);
      }
    },
    [refreshAccount, settings, toast],
  );
}
