import { z } from "zod";
import type { ReadingMetric, ReadingStatus, RefreshMode } from "../shared/usage.ts";

const cliWindowSchema = z.object({
  id: z.string(),
  label: z.string(),
  shortLabel: z.string().optional(),
  summary: z.boolean().optional(),
  usedPct: z.number().nullable().optional(),
  remainingPct: z.number().nullable().optional(),
  resetsAt: z.string().nullable().optional(),
});

const cliBalanceSchema = z.object({
  id: z.string(),
  label: z.string(),
  shortLabel: z.string().optional(),
  used: z.number().nullable().optional(),
  remaining: z.number().nullable().optional(),
  unit: z.string().optional(),
  resetsAt: z.string().nullable().optional(),
});

const cliAvailableReportSchema = z.object({
  status: z.literal("available"),
  planLabel: z.string().nullable().optional(),
  windows: z.array(cliWindowSchema).optional(),
  balances: z.array(cliBalanceSchema).optional(),
});

const cliUnavailableReportSchema = z.object({
  status: z.literal("unavailable"),
  problem: z.object({
    kind: z.string(),
    status: z.number().optional(),
    refreshedBy: z.string().optional(),
  }),
});

const cliErrorReportSchema = z.object({
  status: z.literal("error"),
  error: z.string().default(""),
  retryAt: z.string().nullable().optional(),
});

const cliNotFetchedReportSchema = z.object({
  status: z.literal("not_fetched"),
});

const cliReportSchema = z.discriminatedUnion("status", [
  cliAvailableReportSchema,
  cliUnavailableReportSchema,
  cliErrorReportSchema,
  cliNotFetchedReportSchema,
]);

const cliUsageEntrySchema = z.object({
  id: z.string().min(1),
  sourceId: z.string().min(1),
  sourceLabel: z.string(),
  account: z
    .object({
      label: z.string().optional(),
    })
    .optional(),
  fetchedAt: z.string(),
  successfulAt: z.string().nullable().optional(),
  refreshDeferred: z.unknown().optional(),
  refresh: z.enum(["automatic", "manual"]).optional(),
  lastSuccessful: z
    .object({
      fetchedAt: z.string(),
      report: cliAvailableReportSchema,
    })
    .nullable()
    .optional(),
  report: cliReportSchema,
});

type CliUsageEntry = z.infer<typeof cliUsageEntrySchema>;
type CliReport = z.infer<typeof cliReportSchema>;

/** Server-side parsed Paseo usage report entry before managed-account reconciliation. */
export interface ParsedUsageEntry {
  /** Raw opaque Paseo report id (kept server-side for `paseo usage inspect <id>`). */
  readonly id: string;
  readonly sourceId: string;
  readonly sourceLabel: string;
  readonly provider: string;
  /** Account key portion of `id` after `<sourceId>:`. */
  readonly loginKey: string;
  /** Non-secret display label (typically email) from Paseo's usage report, kept server-side. */
  readonly accountLabel: string | null;
  readonly syncedAt: string | null;
  readonly stale: boolean;
  readonly status: ReadingStatus;
  readonly refreshMode: RefreshMode;
  readonly planLabel: string | null;
  readonly statusDetail: string | null;
  readonly metrics: readonly ReadingMetric[];
}

/**
 * Classifies arbitrary provider error strings into a small allowlist of safe category labels so
 * tokens, URL query parameters, authorization headers, emails and local paths can never cross the
 * RPC boundary.
 */
export function classifyErrorDetail(raw: string, retryAt?: string | null): string {
  if (retryAt || /rate\s*limit|too\s+many\s+requests|\b429\b/i.test(raw)) return "Rate limited";
  if (/timed?\s*out|\bETIMEDOUT\b|\bAbortError\b/i.test(raw)) return "Request timed out";
  if (/\b(?:ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ECONNRESET|ENETUNREACH)\b|network|fetch\s+failed|offline|socket/i.test(raw)) {
    return "Network error";
  }
  const authCode = /\b(401|403)\b/.exec(raw)?.[1];
  if (authCode || /\bunauthorized\b|\bforbidden\b/i.test(raw)) {
    return authCode ? `Auth rejected (${authCode})` : "Auth rejected";
  }
  const serverCode = /\b(5\d\d)\b/.exec(raw)?.[1];
  if (serverCode) return `Service error (${serverCode})`;
  const clientCode = /\b(4\d\d)\b/.exec(raw)?.[1];
  if (clientCode) return `Request failed (${clientCode})`;
  return "Refresh failed";
}

