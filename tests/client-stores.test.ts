import { describe, expect, it, vi } from "vitest";
import { configuredSignature, createAccountDetailsStore } from "../client/account-details-core.ts";
import { createProviderStore, type ProviderSnapshot, watchProviders } from "../client/provider-watch.ts";
import { createUsageStoreRegistry, deriveUsageView } from "../client/usage-store-core.ts";
import { type Account, accountSettings, DEFAULT_SETTINGS } from "../shared/accounts.ts";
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

  it("isolates snapshots, polling timers, and refresh state across multiple hosts", async () => {
    vi.useFakeTimers();
    try {
      let nowMs = 2_000_000;
      const registry = createUsageStoreRegistry({ pollIntervalMs: 60_000, now: () => nowMs });
      const readA = vi.fn(async () => [sampleReading("account:codex:1", "15%")]);
      const readB = vi.fn(async () => [sampleReading("account:codex:1", "85%")]);
      const refreshA = deferred<Reading[]>();

      const storeA = registry.get("host-a");
      const storeB = registry.get("host-b");
      const relA = storeA.registerHandles(Symbol("a"), { read: readA, refresh: () => refreshA.promise });
      const relB = storeB.registerHandles(Symbol("b"), { read: readB, refresh: async () => [] });
      const unsubA = storeA.subscribe(() => {});
      const unsubB = storeB.subscribe(() => {});

      await vi.waitFor(() => expect(readA).toHaveBeenCalledTimes(1));
      await vi.waitFor(() => expect(readB).toHaveBeenCalledTimes(1));
      expect(storeA.getSnapshot().reports?.[0]?.metrics[0]?.value).toBe("15%");
      expect(storeB.getSnapshot().reports?.[0]?.metrics[0]?.value).toBe("85%");

      // Refreshing on host A does not mark host B as refreshing.
      const pending = storeA.refreshAccount("account:codex:1");
      expect(storeA.getSnapshot().refreshingKeys.has("account:codex:1")).toBe(true);
      expect(storeB.getSnapshot().refreshingKeys.size).toBe(0);

      // Unsubscribing from host A stops only host A's timer; host B keeps polling.
      unsubA();
      relA();
      expect(vi.getTimerCount()).toBe(1);

      nowMs += 60_000;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(readA).toHaveBeenCalledTimes(1);
      expect(readB).toHaveBeenCalledTimes(2);

      refreshA.resolve([sampleReading("account:codex:1", "25%")]);
      await pending;
      unsubB();
      relB();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("deriveUsageView", () => {
  it("stays loading and hides rows while host account or pin settings are still loading, even when usage is cached", () => {
    const reports = [sampleReading("account:codex:1", "20%"), sampleReading("account:codex:2", "60%")];
    const providerEnabled = new Map<string, boolean>([["codex", true]]);
    const configuredAccounts = accountSettings.schema.parse({
      codex: { added: [{ id: "2", label: "Work", dir: "~/.codex2" }] },
    });

    const whileAccountsLoading = deriveUsageView({
      reports,
      failed: false,
      errorMessage: null,
      providerEnabled,
      accountConfig: { status: "loading", values: DEFAULT_SETTINGS },
      pinConfig: { status: "ready", values: { pins: [], order: [] }, saveError: null },
    });
    expect(whileAccountsLoading.loading).toBe(true);
    expect(whileAccountsLoading.rows).toEqual([]);
    expect(whileAccountsLoading.pins).toEqual([]);

    const whilePinsLoading = deriveUsageView({
      reports,
      failed: false,
      errorMessage: null,
      providerEnabled,
      accountConfig: { status: "ready", values: configuredAccounts },
      pinConfig: { status: "loading", values: null, saveError: null },
    });
    expect(whilePinsLoading.loading).toBe(true);
    expect(whilePinsLoading.rows).toEqual([]);
    expect(whilePinsLoading.pins).toEqual([]);

    const ready = deriveUsageView({
      reports,
      failed: false,
      errorMessage: null,
      providerEnabled,
      accountConfig: { status: "ready", values: configuredAccounts },
      pinConfig: { status: "ready", values: { pins: null, order: [] }, saveError: null },
    });
    expect(ready.loading).toBe(false);
    expect(ready.rows.map((r) => r.key)).toEqual(["account:codex:1", "account:codex:2"]);
  });

  it("exposes fallback readings and configError when pin settings fail rather than staying stuck loading", () => {
    const view = deriveUsageView({
      reports: [sampleReading("account:codex:1", "20%")],
      failed: false,
      errorMessage: null,
      providerEnabled: new Map([["codex", true]]),
      accountConfig: { status: "ready", values: DEFAULT_SETTINGS },
      pinConfig: { status: "error", values: null, saveError: null },
    });
    expect(view.loading).toBe(false);
    expect(view.configError).toBe("Cannot load shared pins");
    expect(view.rows).toHaveLength(1);
    expect(view.pins).toHaveLength(1);
  });
});

describe("createProviderStore", () => {
  it("isolates in-flight toggling and committed updates per host store", async () => {
    const patchA = deferred<boolean>();
    const storeA = createProviderStore(
      {
        snapshot: async () => ({ entries: [{ provider: "claude", enabled: true }] }),
        subscribe: () => () => {},
      },
      async () => patchA.promise,
    );
    const storeB = createProviderStore(
      {
        snapshot: async () => ({ entries: [{ provider: "claude", enabled: true }] }),
        subscribe: () => () => {},
      },
      async () => {
        throw new Error("host B offline");
      },
    );

    const unsubA = storeA.subscribe(() => {});
    const unsubB = storeB.subscribe(() => {});
    await vi.waitFor(() => expect(storeA.getSnapshot().enabled?.get("claude")).toBe(true));
    await vi.waitFor(() => expect(storeB.getSnapshot().enabled?.get("claude")).toBe(true));

    const toggleA = storeA.setEnabled("claude", false);
    expect(storeA.getSnapshot().toggling.claude).toBe(true);
    expect(storeB.getSnapshot().toggling.claude).toBeUndefined();

    const errB = await storeB.setEnabled("claude", false);
    expect(errB).toBe("host B offline");
    expect(storeB.getSnapshot().toggling.claude).toBeUndefined();
    expect(storeB.getSnapshot().enabled?.get("claude")).toBe(true);

    patchA.resolve(false);
    expect(await toggleA).toBeNull();
    expect(storeA.getSnapshot().toggling.claude).toBeUndefined();
    expect(storeA.getSnapshot().enabled?.get("claude")).toBe(false);
    expect(storeB.getSnapshot().enabled?.get("claude")).toBe(true);

    unsubA();
    unsubB();
  });

  it("preserves other providers and labels when an in-flight toggle settles right after a remount", async () => {
    const patch = deferred<boolean>();
    const remountSnapshot = deferred<ProviderSnapshot>();
    let snapshotCalls = 0;
    const store = createProviderStore(
      {
        snapshot: () => {
          snapshotCalls += 1;
          if (snapshotCalls === 1) {
            return Promise.resolve({
              entries: [
                { provider: "claude", enabled: true, label: "Claude" },
                { provider: "opencode", enabled: true, label: "OpenCode" },
              ],
            });
          }
          return remountSnapshot.promise;
        },
        subscribe: () => () => {},
      },
      async () => patch.promise,
    );

    const unsub1 = store.subscribe(() => {});
    await vi.waitFor(() => expect(store.getSnapshot().enabled?.get("opencode")).toBe(true));

    // Toggle starts, component unmounts and remounts before either patch or remount snapshot resolves.
    const pendingToggle = store.setEnabled("claude", false);
    unsub1();
    const unsub2 = store.subscribe(() => {});

    patch.resolve(false);
    expect(await pendingToggle).toBeNull();
    expect(store.getSnapshot().enabled?.get("claude")).toBe(false);
    expect(store.getSnapshot().enabled?.get("opencode")).toBe(true);
    expect(store.getSnapshot().labels.get("opencode")).toBe("OpenCode");

    // Initial remount snapshot still lands (even if slightly stale for claude) without wiping opencode or reverting claude.
    remountSnapshot.resolve({
      entries: [
        { provider: "claude", enabled: true, label: "Claude" },
        { provider: "opencode", enabled: true, label: "OpenCode" },
        { provider: "pi", enabled: true, label: "Pi" },
      ],
    });
    await vi.waitFor(() => expect(store.getSnapshot().enabled?.get("pi")).toBe(true));
    expect(store.getSnapshot().enabled?.get("claude")).toBe(false);
    expect(store.getSnapshot().labels.get("pi")).toBe("Pi");

    unsub2();
  });
});

describe("createAccountDetailsStore", () => {
  const primaryOnly: Account[] = [{ id: "1", label: null, color: "orange", dir: null, disabled: false }];
  const withAdded: Account[] = [...primaryOnly, { id: "2", label: "Work", color: "blue", dir: "~/.claude2", disabled: false }];
  const sigPrimary = configuredSignature(primaryOnly);
  const sigAdded = configuredSignature(withAdded);

  it("isolates caches, errors, and refresh triggers per (hostId, provider)", async () => {
    let nowMs = 1_000_000;
    const store = createAccountDetailsStore({ ttlMs: 300_000, now: () => nowMs });
    const infoA = vi.fn(async () => {
      throw new Error("Host A unreachable");
    });
    const infoB = vi.fn(async () => ({
      accounts: [{ id: "1", email: "b@example.com", signIn: "claude auth login", launch: "claude", blocked: false, issues: [] }],
    }));

    const entryA = store.get("host-a", "claude");
    const entryB = store.get("host-b", "claude");
    const unsubB = entryB.subscribe(() => {});

    // Load host B successfully, then fail host A.
    entryB.sync(sigPrimary, infoB, { reloadOnMount: false });
    await vi.waitFor(() => expect(entryB.getSnapshot(sigPrimary).accounts?.["1"]?.email).toBe("b@example.com"));
    expect(entryB.getSnapshot(sigPrimary).error).toBeNull();

    entryA.sync(sigPrimary, infoA, { reloadOnMount: false });
    await vi.waitFor(() => expect(entryA.getSnapshot(sigPrimary).error).toBe("Host A unreachable"));

    // Reading host B again from fresh cache keeps error=null, returns stable snapshot, and does not refetch.
    const snapBefore = entryB.getSnapshot(sigPrimary);
    entryB.sync(sigPrimary, infoB, { reloadOnMount: false });
    expect(entryB.getSnapshot(sigPrimary)).toBe(snapBefore);
    expect(entryB.getSnapshot(sigPrimary).error).toBeNull();
    expect(entryB.getSnapshot(sigPrimary).loading).toBe(false);
    expect(infoB).toHaveBeenCalledTimes(1);

    // Triggering refresh on host B reloads subscribed host B only.
    store.triggerRefresh("host-b", "claude");
    await vi.waitFor(() => expect(infoB).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(entryB.getSnapshot(sigPrimary).loading).toBe(false));
    expect(infoA).toHaveBeenCalledTimes(1);

    // Triggering refresh on unsubscribed host B marks it stale without calling RPC until next sync.
    unsubB();
    store.triggerRefresh("host-b", "claude");
    expect(infoB).toHaveBeenCalledTimes(2);
    entryB.sync(sigPrimary, infoB, { reloadOnMount: false });
    await vi.waitFor(() => expect(infoB).toHaveBeenCalledTimes(3));
    await vi.waitFor(() => expect(entryB.getSnapshot(sigPrimary).loading).toBe(false));

    // After TTL expires, sync reloads host B again.
    nowMs += 300_001;
    entryB.sync(sigPrimary, infoB, { reloadOnMount: false });
    await vi.waitFor(() => expect(infoB).toHaveBeenCalledTimes(4));
  });

  it("hides stale configured details and ignores out-of-order responses or errors after directory changes", async () => {
    const store = createAccountDetailsStore({ ttlMs: 300_000 });
    const first = deferred<{
      accounts: { id: string; email: string | null; signIn: string | null; launch: string | null; blocked: boolean; issues: string[] }[];
    }>();
    const second = deferred<{
      accounts: { id: string; email: string | null; signIn: string | null; launch: string | null; blocked: boolean; issues: string[] }[];
    }>();
    let calls = 0;
    const info = vi.fn(() => (++calls === 1 ? first : second).promise);

    const entry = store.get("host-a", "claude");
    entry.sync(sigPrimary, info, { reloadOnMount: true });
    expect(entry.getSnapshot(sigPrimary).loading).toBe(true);

    // Account 2 is added while the first request is still in flight.
    entry.sync(sigAdded, info, { reloadOnMount: true });
    expect(entry.getSnapshot(sigAdded).accounts).toBeNull();
    expect(entry.getSnapshot(sigAdded).loading).toBe(true);

    // First request fails late — must NOT set error for `withAdded`.
    first.reject(new Error("stale failure"));
    await Promise.resolve();
    await Promise.resolve();
    expect(entry.getSnapshot(sigAdded).error).toBeNull();
    expect(entry.getSnapshot(sigAdded).loading).toBe(true);

    second.resolve({
      accounts: [
        { id: "1", email: "one@example.com", signIn: null, launch: "claude", blocked: false, issues: [] },
        { id: "2", email: "two@example.com", signIn: null, launch: "CLAUDE_CONFIG_DIR=~/.claude2 claude", blocked: false, issues: [] },
      ],
    });
    await vi.waitFor(() => expect(entry.getSnapshot(sigAdded).loading).toBe(false));
    expect(entry.getSnapshot(sigAdded).accounts?.["2"]?.email).toBe("two@example.com");
    expect(entry.getSnapshot(sigAdded).error).toBeNull();
  });

  it("ignores stale responses and errors from superseded requests in an A -> B -> A sequence", async () => {
    type InfoResult = {
      accounts: { id: string; email: string | null; signIn: string | null; launch: string | null; blocked: boolean; issues: string[] }[];
    };
    const store = createAccountDetailsStore({ ttlMs: 300_000 });
    const req1 = deferred<InfoResult>();
    const req2 = deferred<InfoResult>();
    const req3 = deferred<InfoResult>();
    let calls = 0;
    const info = vi.fn(() => {
      calls += 1;
      if (calls === 1) return req1.promise;
      if (calls === 2) return req2.promise;
      return req3.promise;
    });

    const entry = store.get("host-a", "claude");
    const listener = vi.fn();
    const unsub = entry.subscribe(listener);

    // A -> B -> A while req1 is still slow in flight.
    entry.sync(sigPrimary, info, { reloadOnMount: true });
    entry.sync(sigAdded, info, { reloadOnMount: true });
    entry.sync(sigPrimary, info, { reloadOnMount: true });

    // req3 finishes with fresh data for A.
    req3.resolve({
      accounts: [{ id: "1", email: "fresh@example.com", signIn: null, launch: "claude", blocked: false, issues: [] }],
    });
    await vi.waitFor(() => expect(entry.getSnapshot(sigPrimary).loading).toBe(false));
    expect(entry.getSnapshot(sigPrimary).accounts?.["1"]?.email).toBe("fresh@example.com");

    const notificationsBeforeStale = listener.mock.calls.length;

    // Late stale failure from req1 and late response from req2 must NOT overwrite req3 or trigger notify().
    req1.reject(new Error("stale A failure"));
    req2.resolve({
      accounts: [
        { id: "1", email: "stale@example.com", signIn: null, launch: "claude", blocked: false, issues: [] },
        { id: "2", email: "two@example.com", signIn: null, launch: "claude", blocked: false, issues: [] },
      ],
    });
    await Promise.allSettled([req1.promise, req2.promise]);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(entry.getSnapshot(sigPrimary).accounts?.["1"]?.email).toBe("fresh@example.com");
    expect(entry.getSnapshot(sigPrimary).error).toBeNull();
    expect(listener.mock.calls.length).toBe(notificationsBeforeStale);

    unsub();
  });
});
