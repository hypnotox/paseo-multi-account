import { describe, expect, it } from "vitest";
import { accountSettings, accountsOf, addAccount, newAccount, updateAccount } from "../shared/accounts.ts";
import { buildOverviewSections, harnessColor, visibleUsage } from "../shared/reconcile.ts";
import type { Reading } from "../shared/usage.ts";

const settings = accountSettings.schema.parse({
  colors: { claude: "green", opencode: "purple" },
  claude: { added: [{ id: "2", color: "pink", dir: "~/.claude2" }] },
});

const go: Reading = {
  key: "login",
  provider: "opencode-go",
  title: "OpenCode Go",
  number: 1,
  accountId: null,
  metrics: [],
  planLabel: null,
  status: "available",
  statusDetail: null,
  stale: false,
  refreshMode: "automatic",
  syncedAt: null,
};

describe("harness preferences", () => {
  it("uses the harness colour for new accounts, preserves individual colours and allows returning to the default", () => {
    const claude = addAccount(settings, "claude", newAccount(settings, "claude"));
    const next = accountSettings.schema.parse({ ...settings, claude });
    expect(accountsOf(next, "claude").map((a) => a.color)).toEqual(["green", "pink", "green"]);
    const reset = updateAccount(next, "claude", "2", { color: undefined, label: "Work", disabled: false });
    const changed = accountSettings.schema.parse({ ...next, claude: reset, colors: { claude: "amber" } });
    expect(accountsOf(changed, "claude").map((a) => a.color)).toEqual(["amber", "amber", "amber"]);
    expect(harnessColor(settings, "opencode-go")).toBe("purple");
  });

  it("keeps every registered harness reachable without readings and routes Go to the OpenCode switch", () => {
    const loading = buildOverviewSections({ settings, readings: [go], order: [], providerEnabled: null });
    expect(loading.find((s) => s.provider === "opencode-go")?.enabled).toBeNull();
    const providerEnabled = new Map([
      ["opencode", true],
      ["copilot", true],
      ["pi", true],
      ["omp", false],
    ]);
    const sections = buildOverviewSections({
      settings,
      readings: [go],
      order: [],
      providerEnabled,
      providerLabels: new Map([["pi", "Pi"]]),
    });
    expect(sections.filter((s) => s.provider.startsWith("opencode"))).toMatchObject([{ provider: "opencode-go", harness: "opencode" }]);
    expect(sections.find((s) => s.provider === "pi")).toMatchObject({ title: "Pi", enabled: true, readings: [] });
    expect(sections.findIndex((s) => s.provider === "opencode-go")).toBeLessThan(sections.findIndex((s) => s.provider === "copilot"));
    expect(sections.at(-1)).toMatchObject({ provider: "omp", enabled: false });
    providerEnabled.set("opencode", false);
    const disabled = buildOverviewSections({ settings, readings: [], order: [], providerEnabled });
    expect(disabled.find((s) => s.provider === "opencode")).toMatchObject({ enabled: false, harness: "opencode" });
    expect(visibleUsage([go], [go], providerEnabled, settings)).toEqual({ rows: [], pins: [] });
  });

  it("keeps a hidden standalone usage source editable without inventing a Paseo provider", () => {
    const standalone = { ...go, provider: "openrouter-host", title: "OpenRouter" };
    const hidden = accountSettings.schema.parse({ hiddenSources: ["openrouter-host"] });
    const sections = buildOverviewSections({ settings: hidden, readings: [standalone], order: [], providerEnabled: new Map() });
    expect(sections.at(-1)).toMatchObject({ provider: "openrouter-host", harness: null, enabled: false });
    expect(visibleUsage([standalone], [standalone], new Map(), hidden)).toEqual({ rows: [], pins: [] });
  });
});
