import { execFileSync, spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ANTIGRAVITY_COMMAND, antigravityHarness } from "../server/antigravity.ts";
import { hashKey } from "../server/harness.ts";
import { tempDir } from "./helpers.ts";

const temp = tempDir();

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the dedicated Antigravity command", () => {
  const script = fileURLToPath(new URL("../scripts/antigravity-command.ts", import.meta.url));
  const generate = (...args: string[]) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env: { HOME: temp.dir } });

  it("prints the existing agy command by default", () => {
    const result = generate();
    expect(result.status).toBe(0);
    // Already saved in daemon configurations. The generator and matcher may change together.
    expect(JSON.parse(result.stdout)).toEqual([
      "/bin/sh",
      "-c",
      'if [ -n "$PASEO_MULTI_ACCOUNT_AGY_DIR" ]; then set -- "--gemini_dir=$PASEO_MULTI_ACCOUNT_AGY_DIR" "$@"; unset ANTIGRAVITY_HOME; fi; unset PASEO_MULTI_ACCOUNT_AGY_DIR; exec "$0" "$@"',
      "agy",
      "acp",
    ]);
  });

  it("rejects relative executable names and extra arguments without printing a command", () => {
    for (const args of [[""], ["./agy"], ["other"], [join(temp.dir, "agy"), "acp"]]) {
      const result = generate(...args);
      expect(result.status).toBe(2);
      expect(result.stderr).toMatch(/usage/i);
      expect(result.stdout).toBe("");
    }
  });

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

  it("runs an absolute executable unchanged, with the selected account and scope and no extra wrap", () => {
    const target = join(temp.dir, "probe");
    const executable = join(temp.dir, "custom agy ' $HOME ; *");
    writeFileSync(
      target,
      `#!/bin/sh
printf "%s\\n" "$0" "$PASEO_SCOPE_ID" "\${PASEO_MULTI_ACCOUNT_AGY_DIR-unset}" "\${ANTIGRAVITY_HOME-unset}" "$@"
`,
      { mode: 0o700 },
    );
    symlinkSync(target, executable);
    const [shell, flag, launcher] = ANTIGRAVITY_COMMAND;
    const result = generate(executable);
    expect(result.status).toBe(0);
    const command: unknown = JSON.parse(result.stdout);
    expect(command).toEqual([shell, flag, launcher, executable, "acp"]);

    const harness = antigravityHarness(temp.dir);
    const dir = join(temp.dir, "account two");
    const env = { HOME: temp.dir, PATH: temp.dir, PASEO_SCOPE_ID: "work" };
    const added = harness.launch(env, dir, [], command);
    expect(added.wrap).toBeUndefined();
    expect(added.env.PASEO_MULTI_ACCOUNT_AGY_DIR).toBe(dir);
    expect(added.env.ANTIGRAVITY_HOME).toBe(join(dir, "antigravity-cli"));
    expect(added.env.SSH_CONNECTION).toBeTruthy();
    const run = (launchEnv: Record<string, string>, ...args: string[]) =>
      execFileSync(shell, [flag, launcher, executable, ...args], { env: launchEnv, encoding: "utf8" });
    const output = `${executable}\nwork\nunset\nunset\n`;
    expect(run(added.env, "acp")).toBe(`${output}--gemini_dir=${dir}\nacp\n`);
    expect(run(added.env, "-p", "/usage")).toBe(`${output}--gemini_dir=${dir}\n-p\n/usage\n`);

    const primary = harness.launch(added.env, null, [], command);
    expect(primary).toEqual({ env });
    expect(run(primary.env, "acp")).toBe(`${output}acp\n`);
    expect(run(primary.env, "--version")).toBe(`${output}--version\n`);
  });

  it("accepts only the dedicated shell, script and arguments around an absolute path or agy", () => {
    const harness = antigravityHarness(temp.dir);
    const [shell, flag, launcher] = ANTIGRAVITY_COMMAND;
    const executable = join(temp.dir, "custom");
    const dir = join(temp.dir, "account");
    for (const command of [
      [shell, "-x", launcher, executable, "acp"],
      [shell, flag, `${launcher} `, executable, "acp"],
      [shell, flag, launcher, "./agy", "acp"],
      [shell, flag, launcher, "other", "acp"],
      [shell, flag, launcher, executable, "--version"],
      [shell, flag, launcher, executable],
      [shell, flag, launcher, executable, "acp", "extra"],
    ]) {
      expect(() => harness.launch({}, dir, [], command)).toThrow(/launcher/);
    }
    expect(harness.launch({}, dir, [], [executable, "acp"]).wrap?.at(-1)).toBe(dir);
  });
});

describe("the Antigravity mirror", () => {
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
