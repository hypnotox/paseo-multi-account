import { lstatSync, mkdirSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { claudeHarness } from "../server/claude.ts";
import { tempDir } from "./helpers.ts";

const temp = tempDir();
const home = (...path: string[]) => join(temp.dir, ...path);
const linkTarget = (path: string) => (lstatSync(path).isSymbolicLink() ? readlinkSync(path) : null);

describe("the Claude mirror", () => {
  it("shares local skills, agent memory and plugins but keeps what Claude Code keys by account", async () => {
    for (const dir of [
      "skills/review",
      "skills/synced",
      "skills/.trash",
      "agent-memory/reviewer",
      "plugins/cache",
      "plugins/synced",
      "plugins/store",
    ]) {
      mkdirSync(home(".claude", dir), { recursive: true });
    }
    writeFileSync(home(".claude", ".credentials.json"), "secret");

    expect(await claudeHarness(temp.dir).mirror(home(".claude2"))).toEqual([]);

    expect(linkTarget(home(".claude2", "skills", "review"))).toBe(home(".claude", "skills", "review"));
    expect(linkTarget(home(".claude2", "agent-memory"))).toBe(home(".claude", "agent-memory"));
    expect(linkTarget(home(".claude2", "plugins", "cache"))).toBe(home(".claude", "plugins", "cache"));
    for (const own of ["skills/synced", "skills/.trash", "plugins/synced", "plugins/store", ".credentials.json"]) {
      expect(() => lstatSync(home(".claude2", own))).toThrow();
    }
  });

  it("formats portable sign-in and launch commands for primary and added accounts", () => {
    const harness = claudeHarness(temp.dir);
    expect(harness.signInCommand(null)).toBe("claude auth login");
    expect(harness.signInCommand("/tmp/my claude")).toBe("env CLAUDE_CONFIG_DIR='/tmp/my claude' claude auth login");
    expect(harness.launchCommand(null)).toBe("claude");
    expect(harness.launchCommand("/tmp/my claude")).toBe("env CLAUDE_CONFIG_DIR='/tmp/my claude' claude");
  });

  it("shares the conversations even before the primary has any", async () => {
    mkdirSync(home(".claude"));
    await claudeHarness(temp.dir).mirror(home(".claude2"));
    expect(linkTarget(home(".claude2", "projects"))).toBe(home(".claude", "projects"));
    expect(lstatSync(home(".claude", "projects")).isDirectory()).toBe(true);
  });

  it("merges the primary's profile, which lives beside its directory, into the account's own", async () => {
    mkdirSync(home(".claude"));
    mkdirSync(home(".claude2"));
    writeFileSync(home(".claude.json"), JSON.stringify({ userID: "one", theme: "dark" }));
    writeFileSync(home(".claude2", ".claude.json"), JSON.stringify({ userID: "two" }));

    await claudeHarness(temp.dir).mirror(home(".claude2"));

    expect(JSON.parse(readFileSync(home(".claude2", ".claude.json"), "utf8"))).toMatchObject({ userID: "two", theme: "dark" });
  });

  it("leaves the profile untouched when the account overlaps the primary directory", async () => {
    const account = home(".claude", "overlap");
    const profile = join(account, ".claude.json");
    mkdirSync(account, { recursive: true });
    writeFileSync(home(".claude.json"), '{"theme":"dark"}');
    writeFileSync(profile, '{"theme":"light"}');

    expect(await claudeHarness(temp.dir).mirror(account)).toEqual([expect.stringContaining("overlaps")]);
    expect(readFileSync(profile, "utf8")).toBe('{"theme":"light"}');
  });
});
