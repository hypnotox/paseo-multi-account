import { execFileSync } from "node:child_process";
import { lstatSync, mkdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { UsageSourceRegistration } from "@getpaseo/plugin/server/usage";
import { PREDECESSOR_KEY } from "paseo-plugin-core/contracts/continuity";
import { providerCommand, withLaunch } from "paseo-plugin-core/launch";
import { connectRuntime, type Daemon } from "paseo-plugin-core/runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import contribute from "../index.server.ts";
import { ANTIGRAVITY_COMMAND } from "../server/antigravity.ts";
import { Usage as AntigravityUsage } from "../server/vendor/antigravity/usage.ts";
import { discover as discoverCodex } from "../server/vendor/codex/server/usage.ts";
import {
  type AccountSettings,
  ANTIGRAVITY_USAGE_SOURCE,
  accountInfoRpc,
  accountSettings,
  accountSettingsFeed,
  CLAUDE_USAGE_SOURCE,
  CODEX_USAGE_SOURCE,
  cleanupAccountRpc,
} from "../shared/accounts.ts";
import { listUsageRpc, refreshUsageRpc, usagePinSettings } from "../shared/usage.ts";
import { usageDisplaySettings } from "../shared/usage-display.ts";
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

let stops: (() => void | Promise<void>)[] = [];

beforeEach(() => {
  isolateLogins(temp.dir);
  vi.stubEnv("PASEO_HOME", home("daemon"));
  vi.stubEnv("CODEX_HOME", "");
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

afterEach(async () => {
  for (const stop of stops) await stop();
  stops = [];
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Lets work the plugin starts without awaiting it, such as the mirror at start, finish. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

/** Starts the plugin on a stand-in for Paseo's server context. */
function start(initial: AccountSettings, command?: readonly string[], codexCommand?: readonly string[]) {
  const handlers = new Map<string, Handler>();
  const hooks = new Map<string, Set<Handler>>();
  const usageSources = new Map<string, UsageSourceRegistration>();
  const registeredSettings = new Set<string>();
  let current = initial;
  let listener: ((state: unknown) => unknown) | null = null;
  const state = () => ({ status: "ready", revision: "1", values: current });
  const read = vi.fn(async () => state());
  const server = {
    handle: (contract: { name: string }, handler: Handler) => handlers.set(contract.name, handler),
    registerSettings: (definition: { id: string }) => {
      registeredSettings.add(definition.id);
      if (definition.id === accountSettings.id) {
        return {
          read,
          subscribe: (next: (state: unknown) => unknown) => {
            listener = next;
            return () => {};
          },
        };
      }
      return {
        read: async () => ({ status: "ready", revision: "1", values: { pins: null, order: [] } }),
        subscribe: () => () => {},
      };
    },
    registerUsageSource: (source: UsageSourceRegistration) => usageSources.set(source.id, source),
    addHook: (name: string, handler: Handler) => {
      const callbacks = hooks.get(name) ?? new Set<Handler>();
      callbacks.add(handler);
      hooks.set(name, callbacks);
      return () => callbacks.delete(handler);
    },
  };
  const stop = contribute(server as unknown as PluginServerContext);
  stops.push(stop);

  /** Agent metadata by id, as the plugin reads and writes it through Paseo. */
  const metadata = new Map<string, Record<string, unknown>>();
  /** Live agents returned by `paseo.agents.list()`. */
  const liveAgents: {
    id: string;
    provider: string;
    status: string;
    archivedAt?: string | null;
    metadata?: Record<string, unknown>;
  }[] = [];
  let rejectBackgroundList = false;
  let listPageSize = 200;
  const installation = { path: process.cwd() };
  const plugins = { "hypnotox-multi-account": installation, observer: installation };
  const paseo = {
    hosts: { list: async () => ({ self: { serverId: "accounts-test" } }) },
    config: { get: async () => ({ config: { plugins, providers: { antigravity: { command }, codex: { command: codexCommand } } } }) },
    agents: {
      list: async (options?: { page?: { limit?: number; cursor?: string }; filter?: { includeBackground?: boolean } }) => {
        if (rejectBackgroundList && options?.filter?.includeBackground) {
          throw new Error("background filter unsupported");
        }
        const offset = options?.page?.cursor ? Number(options.page.cursor) : 0;
        const limit = Math.min(options?.page?.limit ?? 200, listPageSize);
        const slice = liveAgents.slice(offset, offset + limit);
        const next = offset + slice.length;
        return {
          entries: slice.map((agent) => ({ agent })),
          pageInfo: { hasMore: next < liveAgents.length, nextCursor: next < liveAgents.length ? String(next) : null },
        };
      },
      ref: (id: string) => ({
        refresh: async () => ({ agent: { metadata: metadata.get(id) ?? {} } }),
        setMetadata: async (patch: Record<string, unknown>) => void metadata.set(id, { ...metadata.get(id), ...patch }),
      }),
    },
  };
  const hook = async <T>(name: string, payload: unknown) => {
    let result: unknown;
    for (const callback of hooks.get(name) ?? []) {
      const next = await callback(payload as never, { paseo } as never);
      if (next !== undefined) result = next;
    }
    return result as T;
  };

  return {
    stop,
    paseo,
    metadata,
    liveAgents,
    registeredSettings,
    read,
    usageSources,
    handlers,
    setListBehavior(opts: { rejectBackgroundList?: boolean; listPageSize?: number }) {
      if (opts.rejectBackgroundList !== undefined) rejectBackgroundList = opts.rejectBackgroundList;
      if (opts.listPageSize !== undefined) listPageSize = opts.listPageSize;
    },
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
      return codexCardDirs((await usageSources.get(CODEX_USAGE_SOURCE)?.discover({ kind: "global" })) ?? []);
    },
    info: (provider: string) =>
      handlers.get(accountInfoRpc.name)?.({ provider } as never, { paseo } as never) as Promise<{
        accounts: {
          id: string;
          email: string | null;
          signIn: string | null;
          launch: string | null;
          blocked: boolean;
          issues: string[];
        }[];
      }>,
    cleanup: (provider: string, accountId: string) =>
      handlers.get(cleanupAccountRpc.name)?.({ provider, accountId } as never, { paseo } as never) as Promise<{ removed: boolean }>,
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
  it("uses the recorded login through a runtime outage and after becoming the host", async () => {
    const { open, paseo, stop } = start(configured());
    const request = { provider: "claude", metadata: { claudeAccount: "2" } };
    const identify = vi.spyOn(paseo.hosts, "list").mockRejectedValueOnce(new Error("daemon identity unavailable"));
    expect((await open(request))?.env.CLAUDE_CONFIG_DIR).toBe(home(".claude2"));
    expect(identify).toHaveBeenCalledOnce();
    expect((await open(request))?.env.CLAUDE_CONFIG_DIR).toBe(home(".claude2"));
    const observer = await connectRuntime({ id: "observer", paseo: paseo as unknown as Daemon });
    stops.push(() => observer.close());
    expect(observer.status().leader).toBe("hypnotox-multi-account");
    await stop();
    expect(observer.status().participants).toEqual(["observer"]);
  });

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

describe("Core provider commands", () => {
  const agy = providerCommand("antigravity");
  const codex = providerCommand("codex");
  const peer = withLaunch({}, "hypnotox-example", { order: -10, prefix: ["/usr/bin/env", "PEER=present"] });

  function run(command: readonly string[], env: Record<string, string>) {
    const [executable, ...args] = command;
    if (!executable) throw new Error("Missing launcher");
    return execFileSync(executable, args, {
      env: { HOME: temp.dir, PATH: `${temp.dir}:${process.env.PATH}`, ...env },
      encoding: "utf8",
      timeout: 5000,
    });
  }

  it("keeps Antigravity observable, passes the selected directory only once and clears it on a switch", async () => {
    writeFileSync(
      home("agy"),
      `#!/bin/sh\nprintf "%s\\n" "$PEER" "\${ANTIGRAVITY_HOME-unset}" "\${PASEO_MULTI_ACCOUNT_AGY_DIR-unset}" "$@"\n`,
      { mode: 0o700 },
    );
    const { open } = start(configured(), agy, codex);
    const added = await open({ provider: "antigravity", env: peer, metadata: { antigravityAccount: "2" } });
    expect(added?.wrap).toBeUndefined();
    expect(added?.env.SSH_CONNECTION).toBeTruthy();
    expect(added?.env.ANTIGRAVITY_HOME).toBe(home(".gemini2", "antigravity-cli"));
    const output = `present\nunset\nunset\n--gemini_dir=${home(".gemini2")}\n`;
    expect(run(agy, added?.env ?? {})).toBe(`${output}acp\n`);
    expect(run([...agy.slice(0, -1), "-p", "/usage"], added?.env ?? {})).toBe(`${output}-p\n/usage\n`);
    const primary = await open({ provider: "antigravity", env: { ...added?.env } });
    expect(primary?.env).toEqual(peer);
    expect(run(agy, primary?.env ?? {})).toBe("present\nunset\nunset\nacp\n");
  });

  it("preserves Codex path overrides inside another plugin's prefix and removes only its own contribution on primary", async () => {
    const rule = "skills/.system/example";
    writeFileSync(home(".codex", "config.toml"), `[[skills.config]]\npath = "${home(".codex", rule)}"\nenabled = false\n`);
    writeFileSync(home("codex"), `#!/bin/sh\nprintf "%s\\n" "$PEER" "\${CODEX_HOME-unset}" "$@"\n`, { mode: 0o700 });
    const { open } = start(configured(), agy, codex);
    const added = await open({ provider: "codex", env: peer, metadata: { codexAccount: "2" } });
    expect(added?.wrap).toBeUndefined();
    expect(added?.env.CODEX_SQLITE_HOME).toBe(home(".codex"));
    const command = [...codex, "app-server"];
    expect(
      run(command, added?.env ?? {})
        .trim()
        .split("\n"),
    ).toEqual(["present", home(".codex2"), "-c", expect.stringContaining(home(".codex2", rule)), "app-server"]);
    const primary = await open({ provider: "codex", env: { ...added?.env } });
    expect(primary?.env).toEqual(peer);
    expect(run(command, primary?.env ?? {})).toBe("present\nunset\napp-server\n");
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

    const request = { config: { provider: "codex/gpt-5.4" }, metadata: { [PREDECESSOR_KEY]: "old" } };
    const result = await hook<{ metadata: Record<string, unknown> }>("agent.create.before", { request });

    expect(result.metadata.codexAccount).toBe("2");
  });
});

describe("opening an Antigravity session", () => {
  it("uses the added account's usage key for session discovery and yields its plugin card to Paseo", async () => {
    const { open, usageSources } = start(configured(), ANTIGRAVITY_COMMAND);
    const source = usageSources.get(ANTIGRAVITY_USAGE_SOURCE);
    if (!source) throw new Error("Missing Antigravity source");
    const builtin = new AntigravityUsage().registration();
    const [command, ...args] = ANTIGRAVITY_COMMAND;
    const [primary] = await builtin.discover({ kind: "global", launch: { command, args, env: { HOME: temp.dir } } });
    const [plugin] = await source.discover({ kind: "global" });
    const added = await open({ provider: "antigravity", metadata: { antigravityAccount: "2" } });
    const env = { HOME: temp.dir, ...added?.env };
    const session = { kind: "session", provider: "antigravity", env, launch: { command, args, env } } as const;
    const [scoped] = await builtin.discover(session);
    expect(scoped?.key).toBeTruthy();
    expect(scoped?.key).not.toBe(primary?.key);
    expect(scoped?.key).toBe(plugin?.key);
    const listing = source.discover({ kind: "global" });
    await source.discover(session);
    expect(await listing).toEqual([]);
  });

  it("keeps the observer enabled only with the dedicated launcher and clears its selector on return to primary", async () => {
    const { open } = start(configured(), ANTIGRAVITY_COMMAND);
    for (const purpose of ["interactive", "history"]) {
      const added = await open({ provider: "antigravity", purpose, metadata: { antigravityAccount: "2" } });
      expect(added?.wrap).toBeUndefined();
      expect(added?.env.PASEO_MULTI_ACCOUNT_AGY_DIR).toBe(home(".gemini2"));
      expect(added?.env.SSH_CONNECTION).toBeTruthy();
      expect(added?.env.ANTIGRAVITY_HOME).toBe(home(".gemini2", "antigravity-cli"));
      const primary = await open({ provider: "antigravity", env: { ...added?.env } });
      expect(primary?.env).toEqual({});
      const custom = await open({ provider: "antigravity", env: { ...added?.env, ANTIGRAVITY_HOME: home("custom") } });
      expect(custom?.env).toEqual({ ANTIGRAVITY_HOME: home("custom") });
    }
  });

  it("refuses a modified shell launcher instead of injecting agy flags into sh", async () => {
    const { open } = start(configured(), ["/bin/sh", "-c", "exec agy acp"]);
    await expect(open({ provider: "antigravity", metadata: { antigravityAccount: "2" } })).rejects.toThrow(/launcher/);
  });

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

    const request = { config: { provider: "claude/claude-sonnet-5-5" }, metadata: { [PREDECESSOR_KEY]: "old" } };
    const result = await hook<{ metadata: Record<string, unknown> }>("agent.create.before", { request });

    expect(result.metadata.claudeAccount).toBe("2");
  });

  it("preserves an explicit account even for a handoff", async () => {
    const { hook, metadata } = start(configured());
    metadata.set("old", { claudeAccount: "3" });
    const request = { config: { provider: "claude" }, metadata: { [PREDECESSOR_KEY]: "old", claudeAccount: "2" } };
    const result = await hook<typeof request | undefined>("agent.create.before", { request });
    expect((result ?? request).metadata.claudeAccount).toBe("2");
  });

  it("keeps the standalone default for a stale explicit pick even if a predecessor exists", async () => {
    const { hook, metadata } = start(configured());
    metadata.set("old", { claudeAccount: "3" });
    const request = { config: { provider: "claude" }, metadata: { [PREDECESSOR_KEY]: "old", claudeAccount: "9" } };
    const result = await hook<typeof request>("agent.create.before", { request });
    expect(result.metadata.claudeAccount).toBe("1");
  });

  it("falls back to the current default when a handoff predecessor's account was removed", async () => {
    const settings = configured();
    settings.claude.defaultAccount = "2";
    const { hook, metadata } = start(settings);
    metadata.set("old", { claudeAccount: "9" });

    const request = { config: { provider: "claude" }, metadata: { [PREDECESSOR_KEY]: "old" } };
    const result = await hook<{ metadata: Record<string, unknown> }>("agent.create.before", { request });

    expect(result.metadata.claudeAccount).toBe("2");
  });
});

describe("Better Projects defaults", () => {
  const hint = "paseo-better-projects.account";

  it.each([
    { pick: "1", previous: "3", expected: "1" },
    { pick: "9", previous: "3", expected: "3" },
    { pick: null, previous: "9", expected: "2" },
  ])("selects $expected for pick $pick and predecessor $previous and consumes the hint", async ({ pick, previous, expected }) => {
    const { hook, metadata } = start(configured());
    metadata.set("old", { claudeAccount: previous });
    const request = {
      config: { provider: "claude/model" },
      metadata: { [PREDECESSOR_KEY]: "old", claudeAccount: pick, [hint]: { provider: "claude", id: "2" }, unrelated: true },
    };
    const result = await hook<typeof request | undefined>("agent.create.before", { request });
    expect((result ?? request).metadata).toEqual({ [PREDECESSOR_KEY]: "old", claudeAccount: expected, unrelated: true });
  });

  it("uses enabled slots by number, even after removal and reuse", async () => {
    const settings = configured();
    const { hook, change } = start(settings);
    const request = { config: { provider: "codex/model" }, metadata: { [hint]: { provider: "codex", id: "2" } } };
    const create = async () => (await hook<{ metadata: unknown }>("agent.create.before", { request })).metadata;
    expect(await create()).toEqual({ codexAccount: "2" });
    await change(accountSettings.schema.parse({ codex: { added: [{ ...settings.codex.added[0], disabled: true }] } }));
    expect(await create()).toEqual({ codexAccount: "1" });
    await change(accountSettings.schema.parse({}));
    expect(await create()).toEqual({ codexAccount: "1" });
    await change(accountSettings.schema.parse({ codex: { added: [{ id: "2", color: "blue", dir: home("replacement") }] } }));
    expect(await create()).toEqual({ codexAccount: "2" });
  });

  it("skips disabled explicit and inherited accounts before applying the project", async () => {
    const settings = configured();
    settings.claude.primaryDisabled = true;
    const { hook, metadata } = start(settings);
    metadata.set("old", { claudeAccount: "1" });
    const request = {
      config: { provider: "claude" },
      metadata: { [PREDECESSOR_KEY]: "old", claudeAccount: "1", [hint]: { provider: "claude", id: "3" } },
    };
    const result = await hook<typeof request>("agent.create.before", { request });
    expect(result.metadata).toEqual({ [PREDECESSOR_KEY]: "old", claudeAccount: "3" });
  });

  it("can inherit an enabled account even when the explicit pick and project number are both stale", async () => {
    const { hook, metadata } = start(configured());
    metadata.set("old", { claudeAccount: "3" });
    const request = {
      config: { provider: "claude" },
      metadata: { [PREDECESSOR_KEY]: "old", claudeAccount: "8", [hint]: { provider: "claude", id: "9" } },
    };
    const result = await hook<typeof request>("agent.create.before", { request });
    expect(result.metadata).toEqual({ [PREDECESSOR_KEY]: "old", claudeAccount: "3" });
  });

  it.each([
    { provider: "codex", internal: true, value: { provider: "codex", id: "2" } },
    { provider: "codex", internal: false, value: { provider: "claude", id: "2" } },
    { provider: "codex", internal: false, value: { provider: "codex", id: 2 } },
    { provider: "codex", internal: false, value: null },
    { provider: "other", internal: false, value: { provider: "other", id: "2" } },
  ])("discards $value for $provider internal=$internal", async ({ provider, internal, value }) => {
    const { hook } = start(configured());
    const request = { config: { provider, internal }, metadata: { [hint]: value, other: true } };
    const result = await hook<typeof request | undefined>("agent.create.before", { request });
    expect((result ?? request).metadata).toEqual(provider === "codex" ? { other: true, codexAccount: "1" } : { other: true });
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

  it("keeps streaming after a slow initial read fails behind a newer settings push", async () => {
    const empty = accountSettings.schema.parse({});
    const { read, handlers, change } = start(empty);
    let rejectRead!: (error: Error) => void;
    read.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectRead = reject;
        }),
    );
    const controller = new AbortController();
    const seen: number[] = [];
    const push = async (values: AccountSettings) => {
      seen.push(values.claude.added.length);
    };
    const result = handlers.get(accountSettingsFeed.name)?.({} as never, { push, signal: controller.signal } as never);
    const done = Promise.resolve(result).catch((error: unknown) => error);
    await change(configured());
    rejectRead(new Error("stale read"));
    await settle();
    await change(empty);
    controller.abort();
    expect(seen).toEqual([2, 0]);
    expect(await done).toBeUndefined();
  });
});

describe("the usage cards", () => {
  function configureCodex(command: string[], env = {}) {
    mkdirSync(home("daemon"), { recursive: true });
    writeFileSync(home("daemon", "config.json"), JSON.stringify({ agents: { providers: { codex: { command, env } } } }));
  }

  it("discovers and refreshes the primary through Core and keeps account 2 when session details open", async () => {
    const argv = providerCommand("codex");
    configureCodex(argv);
    signInCodex(home(".codex2"), "codex-two@example.com");
    const { usageSources } = start(configured(), undefined, argv);
    const source = usageSources.get(CODEX_USAGE_SOURCE);
    if (!source) throw new Error("Missing Codex source");
    const primaryScope = { kind: "session", provider: "codex", env: { HOME: temp.dir } } as const;
    const direct = await discoverCodex({ ...primaryScope, launch: { command: "codex", args: [], env: {} } });
    expect(codexCardDirs(direct)).toEqual([home(".codex")]);
    expect(await discoverCodex({ ...primaryScope, launch: { command: "node", args: argv.slice(1), env: {} } })).toEqual([]);
    const env = { HOME: temp.dir, CODEX_HOME: home(".codex2") };
    const session = { kind: "session", provider: "codex", env } as const;
    const launch = { command: "node", args: argv.slice(1), env };
    expect(await discoverCodex({ ...session, launch })).toEqual([]);
    // Paseo strips the launch from the session call to third-party sources.
    await source.discover(session);
    const accounts = await source.discover({ kind: "global" });
    expect(codexCardDirs(accounts)).toEqual([home(".codex"), home(".codex2")]);
    const primary = accounts.find((account) => account.label === "codex-one@example.com");
    expect(primary).toEqual(direct[0]);
    vi.stubGlobal("fetch", async () =>
      Response.json({ rate_limit: { primary_window: { used_percent: 17, limit_window_seconds: 18000 } } }),
    );
    expect(await source.fetch(primary?.input)).toMatchObject({ status: "available", windows: [{ usedPct: 17 }] });
  });

  it.each([
    { name: "direct Codex", argv: ["codex"] },
    { name: "a custom wrapper", argv: ["node", "wrapper.js"] },
    { name: "a modified Core launcher", argv: [...providerCommand("codex"), "--profile", "other"] },
  ])("leaves primary discovery to Paseo for $name", async ({ argv }) => {
    configureCodex(argv);
    signInCodex(home(".codex2"));
    expect(await start(configured()).codexCards()).toEqual([home(".codex2")]);
  });

  it.each(["CODEX_API_KEY", "CODEX_ACCESS_TOKEN", "OPENAI_BASE_URL", "CODEX_HOME", "HOME"])(
    "does not substitute the primary login for a shared launch overriding %s",
    async (key) => {
      configureCodex(providerCommand("codex"), { [key]: home("other") });
      expect(await start(configured()).codexCards()).toEqual([]);
    },
  );

  it("keeps the disabled primary out of shared discovery", async () => {
    configureCodex(providerCommand("codex"));
    const values = configured();
    values.codex.primaryDisabled = true;
    signInCodex(home(".codex2"));
    expect(await start(values).codexCards()).toEqual([home(".codex2")]);
  });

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
    expect(accounts[0]).toMatchObject({ signIn: "claude auth login", launch: "claude", blocked: false, issues: [] });
    expect(accounts[1]).toMatchObject({
      blocked: false,
      signIn: `env CLAUDE_CONFIG_DIR=${home(".claude2")} claude auth login`,
      launch: `env CLAUDE_CONFIG_DIR=${home(".claude2")} claude`,
    });
    expect(accounts[2]).toMatchObject({
      blocked: false,
      signIn: expect.stringContaining(home("elsewhere", "claude-three")),
      launch: expect.stringContaining(home("elsewhere", "claude-three")),
    });
    // Account 2 keeps its own settings.json, which is reported, and gets the primary's shared profile keys.
    expect(accounts[1]?.issues).toHaveLength(1);
    expect(accounts[1]?.issues[0]).toContain(home(".claude2", "settings.json"));
    expect(JSON.parse(readFileSync(home(".claude2", ".claude.json"), "utf8"))).toEqual({
      oauthAccount: { emailAddress: "two@example.com" },
      theme: "dark",
      projects: {},
    });
  });

  it("registers usage pin and display settings and usage RPCs alongside account host info", async () => {
    const { info, registeredSettings, handlers } = start(configured());

    expect(registeredSettings.has(accountSettings.id)).toBe(true);
    expect(registeredSettings.has(usagePinSettings.id)).toBe(true);
    expect(registeredSettings.has(usageDisplaySettings.id)).toBe(true);
    expect(handlers.has(listUsageRpc.name)).toBe(true);
    expect(handlers.has(refreshUsageRpc.name)).toBe(true);

    const { accounts } = await info("antigravity");
    expect(accounts.map((account) => [account.id, account.email])).toEqual([
      ["1", null],
      ["2", null],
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
    expect(accounts[0]?.signIn).toBe("codex login");
    expect(accounts[0]?.launch).toBe("codex");
    expect(accounts[1]?.signIn).toBe(`env CODEX_HOME=${home(".codex2")} codex login`);
    expect(accounts[1]?.launch).toBe(`env CODEX_HOME=${home(".codex2")} CODEX_SQLITE_HOME=${home(".codex")} codex`);
  });
});

describe("disabled accounts on the server", () => {
  it("soft-disables existing sessions while routing new sessions, stale drafts and handoffs to enabled accounts", async () => {
    const base = configured();
    const settings = accountSettings.schema.parse({
      ...base,
      claude: {
        ...base.claude,
        defaultAccount: "3",
        added: base.claude.added.map((a) => (a.id === "2" ? { ...a, disabled: true } : a)),
      },
    });
    const { hook, open, metadata, info, claudeCards } = start(settings);
    await settle();

    // Startup mirror skips disabled account 2 and mirrors enabled account 3.
    expect(() => lstatSync(home(".claude2"))).toThrow();
    expect(linkTarget(home("elsewhere", "claude-three", "settings.json"))).toBe(home(".claude", "settings.json"));

    // accounts.info skips mirroring disabled account 2 but still reports its commands.
    const { accounts } = await info("claude");
    expect(accounts[1]).toMatchObject({
      id: "2",
      blocked: false,
      issues: [],
      signIn: `env CLAUDE_CONFIG_DIR=${home(".claude2")} claude auth login`,
      launch: `env CLAUDE_CONFIG_DIR=${home(".claude2")} claude`,
    });
    expect(() => lstatSync(home(".claude2"))).toThrow();

    // Usage sources exclude disabled added accounts.
    signInClaude(home(".claude2"));
    signInClaude(home("elsewhere", "claude-three"));
    expect(await claudeCards()).toEqual([home("elsewhere", "claude-three")]);

    // Existing session recorded on disabled account 2 keeps running on account 2 (soft disable).
    const existing = await open({ provider: "claude", metadata: { claudeAccount: "2" } });
    expect(existing?.env.CLAUDE_CONFIG_DIR).toBe(home(".claude2"));

    // Primary still strips an inherited env var from a disabled added account.
    const primary = await open({ provider: "claude", metadata: { claudeAccount: "1" }, env: { CLAUDE_CONFIG_DIR: home(".claude2") } });
    expect(primary?.env).toEqual({});

    // A stale draft recorded on disabled account 2 is rewritten to enabled default 3 at creation.
    const staleDraft = await hook<{ metadata: Record<string, unknown> }>("agent.create.before", {
      request: { config: { provider: "claude" }, metadata: { claudeAccount: "2" } },
    });
    expect(staleDraft.metadata.claudeAccount).toBe("3");

    // A handoff from a predecessor on disabled account 2 falls back to enabled default 3.
    metadata.set("old", { claudeAccount: "2" });
    const handoff = await hook<{ metadata: Record<string, unknown> }>("agent.create.before", {
      request: { config: { provider: "claude/claude-sonnet-5-5" }, metadata: { [PREDECESSOR_KEY]: "old" } },
    });
    expect(handoff.metadata.claudeAccount).toBe("3");
  });

  it("refuses creating or opening unrecorded sessions when all accounts are disabled, while keeping recorded ones working", async () => {
    const settings = accountSettings.schema.parse({
      claude: {
        primaryDisabled: true,
        added: [{ id: "2", color: "blue", dir: "~/.claude2", disabled: true }],
      },
    });
    const { hook, open } = start(settings);

    await expect(hook("agent.create.before", { request: { config: { provider: "claude" }, metadata: {} } })).rejects.toThrow("disabled");
    await expect(open({ provider: "claude" })).rejects.toThrow("disabled");
    expect((await open({ provider: "claude", metadata: { claudeAccount: "2" } }))?.env.CLAUDE_CONFIG_DIR).toBe(home(".claude2"));
    expect((await open({ provider: "claude", metadata: { claudeAccount: "1" } }))?.env).toEqual({});
  });

  it("excludes disabled added Codex accounts from usage cards and reports Antigravity email without mirroring disabled directories", async () => {
    const base = configured();
    const settings = accountSettings.schema.parse({
      ...base,
      codex: { ...base.codex, added: base.codex.added.map((a) => ({ ...a, disabled: true })) },
      antigravity: { ...base.antigravity, added: base.antigravity.added.map((a) => ({ ...a, disabled: true })) },
    });
    signInCodex(home(".codex2"), "codex-two@example.com");
    mkdirSync(home(".gemini2", "antigravity-cli", "log"), { recursive: true });
    writeFileSync(home(".gemini2", "antigravity-cli", "log", "2026.log"), "authenticated successfully as two@example.com\n");
    const { codexCards, info } = start(settings);

    expect(await codexCards()).toEqual([]);
    const { accounts } = await info("antigravity");
    expect(accounts[1]).toMatchObject({ id: "2", email: "two@example.com" });
  });
});

describe("account directory cleanup", () => {
  it("deletes a removed added account directory safely without harming account 1 and handles missing or re-added accounts", async () => {
    const initial = configured();
    const { change, cleanup } = start(initial);
    await settle();
    expect(linkTarget(home(".claude2", "settings.json"))).toBe(home(".claude", "settings.json"));

    // Refuses cleanup while still configured or for an untracked account id.
    await expect(cleanup("claude", "2")).rejects.toThrow("still configured");
    await expect(cleanup("claude", "9")).rejects.toThrow("No recently removed");

    // Remove account 2 from settings first, then run cleanup.
    const withoutTwo = accountSettings.schema.parse({
      ...initial,
      claude: { ...initial.claude, added: initial.claude.added.filter((a) => a.id !== "2") },
    });
    await change(withoutTwo);
    expect(await cleanup("claude", "2")).toEqual({ removed: true });
    expect(() => lstatSync(home(".claude2"))).toThrow();
    expect(readFileSync(home(".claude", "settings.json"), "utf8")).toBe("{}");

    // Re-adding and removing with the directory already deleted on disk returns { removed: false }.
    await change(initial);
    await settle();
    await change(withoutTwo);
    rmSync(home(".claude2"), { recursive: true, force: true });
    expect(await cleanup("claude", "2")).toEqual({ removed: false });

    // Re-adding an account clears it from removedDirs so cleanup refuses again.
    await change(initial);
    await expect(cleanup("claude", "2")).rejects.toThrow("still configured");
  });

  it("checks paginated live sessions, falls back if background filter is unsupported, and allows closed or archived sessions", async () => {
    const initial = configured();
    const { change, cleanup, liveAgents, setListBehavior } = start(initial);
    await settle();

    // Live session on page 2 with background filter rejected by older host still blocks cleanup.
    setListBehavior({ rejectBackgroundList: true, listPageSize: 1 });
    liveAgents.push(
      { id: "a-other", provider: "codex", status: "idle", archivedAt: null, metadata: { codexAccount: "2" } },
      { id: "a-1", provider: "claude", status: "idle", archivedAt: null, metadata: { claudeAccount: "2" } },
    );
    await change(
      accountSettings.schema.parse({
        ...initial,
        claude: { ...initial.claude, added: initial.claude.added.filter((a) => a.id !== "2") },
      }),
    );

    await expect(cleanup("claude", "2")).rejects.toThrow("live");
    expect(lstatSync(home(".claude2")).isDirectory()).toBe(true);

    // Closed (unarchived) session and archived (non-closed) session do not block cleanup.
    liveAgents[1] = { id: "a-1", provider: "claude", status: "closed", archivedAt: null, metadata: { claudeAccount: "2" } };
    liveAgents.push({
      id: "a-2",
      provider: "claude",
      status: "idle",
      archivedAt: "2026-12-23T00:00:00Z",
      metadata: { claudeAccount: "2" },
    });
    expect(await cleanup("claude", "2")).toEqual({ removed: true });
    expect(() => lstatSync(home(".claude2"))).toThrow();
  });

  it("does not recreate a cleaned directory when a concurrent accounts.info runs alongside removal", async () => {
    const initial = configured();
    const { change, cleanup, info } = start(initial);
    await settle();

    const pendingInfo = info("claude");
    await change(
      accountSettings.schema.parse({
        ...initial,
        claude: { ...initial.claude, added: initial.claude.added.filter((a) => a.id !== "2") },
      }),
    );
    expect(await cleanup("claude", "2")).toEqual({ removed: true });
    await pendingInfo;
    expect(() => lstatSync(home(".claude2"))).toThrow();
  });
});
