import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { antigravityHarness } from "../server/antigravity.ts";
import { claudeHarness } from "../server/claude.ts";
import { codexHarness } from "../server/codex.ts";
import { hashKey } from "../server/harness.ts";
import { type ManagedUsageSlot, reconcileUsageEntries } from "../server/reconcile-usage.ts";
import { createUsageService } from "../server/usage-cli.ts";
import { classifyErrorDetail, parseUsageEntry, parseUsageList } from "../server/usage-parser.ts";
import { managedAccountKey } from "../shared/reconcile.ts";
import { ACCOUNT_UNAVAILABLE_ERROR } from "../shared/usage.ts";
import { tempDir } from "./helpers.ts";

const temp = tempDir();

afterEach(() => {
  vi.unstubAllEnvs();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function rawEntry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "codex:acct-1",
    sourceId: "codex",
    sourceLabel: "Codex",
    account: { label: "alice@example.com" },
    fetchedAt: "2026-12-23T00:38:00.000Z",
    successfulAt: "2026-12-23T00:38:00.200Z",
    report: {
      status: "available",
      planLabel: "pro",
      windows: [
        {
          id: "weekly",
          label: "Weekly",
          shortLabel: "wk",
          summary: true,
          usedPct: 73,
          remainingPct: 27,
          resetsAt: "2026-12-27T05:32:08.000Z",
        },
      ],
      balances: [
        {
          id: "credits",
          label: "Credits",
          unit: "credits",
          remaining: 5,
        },
      ],
    },
    ...overrides,
  };
}

function slot(overrides: Partial<ManagedUsageSlot> & Pick<ManagedUsageSlot, "provider" | "accountId" | "dir">): ManagedUsageSlot {
  return {
    disabled: false,
    email: null,
    explicitKeys: new Set(),
    discoveredKeys: new Set(),
    fallbackKeys: new Set(),
    ...overrides,
  };
}

