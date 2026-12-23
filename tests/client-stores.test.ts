import { describe, expect, it, vi } from "vitest";
import { type ProviderSnapshot, watchProviders } from "../client/provider-watch.ts";
import { createUsageStoreRegistry } from "../client/usage-store-core.ts";
import type { Reading } from "../shared/usage.ts";

function sampleReading(key: string, value: string): Reading {
  return {
    key,
    provider: "codex",
    title: "Codex",
    number: 1,
    accountId: "1",
    syncedAt: "2026-12-23T12:00:00.000Z",
    stale: false,
    status: "available",
    refreshMode: "automatic",
    planLabel: "pro",
    statusDetail: null,
    metrics: [{ id: "weekly", kind: "window", label: "wk", value, percent: 10, reset: null, summary: true }],
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe("watchProviders", () => {
  it("handles compact snapshots, hash-only updates, late responses, and local overrides cleanly", async () => {
    const first = deferred<ProviderSnapshot>();
    const second = deferred<ProviderSnapshot>();
    let update: ((snapshot: ProviderSnapshot) => void) | undefined;
    const seen: (boolean | undefined)[] = [];
    let requests = 0;

    const watcher = watchProviders(
      {
        snapshot: () => (++requests === 1 ? first : second).promise,
        subscribe: (handler) => {
          update = handler;
          return () => {
            update = undefined;
          };
        },
      },
      (map) => seen.push(map.get("claude")),
    );

    expect(update).toBeDefined();
    // Compact snapshot arrives before initial snapshot resolves -> wins over stale initial snapshot.
    update?.({ entries: [], compactSnapshot: { entries: [{ provider: "claude", enabled: false }] } });
    first.resolve({ entries: [{ provider: "claude", enabled: true }] });
    await first.promise;
    await Promise.resolve();
    expect(seen).toEqual([false]);

    // Hash-only update triggers a fresh snapshot fetch.
    update?.({ entries: [], snapshotHash: "hash-2" });
    expect(requests).toBe(2);
    second.resolve({ entries: [{ provider: "claude", enabled: true }] });
    await second.promise;
    await Promise.resolve();
    expect(seen).toEqual([false, true]);

    // Local patch applies immediately and advances version so older snapshots cannot undo it.
    watcher.applyLocal("claude", false);
    expect(seen).toEqual([false, true, false]);

    watcher.stop();
    expect(update).toBeUndefined();
  });
});

describe("createUsageStoreRegistry", () => {
  it("starts polling on first subscriber, stops on last unsubscribe (no timer leak), and re-polls immediately when stale on remount", async () => {
    vi.useFakeTimers();
    try {
      let nowMs = 1_000_000;
      let reads = 0;
      const registry = createUsageStoreRegistry({
        pollIntervalMs: 60_000,
        now: () => nowMs,
      });

      const read = vi.fn(async () => {
        reads += 1;
        return [sampleReading("account:codex:1", `${reads * 10}%`)];
      });
      const refresh = vi.fn(async () => [sampleReading("account:codex:1", "99%")]);

      const store = registry.get("host-1");
      const tokenA = Symbol("a");
      const releaseHandlesA = store.registerHandles(tokenA, { read, refresh });
      const unsubA = store.subscribe(() => {});

      await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
      expect(store.getSnapshot().reports?.[0]?.metrics[0]?.value).toBe("10%");
      expect(vi.getTimerCount()).toBe(1);

      // Unsubscribe -> timer must be completely cleared (zero background polling when collapsed!).
      unsubA();
      releaseHandlesA();
      expect(vi.getTimerCount()).toBe(0);

      // Remount within TTL -> reuses fresh cached snapshot without an immediate redundant read.
      nowMs += 10_000;
      const tokenB = Symbol("b");
      const releaseHandlesB = store.registerHandles(tokenB, { read, refresh });
      const unsubB = store.subscribe(() => {});
      await Promise.resolve();
      expect(read).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(1);
      unsubB();
      releaseHandlesB();
      expect(vi.getTimerCount()).toBe(0);

      // Remount after being collapsed for 2 hours -> polls immediately!
      nowMs += 2 * 60 * 60_000;
      const tokenC = Symbol("c");
      const releaseHandlesC = store.registerHandles(tokenC, { read, refresh });
      const unsubC = store.subscribe(() => {});
      await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
      expect(store.getSnapshot().reports?.[0]?.metrics[0]?.value).toBe("20%");

      // Interval tick polls again after 60s.
      nowMs += 60_000;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(read).toHaveBeenCalledTimes(3);

      unsubC();
      releaseHandlesC();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("prevents an older in-flight poll from overwriting a newer refresh result", async () => {
    const slowPoll = deferred<Reading[]>();
    const registry = createUsageStoreRegistry({ pollIntervalMs: 60_000 });
    const store = registry.get("host-1");

    const release = store.registerHandles(Symbol("h"), {
      read: () => slowPoll.promise,
      refresh: async () => [sampleReading("account:codex:1", "95%")],
    });
    const unsub = store.subscribe(() => {});

    // Trigger refresh while initial poll is still in flight.
    await store.refreshAccount("account:codex:1");
    expect(store.getSnapshot().reports?.[0]?.metrics[0]?.value).toBe("95%");

    // Slow initial poll now resolves with older data -> must be ignored!
    slowPoll.resolve([sampleReading("account:codex:1", "10%")]);
    await slowPoll.promise;
    await Promise.resolve();
    expect(store.getSnapshot().reports?.[0]?.metrics[0]?.value).toBe("95%");

    unsub();
    release();
  });
});
