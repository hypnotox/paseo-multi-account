import { mkdirSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { antigravityHarness, parseAgyUsage } from "../server/antigravity.ts";
import { tempDir } from "./helpers.ts";

const temp = tempDir();

describe("the Antigravity mirror", () => {
  it("replaces copies of the rewritten files and preserves files at shared directory paths", async () => {
    const primary = join(temp.dir, ".gemini");
    const added = join(temp.dir, ".gemini2");
    for (const dir of [primary, added]) {
      mkdirSync(join(dir, "antigravity-cli"), { recursive: true });
      for (const name of ["settings.json", "history.jsonl"]) writeFileSync(join(dir, "antigravity-cli", name), "copy");
    }
    mkdirSync(join(primary, "config"));
    writeFileSync(join(added, "config"), "keep this file");

    const issues = await antigravityHarness(temp.dir).mirror(added);

    expect(issues).toEqual([expect.stringContaining(join(added, "config"))]);
    expect(readFileSync(join(added, "config"), "utf8")).toBe("keep this file");
    for (const name of ["settings.json", "history.jsonl"]) {
      expect(readlinkSync(join(added, "antigravity-cli", name))).toBe(join(primary, "antigravity-cli", name));
    }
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
