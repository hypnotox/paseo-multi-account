import { lstatSync, mkdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { UsageSourceRegistration } from "@getpaseo/plugin/server/usage";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import contribute from "../index.server.ts";
import {
  type AccountSettings,
  accountInfoRpc,
  accountSettings,
  accountSettingsFeed,
  CLAUDE_USAGE_SOURCE,
  CODEX_USAGE_SOURCE,
} from "../shared/accounts.ts";
import { cardDirs, codexCardDirs, isolateLogins, signInClaude, signInCodex, tempDir } from "./helpers.ts";

const temp = tempDir();
/** The temporary home directory: every account directory of a test lives under it. */
const home = (...path: string[]) => join(temp.dir, ...path);

type Handler = (input: never, context: never) => unknown;

/** Claude with account 2 in `~/.claude2` and account 3 elsewhere, Antigravity and Codex with account 2. */
const configured = (): AccountSettings =>
  accountSettings.schema.parse({
    claude: {
      added: [
        { id: "2", color: "blue", dir: "~/.claude2" },
        { id: "3", color: "pink", dir: home("elsewhere", "claude-three") },
      ],
    },
    antigravity: { added: [{ id: "2", color: "blue", dir: "~/.gemini2" }] },
    codex: { added: [{ id: "2", color: "blue", dir: "~/.codex2" }] },
  });

let stops: (() => void)[] = [];

beforeEach(() => {
  isolateLogins(temp.dir);
  // The plugin mirrors into directories under the home directory: never run it on the real one.
  if (homedir() !== temp.dir) throw new Error("the home directory is not the test's temporary directory");
  vi.spyOn(console, "warn").mockImplementation(() => {});
  // The primary logins: Claude's directory and profile, and agy's data directory.
  mkdirSync(home(".claude", "plugins"), { recursive: true });
  writeFileSync(home(".claude", "settings.json"), "{}");
  writeFileSync(home(".claude", "plugins", "installed_plugins.json"), "{}");
  writeFileSync(home(".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "one@example.com" }, theme: "dark" }));
  mkdirSync(home(".gemini", "antigravity-cli", "conversations"), { recursive: true });
  signInCodex(home(".codex"), "codex-one@example.com");
  writeFileSync(home(".codex", "config.toml"), "");
});

afterEach(() => {
  for (const stop of stops) stop();
  stops = [];
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** Lets work the plugin starts without awaiting it, such as the mirror at start, finish. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

/** Starts the plugin on a stand-in for Paseo's server context. */
function start(initial: AccountSettings) {
  const handlers = new Map<string, Handler>();
  const hooks = new Map<string, Handler>();
  const usageSources = new Map<string, UsageSourceRegistration>();
  let current = initial;
  let listener: ((state: unknown) => unknown) | null = null;
  const state = () => ({ status: "ready", revision: "1", values: current });
  const server = {
    handle: (contract: { name: string }, handler: Handler) => handlers.set(contract.name, handler),
    registerSettings: () => ({
      read: async () => state(),
      subscribe: (next: (state: unknown) => unknown) => {
        listener = next;
        return () => {};
      },
    }),
    registerUsageSource: (source: UsageSourceRegistration) => usageSources.set(source.id, source),
    addHook: (name: string, handler: Handler) => {
      hooks.set(name, handler);
      return () => hooks.delete(name);
    },
  };
  stops.push(contribute(server as unknown as PluginServerContext));

  /** Agent metadata by id, as the plugin reads and writes it through Paseo. */
  const metadata = new Map<string, Record<string, unknown>>();
  const paseo = {
    agents: {
      ref: (id: string) => ({
        refresh: async () => ({ agent: { metadata: metadata.get(id) ?? {} } }),
        setMetadata: async (patch: Record<string, unknown>) => void metadata.set(id, { ...metadata.get(id), ...patch }),
      }),
    },
  };
  const hook = async <T>(name: string, payload: unknown) => (await hooks.get(name)?.(payload as never, { paseo } as never)) as T;

  return {
    metadata,
    hook,
    /** Opens a session and returns what the plugin made of the request. */
    open: (request: { provider: string; metadata?: Record<string, unknown>; env?: Record<string, string>; purpose?: string }) =>
      hook<{ env: Record<string, string>; wrap?: readonly string[] } | undefined>("agent.open.before", {
        request: { agentId: "agent-1", purpose: "interactive", metadata: {}, env: {}, ...request },
      }),
    /** The directories of the added Claude accounts' cards in a host-wide usage listing. */
    async claudeCards() {
      // The source waits a moment for the other calls of Paseo's listing pass; the test skips that wait.
      vi.useFakeTimers({ toFake: ["setTimeout"] });
      const listing = usageSources.get(CLAUDE_USAGE_SOURCE)?.discover({ kind: "global" });
      await vi.runAllTimersAsync();
      vi.useRealTimers();
      return cardDirs((await listing) ?? []);
    },
    /** The directories of the added Codex accounts' cards in a host-wide usage listing. */
    async codexCards() {
      vi.useFakeTimers({ toFake: ["setTimeout"] });
      const listing = usageSources.get(CODEX_USAGE_SOURCE)?.discover({ kind: "global" });
      await vi.runAllTimersAsync();
      vi.useRealTimers();
      return codexCardDirs((await listing) ?? []);
    },
    info: (provider: string, withUsage = false) =>
      handlers.get(accountInfoRpc.name)?.({ provider, withUsage } as never, {} as never) as Promise<{
        accounts: { id: string; email: string | null; usage?: unknown; signIn: string | null; blocked: boolean; issues: string[] }[];
      }>,
    /** Subscribes to the settings feed the way Paseo does: a handler's settled promise closes the subscription. */
    async feed(onEvent: (values: AccountSettings) => void) {
      let open = true;
      const push = async (values: AccountSettings) => {
        if (open) onEvent(values);
      };
      const result = handlers.get(accountSettingsFeed.name)?.({} as never, { push, signal: new AbortController().signal } as never);
      if (result instanceof Promise) void result.finally(() => (open = false));
      await settle();
    },
    async change(next: AccountSettings) {
      current = next;
      await listener?.(state());
    },
  };
}

const linkTarget = (path: string) => (lstatSync(path).isSymbolicLink() ? readlinkSync(path) : null);

describe("opening a Claude session", () => {
  it("on an added account mirrors the primary and points Claude Code at the account's directory", async () => {
    const { open } = start(configured());
    const result = await open({ provider: "claude", metadata: { claudeAccount: "3" } });

    const dir = home("elsewhere", "claude-three");
    expect(result?.env.CLAUDE_CONFIG_DIR).toBe(dir);
    expect(linkTarget(join(dir, "settings.json"))).toBe(home(".claude", "settings.json"));
    expect(linkTarget(join(dir, "projects"))).toBe(home(".claude", "projects"));
  });

  it("on the primary account leaves the environment alone, except for an added account's directory it inherited", async () => {
    const { open } = start(configured());
    const own = await open({ provider: "claude", metadata: { claudeAccount: "1" }, env: { CLAUDE_CONFIG_DIR: "/custom", KEEP: "1" } });
    expect(own?.env).toEqual({ CLAUDE_CONFIG_DIR: "/custom", KEEP: "1" });

    const inherited = await open({ provider: "claude", metadata: { claudeAccount: "1" }, env: { CLAUDE_CONFIG_DIR: home(".claude2") } });
    expect(inherited?.env).toEqual({});
  });

  it("uses the default account without a record, and when the recorded account is gone", async () => {
    const settings = configured();
    settings.claude.defaultAccount = "2";
    const { open } = start(settings);
    expect((await open({ provider: "claude" }))?.env.CLAUDE_CONFIG_DIR).toBe(home(".claude2"));
    expect(console.warn).not.toHaveBeenCalledWith(expect.stringContaining("not configured"));
    expect((await open({ provider: "claude", metadata: { claudeAccount: "9" } }))?.env.CLAUDE_CONFIG_DIR).toBe(home(".claude2"));
    // Running on another login than recorded is logged.
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("account 9, which is not configured"));
  });

  it("still opens on the account when its directory cannot be mirrored", async () => {
    // A file where the account directory's parent belongs.
    writeFileSync(home("elsewhere"), "in the way");
    const { open } = start(configured());

    const result = await open({ provider: "claude", metadata: { claudeAccount: "3" } });

    expect(result?.env.CLAUDE_CONFIG_DIR).toBe(home("elsewhere", "claude-three"));
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining(home("elsewhere", "claude-three")));
  });

  it("refuses to open an account that overlaps the primary, including for history", async () => {
    const base = configured();
    const settings = {
      ...base,
      claude: { ...base.claude, added: base.claude.added.map((a) => (a.id === "2" ? { ...a, dir: "~/.claude/work" } : a)) },
    };
    const { info, open } = start(settings);

    for (const purpose of ["interactive", "history"]) {
      await expect(open({ provider: "claude", metadata: { claudeAccount: "2" }, purpose })).rejects.toThrow("overlaps");
    }
    const { accounts } = await info("claude");
    expect(accounts[1]).toMatchObject({ signIn: null, blocked: true, issues: [expect.stringContaining("overlaps")] });
    expect(() => lstatSync(home(".claude", "work"))).toThrow();
  });

  it("leaves other providers alone", async () => {
    const { open } = start(configured());
    expect(await open({ provider: "opencode", metadata: { claudeAccount: "2" } })).toBeUndefined();
  });
});

describe("opening a Codex session", () => {
  it("on an added account mirrors the primary and sets CODEX_HOME and CODEX_SQLITE_HOME", async () => {
    const { open } = start(configured());
    const result = await open({ provider: "codex", metadata: { codexAccount: "2" } });

    const dir = home(".codex2");
    expect(result?.env).toEqual({ CODEX_HOME: dir, CODEX_SQLITE_HOME: home(".codex") });
    expect(result?.wrap).toEqual(expect.arrayContaining(["/bin/sh", home(".codex")]));
    expect(linkTarget(join(dir, "config.toml"))).toBe(home(".codex", "config.toml"));
    expect(linkTarget(join(dir, "sessions"))).toBe(home(".codex", "sessions"));
  });

  it("on the primary account clears inherited added-account overrides and keeps custom values", async () => {
    const { open } = start(configured());
    const inherited = await open({
      provider: "codex",
      metadata: { codexAccount: "1" },
      env: { CODEX_HOME: home(".codex2"), CODEX_SQLITE_HOME: home(".codex") },
    });
    expect(inherited?.env).toEqual({});

    const custom = await open({
      provider: "codex",
      metadata: { codexAccount: "1" },
      env: { CODEX_HOME: "/custom", CODEX_SQLITE_HOME: "/custom/sqlite" },
    });
    expect(custom?.env).toEqual({ CODEX_HOME: "/custom", CODEX_SQLITE_HOME: "/custom/sqlite" });
  });

  it("inherits the predecessor's account on a paseo-continuity handoff", async () => {
    const { hook, metadata } = start(configured());
    metadata.set("old", { codexAccount: "2" });

    const request = { config: { provider: "codex/gpt-5.4" }, metadata: { "paseo-continuity.predecessor": "old" } };
    const result = await hook<{ metadata: Record<string, unknown> }>("agent.create.before", { request });

    expect(result.metadata.codexAccount).toBe("2");
  });
});

describe("opening an Antigravity session", () => {
  it("on an added account wraps the launch with its data directory and makes agy sign in from the token file", async () => {
    const { open } = start(configured());
    const result = await open({ provider: "antigravity", metadata: { antigravityAccount: "2" } });

    expect(result?.env.SSH_CONNECTION).toBeTruthy();
    expect(result?.wrap?.at(-1)).toBe(home(".gemini2"));
    expect(linkTarget(home(".gemini2", "antigravity-cli", "conversations"))).toBe(home(".gemini", "antigravity-cli", "conversations"));
  });

  it("on the primary account removes the sign-in marker an added account's launch set, and no other SSH connection", async () => {
    const { open } = start(configured());
    const marker = (await open({ provider: "antigravity", metadata: { antigravityAccount: "2" } }))?.env.SSH_CONNECTION ?? "";

    expect((await open({ provider: "antigravity", env: { SSH_CONNECTION: marker } }))?.env).toEqual({});
    const real = await open({ provider: "antigravity", env: { SSH_CONNECTION: "10.0.0.2 50000 10.0.0.1 22" } });
    expect(real?.env.SSH_CONNECTION).toBe("10.0.0.2 50000 10.0.0.1 22");
    expect(real?.wrap).toBeUndefined();
  });
});

describe("a new session", () => {
  it("opens on the default recorded during creation even if the default changes before launch", async () => {
    const settings = configured();
    settings.claude.defaultAccount = "3";
    const { change, hook, open } = start(settings);
    const request = { config: { provider: "claude" }, metadata: { other: true } };
    const created = await hook<{ metadata: Record<string, unknown> } | undefined>("agent.create.before", { request });

    await change({ ...settings, claude: { ...settings.claude, defaultAccount: "2" } });
    const result = await open({ provider: "claude", metadata: created?.metadata ?? request.metadata });

    expect(result?.env.CLAUDE_CONFIG_DIR).toBe(home("elsewhere", "claude-three"));
    expect(created?.metadata).toEqual({ other: true, claudeAccount: "3" });
  });

  it("created by a paseo-continuity handoff starts on its predecessor's account", async () => {
    const { hook, metadata } = start(configured());
    metadata.set("old", { claudeAccount: "2" });

    const request = { config: { provider: "claude/claude-sonnet-5-5" }, metadata: { "paseo-continuity.predecessor": "old" } };
    const result = await hook<{ metadata: Record<string, unknown> }>("agent.create.before", { request });

    expect(result.metadata.claudeAccount).toBe("2");
  });

  it("preserves an explicit account even for a handoff", async () => {
    const { hook, metadata } = start(configured());
    metadata.set("old", { claudeAccount: "3" });
    const request = { config: { provider: "claude" }, metadata: { "paseo-continuity.predecessor": "old", claudeAccount: "2" } };
    const result = await hook<typeof request | undefined>("agent.create.before", { request });
    expect((result ?? request).metadata.claudeAccount).toBe("2");
  });

  it("falls back to the current default when a handoff predecessor's account was removed", async () => {
    const settings = configured();
    settings.claude.defaultAccount = "2";
    const { hook, metadata } = start(settings);
    metadata.set("old", { claudeAccount: "9" });

    const request = { config: { provider: "claude" }, metadata: { "paseo-continuity.predecessor": "old" } };
    const result = await hook<{ metadata: Record<string, unknown> }>("agent.create.before", { request });

    expect(result.metadata.claudeAccount).toBe("2");
  });
});

describe("the settings", () => {
  it("mirror an added account as soon as it is configured, before its first sign-in", async () => {
    const { change } = start(accountSettings.schema.parse({}));
    await settle();
    expect(() => lstatSync(home(".claude2"))).toThrow();

    await change(configured());
    await vi.waitFor(() => expect(linkTarget(home(".claude2", "settings.json"))).toBe(home(".claude", "settings.json")));
  });

  it("reach a subscriber at once and again after every change", async () => {
    const { feed, change } = start(accountSettings.schema.parse({}));
    const seen: number[] = [];
    await feed((values) => seen.push(values.claude.added.length));
    await change(configured());
    expect(seen).toEqual([0, 2]);
  });
});

describe("the usage cards", () => {
  it("list an added Claude account while a session is open on it", async () => {
    signInClaude(home(".claude2"));
    const { open, claudeCards } = start(configured());

    await open({ provider: "claude", metadata: { claudeAccount: "2" } });

    expect(await claudeCards()).toEqual([home(".claude2")]);
  });
  it("leaves out added Claude accounts with directory conflicts", async () => {
    signInClaude(home(".claude2"));
    signInClaude(home("elsewhere", "claude-three"));
    const base = configured();
    const settings = {
      ...base,
      claude: { ...base.claude, added: base.claude.added.map((a) => (a.id === "3" ? { ...a, dir: home(".claude2") } : a)) },
    };
    const { claudeCards } = start(settings);

    expect(await claudeCards()).toEqual([]);
  });

  it("lists an added Codex account while leaving out the primary", async () => {
    signInCodex(home(".codex2"), "codex-two@example.com");
    const { open, codexCards } = start(configured());

    await open({ provider: "codex", metadata: { codexAccount: "2" } });

    expect(await codexCards()).toEqual([home(".codex2")]);
  });
});

describe("account info", () => {
  it.each(["absolute path", "symlink"])("reports both accounts that resolve to the same directory through an %s", async (alias) => {
    const base = configured();
    const dir = home(".claude2");
    if (alias === "symlink") {
      mkdirSync(dir);
      symlinkSync(dir, home("alias"));
    }
    const target = alias === "symlink" ? "~/alias" : dir;
    const settings = {
      ...base,
      claude: { ...base.claude, added: base.claude.added.map((a) => (a.id === "3" ? { ...a, dir: target } : a)) },
    };
    const { info, open } = start(settings);

    const { accounts } = await info("claude");
    for (const account of accounts.slice(1)) {
      expect(account).toMatchObject({ signIn: null, blocked: true, issues: [expect.stringContaining("same directory")] });
      await expect(open({ provider: "claude", metadata: { claudeAccount: account.id } })).rejects.toThrow("same directory");
    }
    expect(() => lstatSync(join(dir, "settings.json"))).toThrow();
  });

  it("reports each account's login, the sign-in command of an added one, and what its directory cannot share", async () => {
    mkdirSync(home(".claude2"));
    writeFileSync(home(".claude2", ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "two@example.com" } }));
    writeFileSync(home(".claude2", "settings.json"), '{"own":true}');
    const { info } = start(configured());

    const { accounts } = await info("claude");

    expect(accounts.map((account) => [account.id, account.email])).toEqual([
      ["1", "one@example.com"],
      ["2", "two@example.com"],
      ["3", null],
    ]);
    expect(accounts[0]).toMatchObject({ signIn: null, blocked: false, issues: [] });
    expect(accounts[1]?.blocked).toBe(false);
    expect(accounts[2]).toMatchObject({ blocked: false, signIn: expect.stringContaining(home("elsewhere", "claude-three")) });
    // Account 2 keeps its own settings.json, which is reported, and gets the primary's shared profile keys.
    expect(accounts[1]?.issues).toHaveLength(1);
    expect(accounts[1]?.issues[0]).toContain(home(".claude2", "settings.json"));
    expect(JSON.parse(readFileSync(home(".claude2", ".claude.json"), "utf8"))).toEqual({
      oauthAccount: { emailAddress: "two@example.com" },
      theme: "dark",
      projects: {},
    });
  });

  it("asks for no usage of a signed-out account, so its error does not outlive the sign-in", async () => {
    const { info } = start(configured());

    const { accounts } = await info("antigravity", true);

    expect(accounts.map((account) => [account.id, account.email, "usage" in account])).toEqual([
      ["1", null, false],
      ["2", null, false],
    ]);
  });

  it("reports Codex emails and sign-in commands", async () => {
    signInCodex(home(".codex2"), "codex-two@example.com");
    const { info } = start(configured());

    const { accounts } = await info("codex");

    expect(accounts.map((account) => [account.id, account.email])).toEqual([
      ["1", "codex-one@example.com"],
      ["2", "codex-two@example.com"],
    ]);
    expect(accounts[0]?.signIn).toBeNull();
    expect(accounts[1]?.signIn).toBe(`env CODEX_HOME=${home(".codex2")} codex login`);
  });
});
