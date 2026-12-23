import { execFileSync, spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, readlinkSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { codexHarness } from "../server/codex.ts";
import { tempDir } from "./helpers.ts";

const temp = tempDir();
const home = (...path: string[]) => join(temp.dir, ...path);
const linkTarget = (path: string) => (lstatSync(path).isSymbolicLink() ? readlinkSync(path) : null);

/** Builds an unsigned fake JWT with the given payload for testing local claim extraction. */
const fakeJwt = (payload: Record<string, unknown>) =>
  `eyJ0eXAiOiJKV1QifQ.${Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")}.sig`;

describe("the Codex harness", () => {
  it("shares configuration, plugins, memories, themes, hooks, local skills and sessions while keeping account-owned files separate", async () => {
    for (const dir of [
      "agents",
      "hooks",
      "memories",
      "themes",
      ".tmp/bundled-marketplaces",
      "rules",
      "prompts",
      "plugins/cache",
      "skills/review",
      "skills/.system",
      "app-server-daemon",
      ".tmp/private",
      "log",
    ]) {
      mkdirSync(home(".codex", dir), { recursive: true });
    }
    for (const file of ["AGENTS.md", "AGENTS.override.md", "config.toml", "hooks.json", "history.jsonl", "auth.json", "installation_id"]) {
      writeFileSync(home(".codex", file), "content");
    }

    expect(await codexHarness(temp.dir).mirror(home(".codex2"))).toEqual([]);

    for (const shared of [
      "AGENTS.md",
      "AGENTS.override.md",
      "config.toml",
      "hooks.json",
      "hooks",
      "memories",
      "themes",
      "history.jsonl",
      "agents",
      ".tmp/bundled-marketplaces",
      "rules",
      "prompts",
      "plugins",
      "skills/review",
      "sessions",
      "archived_sessions",
    ]) {
      expect(linkTarget(home(".codex2", shared))).toBe(home(".codex", shared));
    }
    for (const own of ["auth.json", "installation_id", "skills/.system", "app-server-daemon", ".tmp/private", "log"]) {
      expect(() => lstatSync(home(".codex2", own))).toThrow();
    }
  });

  it("shares sessions and archived_sessions even before the primary has any", async () => {
    mkdirSync(home(".codex"));
    expect(await codexHarness(temp.dir).mirror(home(".codex2"))).toEqual([]);
    expect(linkTarget(home(".codex2", "sessions"))).toBe(home(".codex", "sessions"));
    expect(linkTarget(home(".codex2", "archived_sessions"))).toBe(home(".codex", "archived_sessions"));
    expect(lstatSync(home(".codex", "sessions")).isDirectory()).toBe(true);
    expect(lstatSync(home(".codex", "archived_sessions")).isDirectory()).toBe(true);
  });

  it("points added accounts at CODEX_HOME and shares the primary SQLite home without clobbering custom overrides", () => {
    const harness = codexHarness(temp.dir);
    const added = home(".codex2");
    const primary = home(".codex");

    expect(harness.launch({ KEEP: "1" }, added, [added])).toEqual({
      wrap: expect.any(Array),
      env: { KEEP: "1", CODEX_HOME: added, CODEX_SQLITE_HOME: primary },
    });
    expect(harness.launch({ CODEX_SQLITE_HOME: "/custom/sqlite" }, added, [added])).toEqual({
      wrap: expect.any(Array),
      env: { CODEX_HOME: added, CODEX_SQLITE_HOME: "/custom/sqlite" },
    });
    // Primary removes inherited added-account overrides, keeping custom user settings intact.
    expect(harness.launch({ CODEX_HOME: added, CODEX_SQLITE_HOME: primary, KEEP: "1" }, null, [added])).toEqual({
      env: { KEEP: "1" },
    });
    expect(harness.launch({ CODEX_HOME: "/custom", CODEX_SQLITE_HOME: "/custom/sqlite" }, null, [added])).toEqual({
      env: { CODEX_HOME: "/custom", CODEX_SQLITE_HOME: "/custom/sqlite" },
    });
  });

  it("reads the signed-in email from auth.json JWT claims and returns null when signed out or malformed", async () => {
    const harness = codexHarness(temp.dir);
    mkdirSync(home(".codex"));
    expect(await harness.email(null)).toBeNull();

    writeFileSync(
      home(".codex", "auth.json"),
      JSON.stringify({ tokens: { id_token: fakeJwt({ "https://api.openai.com/profile": { email: "primary@example.com" } }) } }),
    );
    expect(await harness.email(null)).toBe("primary@example.com");

    mkdirSync(home(".codex2"));
    writeFileSync(home(".codex2", "auth.json"), JSON.stringify({ tokens: { access_token: fakeJwt({ email: "second@example.com" }) } }));
    expect(await harness.email(home(".codex2"))).toBe("second@example.com");

    writeFileSync(home(".codex2", "auth.json"), "{not json");
    expect(await harness.email(home(".codex2"))).toBeNull();
  });

  it("formats portable sign-in and launch commands for primary and added accounts", () => {
    const harness = codexHarness(temp.dir);
    expect(harness.signInCommand(null)).toBe("codex login");
    expect(harness.signInCommand("/tmp/my codex")).toBe("env CODEX_HOME='/tmp/my codex' codex login");
    expect(harness.launchCommand(null)).toBe("codex");
    expect(harness.launchCommand("/tmp/my codex")).toBe(`env CODEX_HOME='/tmp/my codex' CODEX_SQLITE_HOME=${home(".codex")} codex`);
  });
});

it("rebases only shared Codex settings at each launch and leaves explicit account state alone", async () => {
  const primary = home(".codex");
  const added = home("other's account.v2");
  const bundled = ".tmp/bundled-marketplaces/openai-bundled";
  const skill = "skills/.system/a b/SKILL.md";
  const digest = `sha256:${"a".repeat(64)}`;
  mkdirSync(join(primary, bundled), { recursive: true });
  writeFileSync(join(primary, "hooks.json"), "{}");
  const config = join(primary, "config.toml");
  writeFileSync(
    config,
    `
[[skills.config]]
path = "${primary}/${skill}"
enabled = false
[[skills.config]]
name = "keep"
enabled = false
[marketplaces.openai-bundled]
source = "${primary}/${bundled}"
[hooks.state."${primary}/hooks.json:pre_tool_use:0:1"]
trusted_hash = "${digest}"
enabled = false
[hooks.state."${primary}/hooks.json:stop:0:0"]
trusted_hash = "${digest}"
[hooks.state."${added}/hooks.json:stop:0:0"]
enabled = false
[hooks.state."/project/hooks.json:stop:0:0"]
trusted_hash = "${digest}"
`,
  );
  const harness = codexHarness(temp.dir);
  expect(await harness.mirror(added)).toEqual([]);
  const { env, wrap } = harness.launch({}, added, [added]);
  if (!wrap) throw new Error("Missing Codex wrapper");
  const [command, ...args] = wrap;
  const fake = home("fake codex");
  writeFileSync(fake, '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o755 });
  const original = ["app-server", "-c", 'model="my model"'];
  const run = () =>
    execFileSync(command, [...args, fake, ...original], {
      env: { ...env, HOME: temp.dir, PATH: process.env.PATH },
      encoding: "utf8",
    })
      .trim()
      .split("\n");
  expect(run()).toEqual([
    "-c",
    `skills.config=[{"path"="${primary}/${skill}","enabled"=false},{"name"="keep","enabled"=false},{"path"="${added}/${skill}","enabled"=false}]`,
    "-c",
    `hooks.state={"${added}/hooks.json:pre_tool_use:0:1"={"enabled"=false,"trusted_hash"="${digest}"}}`,
    "-c",
    `marketplaces.openai-bundled.source="${added}/${bundled}"`,
    ...original,
  ]);
  unlinkSync(join(added, "hooks.json"));
  writeFileSync(join(added, "hooks.json"), "{}");
  expect(run().join(" ")).not.toContain("hooks.state");
  unlinkSync(join(added, ".tmp/bundled-marketplaces"));
  mkdirSync(join(added, bundled), { recursive: true });
  expect(await harness.mirror(added)).toHaveLength(2);
  expect(run().join(" ")).not.toContain("marketplaces");
  unlinkSync(join(added, "config.toml"));
  writeFileSync(join(added, "config.toml"), "");
  expect(run()).toEqual(original);
  unlinkSync(join(added, "config.toml"));
  await harness.mirror(added);
  writeFileSync(config, "");
  expect(run()).toEqual(original);
});

it("does not write through an added account's redirected .tmp", async () => {
  mkdirSync(home(".codex/.tmp/bundled-marketplaces"), { recursive: true });
  mkdirSync(home("elsewhere"));
  mkdirSync(home("second"));
  symlinkSync(home("elsewhere"), home("second/.tmp"));
  expect(await codexHarness(temp.dir).mirror(home("second"))).toEqual([expect.stringContaining("private directory")]);
  expect(() => lstatSync(home("elsewhere/bundled-marketplaces"))).toThrow();
});

describe("terminal Codex launches with a symlinked primary", () => {
  function setup() {
    const primary = home("primary home");
    const account = home("second home");
    mkdirSync(primary);
    symlinkSync(primary, home(".codex"));
    writeFileSync(home("codex"), '#!/bin/sh\nprintf "%s\\n" "$CODEX_HOME" "$CODEX_SQLITE_HOME" "$@"\n', { mode: 0o755 });
    const run = (path = `${temp.dir}:${process.env.PATH}`) =>
      spawnSync(process.execPath, ["scripts/mirror.ts", "codex", account, "--", "app-server", "-c", 'model="a b"'], {
        env: { HOME: temp.dir, PATH: path },
        encoding: "utf8",
      });
    return { primary, account, run };
  }

  it("maps inline state independently of hooks.json and respects local keys", () => {
    const { primary, account, run } = setup();
    const digest = `sha256:${"b".repeat(64)}`;
    writeFileSync(
      join(primary, "config.toml"),
      `
[[hooks.PreToolUse]]
[[hooks.PreToolUse.hooks]]
type = "command"
command = "true"
[hooks.state."${home(".codex")}/config.toml:pre_tool_use:0:0"]
enabled = false
trusted_hash = "${digest}"
[hooks.state."${home(".codex")}/config.toml:stop:0:0"]
enabled = false
[hooks.state."${home(".codex")}/config.toml:stop:1:0"]
trusted_hash = "${digest}"
[hooks.state."${account}/config.toml:stop:1:0"]
enabled = false
[hooks.state."${home(".codex")}/hooks.json:stop:0:0"]
trusted_hash = "${digest}"
`,
    );
    const result = run();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`"${account}/config.toml:pre_tool_use:0:0"={"enabled"=false,"trusted_hash"="${digest}"}`);
    expect(result.stdout).toContain(`"${account}/config.toml:stop:0:0"={"enabled"=false}`);
    expect(result.stdout).not.toContain("stop:1:0");
    expect(result.stdout).not.toContain("hooks.json");
  });

  it("uses only default-home hook keys when the primary has no CODEX_HOME", () => {
    const { primary, account, run } = setup();
    const digest = `sha256:${"c".repeat(64)}`;
    writeFileSync(join(primary, "hooks.json"), "{}");
    writeFileSync(
      join(primary, "config.toml"),
      `
[hooks.state."${home(".codex")}/hooks.json:pre_tool_use:0:0"]
enabled = false
[hooks.state."${primary}/hooks.json:pre_tool_use:0:0"]
enabled = true
trusted_hash = "${digest}"
[hooks.state."${primary}/config.toml:pre_tool_use:0:0"]
trusted_hash = "${digest}"
`,
    );
    const result = run();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`hooks.state={"${account}/hooks.json:pre_tool_use:0:0"={"enabled"=false}}`);
    expect(result.stdout).not.toContain("trusted_hash");
  });

  it("matches complete system skill roots and only the active bundled source", () => {
    const { primary, account, run } = setup();
    const source = ".tmp/bundled-marketplaces/openai-bundled";
    mkdirSync(join(primary, source), { recursive: true });
    const paths = [
      `${primary}/skills/.system/a`,
      home(".codex/skills/.system/b"),
      `${primary}/skills/.system-other/c`,
      `${primary}-backup/skills/.system/d`,
      `${primary}/skills/.system/../e`,
    ];
    writeFileSync(
      join(primary, "config.toml"),
      paths.map((path) => `[[skills.config]]\npath = "${path}/SKILL.md"\nenabled = false\n`).join("") +
        `[marketplaces.openai-bundled]\nsource = "${primary}/${source}"`,
    );
    const result = run();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`${account}/skills/.system/a/SKILL.md`);
    expect(result.stdout).toContain(`${account}/skills/.system/b/SKILL.md`);
    expect(result.stdout.split(`${account}/skills/`)).toHaveLength(3);
    expect(result.stdout).not.toContain("marketplaces.openai-bundled.source");
    writeFileSync(join(primary, "config.toml"), `[marketplaces.openai-bundled]\nsource = "${home(".codex")}/${source}"`);
    expect(run().stdout).toContain(`marketplaces.openai-bundled.source="${account}/${source}"`);
  });

  it("keeps the account and forwards arguments unchanged without Python", () => {
    const { account, run } = setup();
    const result = run(temp.dir);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain("Python 3.11+");
    expect(result.stdout.trim().split("\n")).toEqual([account, home(".codex"), "app-server", "-c", 'model="a b"']);
  });
});

