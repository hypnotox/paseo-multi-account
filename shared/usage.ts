import { defineRpc, defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

const pinnedMetricSchema = z.object({
  id: z.string(),
  label: z.string(),
});
export type PinnedMetric = z.infer<typeof pinnedMetricSchema>;

const pinnedAccountSchema = z.object({
  key: z.string(),
  provider: z.string(),
  title: z.string(),
  number: z.number().int().positive(),
});

const selectionSchema = pinnedAccountSchema.extend({
  metrics: z.array(pinnedMetricSchema),
});
export type Selection = z.infer<typeof selectionSchema>;

/** Synced host-wide sidebar pin selection and account display order. */
export const usagePinSettings = defineSettings({
  id: "pins",
  scope: "host",
  version: 1,
  schema: z.object({
    pins: z.array(selectionSchema).nullable().default(null),
    order: z.array(z.string()).default([]),
  }),
});
export type UsagePinSettings = z.infer<typeof usagePinSettings.schema>;

/** Per-device open/collapsed state of the sidebar usage panel. */
export const sidebarSettings = defineSettings({
  id: "sidebar",
  scope: "device",
  version: 1,
  schema: z.object({
    open: z.boolean().default(true),
  }),
});

const readingStatusSchema = z.enum(["available", "unavailable", "error", "not_fetched"]);
export type ReadingStatus = z.infer<typeof readingStatusSchema>;

const refreshModeSchema = z.enum(["automatic", "manual"]);
export type RefreshMode = z.infer<typeof refreshModeSchema>;

const metricKindSchema = z.enum(["window", "balance"]);
type MetricKind = z.infer<typeof metricKindSchema>;

const readingMetricSchema = pinnedMetricSchema.extend({
  kind: metricKindSchema,
  fullLabel: z.string().optional(),
  value: z.string(),
  percent: z.number().nullable(),
  reset: z.string().nullable(),
  summary: z.boolean().default(false),
});
export type ReadingMetric = z.infer<typeof readingMetricSchema>;

const readingSchema = pinnedAccountSchema.extend({
  /** Configured managed account id ("1", "2", ...) when bound to `accounts.json`; null for unmanaged sources. */
  accountId: z.string().nullable().default(null),
  syncedAt: z.string().nullable(),
  stale: z.boolean(),
  status: readingStatusSchema,
  refreshMode: refreshModeSchema,
  planLabel: z.string().nullable(),
  statusDetail: z.string().nullable(),
  metrics: z.array(readingMetricSchema),
});
export type Reading = z.infer<typeof readingSchema>;

export const ACCOUNT_UNAVAILABLE_ERROR = "Account is not currently available to refresh.";

/** Reads all visible Paseo usage reports, cached briefly on the server. */
export const listUsageRpc = defineRpc({
  name: "usage.list",
  input: z.object({}),
  output: z.array(readingSchema),
});

/** Refreshes either one usage reading by key or every Paseo usage source when `key` is omitted. */
export const refreshUsageRpc = defineRpc({
  name: "usage.refresh",
  input: z.object({ key: z.string().min(1).optional() }),
  output: z.array(readingSchema),
});

const DEFAULT_PROVIDER_ORDER = ["claude", "antigravity", "codex"];
const PERIODS = ["5h", "day", "wk", "mo"];
const FALLBACK_DEFAULT_WINDOWS = new Set(["five_hour", "5h", "weekly", "gemini-5h", "gemini-weekly"]);

function rank(list: readonly string[], key: string): number {
  const index = list.indexOf(key);
  return index < 0 ? list.length : index;
}

/** Sorts quota windows before balances, Gemini before 3P, and shorter windows before longer ones. */
export function compareMetricOrder(a: { id: string; label: string }, b: { id: string; label: string }): number {
  const balanceRank = (id: string) => (id.startsWith("balance:") ? 1 : 0);
  const familyRank = (id: string) => (id.startsWith("gemini-") ? 0 : id.startsWith("3p-") ? 1 : 0);
  const periodRank = (label: string) => rank(PERIODS, label.replace(/^3P\s+/, ""));
  return (
    balanceRank(a.id) - balanceRank(b.id) ||
    familyRank(a.id) - familyRank(b.id) ||
    periodRank(a.label) - periodRank(b.label) ||
    a.id.localeCompare(b.id)
  );
}

/** Human-readable age since the last successful usage sync (`now`, `15m`, `2h`, `1d`, or `—`). */
export function syncAge(syncedAt: Reading["syncedAt"], now: number): { short: string; description: string } {
  const minutes = Math.floor((now - Date.parse(syncedAt ?? "")) / 60_000);
  if (!Number.isFinite(minutes)) return { short: "—", description: "No successful sync" };
  if (minutes < 1) return { short: "now", description: "Synced just now" };
  const [amount, unit] =
    minutes < 60
      ? ([minutes, "minute"] as const)
      : minutes < 1440
        ? ([Math.floor(minutes / 60), "hour"] as const)
        : ([Math.floor(minutes / 1440), "day"] as const);
  return {
    short: `${amount}${unit[0]}`,
    description: `Synced ${amount} ${unit}${amount === 1 ? "" : "s"} ago`,
  };
}

/** Short sidebar label for a metric window (`5h`, `wk`, `3P wk`, `mo`). */
export function shortName(id: string, label: string): string {
  const match = /^(?:(gemini|3p)-)?(five_hour|5h|weekly|monthly|daily)$/.exec(id);
  if (!match) return label || id;
  const period = ({ five_hour: "5h", "5h": "5h", weekly: "wk", monthly: "mo", daily: "day" } as const)[
    match[2] as "five_hour" | "5h" | "weekly" | "monthly" | "daily"
  ];
  return match[1] === "3p" ? `3P ${period}` : period;
}

const CHIP_LABELS: Readonly<Record<string, string>> = {
  five_hour: "5h",
  "5h": "5h",
  weekly: "Weekly",
  monthly: "Monthly",
  daily: "Daily",
  "balance:credits": "Credits",
  "gemini-5h": "Gemini 5h",
  "gemini-weekly": "Gemini wk",
  "3p-5h": "Claude/GPT 5h",
  "3p-weekly": "Claude/GPT wk",
};

export function chipLabel(id: string, label: string): string {
  return (Object.hasOwn(CHIP_LABELS, id) ? CHIP_LABELS[id] : undefined) ?? (label || id);
}

const WINDOW_LABELS: Readonly<Record<string, string>> = {
  five_hour: "Five-hour",
  "5h": "Five-hour",
  weekly: "Weekly",
  monthly: "Monthly",
  daily: "Daily",
  "gemini-5h": "Gemini · 5h",
  "gemini-weekly": "Gemini · Weekly",
  "3p-5h": "Claude & GPT · 5h",
  "3p-weekly": "Claude & GPT · Weekly",
};

export function windowLabel(id: string, label: string): string {
  return (Object.hasOwn(WINDOW_LABELS, id) ? WINDOW_LABELS[id] : undefined) ?? label;
}

const FULL_LABELS: Readonly<Record<string, string>> = {
  five_hour: "Five-hour limit",
  "5h": "Five-hour limit",
  weekly: "Weekly limit",
  monthly: "Monthly limit",
  daily: "Daily limit",
  "balance:credits": "Credits",
  "gemini-5h": "Gemini · Five-hour limit",
  "gemini-weekly": "Gemini · Weekly limit",
  "3p-5h": "Claude and GPT · Five-hour limit",
  "3p-weekly": "Claude and GPT · Weekly limit",
};

export function fullName(id: string, label: string): string {
  return (Object.hasOwn(FULL_LABELS, id) ? FULL_LABELS[id] : undefined) ?? label;
}

/** Formats a plan badge, omitting words already present in the provider's title (e.g. "OpenCode Go"). */
export function displayPlanBadge(title: string, planLabel: string | null): string | null {
  const trimmed = planLabel?.trim();
  if (!trimmed) return null;
  const titleWords = title.toLowerCase().split(/\s+/);
  if (titleWords.includes(trimmed.toLowerCase())) return null;
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

/** Local reset time: clock time only when today, month/day + clock time otherwise; null for invalid ISO. */
export function formatReset(reset: string, now: number): string | null {
  const ms = Date.parse(reset);
  if (!Number.isFinite(ms)) return null;
  const target = new Date(ms);
  const current = new Date(now);
  const sameDay =
    target.getFullYear() === current.getFullYear() && target.getMonth() === current.getMonth() && target.getDate() === current.getDate();
  if (sameDay) {
    return target.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  }
  return target.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Short status note shown beneath meters when a reading is unfetched, stale, unavailable, or errored. */
export function statusCaption(row: Pick<Reading, "status" | "refreshMode" | "statusDetail" | "stale" | "metrics">): string | null {
  if (row.status === "not_fetched") {
    return row.refreshMode === "manual" ? "Manual refresh — press reload" : "Not fetched yet";
  }
  if (row.status === "error" || row.status === "unavailable") {
    const reason = row.statusDetail || (row.status === "error" ? "Refresh failed" : "Unavailable");
    return row.metrics.length ? `Previous reading · ${reason}` : reason;
  }
  if (row.stale) return "Previous reading";
  return null;
}

function compareAccounts(a: Pick<Selection, "provider" | "number" | "key">, b: Pick<Selection, "provider" | "number" | "key">): number {
  return (
    rank(DEFAULT_PROVIDER_ORDER, a.provider) - rank(DEFAULT_PROVIDER_ORDER, b.provider) ||
    a.provider.localeCompare(b.provider) ||
    a.number - b.number ||
    a.key.localeCompare(b.key)
  );
}

/**
 * Assigns stable account numbers for unmanaged readings while keeping managed slot numbers
 * (`accountId !== null`) untouched. Any configured managed slot numbers supplied in
 * `reservedManaged` are reserved even before a report arrives, and a pinned unmanaged reading is
 * bumped whenever its saved number collides with a managed slot of the same provider.
 */
export function arrange(
  reports: readonly Reading[],
  pins: readonly Selection[] | null,
  reservedManaged?: ReadonlyMap<string, ReadonlySet<number>>,
): Reading[] {
  const rows = reports.map((report) => {
    if (report.accountId !== null) return { ...report };
    const saved = pins?.find((pin) => pin.key === report.key);
    return { ...report, number: saved?.number ?? report.number };
  });

  const managedNumbers = new Map<string, Set<number>>();
  const reserved = new Map<string, Set<number>>();
  const reserve = (map: Map<string, Set<number>>, provider: string, number: number) => {
    const taken = map.get(provider) ?? new Set<number>();
    taken.add(number);
    map.set(provider, taken);
  };

  if (reservedManaged) {
    for (const [provider, numbers] of reservedManaged) {
      for (const number of numbers) {
        reserve(managedNumbers, provider, number);
        reserve(reserved, provider, number);
      }
    }
  }

  for (const row of rows) {
    if (row.accountId !== null) {
      reserve(managedNumbers, row.provider, row.number);
      reserve(reserved, row.provider, row.number);
    }
  }
  for (const pin of pins ?? []) {
    if (!managedNumbers.get(pin.provider)?.has(pin.number)) {
      reserve(reserved, pin.provider, pin.number);
    }
  }

  for (const row of rows.sort(compareAccounts)) {
    if (row.accountId !== null) continue;
    const isPinned = Boolean(pins?.some((pin) => pin.key === row.key));
    const collidesWithManaged = Boolean(managedNumbers.get(row.provider)?.has(row.number));
    if (isPinned && !collidesWithManaged) continue;
    const taken = reserved.get(row.provider) ?? new Set<number>();
    while (taken.has(row.number)) row.number += 1;
    taken.add(row.number);
    reserved.set(row.provider, taken);
  }
  return rows.sort(compareAccounts);
}

/** Known selectable metric choices even while a provider is offline or omits a limit. */
export function choicesFor(row: Reading, selected: readonly PinnedMetric[]): PinnedMetric[] {
  const known =
    row.provider === "codex" || row.provider === "claude"
      ? ["five_hour", "weekly"]
      : row.provider === "antigravity"
        ? ["gemini-5h", "gemini-weekly"]
        : row.provider === "opencode-go"
          ? ["weekly", "monthly"]
          : [];
  const choices = new Map<string, PinnedMetric>(known.map((id) => [id, { id, label: shortName(id, id) }]));
  for (const { id, label } of [...selected, ...row.metrics]) {
    choices.set(id, { id, label });
  }
  return [...choices.values()].sort(compareMetricOrder);
}

/** Default sidebar pins before the user customizes them: each reading's summary windows. */
export function defaultPins(rows: readonly Reading[]): Selection[] {
  return rows.flatMap((row) => {
    const sorted = [...row.metrics].sort(compareMetricOrder);
    let picked = sorted.filter((m) => m.summary);
    if (!picked.length) picked = sorted.filter((m) => FALLBACK_DEFAULT_WINDOWS.has(m.id));
    if (!picked.length) {
      const firstWindow = sorted.find((m) => m.kind === "window") ?? sorted[0];
      if (firstWindow) picked = [firstWindow];
    }
    const metrics: PinnedMetric[] = picked.map(({ id, label }) => ({ id, label }));
    if (!metrics.length) {
      const fallbackId =
        row.provider === "antigravity"
          ? "gemini-weekly"
          : row.provider === "codex" || row.provider === "claude" || row.provider === "opencode-go"
            ? "weekly"
            : null;
      if (!fallbackId) return [];
      metrics.push({ id: fallbackId, label: shortName(fallbackId, fallbackId) });
    }
    return [{ key: row.key, provider: row.provider, title: row.title, number: row.number, metrics }];
  });
}

/** Toggles one metric chip on or off for an account; removes the account from pins when empty. */
export function togglePin(
  pins: readonly Selection[],
  row: Pick<Selection, "key" | "provider" | "title" | "number">,
  metric: PinnedMetric,
): Selection[] {
  const current = pins.find((pin) => pin.key === row.key)?.metrics ?? [];
  const metrics = current.some((m) => m.id === metric.id)
    ? current.filter((m) => m.id !== metric.id)
    : [...current, { id: metric.id, label: metric.label }];
  const next = pins.filter((pin) => pin.key !== row.key);
  if (metrics.length) next.push({ key: row.key, provider: row.provider, title: row.title, number: row.number, metrics });
  return next.sort(compareAccounts);
}

export function ordered<T extends Pick<Selection, "key" | "provider" | "number">>(items: readonly T[], keys: readonly string[]): T[] {
  return [...items].sort((a, b) => rank(keys, a.key) - rank(keys, b.key) || compareAccounts(a, b));
}

/** Moves an account up or down in the saved order while preserving hidden/offline keys in place. */
export function moveAccount(rows: readonly Pick<Reading, "key">[], keys: readonly string[], index: number, step: -1 | 1): string[] {
  const next = Array.from(new Set([...keys, ...rows.map((row) => row.key)]));
  const current = rows[index];
  const neighbor = rows[index + step];
  if (current && neighbor) {
    const a = next.indexOf(current.key);
    const b = next.indexOf(neighbor.key);
    if (a >= 0 && b >= 0) {
      next[a] = neighbor.key;
      next[b] = current.key;
    }
  }
  return next;
}

/**
 * Builds contiguous sidebar groups following the exact saved order, even when two accounts of
 * the same provider are deliberately separated.
 */
export function groups(rows: readonly Reading[], pins: readonly Selection[], keys: readonly string[] = []): Reading[][] {
  const result: Reading[][] = [];
  for (const pin of ordered(pins, keys)) {
    const live = rows.find((row) => row.key === pin.key);
    const metrics: ReadingMetric[] = pin.metrics
      .map(
        (metric): ReadingMetric =>
          live?.metrics.find((m) => m.id === metric.id) ?? {
            ...metric,
            kind: (metric.id.startsWith("balance:") ? "balance" : "window") as MetricKind,
            value: "—",
            percent: null,
            reset: null,
            summary: false,
          },
      )
      .sort(compareMetricOrder);
    const previous = result.at(-1);
    const group = previous?.[0]?.provider === pin.provider ? previous : [];
    if (!group.length) result.push(group);
    group.push({
      ...pin,
      title: live?.title ?? pin.title,
      number: live?.number ?? pin.number,
      accountId: live?.accountId ?? null,
      metrics,
      stale: live?.stale ?? true,
      syncedAt: live?.syncedAt ?? null,
      status: live?.status ?? "unavailable",
      refreshMode: live?.refreshMode ?? "automatic",
      planLabel: live?.planLabel ?? null,
      statusDetail: live?.statusDetail ?? (live ? null : "Offline"),
    });
  }
  return result;
}
