import { errorMessage } from "paseo-plugin-core";

interface ProviderEntry {
  readonly provider: string;
  readonly enabled?: boolean | undefined;
  readonly label?: string | undefined;
}

export interface ProviderSnapshot {
  readonly entries: readonly ProviderEntry[];
  readonly compactSnapshot?: { readonly entries: readonly ProviderEntry[] } | undefined;
  readonly snapshotHash?: string | undefined;
}

export interface ProviderSource {
  snapshot(): Promise<ProviderSnapshot>;
  subscribe(handler: (update: ProviderSnapshot) => void): () => void;
}

export interface ProviderWatcher {
  /** Applies a committed local toggle immediately so an older in-flight snapshot cannot undo it. */
  applyLocal(provider: string, enabled: boolean): void;
  stop(): void;
}

export interface ProviderStoreSnapshot {
  readonly enabled: ReadonlyMap<string, boolean> | null;
  readonly labels: ReadonlyMap<string, string>;
  /** Providers whose `providers[id].enabled` toggle patch is currently in flight on this host. */
  readonly toggling: Readonly<Partial<Record<string, boolean>>>;
}

export interface ProviderStore {
  getSnapshot(): ProviderStoreSnapshot;
  subscribe(listener: () => void): () => void;
  /** Patches Paseo's `providers[provider].enabled` setting on this host; resolves to an error message or null. */
  setEnabled(provider: string, value: boolean): Promise<string | null>;
}

export interface ProviderSeed {
  readonly enabled?: ReadonlyMap<string, boolean> | null;
  readonly labels?: ReadonlyMap<string, string>;
}

/**
 * Watches Paseo's provider enabled state across all providers. Some Paseo clients deliver compact
 * snapshots or only a `snapshotHash` on change; this re-fetches `snapshot()` in that case while
 * guarding against out-of-order responses undoing newer events or local toggles.
 */
export function watchProviders(
  providers: ProviderSource,
  publish: (state: ReadonlyMap<string, boolean>, labels: ReadonlyMap<string, string>) => void,
  seed?: ProviderSeed,
): ProviderWatcher {
  let version = 0;
  let stopped = false;
  let hasSnapshot = false;
  const enabled = new Map<string, boolean>(seed?.enabled ?? []);
  const labels = new Map<string, string>(seed?.labels ?? []);
  const localOverrides = new Map<string, boolean>();
  const notify = () => publish(new Map(enabled), new Map(labels));

  function apply(snapshot: ProviderSnapshot, preserveLocalOverrides = false) {
    if (stopped) return;
    hasSnapshot = true;
    enabled.clear();
    labels.clear();
    for (const entry of snapshot.compactSnapshot?.entries ?? snapshot.entries) {
      enabled.set(entry.provider, entry.enabled !== false);
      if (entry.label) labels.set(entry.provider, entry.label);
    }
    if (preserveLocalOverrides) {
      for (const [provider, value] of localOverrides) {
        enabled.set(provider, value);
      }
    }
    localOverrides.clear();
    notify();
  }

  function read(initial = false) {
    const request = ++version;
    void providers.snapshot().then(
      (snapshot) => {
        if (!stopped && request === version) apply(snapshot, initial);
      },
      () => {
        if (!stopped && request === version) {
          hasSnapshot = true;
          localOverrides.clear();
          notify();
        }
      },
    );
  }

  const unsubscribe = providers.subscribe((update) => {
    if (stopped) return;
    if (update.snapshotHash && !update.compactSnapshot && !update.entries.length) {
      read();
    } else {
      version += 1;
      apply(update);
    }
  });
  read(true);

  return {
    applyLocal(provider, value) {
      if (stopped) return;
      if (hasSnapshot) {
        version += 1;
      } else {
        localOverrides.set(provider, value);
      }
      enabled.set(provider, value);
      notify();
    },
    stop() {
      stopped = true;
      version += 1;
      unsubscribe();
    },
  };
}

/**
 * Ref-counted per-host provider store sharing one `watchProviders` subscription and isolating
 * in-flight `toggling` state to that host.
 */
export function createProviderStore(
  source: ProviderSource,
  patchEnabled: (provider: string, value: boolean) => Promise<boolean>,
): ProviderStore {
  let snapshot: ProviderStoreSnapshot = { enabled: null, labels: new Map(), toggling: {} };
  let watcher: ProviderWatcher | null = null;
  const listeners = new Set<() => void>();
  const pendingToggles = new Map<string, number>();

  function emit(next: ProviderStoreSnapshot) {
    snapshot = next;
    for (const listener of listeners) listener();
  }

  function buildToggling(): Readonly<Partial<Record<string, boolean>>> {
    const result: Partial<Record<string, boolean>> = {};
    for (const [provider, count] of pendingToggles) {
      if (count > 0) result[provider] = true;
    }
    return result;
  }

  const publishDirectory = (enabled: ReadonlyMap<string, boolean>, labels: ReadonlyMap<string, string>) => {
    emit({ ...snapshot, enabled, labels });
  };

  function applyLocal(provider: string, value: boolean) {
    if (watcher) {
      watcher.applyLocal(provider, value);
    } else {
      const next = new Map(snapshot.enabled ?? []);
      next.set(provider, value);
      publishDirectory(next, snapshot.labels);
    }
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      if (!watcher) {
        watcher = watchProviders(source, publishDirectory, { enabled: snapshot.enabled, labels: snapshot.labels });
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && watcher) {
          watcher.stop();
          watcher = null;
        }
      };
    },
    async setEnabled(provider, value) {
      pendingToggles.set(provider, (pendingToggles.get(provider) ?? 0) + 1);
      emit({ ...snapshot, toggling: buildToggling() });
      try {
        const committed = await patchEnabled(provider, value);
        applyLocal(provider, committed);
        return null;
      } catch (err) {
        return errorMessage(err);
      } finally {
        const remaining = (pendingToggles.get(provider) ?? 1) - 1;
        if (remaining <= 0) pendingToggles.delete(provider);
        else pendingToggles.set(provider, remaining);
        emit({ ...snapshot, toggling: buildToggling() });
      }
    },
  };
}
