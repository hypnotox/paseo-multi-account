import { type AccountSettings, DEFAULT_SETTINGS } from "../shared/accounts.ts";
import { managedSlotNumbers, visibleUsage } from "../shared/reconcile.ts";
import { arrange, defaultPins, type Reading, type Selection, type UsagePinSettings } from "../shared/usage.ts";

type ListUsageRpc = (input: Record<string, never>) => Promise<Reading[]>;
type RefreshUsageRpc = (input: { key?: string }) => Promise<Reading[]>;

interface UsageRpcHandles {
  readonly read: ListUsageRpc;
  readonly refresh: RefreshUsageRpc;
}

interface UsageStoreSnapshot {
  readonly reports: Reading[] | null;
  readonly failed: boolean;
  readonly errorMessage: string | null;
  readonly refreshingKeys: ReadonlySet<string>;
  readonly refreshingAll: boolean;
}

export interface HostUsageStore {
  getSnapshot(): UsageStoreSnapshot;
  subscribe(listener: () => void): () => void;
  registerHandles(token: symbol, handles: UsageRpcHandles): () => void;
  pollNow(): void;
  refreshAccount(key: string): Promise<Reading | undefined>;
  refreshAll(): Promise<Reading[]>;
}

export interface UsageStoreRegistryOptions {
  readonly pollIntervalMs?: number;
  readonly now?: () => number;
}

const DEFAULT_POLL_INTERVAL_MS = 60_000;

function mergeSingleReading(existing: readonly Reading[], key: string, updated: Reading | undefined): Reading[] {
  if (!updated) return existing.filter((r) => r.key !== key);
  return existing.some((r) => r.key === key) ? existing.map((r) => (r.key === key ? updated : r)) : [...existing, updated];
}

/**
 * Host-keyed registry of shared usage stores. Each host store:
 * - Owns at most one polling interval strictly while at least one subscriber is mounted (`0 <-> 1`).
 * - Re-polls immediately on remount when the cached full list is older than `pollIntervalMs`.
 * - Queues one follow-up poll if `pollNow()` is requested while a poll is already in flight.
 * - Preserves last-known reports while surfacing transport failure on background poll errors.
 * - Rebases concurrent single-account refreshes so reversed completions cannot undo each other,
 *   and never extends the full-list freshness timestamp on a single-account refresh.
 */
export function createUsageStoreRegistry(options: UsageStoreRegistryOptions = {}): { get(hostId: string): HostUsageStore } {
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const now = options.now ?? Date.now;
  const stores = new Map<string, HostUsageStore>();

  function createHostStore(): HostUsageStore {
    let snapshot: UsageStoreSnapshot = {
      reports: null,
      failed: false,
      errorMessage: null,
      refreshingKeys: new Set(),
      refreshingAll: false,
    };
    let seq = 0;
    let refreshAllSeq = 0;
    let lastFetchedAt = 0;
    let timer: ReturnType<typeof setInterval> | null = null;
    let polling: Promise<void> | null = null;
    let repollQueued = false;
    const listeners = new Set<() => void>();
    const handles = new Map<symbol, UsageRpcHandles>();

    function activeHandles(): UsageRpcHandles | undefined {
      let latest: UsageRpcHandles | undefined;
      for (const h of handles.values()) latest = h;
      return latest;
    }

    function notify(patch: Partial<UsageStoreSnapshot>) {
      snapshot = { ...snapshot, ...patch };
      for (const listener of listeners) listener();
    }

    function isStale(): boolean {
      return snapshot.reports === null || now() - lastFetchedAt >= pollIntervalMs;
    }

    function pollNow() {
      const currentHandles = activeHandles();
      if (!currentHandles) return;
      if (polling) {
        repollQueued = true;
        return;
      }
      const startSeq = seq;
      let run: Promise<void> | null = null;
      run = (async () => {
        try {
          const data = await currentHandles.read({});
          if (polling === run) polling = null;
          if (seq === startSeq) {
            seq += 1;
            lastFetchedAt = now();
            notify({ reports: data, failed: false, errorMessage: null });
          }
        } catch (err: unknown) {
          if (polling === run) polling = null;
          if (seq === startSeq) {
            const msg = err instanceof Error && err.message ? err.message : "Usage unavailable";
            notify({ failed: true, errorMessage: msg });
          }
        } finally {
          if (repollQueued && listeners.size > 0) {
            repollQueued = false;
            pollNow();
          } else {
            repollQueued = false;
          }
        }
      })();
      polling = run;
    }

    function ensureTimer() {
      if (listeners.size > 0 && !timer) {
        timer = setInterval(pollNow, pollIntervalMs);
      }
    }

    function stopTimerIfIdle() {
      if (listeners.size === 0 && timer) {
        clearInterval(timer);
        timer = null;
      }
    }

    return {
      getSnapshot: () => snapshot,

      subscribe(listener) {
        listeners.add(listener);
        ensureTimer();
        if (isStale()) pollNow();
        return () => {
          listeners.delete(listener);
          stopTimerIfIdle();
        };
      },

      registerHandles(token, nextHandles) {
        handles.set(token, nextHandles);
        if (listeners.size > 0 && isStale()) pollNow();
        return () => {
          handles.delete(token);
          stopTimerIfIdle();
        };
      },

      pollNow,

      async refreshAccount(key) {
        const currentHandles = activeHandles();
        if (!currentHandles || snapshot.refreshingKeys.has(key)) return undefined;
        const startSeq = seq;
        const startAllSeq = refreshAllSeq;
        const nextKeys = new Set(snapshot.refreshingKeys);
        nextKeys.add(key);
        notify({ refreshingKeys: nextKeys });
        try {
          const data = await currentHandles.refresh({ key });
          if (refreshAllSeq !== startAllSeq) {
            // A full refresh completed after this single-account refresh started; keep the newer full snapshot.
            return snapshot.reports?.find((r) => r.key === key);
          }
          const updated = data.find((r) => r.key === key);
          seq += 1;
          if (seq - 1 === startSeq || snapshot.reports === null) {
            notify({ reports: data, failed: false, errorMessage: null });
          } else {
            // Rebase only the refreshed key onto the latest snapshot so concurrent refreshes never undo each other.
            notify({ reports: mergeSingleReading(snapshot.reports, key, updated) });
          }
          return updated;
        } finally {
          const after = new Set(snapshot.refreshingKeys);
          after.delete(key);
          notify({ refreshingKeys: after });
        }
      },

      async refreshAll() {
        const currentHandles = activeHandles();
        if (!currentHandles || snapshot.refreshingAll) return snapshot.reports ?? [];
        notify({ refreshingAll: true });
        try {
          const data = await currentHandles.refresh({});
          seq += 1;
          refreshAllSeq += 1;
          lastFetchedAt = now();
          notify({ reports: data, failed: false, errorMessage: null });
          return data;
        } finally {
          notify({ refreshingAll: false });
        }
      },
    };
  }

  return {
    get(hostId) {
      let store = stores.get(hostId);
      if (!store) {
        store = createHostStore();
        stores.set(hostId, store);
      }
      return store;
    },
  };
}

