import { describe, expect, it, vi } from "vitest";
import { type ProviderSnapshot, watchProviders } from "../client/provider-watch.ts";
import { createUsageStoreRegistry } from "../client/usage-store-core.ts";
import type { Reading } from "../shared/usage.ts";

function sampleReading(key: string, value: string): Reading {
  return {
    key,
    provider: "codex",
    title: "Codex",
    number: key.endsWith(":2") ? 2 : 1,
    accountId: key.endsWith(":2") ? "2" : "1",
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
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("watchProviders", () => {
  it("publishes the current harness names and drops providers removed from a full snapshot", async () => {
    let update: ((snapshot: ProviderSnapshot) => void) | undefined;
    let ids: string[] = [];
    let title: string | undefined;
    const watcher = watchProviders(
      {
        snapshot: async () => ({ entries: [{ provider: "custom", label: "My CLI" }] }),
        subscribe: (handler) => {
          update = handler;
          return () => {};
        },
      },
      (enabled, labels) => {
        ids = [...enabled.keys()];
        title = labels?.get("custom");
      },
    );
    await Promise.resolve();
    expect(title).toBe("My CLI");
    update?.({ entries: [{ provider: "pi", label: "Pi" }] });
    expect(ids).toEqual(["pi"]);
    expect(title).toBeUndefined();
    watcher.stop();
  });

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
    update?.({ entries: [], compactSnapshot: { entries: [{ provider: "claude", enabled: false }] } });
    first.resolve({ entries: [{ provider: "claude", enabled: true }] });
    await first.promise;
    await Promise.resolve();
    expect(seen).toEqual([false]);

    update?.({ entries: [], snapshotHash: "hash-2" });
    expect(requests).toBe(2);
    second.resolve({ entries: [{ provider: "claude", enabled: true }] });
    await second.promise;
    await Promise.resolve();
    expect(seen).toEqual([false, true]);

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

      unsubA();
      releaseHandlesA();
      expect(vi.getTimerCount()).toBe(0);

      // Single-account refresh at t+50s must NOT reset full-list freshness timestamp; remounting at t+65s still re-polls.
      nowMs += 10_000;
      const tokenB = Symbol("b");
      const releaseHandlesB = store.registerHandles(tokenB, { read, refresh });
      const unsubB = store.subscribe(() => {});
      await Promise.resolve();
      expect(read).toHaveBeenCalledTimes(1);
      nowMs += 40_000;
      await store.refreshAccount("account:codex:1");
      unsubB();
      releaseHandlesB();
      expect(vi.getTimerCount()).toBe(0);

      nowMs += 15_000; // 65s since last full poll -> must re-poll immediately on remount!
      const tokenC = Symbol("c");
      const releaseHandlesC = store.registerHandles(tokenC, { read, refresh });
      const unsubC = store.subscribe(() => {});
      await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
      expect(store.getSnapshot().reports?.[0]?.metrics[0]?.value).toBe("20%");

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

  it("rebases concurrent single-account refreshes completing out of order and ignores stale in-flight polls", async () => {
    const slowPoll = deferred<Reading[]>();
    const refADef = deferred<Reading[]>();
    const refBDef = deferred<Reading[]>();
    const registry = createUsageStoreRegistry({ pollIntervalMs: 60_000 });
    const store = registry.get("host-1");

    const release = store.registerHandles(Symbol("h"), {
      read: () => slowPoll.promise,
      refresh: ({ key }) => (key === "account:codex:1" ? refADef.promise : refBDef.promise),
    });
    const unsub = store.subscribe(() => {});

    // Start both A and B while initial poll is in flight.
    const pA = store.refreshAccount("account:codex:1");
    const pB = store.refreshAccount("account:codex:2");

    // B arrives first with [A:0%, B:20%], then A arrives with [A:10%, B:0%].
    refBDef.resolve([sampleReading("account:codex:1", "0%"), sampleReading("account:codex:2", "20%")]);
    await pB;
    refADef.resolve([sampleReading("account:codex:1", "10%"), sampleReading("account:codex:2", "0%")]);
    await pA;

    const finalReports = store.getSnapshot().reports;
    expect(finalReports?.find((r) => r.key === "account:codex:1")?.metrics[0]?.value).toBe("10%");
    expect(finalReports?.find((r) => r.key === "account:codex:2")?.metrics[0]?.value).toBe("20%");

    // Slow initial poll resolving afterward must be ignored!
    slowPoll.resolve([sampleReading("account:codex:1", "1%")]);
    await slowPoll.promise;
    await Promise.resolve();
    expect(store.getSnapshot().reports?.find((r) => r.key === "account:codex:1")?.metrics[0]?.value).toBe("10%");

    unsub();
    release();
  });

  it("queues a follow-up poll when pollNow() fires mid-poll and surfaces background poll failures without losing last readings", async () => {
    const firstPoll = deferred<Reading[]>();
    let call = 0;
    const registry = createUsageStoreRegistry({ pollIntervalMs: 60_000 });
    const store = registry.get("host-1");

    const release = store.registerHandles(Symbol("h"), {
      read: async () => {
        call += 1;
        if (call === 1) return firstPoll.promise;
        if (call === 2) return [sampleReading("account:codex:1", "55%")];
        throw new Error("CLI offline");
      },
      refresh: async () => [],
    });
    const unsub = store.subscribe(() => {});

    // Settings change triggers pollNow() while firstPoll is still in flight -> must queue call #2!
    store.pollNow();
    firstPoll.resolve([sampleReading("account:codex:1", "10%")]);
    await vi.waitFor(() => expect(call).toBe(2));
    expect(store.getSnapshot().reports?.[0]?.metrics[0]?.value).toBe("55%");
    expect(store.getSnapshot().failed).toBe(false);

    // Subsequent poll fails -> keeps last-known 55% readings AND flags failed=true with errorMessage!
    store.pollNow();
    await vi.waitFor(() => expect(store.getSnapshot().failed).toBe(true));
    expect(store.getSnapshot().reports?.[0]?.metrics[0]?.value).toBe("55%");
    expect(store.getSnapshot().errorMessage).toBe("CLI offline");

    unsub();
    release();
  });
});
