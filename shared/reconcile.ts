import {
  type Account,
  type AccountSettings,
  accountName,
  accountsOf,
  COLORS,
  type ColorName,
  isAccountProvider,
  PROVIDER_LABEL,
  PROVIDERS,
  type Provider,
} from "./accounts.ts";
import { ordered, type Reading, type Selection, type UsagePinSettings, usagePinSettings } from "./usage.ts";

const MANAGED_KEY_PREFIX = "account:";

/** Deterministic usage/pin key for a managed account configured in `accounts.json`. */
export function managedAccountKey(provider: Provider, accountId: string): string {
  return `${MANAGED_KEY_PREFIX}${provider}:${accountId}`;
}

/** Extracts `{ provider, accountId }` from a managed slot key, or null for an unmanaged login hash. */
export function parseManagedAccountKey(key: string): { provider: Provider; accountId: string } | null {
  if (!key.startsWith(MANAGED_KEY_PREFIX)) return null;
  const rest = key.slice(MANAGED_KEY_PREFIX.length);
  const sep = rest.indexOf(":");
  if (sep <= 0) return null;
  const provider = rest.slice(0, sep);
  const accountId = rest.slice(sep + 1);
  if (!isAccountProvider(provider) || !/^[1-9][0-9]*$/.test(accountId)) return null;
  return { provider, accountId };
}

/** Maps a usage source provider id to the Paseo provider key checked for enablement. */
export function paseoProviderId(usageProvider: string): string {
  return usageProvider === "opencode-go" ? "opencode" : usageProvider;
}

export function harnessColor(settings: AccountSettings, source: string): ColorName | undefined {
  const id = paseoProviderId(source);
  return Object.hasOwn(settings.colors, id) ? settings.colors[id] : undefined;
}

export function readingColor(item: Pick<Reading, "key" | "provider" | "accountId">, settings: AccountSettings): string | null {
  const color = resolveReadingAccount(item, settings)?.color ?? harnessColor(settings, item.provider);
  return color ? COLORS[color].hex : null;
}

function isSourceEnabled(source: string, enabled: ReadonlyMap<string, boolean>, settings: AccountSettings): boolean {
  return enabled.get(paseoProviderId(source)) ?? !settings.hiddenSources.includes(source);
}

/** Looks up the configured `Account` bound to a reading (or pin) so labels and colours stay live. */
export function resolveReadingAccount(
  item: Pick<Reading, "key" | "provider"> & { accountId?: string | null },
  settings: AccountSettings,
): Account | null {
  const parsed = parseManagedAccountKey(item.key);
  const provider = parsed?.provider ?? (isAccountProvider(item.provider) ? item.provider : null);
  const accountId = parsed?.accountId ?? item.accountId ?? null;
  if (!provider || !accountId) return null;
  return accountsOf(settings, provider).find((account) => account.id === accountId) ?? null;
}

/** Formats a reading's user-facing name across Configure, toasts and accessibility, honoring configured labels. */
export function readingDisplayName(
  item: Pick<Reading, "key" | "provider" | "title" | "number"> & { accountId?: string | null },
  settings: AccountSettings,
): string {
  const bound = resolveReadingAccount(item, settings);
  if (bound) return `${item.title} · ${accountName(bound)}`;
  return `${item.title} #${item.number}`;
}

/** True when a managed slot key names an enabled, still-configured account in `accounts.json`. */
function isActiveManagedSlot(key: string, settings: AccountSettings): boolean {
  const parsed = parseManagedAccountKey(key);
  if (!parsed) return true;
  const account = accountsOf(settings, parsed.provider).find((entry) => entry.id === parsed.accountId);
  return Boolean(account && !account.disabled);
}

/**
 * Filters live usage rows and saved pins to Paseo-enabled providers and active (configured,
 * enabled) managed accounts. The full `allPins` list stays intact for saves so re-enabling a
 * provider or soft-disabled account restores its pins without phantom Offline rows.
 */
export function visibleUsage(
  rows: readonly Reading[],
  pins: readonly Selection[],
  enabledProviders: ReadonlyMap<string, boolean>,
  accountSettings: AccountSettings,
): { rows: Reading[]; pins: Selection[] } {
  const visible = (item: Pick<Selection, "key" | "provider">) =>
    isSourceEnabled(item.provider, enabledProviders, accountSettings) && isActiveManagedSlot(item.key, accountSettings);
  return {
    rows: rows.filter(visible),
    pins: pins.filter(visible),
  };
}

