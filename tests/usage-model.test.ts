import { describe, expect, it } from "vitest";
import { type AccountSettings, accountSettings, DEFAULT_SETTINGS } from "../shared/accounts.ts";
import {
  buildOverviewSections,
  managedAccountKey,
  managedSlotNumbers,
  parseManagedAccountKey,
  pruneAccountPinsWithRetry,
  pruneManagedAccountPins,
  readingDisplayName,
  resolveReadingAccount,
  visibleUsage,
} from "../shared/reconcile.ts";
import {
  arrange,
  choicesFor,
  compareMetricOrder,
  defaultPins,
  displayPlanBadge,
  formatReset,
  groups,
  moveAccount,
  ordered,
  type Reading,
  type ReadingMetric,
  sidebarSettings,
  statusCaption,
  syncAge,
  togglePin,
  usagePinSettings,
} from "../shared/usage.ts";

function metric(id: string, overrides: Partial<ReadingMetric> = {}): ReadingMetric {
  return {
    id,
    kind: id.startsWith("balance:") ? "balance" : "window",
    label: id,
    value: "0%",
    percent: id.startsWith("balance:") ? null : 0,
    reset: null,
    summary: id === "five_hour" || id === "weekly" || id === "gemini-weekly",
    ...overrides,
  };
}

function reading(overrides: Partial<Reading> & { key: string; provider: string; number: number }): Reading {
  return {
    title: `${overrides.provider.charAt(0).toUpperCase()}${overrides.provider.slice(1)}`,
    accountId: null,
    syncedAt: "2026-12-23T12:00:00.000Z",
    stale: false,
    status: "available",
    refreshMode: "automatic",
    planLabel: null,
    statusDetail: null,
    metrics: [metric("weekly"), metric("five_hour")],
    ...overrides,
  };
}

function managedReading(provider: "claude" | "antigravity" | "codex", id: string, overrides: Partial<Reading> = {}): Reading {
  return reading({
    key: managedAccountKey(provider, id),
    provider,
    number: Number(id),
    accountId: id,
    ...overrides,
  });
}

describe("usage settings schemas", () => {
  it("defaults host pins to null and empty order, and device sidebar to open", () => {
    expect(usagePinSettings.scope).toBe("host");
    expect(usagePinSettings.schema.parse({})).toEqual({ pins: null, order: [] });
    expect(sidebarSettings.scope).toBe("device");
    expect(sidebarSettings.schema.parse({})).toEqual({ open: true });
    expect(sidebarSettings.schema.parse({ open: false })).toEqual({ open: false });
  });
});

describe("defaultPins (generic summary selection)", () => {
  it("selects summary windows for all available readings without provider or count caps", () => {
    const rows = [
      managedReading("claude", "1"),
      managedReading("claude", "2"),
      managedReading("claude", "3"),
      reading({
        key: "copilot1",
        provider: "copilot",
        title: "Copilot",
        number: 1,
        metrics: [
          metric("monthly", { label: "mo", summary: true, value: "42%", percent: 42 }),
          metric("extra", { label: "extra", summary: false, value: "5%", percent: 5 }),
        ],
      }),
    ];

    const pins = defaultPins(rows);
    expect(pins.map((p) => p.key)).toEqual([
      managedAccountKey("claude", "1"),
      managedAccountKey("claude", "2"),
      managedAccountKey("claude", "3"),
      "copilot1",
    ]);
    expect(pins[0]?.metrics.map((m) => m.id)).toEqual(["five_hour", "weekly"]);
    expect(pins[3]?.metrics.map((m) => m.id)).toEqual(["monthly"]);
  });

  it("falls back to known windows when summary flags are absent and handles unfetched manual sources", () => {
    const unfetchedAg = managedReading("antigravity", "1", {
      status: "not_fetched",
      refreshMode: "manual",
      stale: true,
      syncedAt: null,
      metrics: [],
    });
    const customNoSummary = reading({
      key: "custom1",
      provider: "custom",
      title: "Custom",
      number: 1,
      metrics: [metric("quota", { label: "quota", summary: false, value: "10%", percent: 10 })],
    });

    const pins = defaultPins([unfetchedAg, customNoSummary]);
    expect(pins.find((p) => p.key === unfetchedAg.key)?.metrics.map((m) => m.id)).toEqual(["gemini-weekly"]);
    expect(pins.find((p) => p.key === "custom1")?.metrics.map((m) => m.id)).toEqual(["quota"]);
  });
});