describe("usage parser and allowlisted error classification", () => {
  it("preserves native window and balance labels, falling back from a blank short label to the native full label", () => {
    const entry = parseUsageEntry(
      rawEntry({
        sourceId: "multi-account-antigravity",
        report: {
          status: "available",
          windows: [
            { id: "3p-weekly", label: "Models · Weekly · Disabled", shortLabel: "Models 7d" },
            { id: "gemini-5h", label: "Gemini session", shortLabel: " " },
            { id: "daily", label: "Today" },
          ],
          balances: [
            { id: "credits", label: "Remaining credits", shortLabel: "Funds" },
            { id: "spend", label: "Spend", shortLabel: " " },
          ],
        },
      }),
    );
    expect(entry?.provider).toBe("antigravity");
    expect(entry?.metrics).toMatchObject([
      { id: "3p-weekly", label: "Models 7d", fullLabel: "Models · Weekly · Disabled" },
      { id: "gemini-5h", label: "Gemini session", fullLabel: "Gemini session" },
      { id: "daily", label: "Today", fullLabel: "Today" },
      { id: "balance:credits", label: "Funds", fullLabel: "Remaining credits" },
      { id: "balance:spend", label: "Spend", fullLabel: "Spend" },
    ]);
  });

  it("parses windows with summary flag, balances, manual unfetched status, and never leaks provider error internals", () => {
    const parsed = parseUsageList([
      rawEntry(),
      rawEntry({
        id: "multi-account-antigravity:ag-hash-2",
        sourceId: "multi-account-antigravity",
        sourceLabel: "Antigravity",
        account: { label: "bob@example.com" },
        refresh: "manual",
        successfulAt: undefined,
        report: { status: "not_fetched" },
      }),
      rawEntry({
        id: "opencode-go:fourth@example.com",
        sourceId: "opencode-go",
        sourceLabel: "OpenCode Go",
        account: { label: "fourth@example.com" },
        report: {
          status: "error",
          error:
            'Failed reading path=/home/alice/private/session "C:\\My Dir\\secret.json" Authorization: Bearer TEST_SECRET https://example.invalid/?access_token=TOK_123 for fourth@example.com',
        },
      }),
    ]);

    expect(parsed).toHaveLength(3);
    expect(parsed[0]?.metrics).toEqual([
      {
        id: "weekly",
        kind: "window",
        label: "wk",
        fullLabel: "Weekly",
        percent: 73,
        value: "73%",
        reset: "2026-12-27T05:32:08.000Z",
        summary: true,
      },
      {
        id: "balance:credits",
        kind: "balance",
        label: "Credits",
        fullLabel: "Credits",
        percent: null,
        value: "5",
        reset: null,
        summary: false,
      },
    ]);
    expect(parsed[1]).toMatchObject({ status: "not_fetched", refreshMode: "manual", stale: true, syncedAt: null });
    expect(parsed[2]?.statusDetail).toBe("Refresh failed");
    const serialized = JSON.stringify(parsed[2]?.statusDetail);
    for (const secret of ["alice", "TEST_SECRET", "TOK_123", "fourth@example.com", "secret.json", "Bearer"]) {
      expect(serialized).not.toContain(secret);
    }
  });

  it("classifies known safe error categories and falls back cleanly for unrecognized or sensitive errors", () => {
    expect(classifyErrorDetail("HTTP 429 too many requests for user@example.com")).toBe("Rate limited");
    expect(classifyErrorDetail("any error", "2026-12-23T01:00:00Z")).toBe("Rate limited");
    expect(classifyErrorDetail("Request timed out connecting to https://api.invalid/?token=SECRET")).toBe("Request timed out");
    expect(classifyErrorDetail("fetch failed: ECONNREFUSED 127.0.0.1")).toBe("Network error");
    expect(classifyErrorDetail("Authorization: Bearer SECRET_TOKEN -> HTTP 401 unauthorized")).toBe("Auth rejected (401)");
    expect(classifyErrorDetail("Upstream 502 bad gateway path=/home/user/token")).toBe("Service error (502)");
    expect(classifyErrorDetail("Failed reading path=/home/alice/private/session")).toBe("Refresh failed");
    expect(classifyErrorDetail("Request failed https://example.invalid/?access_token=TEST_ONLY")).toBe("Refresh failed");
    expect(classifyErrorDetail("Authorization: Bearer TEST_ONLY")).toBe("Refresh failed");
  });

  it("filters the anonymous OpenCode 401 rejection without hiding real accounts", () => {
    const unsupported = rawEntry({
      id: `codex:${"a".repeat(64)}`,
      account: {},
      successfulAt: undefined,
      report: { status: "unavailable", problem: { kind: "rejected", status: 401, refreshedBy: "opencode" } },
    });
    const real = rawEntry({ id: "codex:acct-1" });
    expect(parseUsageList([unsupported, real]).map((e) => e.id)).toEqual(["codex:acct-1"]);

    expect(parseUsageList([{ ...unsupported, account: { label: "known" } }])).toHaveLength(1);
    expect(parseUsageList([{ ...unsupported, successfulAt: "2026-12-23T00:00:00Z" }])).toHaveLength(1);
  });

  it("parses a single usage entry cleanly", () => {
    expect(parseUsageEntry(rawEntry())?.id).toBe("codex:acct-1");
    expect(parseUsageEntry({ invalid: true })).toBeNull();
  });
});

