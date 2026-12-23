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
  /** Current authoritative local keys (Antigravity dir hash, Codex winning account ID, Claude uuid.orgUuid). */
  readonly explicitKeys: ReadonlySet<string>;
  /** Historical keys observed during added-account `discover()`, lower priority than current local keys. */
  readonly discoveredKeys: ReadonlySet<string>;
  /** Deterministic route-hash fallbacks (emitted by Paseo when credentials are expired or unresolved). */
  readonly fallbackKeys: ReadonlySet<string>;
}

interface LoginGroup {
  readonly provider: string;
  readonly loginKey: string;
  readonly ids: string[];
  winner: ParsedUsageEntry;
  hasPrimarySource: boolean;
  hasAddedSource: boolean;
  email: string | null;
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

/** Groups equivalent built-in and `multi-account-*` reports by `(provider, loginKey)` before slot assignment. */
function groupByLogin(entries: readonly ParsedUsageEntry[]): LoginGroup[] {
  const byLogin = new Map<string, LoginGroup>();
  for (const entry of entries) {
    const groupKey = `${entry.provider}\0${entry.loginKey}`;
    const isPrimary = entry.sourceId === entry.provider;
    const existing = byLogin.get(groupKey);
    if (!existing) {
      byLogin.set(groupKey, {
        provider: entry.provider,
        loginKey: entry.loginKey,
        ids: [entry.id],
        winner: entry,
        hasPrimarySource: isPrimary,
        hasAddedSource: !isPrimary,
        email: entry.accountLabel,
      });
      continue;
    }
    existing.ids.push(entry.id);
    if (isPrimary) existing.hasPrimarySource = true;
    else existing.hasAddedSource = true;
    if (shouldReplace(existing.winner, entry)) existing.winner = entry;
    if (!existing.email && entry.accountLabel) existing.email = entry.accountLabel;
  }
  return [...byLogin.values()];
}

/**
 * Matches a `(provider, loginKey)` against managed slots strictly by precedence tier:
 * 1. Current local `explicitKeys`
 * 2. Historical `discoveredKeys`
 * 3. Local route-hash `fallbackKeys`
 *
 * Within a tier, a match succeeds ONLY when exactly one slot claims `loginKey`; ambiguous claims
 * return `"ambiguous"` so lower tiers or email fallback never assign usage to the wrong slot.
 */
function findUniqueSlotByKey(
  provider: Provider,
  loginKey: string,
  slots: readonly ManagedUsageSlot[],
): ManagedUsageSlot | "ambiguous" | null {
  const providerSlots = slots.filter((slot) => slot.provider === provider);
  for (const tier of ["explicitKeys", "discoveredKeys", "fallbackKeys"] as const) {
    const matches = providerSlots.filter((slot) => slot[tier].has(loginKey));
    if (matches.length === 1) return matches[0] ?? null;
    if (matches.length > 1) return "ambiguous";
  }
  return null;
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
 * - Groups equivalent reports by `(provider, loginKey)` first so built-in vs `multi-account-*`
 *   overlap can never split into one managed reading plus an unmanaged duplicate.
 * - Pass 1 binds unique key matches in strict precedence order (`explicitKeys` -> `discoveredKeys`
 *   -> `fallbackKeys`), refusing ambiguous multi-slot key claims.
 * - Pass 2 applies order-independent email fallback ONLY when unmatched groups and eligible slots
 *   (those with no current explicit or discovered keys) have an unambiguous 1-to-1 relationship.
 * - Soft-disabled managed slots are omitted from `readings` and `reportIds`; unmatched logins keep
 *   opaque hashed keys.
 */
export function reconcileUsageEntries(
  entries: readonly ParsedUsageEntry[],
  slots: readonly ManagedUsageSlot[],
): { readings: Reading[]; reportIds: Map<string, string>; entryKeyById: Map<string, string> } {
  const loginGroups = groupByLogin(entries);
  const assignedSlot = new Map<LoginGroup, ManagedUsageSlot>();
  const ambiguousGroups = new Set<LoginGroup>();
  const matchedSlotKeys = new Set<string>();

  // Pass 1: unique tier-ordered key matching.
  for (const group of loginGroups) {
    if (!isAccountProvider(group.provider)) continue;
    const match = findUniqueSlotByKey(group.provider, group.loginKey, slots);
    if (match === "ambiguous") {
      ambiguousGroups.add(group);
    } else if (match) {
      assignedSlot.set(group, match);
      matchedSlotKeys.add(managedAccountKey(match.provider, match.accountId));
    }
  }

  // Pass 2: order-independent, unambiguous email fallback for slots lacking explicit/discovered keys.
  const unmatchedByProviderEmail = new Map<string, { provider: Provider; email: string; groups: LoginGroup[] }>();
  for (const group of loginGroups) {
    if (!isAccountProvider(group.provider) || assignedSlot.has(group) || ambiguousGroups.has(group) || !group.email) continue;
    const email = group.email.toLowerCase();
    const bucketKey = `${group.provider}\0${email}`;
    const bucket = unmatchedByProviderEmail.get(bucketKey);
    if (bucket) bucket.groups.push(group);
    else unmatchedByProviderEmail.set(bucketKey, { provider: group.provider, email, groups: [group] });
  }

  for (const { provider, email, groups } of unmatchedByProviderEmail.values()) {
    // Only bind via email when a single unmatched login carries that email (prevents order-dependent
    // guessing between multiple distinct logins sharing one email address).
    if (groups.length !== 1) continue;
    const group = groups[0];
    if (!group) continue;

    const eligible = slots.filter(
      (slot) =>
        slot.provider === provider &&
        slot.explicitKeys.size === 0 &&
        slot.discoveredKeys.size === 0 &&
        slot.email?.toLowerCase() === email &&
        !matchedSlotKeys.has(managedAccountKey(slot.provider, slot.accountId)),
    );
    if (eligible.length === 1 && eligible[0]) {
      assignedSlot.set(group, eligible[0]);
      matchedSlotKeys.add(managedAccountKey(eligible[0].provider, eligible[0].accountId));
      continue;
    }
    if (eligible.length > 1) {
      // Narrow strictly by source kind (primary-only vs added-only); if still ambiguous, leave unmanaged.
      const sourceMatched =
        group.hasAddedSource && !group.hasPrimarySource
          ? eligible.filter((slot) => slot.accountId !== PRIMARY_ACCOUNT)
          : group.hasPrimarySource && !group.hasAddedSource
            ? eligible.filter((slot) => slot.accountId === PRIMARY_ACCOUNT)
            : [];
      if (sourceMatched.length === 1 && sourceMatched[0]) {
        assignedSlot.set(group, sourceMatched[0]);
        matchedSlotKeys.add(managedAccountKey(sourceMatched[0].provider, sourceMatched[0].accountId));
      }
    }
  }

  const chosen = new Map<string, { entry: ParsedUsageEntry; reading: Reading }>();
  const reportIds = new Map<string, string>();
  const entryKeyById = new Map<string, string>();

  const record = (key: string, accountId: string | null, number: number, group: LoginGroup) => {
    for (const id of group.ids) entryKeyById.set(id, key);
    const existing = chosen.get(key);
    if (existing && !shouldReplace(existing.entry, group.winner)) return;
    chosen.set(key, { entry: group.winner, reading: toReading(key, accountId, number, group.winner) });
    reportIds.set(key, group.winner.id);
  };

  for (const group of loginGroups) {
    const slot = assignedSlot.get(group);
    if (slot) {
      if (slot.disabled) continue;
      record(managedAccountKey(slot.provider, slot.accountId), slot.accountId, Number(slot.accountId), group);
      continue;
    }
    record(opaqueUnmanagedKey(group.provider, group.loginKey), null, 1, group);
  }

  return {
    readings: [...chosen.values()].map((item) => item.reading),
    reportIds,
    entryKeyById,
  };
}