it("inserts overrides after Codex or a launcher's fixed arguments, before app-server", async () => {
  const account = home("second");
  mkdirSync(home(".codex"));
  writeFileSync(
    home(".codex/config.toml"),
    `[[skills.config]]
path = "${home(".codex/skills/.system/a/SKILL.md")}"
enabled = false
`,
  );
  const harness = codexHarness(temp.dir);
  await harness.mirror(account);
  const { env, wrap } = harness.launch({}, account, [account]);
  if (!wrap) throw new Error("Missing Codex wrapper");
  const [command, ...args] = wrap;
  const fake = home("codex");
  writeFileSync(fake, '#!/bin/sh\nprintf "%s\\n" "$LANG" "$@"\n', { mode: 0o755 });
  const run = (...argv: string[]) =>
    execFileSync(command, [...args, ...argv], {
      env: { ...env, HOME: temp.dir, PATH: `${temp.dir}:${process.env.PATH}`, LANG: "C" },
      encoding: "utf8",
    })
      .trim()
      .split("\n");
  const override = expect.stringContaining("skills.config=");
  const tail = ["-c", "skills.config=[]", "app-server", "--listen", "stdio://"];
  expect(run("/usr/bin/env", "LANG=C.UTF-8", "codex", ...tail)).toEqual(["C.UTF-8", "-c", override, ...tail]);
  expect(run(fake, "--version")).toEqual(["C", "-c", override, "--version"]);
  const launcher = home("custom launcher");
  writeFileSync(launcher, '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o755 });
  expect(run(launcher, "fixed arg", "app-server", "--stdio")).toEqual(["fixed arg", "-c", override, "app-server", "--stdio"]);
});
