import { randomUUID } from "node:crypto";
import { readFile, rename, rm, stat, writeFile } from "node:fs/promises";

type Profile = Record<string, unknown>;

/**
 * Keys of Claude Code's `.claude.json` that belong to one login: identity, entitlement, an API key
 * login's key, and caches and notices scoped to the account. Everything else (MCP servers, project
 * trust, preferences, usage state) is shared.
 */
const OWN_KEY =
  /^(oauthAccount|userID|machineID|primaryApiKey|customApiKeyResponses|hasAvailableSubscription|subscriptionNoticeCount|firstStart|claudeCodeFirstTokenDate|remoteControlMachineId|migrationVersion|seenNotifications|claudeAiMcpEverConnected|mcpNeedsAuthNoticed|penguinModeOrgEnabled|groveChoiceSeenAt|fotwUpsellFulfilled|hasResetAutoModeOptInForDefaultOffer)|Cache|^cached|MigrationComplete|^passes|Upsell/;

const isRecord = (value: unknown): value is Profile => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The added account's profile with the primary's shared keys copied over it. The account's own
 * keys stay untouched, and its projects are kept, the primary winning per project.
 */
export function mergeProfile(primary: Profile, account: Profile): Profile {
  const shared = Object.fromEntries(Object.entries(primary).filter(([key]) => !OWN_KEY.test(key)));
  const projects = { ...(isRecord(account.projects) ? account.projects : {}), ...(isRecord(primary.projects) ? primary.projects : {}) };
  return { ...account, ...shared, projects };
}

async function readProfile(path: string): Promise<Profile | null> {
  const text = await readFile(path, "utf8").catch(() => null);
  if (text === null) return null;
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed)) throw new Error("not a JSON object");
  return parsed;
}

/**
 * Brings the added account's `.claude.json` up to date with the primary's. Does nothing until
 * both exist: Claude Code writes the account's file on sign-in. Returns why it could not, or null.
 */
export async function syncProfile(primaryPath: string, accountPath: string): Promise<string | null> {
  try {
    const before = await stat(accountPath).catch(() => null);
    const [primary, account] = await Promise.all([readProfile(primaryPath), readProfile(accountPath)]);
    if (!primary || !account || !before) return null;
    const merged = mergeProfile(primary, account);
    if (JSON.stringify(merged) === JSON.stringify(account)) return null;
    // Written beside the target and renamed into place, so Claude Code never reads half a file.
    const temp = `${accountPath}.mirror.${randomUUID()}`;
    try {
      await writeFile(temp, `${JSON.stringify(merged, null, 2)}\n`, { mode: 0o600 });
      // Claude Code rewrites its profile often, for one at sign-in. If it did so since the read,
      // the merge is stale: leave the file to the next mirror instead of undoing that write.
      const now = await stat(accountPath);
      if (now.mtimeMs === before.mtimeMs && now.ino === before.ino) await rename(temp, accountPath);
    } finally {
      await rm(temp, { force: true });
    }
    return null;
  } catch (err) {
    return `${accountPath} was not updated from ${primaryPath}: ${err instanceof Error ? err.message : String(err)}`;
  }
}
