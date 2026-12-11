import { lstatSync, mkdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { mirrorEntries } from "../server/mirror.ts";
import { tempDir } from "./helpers.ts";

const temp = tempDir();

/** A primary and an account directory in the test's temporary directory. */
function dirs() {
  const primary = join(temp.dir, "primary");
  const account = join(temp.dir, "account");
  mkdirSync(primary);
  return { primary, account };
}

const isLinkTo = (path: string, target: string) => lstatSync(path).isSymbolicLink() && readlinkSync(path) === target;

describe("mirrorEntries", () => {
  it("creates the account directory and links what the primary has", async () => {
    const { primary, account } = dirs();
    writeFileSync(join(primary, "settings.json"), "{}");
    mkdirSync(join(primary, "plugins", "cache"), { recursive: true });

    const issues = await mirrorEntries(primary, account, [{ path: "settings.json" }, { path: "plugins/cache" }, { path: "hooks" }]);

    expect(issues).toEqual([]);
    expect(isLinkTo(join(account, "settings.json"), join(primary, "settings.json"))).toBe(true);
    expect(isLinkTo(join(account, "plugins", "cache"), join(primary, "plugins", "cache"))).toBe(true);
    // The parent of a linked entry stays the account's own directory.
    expect(lstatSync(join(account, "plugins")).isDirectory()).toBe(true);
    // Nothing is linked for an entry the primary lacks.
    expect(() => lstatSync(join(account, "hooks"))).toThrow();
  });

  it("leaves a correct link alone and reports a link that points elsewhere", async () => {
    const { primary, account } = dirs();
    mkdirSync(account);
    for (const name of ["a", "b"]) writeFileSync(join(primary, name), name);
    symlinkSync(join(primary, "a"), join(account, "a"));
    symlinkSync("/somewhere/else", join(account, "b"));

    const issues = await mirrorEntries(primary, account, [{ path: "a" }, { path: "b" }]);

    expect(isLinkTo(join(account, "a"), join(primary, "a"))).toBe(true);
    expect(readlinkSync(join(account, "b"))).toBe("/somewhere/else");
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain(join(account, "b"));
  });

  it("replaces a private copy of a file only where the entry allows it", async () => {
    const { primary, account } = dirs();
    mkdirSync(account);
    for (const name of ["registry.json", "settings.json"]) {
      writeFileSync(join(primary, name), "primary");
      writeFileSync(join(account, name), "private");
    }

    const issues = await mirrorEntries(primary, account, [{ path: "registry.json", replaceFile: true }, { path: "settings.json" }]);

    expect(isLinkTo(join(account, "registry.json"), join(primary, "registry.json"))).toBe(true);
    expect(readFileSync(join(account, "settings.json"), "utf8")).toBe("private");
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain(join(account, "settings.json"));
  });

  it("replaces an empty directory but never one with content", async () => {
    const { primary, account } = dirs();
    for (const name of ["projects", "todos"]) mkdirSync(join(primary, name));
    mkdirSync(join(account, "projects"), { recursive: true });
    mkdirSync(join(account, "todos"));
    writeFileSync(join(account, "todos", "own.json"), "[]");

    const issues = await mirrorEntries(primary, account, [{ path: "projects" }, { path: "todos" }]);

    expect(isLinkTo(join(account, "projects"), join(primary, "projects"))).toBe(true);
    expect(readFileSync(join(account, "todos", "own.json"), "utf8")).toBe("[]");
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain(join(account, "todos"));
  });

  it("reports a missing primary directory without creating the account's", async () => {
    const account = join(temp.dir, "account");
    const issues = await mirrorEntries(join(temp.dir, "missing"), account, [{ path: "settings.json" }]);
    expect(issues).toHaveLength(1);
    expect(() => lstatSync(account)).toThrow();
  });

  it("creates a shared directory the primary lacks, where the entry asks for it", async () => {
    const { primary, account } = dirs();

    const issues = await mirrorEntries(primary, account, [{ path: "projects", createDir: true }, { path: "hooks" }]);

    expect(issues).toEqual([]);
    expect(lstatSync(join(primary, "projects")).isDirectory()).toBe(true);
    expect(isLinkTo(join(account, "projects"), join(primary, "projects"))).toBe(true);
    expect(() => lstatSync(join(primary, "hooks"))).toThrow();
  });

  it("refuses an account directory that overlaps the primary's", async () => {
    const { primary } = dirs();
    writeFileSync(join(primary, "registry.json"), "primary");
    symlinkSync(primary, join(temp.dir, "alias"));

    // The primary itself, a link to it, a directory inside it, and one that holds it.
    for (const account of [primary, join(temp.dir, "alias"), join(primary, "inside"), temp.dir]) {
      const issues = await mirrorEntries(primary, account, [{ path: "registry.json", replaceFile: true }]);
      expect(issues).toHaveLength(1);
    }
    expect(readFileSync(join(primary, "registry.json"), "utf8")).toBe("primary");
    expect(() => lstatSync(join(temp.dir, "registry.json"))).toThrow();
    expect(() => lstatSync(join(primary, "inside"))).toThrow();
  });

  it("refuses a directory inside the primary's even when its name starts with two dots or it is reached through a link", async () => {
    const { primary } = dirs();
    symlinkSync(primary, join(temp.dir, "alias"));
    symlinkSync(join(primary, "missing"), join(temp.dir, "dangling"));

    for (const account of [join(primary, "..own"), join(temp.dir, "alias", "inside"), join(temp.dir, "dangling")]) {
      expect(await mirrorEntries(primary, account, [{ path: "registry.json" }])).toHaveLength(1);
    }
    expect(() => lstatSync(join(primary, "..own"))).toThrow();
    expect(() => lstatSync(join(primary, "inside"))).toThrow();
    expect(() => lstatSync(join(primary, "missing"))).toThrow();
  });

  it("never removes an entry that is already the primary's, reached through a link further up", async () => {
    const { primary, account } = dirs();
    mkdirSync(join(primary, "plugins", "cache"), { recursive: true });
    writeFileSync(join(primary, "plugins", "registry.json"), "primary");
    mkdirSync(account);
    // The whole parent directory was linked by hand.
    symlinkSync(join(primary, "plugins"), join(account, "plugins"));

    const issues = await mirrorEntries(primary, account, [{ path: "plugins/registry.json", replaceFile: true }, { path: "plugins/cache" }]);

    expect(issues).toEqual([]);
    expect(lstatSync(join(primary, "plugins", "registry.json")).isFile()).toBe(true);
    expect(readFileSync(join(primary, "plugins", "registry.json"), "utf8")).toBe("primary");
    expect(lstatSync(join(primary, "plugins", "cache")).isDirectory()).toBe(true);
  });

  it("never removes the account's file when the primary's entry is a link to it", async () => {
    const { primary, account } = dirs();
    mkdirSync(account);
    writeFileSync(join(account, "registry.json"), "only copy");
    symlinkSync(join(account, "registry.json"), join(primary, "registry.json"));

    expect(await mirrorEntries(primary, account, [{ path: "registry.json", replaceFile: true }])).toEqual([]);
    expect(readFileSync(join(account, "registry.json"), "utf8")).toBe("only copy");
  });

  it("goes on with the other entries when one cannot be shared", async () => {
    const { primary, account } = dirs();
    mkdirSync(join(primary, "plugins"));
    writeFileSync(join(primary, "plugins", "registry.json"), "primary");
    writeFileSync(join(primary, "settings.json"), "{}");
    mkdirSync(account);
    // A file where the parent directory of the first entry belongs.
    writeFileSync(join(account, "plugins"), "in the way");

    const issues = await mirrorEntries(primary, account, [{ path: "plugins/registry.json" }, { path: "settings.json" }]);

    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain(join(account, "plugins", "registry.json"));
    expect(isLinkTo(join(account, "settings.json"), join(primary, "settings.json"))).toBe(true);
  });
});
