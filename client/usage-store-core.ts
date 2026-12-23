import type { Reading } from "../shared/usage.ts";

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

/**
 * Host-keyed registry of shared usage stores. Each host store owns at most one polling interval
 * strictly while at least one subscriber is mounted (stopping immediately on `1 -> 0` unsubscribe),
 * and immediately re-polls on remount when the cached snapshot is older than `pollIntervalMs`.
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
    let lastFetchedAt = 0;
    let timer: ReturnType<typeof setInterval> | null = null;
    let polling: Promise<void> | null = null;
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
      if (polling || !currentHandles) return;
      const startSeq = seq;
      let run: Promise<void> | null = null;
      run = (async () => {
        try {
          const data = await currentHandles.read({});
          if (polling === run) polling = null;
          if (seq !== startSeq) return;
          seq += 1;
          lastFetchedAt = now();
          notify({ reports: data, failed: false, errorMessage: null });
        } catch (err: unknown) {
          if (polling === run) polling = null;
          if (seq !== startSeq) return;
          if (snapshot.reports === null) {
            const msg = err instanceof Error && err.message ? err.message : "Usage unavailable";
            notify({ failed: true, errorMessage: msg });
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
        const nextKeys = new Set(snapshot.refreshingKeys);
        nextKeys.add(key);
        notify({ refreshingKeys: nextKeys });
        try {
          const data = await currentHandles.refresh({ key });
          seq += 1;
          lastFetchedAt = now();
          notify({ reports: data, failed: false, errorMessage: null });
          return data.find((r) => r.key === key);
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