describe("deterministic local usage keys", () => {
  it("computes Claude uuid.orgUuid and route-hash keys from .claude.json", async () => {
    mkdirSync(join(temp.dir, ".claude"), { recursive: true });
    writeFileSync(
      join(temp.dir, ".claude.json"),
      JSON.stringify({
        oauthAccount: { accountUuid: "acc-1", organizationUuid: "org-1", emailAddress: "one@example.com" },
      }),
    );
    const keys = await claudeHarness(temp.dir).usageKeys(null);
    expect(keys.explicit).toEqual(["acc-1.org-1"]);
    expect(keys.fallback).toEqual([hashKey(JSON.stringify({ store: "claude", path: join(temp.dir, ".claude", ".credentials.json") }))]);
  });

  it("follows vendored Codex identity precedence (tokens.account_id > access_token JWT > id_token JWT)", async () => {
    const dir = join(temp.dir, ".codex2");
    mkdirSync(dir, { recursive: true });
    const jwt = (payload: Record<string, unknown>) =>
      `eyJ0eXAiOiJKV1QifQ.${Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")}.sig`;

    // When tokens.account_id is A and JWT has B, ONLY A is emitted as explicit (never both!).
    writeFileSync(
      join(dir, "auth.json"),
      JSON.stringify({
        tokens: {
          account_id: "A",
          access_token: jwt({ "https://api.openai.com/auth": { chatgpt_account_id: "B" } }),
          id_token: jwt({ "https://api.openai.com/auth": { chatgpt_account_id: "C" } }),
        },
      }),
    );
    const keysA = await codexHarness(temp.dir).usageKeys(dir);
    expect(keysA.explicit).toEqual(["A"]);
    expect(keysA.fallback).toEqual([hashKey(JSON.stringify({ store: "codex", path: join(dir, "auth.json") }))]);

    // Without tokens.account_id, falls back to access_token JWT claim.
    writeFileSync(
      join(dir, "auth.json"),
      JSON.stringify({
        tokens: {
          access_token: jwt({ "https://api.openai.com/auth": { chatgpt_account_id: "B" } }),
          id_token: jwt({ "https://api.openai.com/auth": { chatgpt_account_id: "C" } }),
        },
      }),
    );
    expect((await codexHarness(temp.dir).usageKeys(dir)).explicit).toEqual(["B"]);

    // Without account_id or access_token claim, falls back to id_token nested auth claim (not direct).
    writeFileSync(
      join(dir, "auth.json"),
      JSON.stringify({
        tokens: {
          access_token: jwt({ sub: "x" }),
          id_token: jwt({ "https://api.openai.com/auth": { chatgpt_account_id: "C" } }),
        },
      }),
    );
    expect((await codexHarness(temp.dir).usageKeys(dir)).explicit).toEqual(["C"]);
  });

  it("computes Antigravity directory hash keys honoring ANTIGRAVITY_HOME on primary", async () => {
    const customAg = join(temp.dir, "custom-ag-home");
    vi.stubEnv("ANTIGRAVITY_HOME", customAg);
    const harness = antigravityHarness(temp.dir);
    expect((await harness.usageKeys(null)).explicit).toContain(hashKey(customAg));
    const added = join(temp.dir, ".gemini2");
    expect(await harness.usageKeys(added)).toEqual({ explicit: [hashKey(join(added, "antigravity-cli"))], fallback: [] });
  });
});

