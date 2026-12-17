import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { UsageAccount } from "@getpaseo/plugin/server/usage";
import { afterEach, beforeEach, vi } from "vitest";
import { inputSchema as claudeInput } from "../server/vendor/claude/shared/input.ts";
import { inputSchema as codexInput } from "../server/vendor/codex/shared/input.ts";

/**
 * Gives each test of the calling file its own temporary directory and removes it afterwards, so no
 * test touches a real login directory.
 */
export function tempDir(): { readonly dir: string } {
  let dir = "";
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "multi-account-test-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    get dir() {
      return dir;
    },
  };
}

/** Environment variables that turn Paseo's Claude or Codex usage discovery away from the login files under the home directory. */
const LOGIN_OVERRIDES = [
  "CLAUDE_CODE_OAUTH_TOKEN",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
  "CODEX_API_KEY",
  "CODEX_ACCESS_TOKEN",
  "OPENAI_BASE_URL",
  "PI_CODING_AGENT_DIR",
];

/** Makes a test's usage discovery read only login files under `home`. Undo with `vi.unstubAllEnvs()`. */
export function isolateLogins(home: string): void {
  vi.stubEnv("HOME", home);
  for (const name of LOGIN_OVERRIDES) vi.stubEnv(name, "");
}

/**
 * Signs the Claude login directory `dir` in with an expired token. Paseo's discovery lists such a
 * login from the file alone, without asking the network whose it is.
 */
export function signInClaude(dir: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "expired-test-token", expiresAt: 1 } }));
}

/** Signs the Codex login directory `dir` in with an unsigned fake JWT so discovery reads it locally without network access. */
export function signInCodex(dir: string, email?: string): void {
  mkdirSync(dir, { recursive: true });
  const payload = email ? { email } : { sub: "test-user" };
  const token = `eyJ0eXAiOiJKV1QifQ.${Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")}.sig`;
  writeFileSync(join(dir, "auth.json"), JSON.stringify({ tokens: { access_token: token } }));
}

/** The login directories of the Claude cards a usage discovery returned, sorted. */
export function cardDirs(accounts: readonly UsageAccount[]): string[] {
  return accounts
    .map((account) => {
      const { route } = claudeInput.parse(account.input);
      if (!("path" in route)) throw new Error("a card that is not read from a login file");
      return dirname(route.path);
    })
    .sort();
}

/** The login directories of the Codex cards a usage discovery returned, sorted. */
export function codexCardDirs(accounts: readonly UsageAccount[]): string[] {
  return accounts
    .map((account) => {
      const { route } = codexInput.parse(account.input);
      return dirname(route.path);
    })
    .sort();
}
