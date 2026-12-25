import { usePaseo } from "@getpaseo/plugin/client";
import { errorMessage } from "paseo-plugin-core";
import { useCallback, useState, useSyncExternalStore } from "react";
import { type ProviderSnapshot, type ProviderWatcher, watchProviders } from "./provider-watch";

type Paseo = ReturnType<typeof usePaseo>;

interface ProviderDirectory {
  enabled: ReadonlyMap<string, boolean> | null;
  labels: ReadonlyMap<string, string>;
}

interface SharedProviderStore {
  getSnapshot(): ProviderDirectory;
  subscribe(listener: () => void): () => void;
  applyLocal(provider: string, value: boolean): void;
}

const stores = new WeakMap<object, SharedProviderStore>();

function getProviderStore(paseo: Paseo): SharedProviderStore {
  let store = stores.get(paseo);
  if (!store) {
    let snapshot: ProviderDirectory = { enabled: null, labels: new Map() };
    let watcher: ProviderWatcher | null = null;
    const listeners = new Set<() => void>();

    const publish = (enabled: ReadonlyMap<string, boolean>, labels: ReadonlyMap<string, string>) => {
      snapshot = { enabled, labels };
      for (const listener of listeners) listener();
    };

    store = {
      getSnapshot: () => snapshot,
      subscribe(listener) {
        listeners.add(listener);
        if (!watcher) {
          watcher = watchProviders(
            {
              snapshot: () => paseo.providers.snapshot() as Promise<ProviderSnapshot>,
              subscribe: (handler) => paseo.providers.subscribe((update) => handler(update as ProviderSnapshot)),
            },
            publish,
          );
        }
        return () => {
          listeners.delete(listener);
          if (listeners.size === 0 && watcher) {
            watcher.stop();
            watcher = null;
          }
        };
      },
      applyLocal(provider, value) {
        if (watcher) {
          watcher.applyLocal(provider, value);
        } else {
          const next = new Map(snapshot.enabled ?? []);
          next.set(provider, value);
          publish(next, snapshot.labels);
        }
      },
    };
    stores.set(paseo, store);
  }
  return store;
}

export interface ProviderEnabledState extends ProviderDirectory {
  /** Providers whose `providers[id].enabled` toggle patch is currently in flight. */
  toggling: Readonly<Partial<Record<string, boolean>>>;
  /** Patches Paseo's `providers[provider].enabled` setting; resolves to an error message or null. */
  setEnabled(provider: string, value: boolean): Promise<string | null>;
}

/**
 * Tracks Paseo's own `providers[id].enabled` state across every provider (including unmanaged usage
 * sources such as OpenCode). Shares one ref-counted watcher per Paseo client so the sidebar and
 * Accounts screen never open duplicate subscriptions or drift on local toggles.
 */
export function useProviderEnabled(): ProviderEnabledState {
  const paseo = usePaseo();
  const [toggling, setToggling] = useState<Partial<Record<string, boolean>>>({});

  const subscribe = useCallback((listener: () => void) => getProviderStore(paseo).subscribe(listener), [paseo]);
  const getSnapshot = useCallback(() => getProviderStore(paseo).getSnapshot(), [paseo]);
  const directory = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  const setEnabled = useCallback(
    async (provider: string, value: boolean): Promise<string | null> => {
      setToggling((prev) => ({ ...prev, [provider]: true }));
      try {
        const { config } = await paseo.config.patch({ providers: { [provider]: { enabled: value } } });
        const committed = config.providers?.[provider]?.enabled ?? value;
        getProviderStore(paseo).applyLocal(provider, committed);
        return null;
      } catch (err) {
        return errorMessage(err);
      } finally {
        setToggling((prev) => {
          const next = { ...prev };
          delete next[provider];
          return next;
        });
      }
    },
    [paseo],
  );

  return { ...directory, toggling, setEnabled };
}