describe("ordering, grouping, and pin toggling", () => {
  it("uses only metric IDs for period ordering, regardless of the labels reported by Paseo", () => {
    const metrics = [
      metric("monthly", { label: "5h" }),
      metric("weekly", { label: "day" }),
      metric("five_hour", { label: "wk" }),
      metric("daily", { label: "mo" }),
    ];
    expect(metrics.sort(compareMetricOrder).map((m) => m.id)).toEqual(["five_hour", "daily", "weekly", "monthly"]);
  });

  it("retains native labels in default and toggled pins offline, without saving quota details", () => {
    const native = { id: "weekly", label: "7d", fullLabel: "Rolling week" };
    const live = metric("weekly", native);
    const row = managedReading("codex", "1", { metrics: [live] });
    const pins = defaultPins([row]);
    expect(pins[0]?.metrics).toEqual([native]);
    expect(choicesFor(row, []).find((m) => m.id === "weekly")).toEqual(native);
    const saved = usagePinSettings.schema.parse({ pins: togglePin([], row, live) });
    expect(saved.pins?.[0]?.metrics).toEqual([native]);
    expect(groups([], saved.pins ?? [])[0]?.[0]?.metrics[0]).toMatchObject({ ...native, value: "—" });
    const offline = { ...row, metrics: [] };
    expect(choicesFor(offline, [native])).toEqual([{ id: "five_hour", label: "five_hour" }, native]);
    expect(defaultPins([offline])[0]?.metrics).toEqual([{ id: "weekly", label: "weekly" }]);
  });

  it("orders short windows first, Gemini before 3P, and balances last consistently", () => {
    const ag = managedReading("antigravity", "1", {
      metrics: [
        metric("balance:credits", { label: "Credits", summary: false }),
        metric("3p-weekly", { label: "3P wk", summary: false }),
        metric("gemini-weekly", { label: "wk", summary: true }),
        metric("3p-5h", { label: "3P 5h", summary: false }),
        metric("gemini-5h", { label: "5h", summary: true }),
      ],
    });

    expect(choicesFor(ag, []).map((c) => c.id)).toEqual(["gemini-5h", "gemini-weekly", "3p-5h", "3p-weekly", "balance:credits"]);

    const pins = [
      {
        key: ag.key,
        provider: ag.provider,
        title: ag.title,
        number: ag.number,
        metrics: [
          { id: "balance:credits", label: "Credits" },
          { id: "3p-weekly", label: "3P wk" },
          { id: "gemini-weekly", label: "wk" },
          { id: "gemini-5h", label: "5h" },
        ],
      },
    ];
    expect(groups([ag], pins)[0]?.[0]?.metrics.map((m) => m.id)).toEqual(["gemini-5h", "gemini-weekly", "3p-weekly", "balance:credits"]);
  });

  it("orders chips and pinned metrics per harness across live and offline accounts without changing pins", () => {
    const first = managedReading("codex", "1");
    const second = managedReading("codex", "2");
    const claude = managedReading("claude", "1");
    const pins = defaultPins([first, second, claude]);
    const custom = ["weekly", "five_hour"];
    const standard = ["five_hour", "weekly"];
    const sidebar = groups([first, claude], pins, [second.key, claude.key, first.key], { codex: custom }).flat();
    expect(sidebar.map((r) => r.key)).toEqual([second.key, claude.key, first.key]);
    expect(sidebar.map((r) => r.metrics.map((m) => m.id))).toEqual([custom, standard, custom]);
    expect(choicesFor(first, [], custom).map((m) => m.id)).toEqual(custom);
    expect(pins.map((pin) => pin.metrics.map((m) => m.id))).toEqual([standard, standard, standard]);
  });

  it("keeps sidebar order including split providers, preserves hidden positions on move, and supports empty pins", () => {
    const c1 = managedReading("codex", "1");
    const c2 = managedReading("codex", "2");
    const cl1 = managedReading("claude", "1");
    const rows = [c1, c2, cl1];
    const pins = defaultPins(rows);

    const moved = moveAccount(rows, [], 1, 1);
    expect(moved).toEqual([c1.key, cl1.key, c2.key]);
    expect(groups(rows, pins, moved).map((g) => g.map((r) => r.key))).toEqual([[c1.key], [cl1.key], [c2.key]]);

    // Moving around an offline hidden entry preserves its slot in the saved order.
    const previous = [c2.key, "offline-key", c1.key];
    expect(moveAccount(ordered(rows, previous), previous, 0, 1)).toEqual([c1.key, "offline-key", c2.key, cl1.key]);

    // Toggling off the last metric removes the account from pins cleanly.
    const single = togglePin([], c1, { id: "weekly", label: "wk" });
    expect(single).toHaveLength(1);
    expect(togglePin(single, c1, { id: "weekly", label: "wk" })).toEqual([]);
  });

  it("reserves configured managed slot numbers (even without readings) and preserves live bumped numbers in groups()", () => {
    const cfg = accountSettings.schema.parse({
      claude: {
        added: [
          { id: "2", color: "blue", dir: "~/.claude2" },
          { id: "3", color: "green", dir: "~/.claude3" },
        ],
      },
    });
    // Account 2 has a live reading, Account 3 is configured without a reading yet.
    const managedTwo = managedReading("claude", "2");
    const unmanagedA = reading({ key: "u1", provider: "opencode-go", title: "OpenCode Go", number: 1 });
    const unmanagedB = reading({ key: "u2", provider: "opencode-go", title: "OpenCode Go", number: 1 });
    const unmanagedClaude = reading({ key: "pi-claude", provider: "claude", title: "Claude", number: 1 });
    const saved = [
      { key: "u2", provider: "opencode-go", title: "OpenCode Go", number: 1, metrics: [{ id: "weekly", label: "wk" }] },
      { key: managedTwo.key, provider: "claude", title: "Claude", number: 2, metrics: [{ id: "weekly", label: "wk" }] },
      { key: "pi-claude", provider: "claude", title: "Claude", number: 2, metrics: [{ id: "weekly", label: "wk" }] },
    ];

    const arranged = arrange([managedTwo, unmanagedA, unmanagedB, unmanagedClaude], saved, managedSlotNumbers(cfg));
    expect(arranged.find((r) => r.key === managedTwo.key)?.number).toBe(2);
    // Bumped past BOTH managed Account 2 (with reading) AND configured Account 3 (without reading) -> #4!
    expect(arranged.find((r) => r.key === "pi-claude")?.number).toBe(4);
    expect(arranged.find((r) => r.key === "u2")?.number).toBe(1);
    expect(arranged.find((r) => r.key === "u1")?.number).toBe(2);

    // Sidebar `groups()` MUST preserve live arranged numbers ([2, 4]) instead of reverting to stale pin number 2!
    const sidebarClaude = groups(arranged, saved).find((g) => g[0]?.provider === "claude");
    expect(sidebarClaude?.map((r) => r.number)).toEqual([2, 4]);
  });
});