describe("reconcileUsageEntries", () => {
  const slots: ManagedUsageSlot[] = [
    slot({
      provider: "codex",
      accountId: "1",
      dir: "/home/test/.codex",
      email: "shared@example.com",
      explicitKeys: new Set(["ws-1"]),
      fallbackKeys: new Set(["route-codex-1"]),
    }),
    slot({
      provider: "codex",
      accountId: "2",
      dir: "/home/test/.codex2",
      email: "shared@example.com",
      explicitKeys: new Set(["ws-2"]),
      fallbackKeys: new Set(["route-codex-2"]),
    }),
    slot({
      provider: "codex",
      accountId: "3",
      dir: "/home/test/.codex3",
      disabled: true,
      email: "disabled@example.com",
      explicitKeys: new Set(["ws-3"]),
      fallbackKeys: new Set(["route-codex-3"]),
    }),
    slot({
      provider: "claude",
      accountId: "1",
      dir: "/home/test/.claude",
      email: "claude1@example.com",
      fallbackKeys: new Set(["route-claude-1"]),
    }),
    slot({
      provider: "claude",
      accountId: "2",
      dir: "/home/test/.claude2",
      email: "claude2@example.com",
      explicitKeys: new Set(["acc-2.org-2"]),
      fallbackKeys: new Set(["route-claude-2"]),
    }),
  ];

  it("distinguishes multi-workspace same-email slots, hides disabled slots, and keeps unmanaged logins separate", () => {
    const parsed = parseUsageList([
      rawEntry({ id: "codex:ws-1", sourceId: "codex", account: { label: "shared@example.com" } }),
      rawEntry({ id: "multi-account-codex:ws-2", sourceId: "multi-account-codex", account: { label: "shared@example.com" } }),
      rawEntry({ id: "multi-account-codex:ws-3", sourceId: "multi-account-codex", account: { label: "disabled@example.com" } }),
      rawEntry({ id: "codex:ws-pi", sourceId: "codex", account: { label: "shared@example.com" } }),
      rawEntry({
        id: "claude:route-claude-1",
        sourceId: "claude",
        sourceLabel: "Claude",
        account: {},
        report: { status: "unavailable", problem: { kind: "expired" } },
      }),
      rawEntry({ id: "opencode-go:user-1", sourceId: "opencode-go", sourceLabel: "OpenCode Go", account: { label: "u@example.com" } }),
    ]);

    const { readings, reportIds } = reconcileUsageEntries(parsed, slots);

    expect(readings.find((r) => r.key === managedAccountKey("codex", "1"))).toMatchObject({ accountId: "1", number: 1 });
    expect(readings.find((r) => r.key === managedAccountKey("codex", "2"))).toMatchObject({ accountId: "2", number: 2 });
    expect(readings.find((r) => r.key === managedAccountKey("codex", "3"))).toBeUndefined();
    expect(readings.filter((r) => r.provider === "codex" && r.accountId === null)).toHaveLength(1);
    expect(readings.find((r) => r.key === managedAccountKey("claude", "1"))).toMatchObject({
      accountId: "1",
      number: 1,
      status: "unavailable",
      statusDetail: "Login expired",
    });
    expect(readings.find((r) => r.provider === "opencode-go")).toMatchObject({ accountId: null, number: 1 });
    expect(reportIds.get(managedAccountKey("codex", "2"))).toBe("multi-account-codex:ws-2");
    expect(JSON.stringify(readings)).not.toContain("shared@example.com");
    expect(JSON.stringify(readings)).not.toContain("multi-account-codex:");
  });

  it("prefers current local explicitKeys over stale discoveredKeys and refuses ambiguous key collisions", () => {
    // Disabled Account 1 still had stale discoveredKey "B", while Account 2's current explicitKey is "B".
    // Account 2's explicitKey must win so disabled Account 1 cannot suppress Account 2.
    const replacedSlots: ManagedUsageSlot[] = [
      slot({
        provider: "codex",
        accountId: "1",
        dir: "/home/test/.codex",
        disabled: true,
        explicitKeys: new Set(["A"]),
        discoveredKeys: new Set(["B"]),
      }),
      slot({
        provider: "codex",
        accountId: "2",
        dir: "/home/test/.codex2",
        explicitKeys: new Set(["B"]),
      }),
    ];
    const entries = parseUsageList([
      rawEntry({ id: "codex:A", sourceId: "codex" }),
      rawEntry({ id: "multi-account-codex:B", sourceId: "multi-account-codex" }),
    ]);
    const res = reconcileUsageEntries(entries, replacedSlots);
    expect(res.readings).toHaveLength(1);
    expect(res.readings[0]).toMatchObject({ key: managedAccountKey("codex", "2"), accountId: "2", number: 2 });

    // If two active slots somehow share the exact same explicit key, treat it as ambiguous (unmanaged) instead of guessing.
    const ambiguousSlots: ManagedUsageSlot[] = [
      slot({ provider: "codex", accountId: "1", dir: "/home/test/.codex", explicitKeys: new Set(["SAME"]) }),
      slot({ provider: "codex", accountId: "2", dir: "/home/test/.codex2", explicitKeys: new Set(["SAME"]) }),
    ];
    const amb = reconcileUsageEntries(parseUsageList([rawEntry({ id: "codex:SAME", sourceId: "codex" })]), ambiguousSlots);
    expect(amb.readings).toHaveLength(1);
    expect(amb.readings[0]?.accountId).toBeNull();
  });

  it("makes email fallback order-independent and groups built-in + multi-account overlap before slot assignment", () => {
    const emailOnlySlots: ManagedUsageSlot[] = [
      slot({ provider: "claude", accountId: "1", dir: "/home/test/.claude", email: "user@example.com" }),
    ];

    // 1. Overlapping built-in + multi-account reports with the SAME loginKey bind to ONE managed reading (no unmanaged duplicate!).
    const builtin = rawEntry({
      id: "claude:uuid-1",
      sourceId: "claude",
      sourceLabel: "Claude",
      account: { label: "user@example.com" },
    });
    const multi = rawEntry({
      id: "multi-account-claude:uuid-1",
      sourceId: "multi-account-claude",
      sourceLabel: "Claude",
      account: { label: "user@example.com" },
    });
    for (const pair of [
      [builtin, multi],
      [multi, builtin],
    ]) {
      const res = reconcileUsageEntries(parseUsageList(pair), emailOnlySlots);
      expect(res.readings).toHaveLength(1);
      expect(res.readings[0]).toMatchObject({ key: managedAccountKey("claude", "1"), accountId: "1" });
    }

    // 2. Two DISTINCT loginKeys sharing the same email are ambiguous -> neither steals the slot, regardless of input order!
    const loginA = rawEntry({
      id: "claude:uuid-A",
      sourceId: "claude",
      sourceLabel: "Claude",
      account: { label: "user@example.com" },
    });
    const loginB = rawEntry({
      id: "claude:uuid-B",
      sourceId: "claude",
      sourceLabel: "Claude",
      account: { label: "user@example.com" },
    });
    const fwd = reconcileUsageEntries(parseUsageList([loginA, loginB]), emailOnlySlots);
    const rev = reconcileUsageEntries(parseUsageList([loginB, loginA]), emailOnlySlots);
    expect(fwd.readings.every((r) => r.accountId === null)).toBe(true);
    expect(rev.readings.every((r) => r.accountId === null)).toBe(true);
    expect(fwd.readings.map((r) => r.key).sort()).toEqual(rev.readings.map((r) => r.key).sort());
  });

  it("prefers entries with metrics and fresher syncedAt over empty or older multi-account duplicates", () => {
    const builtinWithStale = rawEntry({
      id: "claude:acc-2.org-2",
      sourceId: "claude",
      sourceLabel: "Claude",
      account: { label: "claude2@example.com" },
      successfulAt: undefined,
      lastSuccessful: {
        fetchedAt: "2026-12-23T00:10:00.000Z",
        report: {
          status: "available",
          windows: [{ id: "weekly", label: "Weekly", shortLabel: "wk", summary: true, usedPct: 55 }],
        },
      },
      report: { status: "error", error: "temporary error" },
    });
    const multiEmptyError = rawEntry({
      id: "multi-account-claude:acc-2.org-2",
      sourceId: "multi-account-claude",
      sourceLabel: "Claude",
      account: { label: "claude2@example.com" },
      successfulAt: undefined,
      report: { status: "error", error: "temporary error" },
    });
    expect(reconcileUsageEntries(parseUsageList([multiEmptyError, builtinWithStale]), slots).readings[0]?.metrics[0]?.value).toBe("55%");

    const olderMulti = rawEntry({
      id: "multi-account-claude:acc-2.org-2",
      sourceId: "multi-account-claude",
      sourceLabel: "Claude",
      successfulAt: "2026-12-23T00:10:00.000Z",
      report: { status: "available", windows: [{ id: "weekly", label: "Weekly", usedPct: 20 }] },
    });
    const newerBuiltin = rawEntry({
      id: "claude:acc-2.org-2",
      sourceId: "claude",
      sourceLabel: "Claude",
      successfulAt: "2026-12-23T00:50:00.000Z",
      report: { status: "available", windows: [{ id: "weekly", label: "Weekly", usedPct: 80 }] },
    });
    expect(reconcileUsageEntries(parseUsageList([olderMulti, newerBuiltin]), slots).readings[0]?.metrics[0]?.value).toBe("80%");

    const profileResolved = rawEntry({
      id: "claude:resolved-profile-uuid",
      sourceId: "claude",
      sourceLabel: "Claude",
      account: { label: "CLAUDE1@example.com" },
    });
    expect(reconcileUsageEntries(parseUsageList([profileResolved]), slots).readings[0]).toMatchObject({
      key: managedAccountKey("claude", "1"),
      accountId: "1",
      number: 1,
    });
  });
});

