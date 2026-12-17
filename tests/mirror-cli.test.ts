import { execFile } from "node:child_process";
import { lstatSync, mkdirSync, readlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { tempDir } from "./helpers.ts";

const temp = tempDir();
const script = fileURLToPath(new URL("../scripts/mirror.ts", import.meta.url));

/** Runs the command as a user would, with plain Node and the temporary directory as home. */
const mirror = (...args: string[]) =>
  promisify(execFile)(process.execPath, [script, ...args], { env: { ...process.env, HOME: temp.dir } }).then(
    (result) => ({ code: 0, ...result }),
    (err: { code: number; stderr: string }) => ({ code: err.code, stderr: err.stderr }),
  );

describe("scripts/mirror.ts", () => {
  it("mirrors the primary into the directory with plain Node and reports what it could not share", async () => {
    mkdirSync(join(temp.dir, ".claude"));
    writeFileSync(join(temp.dir, ".claude", "settings.json"), "{}");

    expect((await mirror("claude", "~/.claude2")).code).toBe(0);
    expect(readlinkSync(join(temp.dir, ".claude2", "settings.json"))).toBe(join(temp.dir, ".claude", "settings.json"));

    mkdirSync(join(temp.dir, ".claude3"));
    writeFileSync(join(temp.dir, ".claude3", "settings.json"), '{"own":true}');
    const own = await mirror("claude", join(temp.dir, ".claude3"));
    expect(own.code).toBe(1);
    expect(own.stderr).toContain(join(temp.dir, ".claude3", "settings.json"));
    expect(lstatSync(join(temp.dir, ".claude3", "settings.json")).isFile()).toBe(true);
  });

  it("mirrors a Codex account with plain Node", async () => {
    mkdirSync(join(temp.dir, ".codex"));
    writeFileSync(join(temp.dir, ".codex", "config.toml"), "");
    expect((await mirror("codex", "~/.codex2")).code).toBe(0);
    expect(readlinkSync(join(temp.dir, ".codex2", "config.toml"))).toBe(join(temp.dir, ".codex", "config.toml"));
  });

  it("rejects an unknown provider without touching anything", async () => {
    expect((await mirror("opencode", "~/.opencode2")).code).toBe(2);
    expect(() => lstatSync(join(temp.dir, ".opencode2"))).toThrow();
  });
});
