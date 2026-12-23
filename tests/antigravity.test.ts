import { lstatSync, mkdirSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { antigravityHarness, parseAgyUsage } from "../server/antigravity.ts";
import { tempDir } from "./helpers.ts";

const temp = tempDir();

afterEach(() => {
  vi.unstubAllEnvs();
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
});

const output = (groups: unknown) => JSON.stringify({ status: "SUCCESS", command: { name: "usage", data: { groups } } });

describe("parseAgyUsage", () => {
  it("turns each reported bucket into a window with the share used", () => {
    const usage = parseAgyUsage(
      output([
        {
          name: "Gemini models",
          buckets: [
            { window: "5h", remaining_fraction: 0.75, reset_time: "2026-12-11T15:00:00Z" },
            { window: "weekly", remaining_fraction: 0.05, reset_time: "1970-01-01T00:00:00Z" },
          ],
        },
      ]),
    );
    expect(usage).toEqual({
      error: null,
      windows: [
        { label: "Gemini · 5h", usedPct: 25, resetsAt: "2026-12-11T15:00:00Z", tone: "default" },
        // agy reports the Unix epoch for a window nobody has used yet.
        { label: "Gemini · Weekly", usedPct: 95, resetsAt: null, tone: "danger" },
      ],
    });
  });

  it("leaves out disabled buckets and buckets without a quota", () => {
    const usage = parseAgyUsage(
      output([{ name: "Claude models", buckets: [{ window: "5h", disabled: true, remaining_fraction: 1 }, { window: "weekly" }] }]),
    );
    expect(usage).toEqual({ windows: [], error: null });
  });

  it("reports agy's own error", () => {
    expect(parseAgyUsage(JSON.stringify({ status: "ERROR", error: "quota service unavailable" }))).toEqual({
      windows: [],
      error: "quota service unavailable",
    });
  });
});

describe("Antigravity usage caching and pruning", () => {
  function setupFakeAgy() {
    const bin = join(temp.dir, "bin");
    const responseFile = join(temp.dir, "agy-response.json");
    const callsFile = join(temp.dir, "agy-calls.log");
    const delayFile = join(temp.dir, "agy-delay");
    mkdirSync(bin, { recursive: true });
    writeFileSync(
      join(bin, "agy"),
      `#!/bin/sh
echo "call" >> "${callsFile}"
if [ -f "${delayFile}" ]; then sleep "$(cat "${delayFile}")"; fi
cat "${responseFile}"
`,
      { mode: 0o755 },
    );
    vi.stubEnv("PATH", `${bin}:${process.env.PATH ?? ""}`);
    const setResponse = (json: string) => writeFileSync(responseFile, json);
    const callCount = () => readFileSync(callsFile, "utf8").trim().split("\n").filter(Boolean).length;
    return { setResponse, callCount, delayFile };
  }

  it("caches usage per (dir, email), invalidates on re-login without leaking prior windows, and prunes dropped dirs", async () => {
    const { setResponse, callCount } = setupFakeAgy();
    const harness = antigravityHarness(temp.dir);
    const dir = join(temp.dir, ".gemini2");

    setResponse(output([{ name: "Gemini models", buckets: [{ window: "5h", remaining_fraction: 0.8 }] }]));
    const first = await harness.usage(dir, "old@example.com");
    expect(first).toEqual({ error: null, windows: [{ label: "Gemini · 5h", usedPct: 20, resetsAt: null, tone: "default" }] });

    // Same (dir, email) returns cached result without spawning agy again.
    expect(await harness.usage(dir, "old@example.com")).toEqual(first);
    expect(callCount()).toBe(1);

    // Re-login to a new email invalidates both usageCache and lastGoodUsage (failure must not show old@example.com's windows).
    setResponse(JSON.stringify({ status: "ERROR", error: "temporary error" }));
    const failedNew = await harness.usage(dir, "new@example.com");
    expect(failedNew).toEqual({ windows: [], error: "temporary error" });
    expect(callCount()).toBe(2);

    // Prune drops primary "" and added dir when omitted, forcing a fresh fetch afterwards.
    setResponse(output([{ name: "Gemini models", buckets: [{ window: "5h", remaining_fraction: 0.4 }] }]));
    await harness.usage(null, "primary@example.com");
    expect(callCount()).toBe(3);
    harness.pruneUsage(new Set());
    const afterPrune = await harness.usage(null, "primary@example.com");
    expect(afterPrune.windows[0]?.usedPct).toBe(60);
    expect(callCount()).toBe(4);
  });

  it("prevents an in-flight usage fetch from repopulating lastGoodUsage after pruneUsage", async () => {
    const { setResponse, delayFile } = setupFakeAgy();
    const harness = antigravityHarness(temp.dir);
    const dir = join(temp.dir, ".gemini2");

    setResponse(output([{ name: "Gemini models", buckets: [{ window: "5h", remaining_fraction: 0.5 }] }]));
    writeFileSync(delayFile, "0.1");
    const pending = harness.usage(dir, "one@example.com");
    harness.pruneUsage(new Set());
    await pending;

    // Because the in-flight entry was pruned, lastGoodUsage stays empty and a later failure has no stale fallback.
    writeFileSync(delayFile, "0");
    setResponse(JSON.stringify({ status: "ERROR", error: "offline" }));
    expect(await harness.usage(dir, "one@example.com")).toEqual({ windows: [], error: "offline" });
  });
});