describe("createUsageService (CLI adapter, concurrency, invalidation, TTL)", () => {
  it("rebases concurrent single-account refreshes so neither overwrites the other, and does not extend list TTL on inspect", async () => {
    let nowMs = 1_000_000;
    const calls: string[][] = [];
    const slotA = slot({ provider: "codex", accountId: "1", dir: "/home/test/.codex", explicitKeys: new Set(["ws-1"]) });
    const slotB = slot({ provider: "codex", accountId: "2", dir: "/home/test/.codex2", explicitKeys: new Set(["ws-2"]) });

    const entryWith = (id: string, sourceId: string, pct: number) =>
      rawEntry({
        id,
        sourceId,
        report: { status: "available", windows: [{ id: "weekly", label: "Weekly", shortLabel: "wk", summary: true, usedPct: pct }] },
      });

    const inspectA = deferred<string>();
    const inspectB = deferred<string>();

    const service = createUsageService({
      run: async (args) => {
        calls.push([...args]);
        if (args[1] === "inspect" && args[2] === "codex:ws-1") return inspectA.promise;
        if (args[1] === "inspect" && args[2] === "multi-account-codex:ws-2") return inspectB.promise;
        return JSON.stringify([entryWith("codex:ws-1", "codex", 10), entryWith("multi-account-codex:ws-2", "multi-account-codex", 20)]);
      },
      resolveSlots: async () => [slotA, slotB],
      now: () => nowMs,
    });

    await service.list();
    expect(calls).toEqual([["usage", "ls", "--json"]]);

    // Launch both single-account refreshes concurrently; resolve A then B.
    const refA = service.refresh(managedAccountKey("codex", "1"));
    const refB = service.refresh(managedAccountKey("codex", "2"));
    inspectA.resolve(JSON.stringify(entryWith("codex:ws-1", "codex", 51)));
    inspectB.resolve(JSON.stringify(entryWith("multi-account-codex:ws-2", "multi-account-codex", 62)));
    await Promise.all([refA, refB]);

    const after = await service.list();
    expect(after.find((r) => r.accountId === "1")?.metrics[0]?.value).toBe("51%");
    expect(after.find((r) => r.accountId === "2")?.metrics[0]?.value).toBe("62%");

    // Repeated single-account refreshes must NOT extend full-list TTL beyond 30s from the original list!
    nowMs += 25_000;
    const refA2 = createUsageService({
      run: async (args) => {
        calls.push([...args]);
        if (args[1] === "inspect") return JSON.stringify(entryWith("codex:ws-1", "codex", 77));
        return JSON.stringify([entryWith("codex:ws-1", "codex", 10), entryWith("multi-account-codex:ws-2", "multi-account-codex", 20)]);
      },
      resolveSlots: async () => [slotA, slotB],
      now: () => nowMs,
    });
    const baseCalls = calls.length;
    await refA2.list(); // t = 0 -> listExpires = t + 30_000
    nowMs += 25_000;
    await refA2.refresh(managedAccountKey("codex", "1")); // t = 25s -> patches without extending listExpires
    nowMs += 10_000; // t = 35s (> 30s from original list) -> list() MUST fetch fresh `usage ls`!
    await refA2.list();
    expect(calls.slice(baseCalls)).toEqual([
      ["usage", "ls", "--json"],
      ["usage", "inspect", "codex:ws-1", "--refresh", "--json"],
      ["usage", "ls", "--json"],
    ]);
  });

  it("isolates in-flight refreshes across invalidate() and prevents old failures from wiping newer caches", async () => {
    const key1 = managedAccountKey("claude", "2");
    const s = slot({ provider: "claude", accountId: "2", dir: "/home/test/.claude2", explicitKeys: new Set(["acc-2.org-2"]) });
    const oldInspect = deferred<string>();
    let inspectCalls = 0;

    const service = createUsageService({
      run: async (args) => {
        if (args[1] === "inspect") {
          inspectCalls += 1;
          if (inspectCalls === 1) return oldInspect.promise;
          return JSON.stringify(
            rawEntry({
              id: "multi-account-claude:acc-2.org-2",
              sourceId: "multi-account-claude",
              sourceLabel: "Claude",
              report: { status: "available", windows: [{ id: "weekly", label: "Weekly", usedPct: 90 }] },
            }),
          );
        }
        return JSON.stringify([
          rawEntry({
            id: "multi-account-claude:acc-2.org-2",
            sourceId: "multi-account-claude",
            sourceLabel: "Claude",
            report: { status: "available", windows: [{ id: "weekly", label: "Weekly", usedPct: 15 }] },
          }),
        ]);
      },
      resolveSlots: async () => [s],
    });

    await service.list();
    const oldRefresh = service.refresh(key1);
    // Invalidate while oldRefresh is still in flight (e.g. account removed & re-added).
    service.invalidate();

    // New refresh for the same key MUST NOT join oldRefresh; it starts fresh!
    const freshRefresh = await service.refresh(key1);
    expect(inspectCalls).toBe(2);
    expect(freshRefresh[0]?.metrics[0]?.value).toBe("90%");

    // Old refresh now rejects -> must NOT invalidate the newer generation's cache!
    oldInspect.reject(new Error("old CLI failed"));
    await expect(oldRefresh).rejects.toThrow("Cannot refresh account usage.");

    // Subsequent list still returns the newer generation's 90% cached value!
    const stillCached = await service.list();
    expect(stillCached[0]?.metrics[0]?.value).toBe("90%");
  });

  it("replaces overlapping twins on inspect failure, handles unknown keys, and reports ENOENT clearly", async () => {
    const s = slot({ provider: "claude", accountId: "2", dir: "/home/test/.claude2", explicitKeys: new Set(["acc-2.org-2"]) });
    const twinBuiltin = rawEntry({ id: "claude:acc-2.org-2", sourceId: "claude", sourceLabel: "Claude" });
    const twinMulti = rawEntry({ id: "multi-account-claude:acc-2.org-2", sourceId: "multi-account-claude", sourceLabel: "Claude" });
    const multiFailed = rawEntry({
      id: "multi-account-claude:acc-2.org-2",
      sourceId: "multi-account-claude",
      sourceLabel: "Claude",
      successfulAt: undefined,
      report: { status: "error", error: "Rate limited" },
    });

    const service = createUsageService({
      run: async (args) => (args[1] === "inspect" ? JSON.stringify(multiFailed) : JSON.stringify([twinBuiltin, twinMulti])),
      resolveSlots: async () => [s],
    });

    await service.list();
    const afterFail = await service.refresh(managedAccountKey("claude", "2"));
    expect(afterFail[0]).toMatchObject({ status: "error", statusDetail: "Rate limited" });
    await expect(service.refresh("missing-key")).rejects.toThrow(ACCOUNT_UNAVAILABLE_ERROR);

    const err = Object.assign(new Error("spawn paseo ENOENT"), { code: "ENOENT" });
    const missingCli = createUsageService({
      run: async () => {
        throw err;
      },
      resolveSlots: async () => [],
    });
    await expect(missingCli.list()).rejects.toThrow("Paseo CLI");
  });
});
