import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { antigravityHarness } from "../server/antigravity.ts";
import { claudeHarness } from "../server/claude.ts";
import { codexHarness } from "../server/codex.ts";
import { hashKey } from "../server/harness.ts";
import { type ManagedUsageSlot, reconcileUsageEntries } from "../server/reconcile-usage.ts";
import { createUsageService } from "../server/usage-cli.ts";
import { parseUsageEntry, parseUsageList, sanitizeStatusDetail } from "../server/usage-parser.ts";
import { managedAccountKey } from "../shared/reconcile.ts";
import { ACCOUNT_UNAVAILABLE_ERROR } from "../shared/usage.ts";
import { tempDir } from "./helpers.ts";

const temp = tempDir();

afterEach(() => {
  vi.unstubAllEnvs();
});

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

describe("usage parser", () => {
  it("parses windows with summary flag, balances, manual unfetched status, and strips PII from errors", () => {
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
          error: "Failed reading /home/user/.config/opencode/auth.json for fourth@example.com (opencode-go:fourth@example.com)",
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
    expect(parsed[2]?.statusDetail).toContain("Failed reading");
    expect(parsed[2]?.statusDetail).not.toContain("fourth@example.com");
    expect(parsed[2]?.statusDetail).not.toContain("/home/user");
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

    // Preserve if it has a label or prior successful reading.
    expect(parseUsageList([{ ...unsupported, account: { label: "known" } }])).toHaveLength(1);
    expect(parseUsageList([{ ...unsupported, successfulAt: "2026-12-23T00:00:00Z" }])).toHaveLength(1);
  });

  it("sanitizes status detail while keeping URLs and capping length", () => {
    expect(sanitizeStatusDetail("   ", "codex:user@example.com", "user@example.com")).toBe("Refresh failed");
    expect(sanitizeStatusDetail(`Error: ${"x".repeat(200)}`, "codex:a", "a").length).toBeLessThanOrEqual(80);
    expect(sanitizeStatusDetail("Request to https://api.openai.com/v1/usage failed (502)", "codex:1", "1")).toBe(
      "Request to https://api.openai.com/v1/usage failed (502)",
    );
  });
});

