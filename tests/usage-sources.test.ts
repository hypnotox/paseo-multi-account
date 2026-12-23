import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { UsageSourceRegistration } from "@getpaseo/plugin/server/usage";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerUsageSources } from "../server/usage-sources.ts";
import { CLAUDE_USAGE_SOURCE, CODEX_USAGE_SOURCE } from "../shared/accounts.ts";
import { cardDirs, codexCardDirs, isolateLogins, signInClaude, signInCodex, tempDir } from "./helpers.ts";

const temp = tempDir();
const two = () => join(temp.dir, ".claude2");
const three = () => join(temp.dir, "elsewhere", "claude-three");
const codexTwo = () => join(temp.dir, ".codex2");
const codexThree = () => join(temp.dir, "elsewhere", "codex-three");

// The tests' own timing, so they do not depend on the source's defaults.
const SETTLE_MS = 10;
const HIDE_WINDOW_MS = 1_000;

beforeEach(() => {
  isolateLogins(temp.dir);
  // The primary account and two added ones, all signed in.
  for (const dir of [join(temp.dir, ".claude"), two(), three()]) signInClaude(dir);
  for (const dir of [join(temp.dir, ".codex"), codexTwo(), codexThree()]) signInCodex(dir);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

/** A clock the test moves: a `wait` ends when `advance` reaches its time. */
function manualClock() {
  let now = 1_000_000;
  let waits: { until: number; end: () => void }[] = [];
  return {
    now: () => now,
    wait: (ms: number) => new Promise<void>((end) => waits.push({ until: now + ms, end })),
    advance(ms: number) {
      now += ms;
      for (const wait of waits) if (wait.until <= now) wait.end();
      waits = waits.filter((wait) => wait.until > now);
    },
  };
}

/** The Claude usage source with accounts 2 and 3 added, as Paseo's usage service calls it. */
function claudeSource() {
  const sources = new Map<string, UsageSourceRegistration>();
  const server = { registerUsageSource: (source: UsageSourceRegistration) => sources.set(source.id, source) };
  const clock = manualClock();
  const handle = registerUsageSources(server as unknown as PluginServerContext, {
    home: temp.dir,
    addedDirs: async (provider) => (provider === "claude" ? [two(), three()] : []),
    antigravityLaunch: () => ({ command: "agy", args: [], env: {} }),
    antigravityEmail: async () => null,
    clock,
    settleMs: SETTLE_MS,
    hideWindowMs: HIDE_WINDOW_MS,
  });
  const source = sources.get(CLAUDE_USAGE_SOURCE);
  if (!source) throw new Error("the Claude usage source is not registered");

  /** A global-scope call that has not waited out its settle time yet. */
  const listing = () => source.discover({ kind: "global" });
  return {
    clock,
    listing,
    prune: handle.prune,
    discoveredKeysFor: handle.discoveredKeysFor,
    /** The directories of the cards a whole global-scope call lists. */
    async listed() {
      const pending = listing();
      clock.advance(SETTLE_MS);
      return cardDirs(await pending);
    },
    /** The session-scope call of a listing that names an agent whose launch has this environment. */
    session: (env: Record<string, string>, provider = "claude") => source.discover({ kind: "session", provider, env }),
  };
}

describe("the Claude usage source", () => {
  it("lists every added account while Paseo asks about no session", async () => {
    const { listed } = claudeSource();
    expect(await listed()).toEqual([two(), three()].sort());
  });

  it("leaves out an added account, and only that one, after Paseo asked about a session on it", async () => {
    const { listed, session } = claudeSource();

    expect(await session({ CLAUDE_CONFIG_DIR: two() })).toEqual([]);

    expect(await listed()).toEqual([three()]);
  });

  it("leaves out an account Paseo asks about while the listing waits for the calls of its pass", async () => {
    const { clock, listing, session } = claudeSource();

    const pending = listing();
    // Everything the listing does without waiting for the clock has happened by the next turn.
    await setImmediate();
    await session({ CLAUDE_CONFIG_DIR: three() });
    clock.advance(SETTLE_MS);

    expect(cardDirs(await pending)).toEqual([two()]);
  });

  it("lists the account again once Paseo has not asked about a session on it for the hide window", async () => {
    const { clock, listed, session } = claudeSource();
    await session({ CLAUDE_CONFIG_DIR: two() });
    expect(await listed()).toEqual([three()]);

    clock.advance(HIDE_WINDOW_MS);

    expect(await listed()).toEqual([two(), three()].sort());
  });

  it("keeps every card when the session is on another provider, on the primary account or on no added account", async () => {
    const { listed, session } = claudeSource();

    await session({ CLAUDE_CONFIG_DIR: two() }, "codex");
    await session({});
    await session({ CLAUDE_CONFIG_DIR: join(temp.dir, ".claude") });
    await session({ CLAUDE_CONFIG_DIR: join(temp.dir, "not-an-account") });

    expect(await listed()).toEqual([two(), three()].sort());
  });

  it("evicts pruned directories from the session hide tracker immediately", async () => {
    const { listed, session, prune } = claudeSource();
    await session({ CLAUDE_CONFIG_DIR: two() });
    expect(await listed()).toEqual([three()]);

    prune({ claude: new Set([three()]) });

    expect(await listed()).toEqual([two(), three()].sort());
  });

  it("tracks discovered keys per directory and prunes dropped directories", async () => {
    const { listed, discoveredKeysFor, prune } = claudeSource();
    await listed();
    const initialTwo = discoveredKeysFor("claude", two());
    const initialThree = discoveredKeysFor("claude", three());
    expect(initialTwo).toHaveLength(1);
    expect(initialThree).toHaveLength(1);

    // Pruning drops removed directories' discovered keys immediately.
    prune({ claude: new Set([three()]) });
    expect(discoveredKeysFor("claude", two())).toEqual([]);
    expect(discoveredKeysFor("claude", three())).toEqual(initialThree);
  });
});

/** The Codex usage source with accounts 2 and 3 added, as Paseo's usage service calls it. */
function codexSource() {
  const sources = new Map<string, UsageSourceRegistration>();
  const server = { registerUsageSource: (source: UsageSourceRegistration) => sources.set(source.id, source) };
  const clock = manualClock();
  const handle = registerUsageSources(server as unknown as PluginServerContext, {
    home: temp.dir,
    addedDirs: async (provider) => (provider === "codex" ? [codexTwo(), codexThree()] : []),
    antigravityLaunch: () => ({ command: "agy", args: [], env: {} }),
    antigravityEmail: async () => null,
    clock,
    settleMs: SETTLE_MS,
    hideWindowMs: HIDE_WINDOW_MS,
  });
  const source = sources.get(CODEX_USAGE_SOURCE);
  if (!source) throw new Error("the Codex usage source is not registered");

  const listing = () => source.discover({ kind: "global" });
  return {
    clock,
    listing,
    prune: handle.prune,
    discoveredKeysFor: handle.discoveredKeysFor,
    async listed() {
      const pending = listing();
      clock.advance(SETTLE_MS);
      return codexCardDirs(await pending);
    },
    session: (env: Record<string, string>, provider = "codex") => source.discover({ kind: "session", provider, env }),
  };
}

describe("the Codex usage source", () => {
  it("lists every added account, and not the primary, while Paseo asks about no session", async () => {
    const { listed } = codexSource();
    expect(await listed()).toEqual([codexTwo(), codexThree()].sort());
  });

  it("leaves out an added account, and only that one, after Paseo asked about a session on it", async () => {
    const { listed, session } = codexSource();

    expect(await session({ CODEX_HOME: codexTwo() })).toEqual([]);

    expect(await listed()).toEqual([codexThree()]);
  });

  it("leaves out an account Paseo asks about while the listing waits for the calls of its pass", async () => {
    const { clock, listing, session } = codexSource();

    const pending = listing();
    await setImmediate();
    await session({ CODEX_HOME: codexThree() });
    clock.advance(SETTLE_MS);

    expect(codexCardDirs(await pending)).toEqual([codexTwo()]);
  });

  it("lists the account again once Paseo has not asked about a session on it for the hide window", async () => {
    const { clock, listed, session } = codexSource();
    await session({ CODEX_HOME: codexTwo() });
    expect(await listed()).toEqual([codexThree()]);

    clock.advance(HIDE_WINDOW_MS);

    expect(await listed()).toEqual([codexTwo(), codexThree()].sort());
  });

  it("keeps every card when the session is on another provider, on the primary account or on no added account", async () => {
    const { listed, session } = codexSource();

    await session({ CODEX_HOME: codexTwo() }, "claude");
    await session({});
    await session({ CODEX_HOME: join(temp.dir, ".codex") });
    await session({ CODEX_HOME: join(temp.dir, "not-an-account") });

    expect(await listed()).toEqual([codexTwo(), codexThree()].sort());
  });

  it("evicts pruned Codex directories from the session hide tracker immediately", async () => {
    const { listed, session, prune } = codexSource();
    await session({ CODEX_HOME: codexTwo() });
    expect(await listed()).toEqual([codexThree()]);

    prune({ codex: new Set([codexThree()]) });

    expect(await listed()).toEqual([codexTwo(), codexThree()].sort());
  });

  it("replaces discovered Codex keys on login change, clears on sign-out, and ignores delayed discovery after prune", async () => {
    const { clock, listing, listed, discoveredKeysFor, prune } = codexSource();
    const token = `eyJ0eXAiOiJKV1QifQ.${Buffer.from(JSON.stringify({ email: "two@example.com" })).toString("base64url")}.sig`;

    // 1. Initial discovery records account_id "acct-old".
    writeFileSync(join(codexTwo(), "auth.json"), JSON.stringify({ tokens: { account_id: "acct-old", access_token: token } }));
    await listed();
    expect(discoveredKeysFor("codex", codexTwo())).toEqual(["acct-old"]);

    // 2. Re-login in the same directory replaces "acct-old" with "acct-new" (no stale key accumulation).
    writeFileSync(join(codexTwo(), "auth.json"), JSON.stringify({ tokens: { account_id: "acct-new", access_token: token } }));
    await listed();
    expect(discoveredKeysFor("codex", codexTwo())).toEqual(["acct-new"]);

    // 3. Sign-out (empty discovery for codexTwo) clears its recorded keys.
    rmSync(join(codexTwo(), "auth.json"));
    await listed();
    expect(discoveredKeysFor("codex", codexTwo())).toEqual([]);

    // 4. Delayed discovery completing AFTER prune() must not repopulate the pruned directory.
    writeFileSync(join(codexTwo(), "auth.json"), JSON.stringify({ tokens: { account_id: "acct-late", access_token: token } }));
    const pending = listing();
    await setImmediate();
    prune({ codex: new Set([codexThree()]) });
    clock.advance(SETTLE_MS);
    await pending;
    expect(discoveredKeysFor("codex", codexTwo())).toEqual([]);
  });
});
