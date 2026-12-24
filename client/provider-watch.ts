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

/**
 * Watches Paseo's provider enabled state across all providers. Some Paseo clients deliver compact
 * snapshots or only a `snapshotHash` on change; this re-fetches `snapshot()` in that case while
 * guarding against out-of-order responses undoing newer events or local toggles.
 */
export function watchProviders(
  providers: ProviderSource,
  publish: (state: ReadonlyMap<string, boolean>, labels: ReadonlyMap<string, string>) => void,
): ProviderWatcher {
  let version = 0;
  let stopped = false;
  const enabled = new Map<string, boolean>();
  const labels = new Map<string, string>();
  const notify = () => publish(new Map(enabled), new Map(labels));

  function apply(snapshot: ProviderSnapshot) {
    if (stopped) return;
    enabled.clear();
    labels.clear();
    for (const entry of snapshot.compactSnapshot?.entries ?? snapshot.entries) {
      enabled.set(entry.provider, entry.enabled !== false);
      if (entry.label) labels.set(entry.provider, entry.label);
    }
    notify();
  }

  function read() {
    const request = ++version;
    void providers.snapshot().then(
      (snapshot) => {
        if (!stopped && request === version) apply(snapshot);
      },
      () => {
        if (!stopped && request === version) notify();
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
  read();

  return {
    applyLocal(provider, value) {
      if (stopped) return;
      version += 1;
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
