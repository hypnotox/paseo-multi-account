import { usePaseo } from "@getpaseo/plugin/client";
import { useCallback, useSyncExternalStore } from "react";
import { createProviderStore, type ProviderSnapshot, type ProviderStore, type ProviderStoreSnapshot } from "./provider-watch";

type Paseo = ReturnType<typeof usePaseo>;

const stores = new WeakMap<object, ProviderStore>();

function getProviderStore(paseo: Paseo): ProviderStore {
  let store = stores.get(paseo);
  if (!store) {
    store = createProviderStore(
      {
        snapshot: () => paseo.providers.snapshot() as Promise<ProviderSnapshot>,
        subscribe: (handler) => paseo.providers.subscribe((update) => handler(update as ProviderSnapshot)),
      },
      async (provider, value) => {
        const { config } = await paseo.config.patch({ providers: { [provider]: { enabled: value } } });
        return config.providers?.[provider]?.enabled ?? value;
      },
    );
    stores.set(paseo, store);
  }
  return store;
}

export interface ProviderEnabledState extends ProviderStoreSnapshot {
  /** Patches Paseo's `providers[provider].enabled` setting; resolves to an error message or null. */
  setEnabled(provider: string, value: boolean): Promise<string | null>;
}

/**
 * Tracks Paseo's own `providers[id].enabled` state across every provider (including unmanaged usage
 * sources such as OpenCode). Shares one ref-counted watcher and per-host toggle state per Paseo
 * client so the sidebar and Accounts screen never open duplicate subscriptions or bleed toggle
 * state across hosts.
 */
export function useProviderEnabled(): ProviderEnabledState {
  const paseo = usePaseo();
  const store = getProviderStore(paseo);

  const subscribe = useCallback((listener: () => void) => store.subscribe(listener), [store]);
  const getSnapshot = useCallback(() => store.getSnapshot(), [store]);
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  const setEnabled = useCallback((provider: string, value: boolean) => store.setEnabled(provider, value), [store]);

  return { ...state, setEnabled };
}
