import { usePaseo } from "@getpaseo/plugin/client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Provider } from "../shared/accounts";

type Paseo = ReturnType<typeof usePaseo>;
type SnapshotEntry = Awaited<ReturnType<Paseo["providers"]["snapshot"]>>["entries"][number];

type ProviderEnabledMap = Readonly<Record<Provider, boolean>>;

const ALL_ENABLED: ProviderEnabledMap = { claude: true, antigravity: true, codex: true };

function applyEntries(
  entries: readonly SnapshotEntry[],
  previous: ProviderEnabledMap | null,
  skip: ReadonlySet<Provider> = new Set(),
): ProviderEnabledMap {
  const byProvider = new Map(entries.map((entry) => [entry.provider, entry.enabled !== false]));
  return {
    claude: skip.has("claude") ? (previous?.claude ?? true) : (byProvider.get("claude") ?? previous?.claude ?? true),
    antigravity: skip.has("antigravity")
      ? (previous?.antigravity ?? true)
      : (byProvider.get("antigravity") ?? previous?.antigravity ?? true),
    codex: skip.has("codex") ? (previous?.codex ?? true) : (byProvider.get("codex") ?? previous?.codex ?? true),
  };
}

export interface ProviderEnabledState {
  /** Null until Paseo's initial provider snapshot resolves, so disabled providers do not mount early. */
  enabled: ProviderEnabledMap | null;
  /** Providers whose `providers[id].enabled` toggle patch is currently in flight. */
  toggling: Readonly<Partial<Record<Provider, boolean>>>;
  /** Patches Paseo's `providers[provider].enabled` setting; resolves to an error message or null. */
  setEnabled(provider: Provider, value: boolean): Promise<string | null>;
}

/**
 * Tracks Paseo's own `providers[provider].enabled` state for Claude, Antigravity and Codex.
 * Subscribes to live snapshot updates before fetching the initial snapshot so changes from
 * Paseo's own Settings screen appear immediately without missing an event or being overwritten
 * by an older initial snapshot.
 */
export function useProviderEnabled(): ProviderEnabledState {
  const paseo = usePaseo();
  const [enabled, setEnabledState] = useState<ProviderEnabledMap | null>(null);
  const [toggling, setToggling] = useState<Partial<Record<Provider, boolean>>>({});
  /** Providers updated by a live event or local patch while the initial snapshot is still in flight. */
  const fresherRef = useRef<Set<Provider>>(new Set());

  useEffect(() => {
    let live = true;
    fresherRef.current = new Set();
    const unsubscribe = paseo.providers.subscribe((update) => {
      if (!live) return;
      for (const entry of update.entries) {
        if (entry.provider === "claude" || entry.provider === "antigravity" || entry.provider === "codex") {
          fresherRef.current.add(entry.provider);
        }
      }
      setEnabledState((previous) => applyEntries(update.entries, previous));
    });
    paseo.providers.snapshot().then(
      (snapshot) => {
        if (live) setEnabledState((previous) => applyEntries(snapshot.entries, previous, fresherRef.current));
      },
      () => {
        if (live) setEnabledState((previous) => previous ?? ALL_ENABLED);
      },
    );
    return () => {
      live = false;
      unsubscribe();
    };
  }, [paseo]);

  const setEnabled = useCallback(
    async (provider: Provider, value: boolean): Promise<string | null> => {
      setToggling((prev) => ({ ...prev, [provider]: true }));
      try {
        const { config } = await paseo.config.patch({ providers: { [provider]: { enabled: value } } });
        const committed = config.providers?.[provider]?.enabled ?? value;
        fresherRef.current.add(provider);
        setEnabledState((previous) => {
          const base = previous ?? ALL_ENABLED;
          return { ...base, [provider]: committed };
        });
        return null;
      } catch (err) {
        return err instanceof Error ? err.message : String(err);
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

  return { enabled, toggling, setEnabled };
}