function classifyStatus(report: CliReport): { status: ReadingStatus; detail: string | null } {
  if (report.status === "available") return { status: "available", detail: null };
  if (report.status === "not_fetched") return { status: "not_fetched", detail: null };
  if (report.status === "unavailable") {
    const { problem } = report;
    if (problem.kind === "expired") return { status: "unavailable", detail: "Login expired" };
    if (problem.kind === "rejected") {
      return {
        status: "unavailable",
        detail: problem.status ? `Auth rejected (${problem.status})` : "Auth rejected",
      };
    }
    if (problem.kind === "no_quota") return { status: "unavailable", detail: "No quota data" };
    return { status: "unavailable", detail: "Unavailable" };
  }
  return { status: "error", detail: classifyErrorDetail(report.error, report.retryAt) };
}

/**
 * Paseo 0.22.4 gives OpenCode token sharing a route hash instead of a Codex account ID. Its token
 * cannot read the Codex quota endpoint; skip anonymous rejections with no prior reading.
 */
function isUnsupportedOpenCodeQuota(entry: CliUsageEntry): boolean {
  const { report } = entry;
  return (
    entry.sourceId === "codex" &&
    report.status === "unavailable" &&
    report.problem.kind === "rejected" &&
    report.problem.refreshedBy === "opencode" &&
    report.problem.status === 401 &&
    !entry.account?.label &&
    !entry.successfulAt &&
    !entry.lastSuccessful &&
    /^codex:[0-9a-f]{64}$/.test(entry.id)
  );
}

function mapEntry(entry: CliUsageEntry): ParsedUsageEntry | null {
  if (isUnsupportedOpenCodeQuota(entry)) return null;
  const provider = entry.sourceId.replace(/^multi-account-/, "");
  const prefix = `${entry.sourceId}:`;
  const loginKey = entry.id.startsWith(prefix) ? entry.id.slice(prefix.length) : entry.id;
  const data = entry.report.status === "available" ? entry.report : entry.lastSuccessful?.report;

  const metrics: ReadingMetric[] = (data?.windows ?? []).map((w) => {
    const percent = w.usedPct ?? (w.remainingPct == null ? null : 100 - w.remainingPct);
    return {
      id: w.id,
      kind: "window",
      label: w.shortLabel?.trim() ? w.shortLabel : w.label,
      fullLabel: w.label,
      percent,
      value: percent === null ? "—" : `${Math.round(percent)}%`,
      reset: w.resetsAt ?? null,
      summary: Boolean(w.summary),
    };
  });

  for (const b of data?.balances ?? []) {
    const amountNum = b.remaining ?? b.used;
    const value = amountNum == null ? "—" : b.unit === "usd" ? `$${amountNum.toFixed(2)}` : String(+amountNum.toFixed(2));
    metrics.push({
      id: `balance:${b.id}`,
      kind: "balance",
      label: b.shortLabel?.trim() ? b.shortLabel : b.label,
      fullLabel: b.label,
      value,
      percent: null,
      reset: b.resetsAt ?? null,
      summary: false,
    });
  }

  const { status, detail } = classifyStatus(entry.report);
  const planLabel = data?.planLabel?.trim() || null;
  const syncedAt =
    entry.report.status === "available" ? (entry.successfulAt ?? entry.fetchedAt) : (entry.lastSuccessful?.fetchedAt ?? null);

  return {
    id: entry.id,
    sourceId: entry.sourceId,
    sourceLabel: entry.sourceLabel,
    provider,
    loginKey,
    accountLabel: entry.account?.label?.trim() || null,
    syncedAt,
    stale: entry.report.status !== "available" || Boolean(entry.refreshDeferred),
    status,
    refreshMode: entry.refresh === "manual" ? "manual" : "automatic",
    planLabel,
    statusDetail: detail,
    metrics,
  };
}

/** Parses one JSON usage report entry from `paseo usage inspect --json`; returns null if invalid/skipped. */
export function parseUsageEntry(raw: unknown): ParsedUsageEntry | null {
  const parsed = cliUsageEntrySchema.safeParse(raw);
  if (!parsed.success) return null;
  return mapEntry(parsed.data);
}

/** Parses the JSON array from `paseo usage ls --json`, skipping malformed or unsupported entries. */
export function parseUsageList(raw: unknown): ParsedUsageEntry[] {
  if (!Array.isArray(raw)) throw new Error("Unexpected Paseo usage output.");
  const entries: ParsedUsageEntry[] = [];
  for (const item of raw) {
    const mapped = parseUsageEntry(item);
    if (mapped) entries.push(mapped);
  }
  return entries;
}