describe("managed account reconciliation and visibility", () => {
  const settings: AccountSettings = accountSettings.schema.parse({
    claude: {
      defaultAccount: "2",
      primaryLabel: "Personal",
      primaryColor: "orange",
      added: [
        { id: "2", label: "Work", color: "blue", dir: "~/.claude2" },
        { id: "3", label: "Disabled", color: "green", dir: "~/.claude3", disabled: true },
      ],
    },
    codex: {
      added: [{ id: "2", color: "purple", dir: "~/.codex2" }],
    },
  });

  it("parses managed slot keys and resolves reactive account metadata on the client", () => {
    const key = managedAccountKey("claude", "2");
    expect(parseManagedAccountKey(key)).toEqual({ provider: "claude", accountId: "2" });
    expect(parseManagedAccountKey("abcdef1234567890abcdef12")).toBeNull();

    const r = managedReading("claude", "2");
    const resolved = resolveReadingAccount(r, settings);
    expect(resolved).toMatchObject({ id: "2", label: "Work", color: "blue", disabled: false });
    expect(readingDisplayName(r, settings)).toBe("Claude · Work");
    expect(readingDisplayName(reading({ key: "op1", provider: "opencode-go", title: "OpenCode Go", number: 1 }), settings)).toBe(
      "OpenCode Go #1",
    );
    expect(resolveReadingAccount(reading({ key: "op1", provider: "opencode-go", number: 1 }), settings)).toBeNull();
  });

  it("hides disabled providers, soft-disabled managed accounts, and removed managed slots without corrupting saved pins", () => {
    const cl1 = managedReading("claude", "1");
    const cl2 = managedReading("claude", "2");
    const cl3Disabled = managedReading("claude", "3");
    const removedSlot = managedReading("claude", "4");
    const op = reading({ key: "op1", provider: "opencode-go", title: "OpenCode Go", number: 1 });

    // Server already omits soft-disabled cl3Disabled and removedSlot, but pins.json still holds their keys.
    const allPins = defaultPins([cl1, cl2, cl3Disabled, removedSlot, op]);
    const liveRows = [cl1, cl2, op];

    const visible = visibleUsage(liveRows, allPins, new Map([["opencode", false]]), settings);
    expect(visible.rows.map((r) => r.key)).toEqual([cl1.key, cl2.key]);
    // Both soft-disabled cl3 and removed cl4 are filtered out of visible pins so they never show as phantom Offline rows.
    expect(visible.pins.map((p) => p.key)).toEqual([cl1.key, cl2.key]);

    // Re-enabling opencode restores its pin from allPins without losing it.
    const restored = visibleUsage(liveRows, allPins, new Map([["opencode", true]]), settings);
    expect(restored.pins.map((p) => p.key)).toEqual([cl1.key, cl2.key, "op1"]);
  });

  it("prunes pins and order entries reliably with conflict retries and reports persistent errors", async () => {
    const k1 = managedAccountKey("claude", "1");
    const k2 = managedAccountKey("claude", "2");
    const allPins = defaultPins([managedReading("claude", "1"), managedReading("claude", "2")]);
    const pruned = pruneManagedAccountPins({ pins: allPins, order: [k2, "op1", k1] }, "claude", "2");
    expect(pruned.pins?.map((p) => p.key)).toEqual([k1]);
    expect(pruned.order).toEqual(["op1", k1]);

    // Retries on revision conflict from concurrent device edit and succeeds on attempt 2.
    let reads = 0;
    let writes = 0;
    let stored = { pins: allPins, order: [k2, "op1", k1] };
    const retried = await pruneAccountPinsWithRetry({
      provider: "claude",
      accountId: "2",
      read: async () => ({ status: "ready", revision: String(++reads), values: stored }),
      write: async ({ revision, values }) => {
        writes += 1;
        if (revision === "1") return { status: "conflict", error: "revision mismatch" };
        stored = { pins: values.pins ?? [], order: values.order };
        return { status: "saved", revision: "3", values };
      },
    });
    expect(retried).toEqual({ ok: true });
    expect(reads).toBe(2);
    expect(writes).toBe(2);
    expect(stored.order).toEqual(["op1", k1]);

    // Skips write when slot is already absent (no-op).
    let extraWrites = 0;
    const noop = await pruneAccountPinsWithRetry({
      provider: "claude",
      accountId: "2",
      read: async () => ({ status: "ready", revision: "3", values: stored }),
      write: async () => {
        extraWrites += 1;
        return { status: "saved", revision: "4", values: stored };
      },
    });
    expect(noop).toEqual({ ok: true });
    expect(extraWrites).toBe(0);

    // Reports persistent conflict failure after exhausting retries.
    const failed = await pruneAccountPinsWithRetry({
      provider: "claude",
      accountId: "1",
      maxAttempts: 2,
      read: async () => ({ status: "ready", revision: "1", values: stored }),
      write: async () => ({ status: "conflict", error: "busy" }),
    });
    expect(failed.ok).toBe(false);
  });

  it("builds Overview sections in Configure order, appends unmanaged logins under managed providers, and puts disabled providers last", () => {
    const codex1 = managedReading("codex", "1");
    const codex2 = managedReading("codex", "2");
    const codexPi = reading({ key: "pi-codex", provider: "codex", title: "Codex", number: 3, accountId: null });
    const claude1 = managedReading("claude", "1");
    const op = reading({ key: "op1", provider: "opencode-go", title: "OpenCode Go", number: 1 });

    const sections = buildOverviewSections({
      settings,
      readings: [codex1, codex2, codexPi, claude1, op],
      order: [codex2.key, op.key, claude1.key],
      providerEnabled: new Map([
        ["claude", true],
        ["codex", true],
        ["antigravity", false],
        ["opencode", true],
      ]),
    });

    // Enabled sections follow Configure order (codex -> opencode-go -> claude), disabled managed provider (antigravity) at end.
    expect(sections.map((s) => [s.provider, s.kind, s.enabled])).toEqual([
      ["codex", "managed", true],
      ["opencode-go", "unmanaged", true],
      ["claude", "managed", true],
      ["antigravity", "managed", false],
    ]);

    // Inside codex: configured accounts follow order (2 then 1), followed by unmatched unmanaged reading (pi-codex).
    const codexSection = sections[0];
    if (codexSection?.kind !== "managed") throw new Error("expected managed");
    expect(codexSection.accounts.map((a) => a.id)).toEqual(["2", "1"]);
    expect(codexSection.extraReadings.map((r) => r.key)).toEqual(["pi-codex"]);

    // Inside claude: includes configured accounts 1, 2 (even without reading yet), and disabled 3.
    const claudeSection = sections[2];
    if (claudeSection?.kind !== "managed") throw new Error("expected managed");
    expect(claudeSection.accounts.map((a) => a.id)).toEqual(["1", "2", "3"]);
  });

  it("handles default empty settings cleanly when building Overview sections", () => {
    const sections = buildOverviewSections({
      settings: DEFAULT_SETTINGS,
      readings: [],
      order: [],
      providerEnabled: null,
    });
    expect(sections.map((s) => s.provider)).toEqual(["claude", "antigravity", "codex"]);
  });
});