export interface DeriveUsageViewInput {
  readonly reports: readonly Reading[] | null;
  readonly failed: boolean;
  readonly errorMessage: string | null;
  readonly providerEnabled: ReadonlyMap<string, boolean> | null;
  readonly accountConfig: { readonly status: "loading" | "ready" | "invalid" | "error"; readonly values?: AccountSettings | null };
  readonly pinConfig: {
    readonly status: "loading" | "ready" | "invalid" | "error";
    readonly values?: UsagePinSettings | null;
    readonly saveError: string | null;
  };
}

export interface DerivedUsageView {
  readonly accounts: AccountSettings;
  readonly overviewRows: Reading[];
  readonly rows: Reading[];
  readonly pins: Selection[];
  readonly allPins: Selection[];
  readonly order: string[];
  readonly loading: boolean;
  readonly usageError: string | null;
  readonly configError: string | null;
}

/**
 * Projects raw host usage reports + host settings + Paseo provider visibility into the view shared
 * by the sidebar summary and Accounts screen. Treats loading account/pin settings as loading so
 * cached host readings never briefly flash with default accounts or unpinned rows.
 */
export function deriveUsageView({
  reports,
  failed,
  errorMessage,
  providerEnabled,
  accountConfig,
  pinConfig,
}: DeriveUsageViewInput): DerivedUsageView {
  const accounts: AccountSettings = accountConfig.status === "ready" && accountConfig.values ? accountConfig.values : DEFAULT_SETTINGS;
  const settingsLoading = accountConfig.status === "loading" || pinConfig.status === "loading";
  const savedPins = pinConfig.status === "ready" && pinConfig.values ? pinConfig.values.pins : null;
  const baseReports = reports ?? [];
  const annotatedReports = failed ? baseReports.map((r) => ({ ...r, stale: true })) : baseReports;
  const rows = arrange(annotatedReports, savedPins, managedSlotNumbers(accounts));
  const allPins = savedPins ?? defaultPins(rows);
  const order = pinConfig.status === "ready" && pinConfig.values ? pinConfig.values.order : [];
  const loading = settingsLoading || providerEnabled === null || (reports === null && !failed);
  const usageError = failed ? (errorMessage ?? "Usage unavailable") : null;
  const configError =
    pinConfig.status === "invalid" || pinConfig.status === "error" ? "Cannot load shared pins" : (pinConfig.saveError ?? null);
  const visible =
    settingsLoading || providerEnabled === null ? { rows: [], pins: [] } : visibleUsage(rows, allPins, providerEnabled, accounts);

  return {
    accounts,
    overviewRows: rows,
    rows: visible.rows,
    pins: visible.pins,
    allPins,
    order,
    loading,
    usageError,
    configError,
  };
}
