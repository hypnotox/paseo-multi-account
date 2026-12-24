import { execFileSync } from "node:child_process";
import { lstatSync, mkdirSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ANTIGRAVITY_COMMAND, antigravityHarness } from "../server/antigravity.ts";
import { hashKey } from "../server/harness.ts";
import { tempDir } from "./helpers.ts";

const temp = tempDir();

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the Antigravity mirror", () => {
  it("passes the exact directory to agy and preserves primary, usage and version invocations", () => {
    writeFileSync(
      join(temp.dir, "agy"),
      `#!/bin/sh\nprintf "%s\\n" "\${PASEO_MULTI_ACCOUNT_AGY_DIR-unset}" "\${ANTIGRAVITY_HOME-unset}" "$@"\n`,
      { mode: 0o700 },
    );
    const [shell, ...args] = ANTIGRAVITY_COMMAND;
    const run = (dir: string, ...tail: string[]) =>
      execFileSync(shell, [...args.slice(0, -1), ...tail], {
        env: { HOME: temp.dir, PATH: temp.dir, PASEO_MULTI_ACCOUNT_AGY_DIR: dir, ANTIGRAVITY_HOME: "custom" },
        encoding: "utf8",
      });
    const dir = join(temp.dir, "a b ' $HOME ; *");
    expect(run(dir, "acp")).toBe(`unset\nunset\n--gemini_dir=${dir}\nacp\n`);
    expect(run(dir, "-p", "/usage")).toBe(`unset\nunset\n--gemini_dir=${dir}\n-p\n/usage\n`);
    expect(run("", "acp")).toBe("unset\ncustom\nacp\n");
    expect(run("", "--version")).toBe("unset\ncustom\n--version\n");
    expect(run("", "-p", "/usage")).toBe("unset\ncustom\n-p\n/usage\n");
  });

  it("replaces copies of the rewritten files, shares CLI keybindings, skills and GEMINI.md, and preserves separate files", async () => {
    const primary = join(temp.dir, ".gemini");
    const added = join(temp.dir, ".gemini2");
    for (const dir of [primary, added]) {
      mkdirSync(join(dir, "antigravity-cli"), { recursive: true });
      for (const name of ["settings.json", "history.jsonl"]) writeFileSync(join(dir, "antigravity-cli", name), "copy");
    }
    mkdirSync(join(primary, "config"));
    writeFileSync(join(primary, "GEMINI.md"), "# rules");
    writeFileSync(join(primary, "antigravity-cli", "keybindings.json"), "{}");
    mkdirSync(join(primary, "antigravity-cli", "skills", "review"), { recursive: true });
    mkdirSync(join(primary, "antigravity-cli", "skills", ".hidden"), { recursive: true });
    writeFileSync(join(added, "config"), "keep this file");

    const issues = await antigravityHarness(temp.dir).mirror(added);

    expect(issues).toEqual([expect.stringContaining(join(added, "config"))]);
    expect(readFileSync(join(added, "config"), "utf8")).toBe("keep this file");
    for (const name of ["settings.json", "history.jsonl", "keybindings.json"]) {
      expect(readlinkSync(join(added, "antigravity-cli", name))).toBe(join(primary, "antigravity-cli", name));
    }
    expect(readlinkSync(join(added, "GEMINI.md"))).toBe(join(primary, "GEMINI.md"));
    expect(readlinkSync(join(added, "antigravity-cli", "skills", "review"))).toBe(join(primary, "antigravity-cli", "skills", "review"));
    expect(() => lstatSync(join(added, "antigravity-cli", "skills", ".hidden"))).toThrow();
  });

  it("formats portable sign-in (logout then login) and launch commands for primary and added accounts", () => {
    const harness = antigravityHarness(temp.dir);
    expect(harness.signInCommand(null)).toBe("agy logout && agy login");
    expect(harness.signInCommand("/tmp/my gemini")).toBe(
      "env SSH_CONNECTION='127.0.0.1 0 127.0.0.1 0' agy --gemini_dir='/tmp/my gemini' logout && env SSH_CONNECTION='127.0.0.1 0 127.0.0.1 0' agy --gemini_dir='/tmp/my gemini' login",
    );
    expect(harness.launchCommand(null)).toBe("agy");
    expect(harness.launchCommand("/tmp/my gemini")).toBe("env SSH_CONNECTION='127.0.0.1 0 127.0.0.1 0' agy --gemini_dir='/tmp/my gemini'");
  });

  it("derives directory hash usage keys for primary (with optional ANTIGRAVITY_HOME) and added directories", async () => {
    const harness = antigravityHarness(temp.dir);
    expect(await harness.usageKeys(null)).toEqual({
      explicit: [hashKey(join(temp.dir, ".gemini", "antigravity-cli"))],
      fallback: [],
    });

    const override = join(temp.dir, "custom-agy");
    vi.stubEnv("ANTIGRAVITY_HOME", override);
    expect(await harness.usageKeys(null)).toEqual({
      explicit: [hashKey(override), hashKey(join(temp.dir, ".gemini", "antigravity-cli"))],
      fallback: [],
    });
    expect(await harness.usageKeys(join(temp.dir, ".gemini2"))).toEqual({
      explicit: [hashKey(join(temp.dir, ".gemini2", "antigravity-cli"))],
      fallback: [],
    });
  });
});
