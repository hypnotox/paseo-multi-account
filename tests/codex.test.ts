import { lstatSync, mkdirSync, readlinkSync, writeFileSync } from "node:fs";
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
  it("shares configuration, plugins, local skills and sessions while keeping account-owned files separate", async () => {
    for (const dir of ["rules", "prompts", "plugins/cache", "skills/review", "skills/.system", "app-server-daemon", ".tmp", "log"]) {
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
      "history.jsonl",
      "rules",
      "prompts",
      "plugins",
      "skills/review",
      "sessions",
      "archived_sessions",
    ]) {
      expect(linkTarget(home(".codex2", shared))).toBe(home(".codex", shared));
    }
    for (const own of ["auth.json", "installation_id", "skills/.system", "app-server-daemon", ".tmp", "log"]) {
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
      env: { KEEP: "1", CODEX_HOME: added, CODEX_SQLITE_HOME: primary },
    });
    expect(harness.launch({ CODEX_SQLITE_HOME: "/custom/sqlite" }, added, [added])).toEqual({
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

  it("formats a portable sign-in command", () => {
    expect(codexHarness(temp.dir).signInCommand("/tmp/my codex")).toBe("env CODEX_HOME='/tmp/my codex' codex login");
  });
});