describe("formatting helpers", () => {
  it("formats plan badges, sync age, reset times, and status captions", () => {
    expect(displayPlanBadge("Codex", "pro")).toBe("Pro");
    expect(displayPlanBadge("OpenCode Go", "Go")).toBeNull();

    const now = Date.parse("2026-12-23T12:00:00Z");
    expect(syncAge("2026-12-23T11:45:00Z", now).short).toBe("15m");
    expect(syncAge("2026-12-23T12:00:05Z", now).short).toBe("now");
    expect(syncAge(null, now).short).toBe("—");

    const localNow = new Date(2026, 11, 23, 2, 0, 0).getTime();
    const today = formatReset(new Date(2026, 11, 23, 6, 32, 0).toISOString(), localNow);
    const future = formatReset(new Date(2026, 11, 27, 6, 32, 0).toISOString(), localNow);
    expect(today).toContain("06:32");
    expect(today).not.toContain("23");
    expect(future).toContain("06:32");
    expect(future).toContain("27");
    expect(formatReset("invalid", localNow)).toBeNull();

    expect(statusCaption({ status: "not_fetched", refreshMode: "manual", statusDetail: null, stale: true, metrics: [] })).toBe(
      "Manual refresh — press reload",
    );
    expect(
      statusCaption({
        status: "error",
        refreshMode: "automatic",
        statusDetail: "Rate limited",
        stale: true,
        metrics: [metric("weekly", { value: "73%", percent: 73 })],
      }),
    ).toBe("Previous reading · Rate limited");
    expect(statusCaption({ status: "available", refreshMode: "automatic", statusDetail: null, stale: false, metrics: [] })).toBeNull();
  });
});
