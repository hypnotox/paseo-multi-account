import { afterEach, describe, expect, it, vi } from "vitest";
import {
  automaticAccount,
  createAccountPublisher,
  draftSelection,
  hasProjects,
  subscribeProjects,
  workspacePreview,
} from "../client/project-accounts";
import { accountSettings, DEFAULT_SETTINGS } from "../shared/accounts";

const key = Symbol.for("paseo.better-projects.accounts.v1");
const registry = globalThis as typeof globalThis & {
  [key]?: { accounts: Map<string, unknown>; projects: Map<string, symbol>; listeners: Set<() => void> };
};

const settings = accountSettings.schema.parse({
  claude: {
    primaryLabel: "Office",
    added: [
      { id: "2", color: "blue", dir: "~/second" },
      { id: "3", color: "pink", dir: "~/third", disabled: true },
    ],
  },
  codex: { primaryDisabled: true },
});

afterEach(() => {
  delete registry[key];
});

describe("Better Projects client registry", () => {
  it("publishes only enabled provider, number and display name, independent of load order and host", async () => {
    const first = createAccountPublisher(async () => "one");
    await first.publish(settings);
    const bridge = registry[key];
    if (!bridge) throw new Error("Missing registry");
    expect(bridge.accounts.get("one")).toEqual([
      { provider: "claude", id: "1", label: "Office" },
      { provider: "claude", id: "2", label: "Account 2" },
      { provider: "antigravity", id: "1", label: "Account 1" },
    ]);
    const notify = vi.fn();
    bridge.listeners.add(notify);
    bridge.projects.set("two", Symbol());
    expect(hasProjects("one")).toBe(false);
    expect(hasProjects("two")).toBe(true);
    const second = createAccountPublisher(async () => "two");
    await second.publish(DEFAULT_SETTINGS);
    expect(bridge.accounts.get("two")).toContainEqual({ provider: "codex", id: "1", label: "Account 1" });
    await second.publish(settings);
    expect(bridge.accounts.get("two")).toEqual(bridge.accounts.get("one"));
    second.dispose();
    expect(bridge.accounts.has("two")).toBe(false);
    expect(bridge.accounts.has("one")).toBe(true);
    expect(bridge.projects.has("two")).toBe(true);
    expect(notify).toHaveBeenCalledTimes(3);
    first.dispose();
  });

  it("observes a registry created by Better Projects and leaves a replacement publisher intact", async () => {
    const bridge = { accounts: new Map(), projects: new Map([["one", Symbol()]]), listeners: new Set<() => void>() };
    registry[key] = bridge;
    expect(hasProjects("one")).toBe(true);
    expect(workspacePreview("one")).toBeUndefined();
    const onChange = vi.fn();
    const unsubscribe = subscribeProjects(onChange);
    const old = createAccountPublisher(async () => "one");
    await old.publish(DEFAULT_SETTINGS);
    const current = createAccountPublisher(async () => "one");
    await current.publish(settings);
    old.dispose();
    expect(bridge.accounts.get("one")).toContainEqual({ provider: "claude", id: "1", label: "Office" });
    expect(onChange).toHaveBeenCalledTimes(2);
    unsubscribe();
    current.dispose();
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(bridge.accounts.size).toBe(0);
  });

  it("never republishes a disposed subscription after resolving the host", async () => {
    const publisher = createAccountPublisher(async () => "one");
    const update = publisher.publish(settings);
    publisher.dispose();
    await update;
    expect(registry[key]?.accounts.has("one")).toBeFalsy();
  });
});

describe("draft account picker", () => {
  it("previews only a single ready form on the chosen host and follows project changes", () => {
    const bridge = { accounts: new Map(), projects: new Map([["one", Symbol()]]), listeners: new Set<() => void>(), previews: new Map() };
    registry[key] = bridge;
    const owner = Symbol();
    const preview = { host: "one", ready: true, provider: "claude", id: "2" };
    bridge.previews.set(owner, preview);
    expect(workspacePreview("one")).toBe(preview);
    expect(workspacePreview("two")).toBeUndefined();
    bridge.previews.set(owner, { ...preview, id: "1" });
    expect(workspacePreview("one")?.id).toBe("1");
    const other = Symbol();
    bridge.previews.set(other, preview);
    expect(workspacePreview("one")).toBeUndefined();
    bridge.previews.set(other, { host: "one", ready: false });
    expect(workspacePreview("one")).toBeUndefined();
    bridge.previews.delete(owner);
    expect(workspacePreview("one")).toBeUndefined();
  });

  it("keeps automatic separate from a pick and suppresses uncertain predictions", () => {
    const preview = { host: "one", ready: true, provider: "claude", id: "2" };
    const resolve = (hint?: typeof preview, metadata = {}) => automaticAccount(settings, "claude", hint, metadata)?.id;
    expect(resolve(preview)).toBe("2");
    expect(draftSelection(settings, "claude", null, true).patch("2")).toEqual({ claudeAccount: "2" });
    expect(resolve({ ...preview, id: "3" })).toBe("1");
    expect(resolve({ ...preview, id: "9" })).toBe("1");
    expect(automaticAccount(settings, "claude", { host: "one", ready: true }, {})?.id).toBe("1");
    expect(resolve({ ...preview, provider: "codex" })).toBeUndefined();
    expect(resolve()).toBeUndefined();
    expect(resolve(preview, { "paseo-continuity.predecessor": "source" })).toBeUndefined();
  });

  it("shows Automatic on a project host and can explicitly pick the global default or clear it", () => {
    const automatic = draftSelection(settings, "claude", null, true);
    expect(automatic.current).toBeNull();
    expect(automatic.patch("1")).toEqual({ claudeAccount: "1" });
    const explicit = draftSelection(settings, "claude", "1", true);
    expect(explicit.current?.id).toBe("1");
    expect(explicit.patch(null)).toEqual({ claudeAccount: null });
    expect(draftSelection(settings, "claude", "3", true).current).toBeNull();
    expect(draftSelection(settings, "claude", "9", true).patch(null)).toEqual({ claudeAccount: null });
  });

  it("keeps the enabled default selected standalone", () => {
    const draft = draftSelection(settings, "claude", null, false);
    expect(draft.current?.id).toBe("1");
    expect(draft.patch("1")).toBeNull();
    expect(draft.patch("2")).toEqual({ claudeAccount: "2" });
  });
});