describe("deterministic local usage keys", () => {
  it("computes Claude uuid.orgUuid and route-hash keys from .claude.json without reading credentials", async () => {
    mkdirSync(join(temp.dir, ".claude"), { recursive: true });
    writeFileSync(
      join(temp.dir, ".claude.json"),
      JSON.stringify({
        oauthAccount: { accountUuid: "acc-1", organizationUuid: "org-1", emailAddress: "one@example.com" },
      }),
    );
    const harness = claudeHarness(temp.dir);
    const keys = await harness.usageKeys(null);
    expect(keys.explicit).toEqual(["acc-1.org-1"]);
    expect(keys.fallback).toEqual([hashKey(JSON.stringify({ store: "claude", path: join(temp.dir, ".claude", ".credentials.json") }))]);
  });

  it("computes Codex account_id / chatgpt_account_id and route-hash keys from auth.json", async () => {
    const dir = join(temp.dir, ".codex2");
    mkdirSync(dir, { recursive: true });
    const jwt = `eyJ0eXAiOiJKV1QifQ.${Buffer.from(
      JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "ws-jwt-2" } }),
    ).toString("base64url")}.sig`;
    writeFileSync(join(dir, "auth.json"), JSON.stringify({ tokens: { account_id: "ws-acct-2", access_token: jwt } }));

    const keys = await codexHarness(temp.dir).usageKeys(dir);
    expect(keys.explicit).toEqual(["ws-acct-2", "ws-jwt-2"]);
    expect(keys.fallback).toEqual([hashKey(JSON.stringify({ store: "codex", path: join(dir, "auth.json") }))]);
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
    {
      provider: "codex",
      accountId: "1",
      dir: "/home/test/.codex",
      disabled: false,
      email: "shared@example.com",
      explicitKeys: new Set(["ws-1"]),
      fallbackKeys: new Set(["route-codex-1"]),
    },
    {
      provider: "codex",
      accountId: "2",
      dir: "/home/test/.codex2",
      disabled: false,
      email: "shared@example.com",
      explicitKeys: new Set(["ws-2"]),
      fallbackKeys: new Set(["route-codex-2"]),
    },
    {
      provider: "codex",
      accountId: "3",
      dir: "/home/test/.codex3",
      disabled: true,
      email: "disabled@example.com",
      explicitKeys: new Set(["ws-3"]),
      fallbackKeys: new Set(["route-codex-3"]),
    },
    {
      provider: "claude",
      accountId: "1",
      dir: "/home/test/.claude",
      disabled: false,
      email: "claude1@example.com",
      explicitKeys: new Set(),
      fallbackKeys: new Set(["route-claude-1"]),
    },
    {
      provider: "claude",
      accountId: "2",
      dir: "/home/test/.claude2",
      disabled: false,
      email: "claude2@example.com",
      explicitKeys: new Set(["acc-2.org-2"]),
      fallbackKeys: new Set(["route-claude-2"]),
    },
  ];

  it("distinguishes multi-workspace same-email slots, hides disabled slots, and keeps unmanaged logins separate", () => {
    const parsed = parseUsageList([
      rawEntry({ id: "codex:ws-1", sourceId: "codex", account: { label: "shared@example.com" } }),
      rawEntry({ id: "multi-account-codex:ws-2", sourceId: "multi-account-codex", account: { label: "shared@example.com" } }),
      rawEntry({ id: "multi-account-codex:ws-3", sourceId: "multi-account-codex", account: { label: "disabled@example.com" } }),
      // Unmanaged OpenCode/Pi login with the same email but a distinct workspace account id must NOT collide with slot 1 or 2.
      rawEntry({ id: "codex:ws-pi", sourceId: "codex", account: { label: "shared@example.com" } }),
      // Cold/expired Claude slot matched via route hash with no label.
      rawEntry({
        id: "claude:route-claude-1",
        sourceId: "claude",
        sourceLabel: "Claude",
        account: {},
        report: { status: "unavailable", problem: { kind: "expired" } },
      }),
      // OpenCode Go unmanaged provider.
      rawEntry({ id: "opencode-go:user-1", sourceId: "opencode-go", sourceLabel: "OpenCode Go", account: { label: "u@example.com" } }),
    ]);

    const { readings, reportIds } = reconcileUsageEntries(parsed, slots);

    const codex1 = readings.find((r) => r.key === managedAccountKey("codex", "1"));
    const codex2 = readings.find((r) => r.key === managedAccountKey("codex", "2"));
    const codex3 = readings.find((r) => r.key === managedAccountKey("codex", "3"));
    const claude1 = readings.find((r) => r.key === managedAccountKey("claude", "1"));
    const unmanagedCodex = readings.filter((r) => r.provider === "codex" && r.accountId === null);
    const opencode = readings.find((r) => r.provider === "opencode-go");

    expect(codex1).toMatchObject({ accountId: "1", number: 1 });
    expect(codex2).toMatchObject({ accountId: "2", number: 2 });
    expect(codex3).toBeUndefined(); // soft-disabled omitted
    expect(unmanagedCodex).toHaveLength(1);
    expect(claude1).toMatchObject({ accountId: "1", number: 1, status: "unavailable", statusDetail: "Login expired" });
    expect(opencode).toMatchObject({ accountId: null, number: 1 });
    expect(reportIds.get(managedAccountKey("codex", "2"))).toBe("multi-account-codex:ws-2");
    // Raw emails and report IDs never leak into serialized readings.
    expect(JSON.stringify(readings)).not.toContain("shared@example.com");
    expect(JSON.stringify(readings)).not.toContain("multi-account-codex:");
  });

  it("deduplicates built-in vs multi-account overlap during session-scope handoff, preferring available/multi-account entry", () => {
    const builtinStale = rawEntry({
      id: "claude:acc-2.org-2",
      sourceId: "claude",
      sourceLabel: "Claude",
      account: { label: "claude2@example.com" },
      report: { status: "error", error: "temporary error" },
      successfulAt: undefined,
    });
    const multiFresh = rawEntry({
      id: "multi-account-claude:acc-2.org-2",
      sourceId: "multi-account-claude",
      sourceLabel: "Claude",
      account: { label: "claude2@example.com" },
    });

    for (const pair of [
      [builtinStale, multiFresh],
      [multiFresh, builtinStale],
    ]) {
      const { readings, reportIds } = reconcileUsageEntries(parseUsageList(pair), slots);
      expect(readings).toHaveLength(1);
      expect(readings[0]).toMatchObject({ key: managedAccountKey("claude", "2"), status: "available" });
      expect(reportIds.get(managedAccountKey("claude", "2"))).toBe("multi-account-claude:acc-2.org-2");
    }
  });

  it("prefers entries with metrics and fresher syncedAt over empty or older multi-account duplicates, and binds via email fallback when explicit keys are absent", () => {
    // 1. Built-in error entry with lastSuccessful metrics must beat an empty multi-account error entry.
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
    const staleWin = reconcileUsageEntries(parseUsageList([multiEmptyError, builtinWithStale]), slots);
    expect(staleWin.readings[0]?.metrics[0]?.value).toBe("55%");

    // 2. Fresher available built-in entry must beat an older available multi-account entry.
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
    const fresherWin = reconcileUsageEntries(parseUsageList([olderMulti, newerBuiltin]), slots);
    expect(fresherWin.readings[0]?.metrics[0]?.value).toBe("80%");

    // 3. Guarded email fallback binds Claude slot 1 (which has no explicitKeys yet) when Paseo resolved a profile UUID.
    const profileResolved = rawEntry({
      id: "claude:resolved-profile-uuid",
      sourceId: "claude",
      sourceLabel: "Claude",
      account: { label: "CLAUDE1@example.com" },
    });
    const fallbackRes = reconcileUsageEntries(parseUsageList([profileResolved]), slots);
    expect(fallbackRes.readings[0]).toMatchObject({ key: managedAccountKey("claude", "1"), accountId: "1", number: 1 });
  });
});

describe("createUsageService (CLI adapter, caching, single-account inspect patch)", () => {
  it("caches list calls, patches single-account inspect results directly without a second ls, and handles missing accounts", async () => {
    const calls: string[][] = [];
    let nowMs = 1_000_000;
    const initial = [rawEntry({ id: "codex:ws-1", sourceId: "codex" })];
    const refreshed = rawEntry({
      id: "codex:ws-1",
      sourceId: "codex",
      report: {
        status: "available",
        planLabel: "pro",
        windows: [{ id: "weekly", label: "Weekly", shortLabel: "wk", summary: true, usedPct: 88, remainingPct: 12 }],
      },
    });
    const slots: ManagedUsageSlot[] = [
      {
        provider: "codex",
        accountId: "1",
        dir: "/home/test/.codex",
        disabled: false,
        email: "alice@example.com",
        explicitKeys: new Set(["ws-1"]),
        fallbackKeys: new Set(),
      },
    ];

    const service = createUsageService({
      run: async (args) => {
        calls.push([...args]);
        if (args[1] === "inspect") return JSON.stringify(refreshed);
        return JSON.stringify(initial);
      },
      resolveSlots: async () => slots,
      now: () => nowMs,
    });

    // First list fetches; second within TTL hits cache.
    const first = await service.list();
    const second = await service.list();
    expect(calls).toEqual([["usage", "ls", "--json"]]);
    expect(first[0]?.metrics[0]?.value).toBe("73%");
    expect(second).toEqual(first);

    // Single-account refresh runs inspect and patches cache directly (no extra `usage ls`).
    const updated = await service.refresh(managedAccountKey("codex", "1"));
    expect(calls).toEqual([
      ["usage", "ls", "--json"],
      ["usage", "inspect", "codex:ws-1", "--refresh", "--json"],
    ]);
    expect(updated[0]?.metrics[0]?.value).toBe("88%");

    // Cache reflects patched reading immediately.
    const afterPatch = await service.list();
    expect(afterPatch[0]?.metrics[0]?.value).toBe("88%");
    expect(calls).toHaveLength(2);

    // Refreshing an unknown key runs one fresh list to check, then throws ACCOUNT_UNAVAILABLE_ERROR.
    await expect(service.refresh("missing-key")).rejects.toThrow(ACCOUNT_UNAVAILABLE_ERROR);

    // Cache invalidation forces next list to re-read.
    service.invalidate();
    nowMs += 1000;
    await service.list();
    expect(calls.at(-1)).toEqual(["usage", "ls", "--json"]);
  });

  it("drops stale reportIds/rawEntries on invalidate, prevents in-flight re-seeding, falls back after TTL, and replaces overlapping twins on inspect failure", async () => {
    let nowMs = 1_000_000;
    const calls: string[][] = [];
    const slots: ManagedUsageSlot[] = [
      {
        provider: "claude",
        accountId: "2",
        dir: "/home/test/.claude2",
        disabled: false,
        email: "two@example.com",
        explicitKeys: new Set(["acc-2.org-2"]),
        fallbackKeys: new Set(),
      },
    ];

    const twinBuiltin = rawEntry({
      id: "claude:acc-2.org-2",
      sourceId: "claude",
      sourceLabel: "Claude",
      successfulAt: "2026-12-23T00:38:00.000Z",
    });
    const twinMulti = rawEntry({
      id: "multi-account-claude:acc-2.org-2",
      sourceId: "multi-account-claude",
      sourceLabel: "Claude",
      successfulAt: "2026-12-23T00:38:00.000Z",
    });
    const multiFailed = rawEntry({
      id: "multi-account-claude:acc-2.org-2",
      sourceId: "multi-account-claude",
      sourceLabel: "Claude",
      successfulAt: undefined,
      report: { status: "error", error: "Rate limited" },
    });

    const slowLs: { resolve: ((v: string) => void) | null } = { resolve: null };
    let mode: "twins" | "slow" | "fresh" = "twins";

    const service = createUsageService({
      run: async (args) => {
        calls.push([...args]);
        if (args[1] === "inspect") return JSON.stringify(multiFailed);
        if (mode === "slow") {
          return await new Promise<string>((resolve) => {
            slowLs.resolve = resolve;
          });
        }
        return JSON.stringify(mode === "twins" ? [twinBuiltin, twinMulti] : [twinMulti]);
      },
      resolveSlots: async () => slots,
      now: () => nowMs,
    });

    // Load overlapping twins, then refresh slot 2 to an error -> stale built-in twin must NOT mask the error!
    await service.list();
    const afterFail = await service.refresh(managedAccountKey("claude", "2"));
    expect(afterFail[0]).toMatchObject({ status: "error", statusDetail: "Rate limited" });

    // After TTL expiry, refresh(key) must NOT patch into stale rawEntries; it re-lists first.
    nowMs += 40_000;
    mode = "fresh";
    const callsBeforeTtl = calls.length;
    await service.refresh(managedAccountKey("claude", "2"));
    expect(calls.slice(callsBeforeTtl)[0]).toEqual(["usage", "ls", "--json"]);

    // In-flight list invalidated mid-flight must NOT re-seed stale cache.
    service.invalidate();
    mode = "slow";
    const inFlight = service.list();
    service.invalidate();
    mode = "fresh";
    slowLs.resolve?.(JSON.stringify([twinBuiltin]));
    await inFlight;
    const callsBeforeNext = calls.length;
    await service.list();
    expect(calls.length).toBe(callsBeforeNext + 1);

    // Concurrent refresh(key) calls deduplicate to a single inspect invocation.
    const callsBeforeDedup = calls.length;
    await Promise.all([service.refresh(managedAccountKey("claude", "2")), service.refresh(managedAccountKey("claude", "2"))]);
    expect(calls.slice(callsBeforeDedup)).toHaveLength(1);
  });

  it("reports a clear error when Paseo CLI is missing (ENOENT)", async () => {
    const err = Object.assign(new Error("spawn paseo ENOENT"), { code: "ENOENT" });
    const service = createUsageService({
      run: async () => {
        throw err;
      },
      resolveSlots: async () => [],
    });
    await expect(service.list()).rejects.toThrow("Paseo CLI");
  });

  it("parses a single usage entry cleanly", () => {
    expect(parseUsageEntry(rawEntry())?.id).toBe("codex:acct-1");
    expect(parseUsageEntry({ invalid: true })).toBeNull();
  });
});
