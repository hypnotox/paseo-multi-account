import { createHash } from "node:crypto";
import { isAccountProvider, PRIMARY_ACCOUNT, type Provider } from "../shared/accounts.ts";
import { managedAccountKey } from "../shared/reconcile.ts";
import type { Reading } from "../shared/usage.ts";
import type { ParsedUsageEntry } from "./usage-parser.ts";

/** Locally resolved identity of one configured managed account in `accounts.json`. */
export interface ManagedUsageSlot {
  readonly provider: Provider;
  readonly accountId: string;
  readonly dir: string;
  readonly disabled: boolean;
  readonly email: string | null;
  /** Exact non-route account keys (Antigravity dir hash, Codex account_id/chatgpt_account_id, Claude uuid.orgUuid, discovered keys). */
  readonly explicitKeys: ReadonlySet<string>;
  /** Deterministic route-hash fallbacks (used when a login is expired/offline before profile resolution). */
  readonly fallbackKeys: ReadonlySet<string>;
}

function opaqueUnmanagedKey(provider: string, loginKey: string): string {
  return createHash("sha256").update(`${provider}:${loginKey}`).digest("hex").slice(0, 24);
}

function entryScore(entry: ParsedUsageEntry): number {
  const available = entry.status === "available" ? 2 : 0;
  const hasMetrics = entry.metrics.length > 0 ? 1 : 0;
  return available + hasMetrics;
}

function shouldReplace(existing: ParsedUsageEntry, candidate: ParsedUsageEntry): boolean {
  const existingScore = entryScore(existing);
  const candidateScore = entryScore(candidate);
  if (candidateScore !== existingScore) return candidateScore > existingScore;
  const existingMs = Date.parse(existing.syncedAt ?? "");
  const candidateMs = Date.parse(candidate.syncedAt ?? "");
  const existingFinite = Number.isFinite(existingMs);
  const candidateFinite = Number.isFinite(candidateMs);
  if (candidateFinite !== existingFinite) return candidateFinite;
  if (candidateFinite && existingFinite && candidateMs !== existingMs) return candidateMs > existingMs;
  // Final tie-breaker: prefer the plugin's own added-account source over built-in overlap.
  return candidate.sourceId !== candidate.provider && existing.sourceId === existing.provider;
}

function findSlotByKey(provider: Provider, loginKey: string, slots: readonly ManagedUsageSlot[]): ManagedUsageSlot | null {
  for (const slot of slots) {
    if (slot.provider === provider && slot.explicitKeys.has(loginKey)) return slot;
  }
  for (const slot of slots) {
    if (slot.provider === provider && slot.fallbackKeys.has(loginKey)) return slot;
  }
  return null;
}

function findSlotByEmailFallback(
  entry: ParsedUsageEntry,
  provider: Provider,
  slots: readonly ManagedUsageSlot[],
  matchedSlotKeys: ReadonlySet<string>,
): ManagedUsageSlot | null {
  if (!entry.accountLabel) return null;
  const targetEmail = entry.accountLabel.toLowerCase();
  const isPrimarySource = entry.sourceId === provider;

  // Never email-bind onto a slot that already has an explicit non-route account key that disagreed
  // with `entry.loginKey` (protects multi-workspace same-email accounts and unmanaged Pi/OpenCode logins).
  const eligible = slots.filter(
    (slot) =>
      slot.provider === provider &&
      slot.explicitKeys.size === 0 &&
      slot.email?.toLowerCase() === targetEmail &&
      !matchedSlotKeys.has(managedAccountKey(slot.provider, slot.accountId)),
  );
  if (!eligible.length) return null;

  const preferred = eligible.find((slot) => (isPrimarySource ? slot.accountId === PRIMARY_ACCOUNT : slot.accountId !== PRIMARY_ACCOUNT));
  return preferred ?? eligible[0] ?? null;
}

function toReading(key: string, accountId: string | null, number: number, entry: ParsedUsageEntry): Reading {
  return {
    key,
    provider: entry.provider,
    title: entry.sourceLabel,
    number,
    accountId,
    syncedAt: entry.syncedAt,
    stale: entry.stale,
    status: entry.status,
    refreshMode: entry.refreshMode,
    planLabel: entry.planLabel,
    statusDetail: entry.statusDetail,
    metrics: [...entry.metrics],
  };
}

/**
 * Reconciles parsed Paseo usage entries with configured managed accounts:
 * - Managed accounts bind deterministically via local/discovered account keys (with guarded email fallback),
 *   receive slot keys (`account:<provider>:<id>`) and true account numbers, deduplicate built-in vs
 *   `multi-account-*` overlap, and omit soft-disabled slots.
 * - Unmatched entries (other Paseo usage sources or unmanaged Pi/OpenCode logins) keep opaque hashed keys.
 */
export function reconcileUsageEntries(
  entries: readonly ParsedUsageEntry[],
  slots: readonly ManagedUsageSlot[],
): { readings: Reading[]; reportIds: Map<string, string>; entryKeyById: Map<string, string> } {
  // Pass 1: exact key matches first so email fallback never steals a slot owned by an exact key.
  const exactMatches = new Map<ParsedUsageEntry, ManagedUsageSlot>();
  const matchedSlotKeys = new Set<string>();
  for (const entry of entries) {
    if (!isAccountProvider(entry.provider)) continue;
    const slot = findSlotByKey(entry.provider, entry.loginKey, slots);
    if (slot) {
      exactMatches.set(entry, slot);
      matchedSlotKeys.add(managedAccountKey(slot.provider, slot.accountId));
    }
  }

  const chosen = new Map<string, { entry: ParsedUsageEntry; reading: Reading }>();
  const reportIds = new Map<string, string>();
  const entryKeyById = new Map<string, string>();

  const record = (key: string, accountId: string | null, number: number, entry: ParsedUsageEntry) => {
    entryKeyById.set(entry.id, key);
    const existing = chosen.get(key);
    if (existing && !shouldReplace(existing.entry, entry)) return;
    chosen.set(key, { entry, reading: toReading(key, accountId, number, entry) });
    reportIds.set(key, entry.id);
  };

  for (const entry of entries) {
    if (isAccountProvider(entry.provider)) {
      const slot = exactMatches.get(entry) ?? findSlotByEmailFallback(entry, entry.provider, slots, matchedSlotKeys);
      if (slot) {
        if (slot.disabled) continue;
        const slotKey = managedAccountKey(slot.provider, slot.accountId);
        matchedSlotKeys.add(slotKey);
        record(slotKey, slot.accountId, Number(slot.accountId), entry);
        continue;
      }
    }
    const key = opaqueUnmanagedKey(entry.provider, entry.loginKey);
    record(key, null, 1, entry);
  }

  return {
    readings: [...chosen.values()].map((item) => item.reading),
    reportIds,
    entryKeyById,
  };
}