/** All configured managed slot numbers per provider so unmanaged logins never collide with them. */
export function managedSlotNumbers(settings: AccountSettings): Map<string, Set<number>> {
  const result = new Map<string, Set<number>>();
  for (const provider of PROVIDERS) {
    result.set(provider, new Set(accountsOf(settings, provider).map((account) => Number(account.id))));
  }
  return result;
}

/** Removes a deleted managed account slot from saved pins and display order. */
export function pruneManagedAccountPins(values: UsagePinSettings, provider: Provider, accountId: string): UsagePinSettings {
  const key = managedAccountKey(provider, accountId);
  return {
    pins: values.pins ? values.pins.filter((pin) => pin.key !== key) : null,
    order: values.order.filter((entry) => entry !== key),
  };
}

type PinReadResult = { status: "ready"; revision: string; values: unknown } | { status: "invalid"; revision: string; error: string };
type PinWriteResult =
  | { status: "saved"; revision: string; values: unknown }
  | { status: "conflict"; error: string }
  | { status: "invalid"; error: string };

/**
 * Reliably prunes a managed slot from host-scoped `pins` settings by reading the latest revision
 * directly and retrying on revision conflicts from concurrent device edits.
 */
export async function pruneAccountPinsWithRetry({
  provider,
  accountId,
  read,
  write,
  maxAttempts = 4,
}: {
  provider: Provider;
  accountId: string;
  read: () => Promise<PinReadResult>;
  write: (input: { revision: string; values: UsagePinSettings }) => Promise<PinWriteResult>;
  maxAttempts?: number;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const key = managedAccountKey(provider, accountId);
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    let current: PinReadResult;
    try {
      current = await read();
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
    if (current.status !== "ready") return { ok: false, error: current.error };
    const parsed = usagePinSettings.schema.safeParse(current.values);
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid pin settings." };

    const hasPin = Boolean(parsed.data.pins?.some((pin) => pin.key === key));
    const hasOrder = parsed.data.order.includes(key);
    if (!hasPin && !hasOrder) return { ok: true };

    const next = pruneManagedAccountPins(parsed.data, provider, accountId);
    let written: PinWriteResult;
    try {
      written = await write({ revision: current.revision, values: next });
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
    if (written.status === "saved") return { ok: true };
    if (written.status === "invalid") return { ok: false, error: written.error };
    // `status === "conflict"`: loop and re-read latest revision.
  }
  return { ok: false, error: "Sidebar pins changed concurrently; could not clear the removed account's pins." };
}

export interface ManagedOverviewSection {
  readonly kind: "managed";
  readonly provider: Provider;
  readonly title: string;
  /** Paseo's provider enabled state; null while loading the initial snapshot. */
  readonly enabled: boolean | null;
  /** Configured accounts in display order (Configure order first, then `accountsOf` order). */
  readonly accounts: readonly Account[];
  /** Live usage reading keyed by configured `account.id`. */
  readonly readingByAccountId: ReadonlyMap<string, Reading>;
  /** Unmatched Paseo usage readings under this provider (e.g. Pi/OpenCode logins). */
  readonly extraReadings: readonly Reading[];
}

interface UnmanagedOverviewSection {
  readonly kind: "unmanaged";
  readonly provider: string;
  readonly title: string;
  /** Null for standalone usage sources with no Paseo provider switch. */
  readonly harness: string | null;
  readonly enabled: boolean | null;
  readonly readings: readonly Reading[];
}

export type OverviewSection = ManagedOverviewSection | UnmanagedOverviewSection;

function earliestOrderIndex(keys: readonly string[], order: readonly string[]): number {
  let best = Number.POSITIVE_INFINITY;
  for (const key of keys) {
    const idx = order.indexOf(key);
    if (idx >= 0 && idx < best) best = idx;
  }
  return best;
}

/**
 * Builds the unified Overview screen sections:
 * - Enabled managed and unmanaged providers follow Configure's saved `order` (first positioned
 *   account of a provider sets its section position; unpositioned managed providers default to
 *   `PROVIDERS` order before unpositioned unmanaged providers).
 * - Inside a managed provider, configured accounts follow Configure's `order` with unpositioned
 *   accounts appended in `accountsOf` order, followed by any unmatched readings (`accountId === null`).
 * - Harnesses without readings follow the cards, then disabled harnesses and hidden sources.
 */
export function buildOverviewSections({
  settings,
  readings,
  order,
  providerEnabled,
  providerLabels,
}: {
  settings: AccountSettings;
  readings: readonly Reading[];
  order: readonly string[];
  providerEnabled: ReadonlyMap<string, boolean> | null;
  providerLabels?: ReadonlyMap<string, string>;
}): OverviewSection[] {
  const active: { rank: number; managedIndex: number; section: OverviewSection }[] = [];
  const disabled: OverviewSection[] = [];

  for (const [i, provider] of PROVIDERS.entries()) {
    const enabled = providerEnabled === null ? null : providerEnabled.get(provider) !== false;
    const configured = accountsOf(settings, provider);
    const providerReadings = readings.filter((r) => r.provider === provider && isActiveManagedSlot(r.key, settings));
    const readingByAccountId = new Map<string, Reading>();
    const extra: Reading[] = [];

    for (const r of providerReadings) {
      const parsed = parseManagedAccountKey(r.key);
      const accountId = parsed?.provider === provider ? parsed.accountId : r.accountId;
      if (accountId && configured.some((a) => a.id === accountId)) {
        readingByAccountId.set(accountId, r);
      } else {
        extra.push(r);
      }
    }

    const orderedExtra = ordered(extra, order);
    const orderedAccounts = [...configured].sort((a, b) => {
      const idxA = order.indexOf(managedAccountKey(provider, a.id));
      const idxB = order.indexOf(managedAccountKey(provider, b.id));
      const rankA = idxA < 0 ? Number.POSITIVE_INFINITY : idxA;
      const rankB = idxB < 0 ? Number.POSITIVE_INFINITY : idxB;
      return rankA - rankB || configured.indexOf(a) - configured.indexOf(b);
    });

    const section: ManagedOverviewSection = {
      kind: "managed",
      provider,
      title: PROVIDER_LABEL[provider],
      enabled,
      accounts: orderedAccounts,
      readingByAccountId,
      extraReadings: orderedExtra,
    };

    if (enabled === false) {
      disabled.push(section);
    } else {
      const sectionKeys = [...configured.map((a) => managedAccountKey(provider, a.id)), ...orderedExtra.map((r) => r.key)];
      active.push({
        rank: earliestOrderIndex(sectionKeys, order),
        managedIndex: i,
        section,
      });
    }
  }

  // Keep the provider list independent of quota availability so a disabled harness can be re-enabled.
  const unmanagedGroups = new Map<string, Reading[]>();
  for (const r of readings) {
    if (isAccountProvider(r.provider)) continue;
    const list = unmanagedGroups.get(r.provider);
    if (list) list.push(r);
    else unmanagedGroups.set(r.provider, [r]);
  }

  const covered = new Set([...unmanagedGroups.keys()].map(paseoProviderId));
  for (const id of providerEnabled?.keys() ?? []) {
    if (!isAccountProvider(id) && !covered.has(id)) unmanagedGroups.set(id, []);
  }
  for (const [provider, groupReadings] of unmanagedGroups) {
    const sorted = ordered(groupReadings, order);
    const first = sorted[0];
    const id = paseoProviderId(provider);
    const section: UnmanagedOverviewSection = {
      kind: "unmanaged",
      provider,
      harness: providerEnabled?.has(id) ? id : null,
      title: first?.title ?? providerLabels?.get(id) ?? id,
      enabled: providerEnabled === null ? null : isSourceEnabled(provider, providerEnabled, settings),
      readings: sorted,
    };
    if (section.enabled === false) {
      disabled.push(section);
      continue;
    }
    active.push({
      rank: earliestOrderIndex(
        sorted.map((r) => r.key),
        order,
      ),
      managedIndex: first ? PROVIDERS.length : PROVIDERS.length + 1,
      section,
    });
  }

  active.sort((a, b) => a.rank - b.rank || a.managedIndex - b.managedIndex || a.section.provider.localeCompare(b.section.provider));

  return [...active.map((entry) => entry.section), ...disabled];
}
