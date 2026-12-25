import { describe, expect, it } from "vitest";
import { groups, metricOrderFor, moveInOrder, usagePinSettings } from "../shared/usage.ts";
import { editDisplay, editLabels, labelColumns, labelsFor, metricLabel, usageDisplaySettings } from "../shared/usage-display.ts";

const weekly = { id: "weekly", label: "7d", fullLabel: "Rolling week" };
const balance = { id: "balance:credits", label: "cr", fullLabel: "Available funds" };

describe("usage column labels", () => {
  it("uses unmodified native full and sidebar labels, falling back only when missing", () => {
    expect(metricLabel(weekly, {})).toBe("Rolling week");
    expect(metricLabel(weekly, {}, "sidebar")).toBe("7d");
    expect(metricLabel(balance, {})).toBe("Available funds");
    expect(metricLabel(balance, {}, "sidebar")).toBe("cr");
    expect(metricLabel({ ...weekly, label: " " }, {}, "sidebar")).toBe("Rolling week");
    expect(metricLabel({ id: "3p-weekly", label: "" }, {})).toBe("3p-weekly");
    expect(metricLabel({ id: "constructor", label: "Quota" }, {})).toBe("Quota");
  });

  it("shares a trimmed override across accounts and surfaces, isolated by source and metric, and resets by clearing", () => {
    expect(usageDisplaySettings.id).toBe("display");
    expect(usageDisplaySettings.scope).toBe("host");
    expect(usageDisplaySettings.schema.parse({})).toEqual({ labels: {}, metricOrders: {} });
    const initial = { codex: { weekly: "Week" }, "opencode-go": { monthly: "Month" } };
    const labels = editLabels(initial, "opencode-go", { weekly: "  Budget  ", "balance:credits": "Left" });
    expect(usageDisplaySettings.schema.parse({ labels })).toEqual({ labels, metricOrders: {} });
    const go = labelsFor(labels, "opencode-go");
    expect(metricLabel(weekly, go)).toBe("Budget");
    expect(metricLabel({ ...weekly, label: "W", fullLabel: "Weekly limit" }, go, "sidebar")).toBe("Budget");
    expect(metricLabel(balance, go)).toBe("Left");
    expect(metricLabel({ id: "credits", label: "Raw" }, go)).toBe("Raw");
    expect(metricLabel(weekly, labelsFor(labels, "opencode"))).toBe("Rolling week");
    expect(metricLabel(weekly, labelsFor(labels, "codex"))).toBe("Week");
    expect(editLabels(labels, "opencode-go", { weekly: "", "balance:credits": "  " })).toEqual(initial);
    expect(editLabels(initial, "codex", { weekly: "" })).toEqual({ "opencode-go": { monthly: "Month" } });
  });

  it("preserves the per-account Antigravity disabled marker on native, short and custom labels", () => {
    const disabled = { id: "3p-weekly", label: "3P wk", fullLabel: "3P · Week · Disabled" };
    const custom = { "3p-weekly": "Models" };
    expect(metricLabel(disabled, {})).toBe(disabled.fullLabel);
    expect(metricLabel(disabled, {}, "sidebar")).toBe("3P wk · Disabled");
    expect(metricLabel(disabled, custom)).toBe("Models · Disabled");
    expect(metricLabel(disabled, custom, "sidebar")).toBe("Models · Disabled");
    expect(metricLabel({ ...disabled, fullLabel: "3P · Week" }, custom)).toBe("Models");
  });

  it("edits one column per ID using current reports, legacy offline pins and saved overrides, in metric order", () => {
    const { pins } = usagePinSettings.schema.parse({
      pins: [
        { key: "a", provider: "codex", title: "Codex", number: 1, metrics: [{ id: "weekly", label: "wk" }, balance] },
        { key: "b", provider: "claude", title: "Claude", number: 1, metrics: [{ id: "extra", label: "Other" }] },
      ],
    });
    const codex = groups([], pins ?? [])
      .flat()
      .find((row) => row.key === "a");
    const offline = codex?.metrics.find((m) => m.id === "weekly");
    expect(offline).toMatchObject({ label: "wk" });
    if (!offline) throw new Error("Missing offline weekly pin");
    expect(metricLabel(offline, { weekly: "Shared" }, "sidebar")).toBe("Shared");
    const rows = [
      { provider: "codex", metrics: [weekly] },
      { provider: "codex", metrics: [weekly] },
    ];
    expect(labelColumns("codex", rows, pins ?? [], { monthly: "Month" })).toEqual([weekly, { id: "monthly", label: "monthly" }, balance]);
  });
});

describe("per-source metric order", () => {
  it("saves order alongside labels, and resets just the chosen source's order", () => {
    const initial = usageDisplaySettings.schema.parse({
      labels: { codex: { weekly: "Week" } },
      metricOrders: { claude: ["weekly", "five_hour"] },
    });
    const order = moveInOrder(["weekly", balance.id], [], 1, -1);
    const saved = usageDisplaySettings.schema.parse(editDisplay(initial, "codex", {}, order));
    expect(metricOrderFor(saved.metricOrders, "codex")).toEqual([balance.id, "weekly"]);
    expect(metricOrderFor(saved.metricOrders, "constructor")).toEqual([]);
    expect(editDisplay(saved, "codex", {}, [])).toEqual(initial);
    const renamed = editDisplay(saved, "codex", { weekly: "Budget" }, null);
    expect(renamed.metricOrders).toEqual(saved.metricOrders);
    expect(renamed.labels.codex).toEqual({ weekly: "Budget" });
    expect(initial.labels.codex).toEqual({ weekly: "Week" });
  });

  it("retains a missing metric's position across moves and appends new metrics in default order", () => {
    const saved = ["weekly", "daily", balance.id];
    const moved = moveInOrder(["weekly", balance.id], saved, 0, 1);
    expect(moved).toEqual([balance.id, "daily", "weekly"]);
    const rows = [
      { provider: "custom", metrics: [weekly, { id: "monthly", label: "Month" }] },
      { provider: "custom", metrics: [balance, { id: "five_hour", label: "5h" }] },
    ];
    const columns = labelColumns("custom", rows, [], { daily: "Day" }, moved);
    expect(columns.map((m) => m.id)).toEqual([balance.id, "daily", "weekly", "five_hour", "monthly"]);
    expect(saved).toEqual(["weekly", "daily", balance.id]);
  });
});
