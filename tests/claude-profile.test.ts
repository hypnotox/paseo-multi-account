import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { mergeProfile, syncProfile } from "../server/claude-profile.ts";
import { tempDir } from "./helpers.ts";

const temp = tempDir();

const primary = {
  oauthAccount: { emailAddress: "one@example.com" },
  userID: "user-1",
  cachedGrowthBookFeatures: { one: true },
  s1mAccessCache: { one: true },
  mcpServers: { search: { command: "search-mcp" } },
  theme: "dark",
  projects: { "/work/a": { trusted: true }, "/work/shared": { trusted: true } },
};
const account = {
  oauthAccount: { emailAddress: "two@example.com" },
  userID: "user-2",
  cachedGrowthBookFeatures: { two: true },
  theme: "light",
  ownSetting: "kept",
  projects: { "/work/b": { trusted: true }, "/work/shared": { trusted: false } },
};

describe("mergeProfile", () => {
  const merged = mergeProfile(primary, account);

  it("keeps the account's identity and account-scoped caches", () => {
    expect(merged.oauthAccount).toEqual(account.oauthAccount);
    expect(merged.userID).toBe("user-2");
    expect(merged.cachedGrowthBookFeatures).toEqual({ two: true });
    expect(merged).not.toHaveProperty("s1mAccessCache");
  });

  it("never copies an API key login's key or subscription state", () => {
    const withKey = mergeProfile(
      { ...primary, primaryApiKey: "sk-one", customApiKeyResponses: { approved: ["one"] }, hasAvailableSubscription: true },
      { ...account, primaryApiKey: "sk-two" },
    );
    expect(withKey.primaryApiKey).toBe("sk-two");
    expect(withKey).not.toHaveProperty("customApiKeyResponses");
    expect(withKey).not.toHaveProperty("hasAvailableSubscription");
    expect(mergeProfile({ ...primary, primaryApiKey: "sk-one" }, account)).not.toHaveProperty("primaryApiKey");
  });

  it("takes shared keys from the primary and keeps what only the account has", () => {
    expect(merged.mcpServers).toEqual(primary.mcpServers);
    expect(merged.theme).toBe("dark");
    expect(merged.ownSetting).toBe("kept");
  });

  it("merges projects, the primary winning per project", () => {
    expect(merged.projects).toEqual({
      "/work/a": { trusted: true },
      "/work/b": { trusted: true },
      "/work/shared": { trusted: true },
    });
  });
});

describe("syncProfile", () => {
  const paths = () => ({ primaryPath: join(temp.dir, "primary.json"), accountPath: join(temp.dir, "account.json") });

  it("writes the merged profile, readable by the owner only, and then leaves it alone", async () => {
    const { primaryPath, accountPath } = paths();
    writeFileSync(primaryPath, JSON.stringify(primary));
    writeFileSync(accountPath, JSON.stringify(account));

    expect(await syncProfile(primaryPath, accountPath)).toBeNull();
    expect(JSON.parse(readFileSync(accountPath, "utf8"))).toEqual(mergeProfile(primary, account));
    expect(statSync(accountPath).mode & 0o777).toBe(0o600);

    const written = statSync(accountPath).ino;
    expect(await syncProfile(primaryPath, accountPath)).toBeNull();
    expect(statSync(accountPath).ino).toBe(written);
  });

  it("waits for the account to have a profile", async () => {
    const { primaryPath, accountPath } = paths();
    writeFileSync(primaryPath, JSON.stringify(primary));
    expect(await syncProfile(primaryPath, accountPath)).toBeNull();
    expect(() => statSync(accountPath)).toThrow();
  });

  it("reports a profile it cannot read and leaves it untouched", async () => {
    const { primaryPath, accountPath } = paths();
    writeFileSync(primaryPath, JSON.stringify(primary));
    writeFileSync(accountPath, "{ not json");
    expect(await syncProfile(primaryPath, accountPath)).toContain(accountPath);
    expect(readFileSync(accountPath, "utf8")).toBe("{ not json");
  });
});
