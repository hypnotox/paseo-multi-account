import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { ACCOUNT_UNAVAILABLE_ERROR, type Reading } from "../shared/usage.ts";
import { type ManagedUsageSlot, reconcileUsageEntries } from "./reconcile-usage.ts";
import { type ParsedUsageEntry, parseUsageEntry, parseUsageList } from "./usage-parser.ts";

const execFileAsync = promisify(execFile);

const CACHE_TTL_MS = 30_000;
const LIST_TIMEOUT_MS = 20_000;
const REFRESH_ONE_TIMEOUT_MS = 25_000;
const REFRESH_ALL_TIMEOUT_MS = 60_000;
const MAX_BUFFER = 4 * 1024 * 1024;

export type UsageCliRunner = (args: readonly string[], timeoutMs: number) => Promise<string>;

export function defaultUsageCliRunner(): UsageCliRunner {
  return async (args, timeoutMs) => {
    const command = process.env.PASEO_CLI?.trim() || "paseo";
    const home = process.env.PASEO_HOME?.trim();
    const fullArgs = home ? [...args, "--home", home] : [...args];
    const { stdout } = await execFileAsync(command, fullArgs, { timeout: timeoutMs, maxBuffer: MAX_BUFFER });
    return stdout;
  };
}

function cliErrorMessage(err: unknown, fallback: string): string {
  const code = (err as { code?: unknown } | null)?.code;
  if (code === "ENOENT") return "Paseo CLI not found on daemon PATH.";
  const killed = (err as { killed?: unknown } | null)?.killed;
  if (killed === true || code === "ETIMEDOUT") return `${fallback} (timed out).`;
  return fallback;
}

export interface UsageServiceOptions {
  run: UsageCliRunner;
  resolveSlots(): Promise<ManagedUsageSlot[]>;
  now?(): number;
}

export interface UsageService {
  list(): Promise<Reading[]>;
  refresh(key?: string): Promise<Reading[]>;
  invalidate(): void;
}

/**
 * Server-side usage report reader and refresher backed by Paseo's CLI, reconciled with managed
 * multi-account slots. Keeps raw report IDs server-side, caches list results briefly, guards
 * against stale invalidation races with a generation counter, and deduplicates concurrent refreshes.
 */
export function createUsageService(options: UsageServiceOptions): UsageService {
  const now = options.now ?? Date.now;
  let generation = 0;
  let reportIds = new Map<string, string>();
  let entryKeyById = new Map<string, string>();
  let rawEntries: ParsedUsageEntry[] | null = null;
  let pending: Promise<Reading[]> | undefined;
  let expires = 0;
  const inFlightRefresh = new Map<string, Promise<Reading[]>>();

  async function reconcileSnapshot(
    entries: ParsedUsageEntry[],
    gen: number,
  ): Promise<{ readings: Reading[]; reportIds: Map<string, string> }> {
    const slots = await options.resolveSlots();
    const reconciled = reconcileUsageEntries(entries, slots);
    if (generation === gen) {
      rawEntries = entries;
      reportIds = reconciled.reportIds;
      entryKeyById = reconciled.entryKeyById;
    }
    return reconciled;
  }

  async function readReports(refreshAll: boolean, gen: number): Promise<Reading[]> {
    const args = refreshAll ? ["usage", "ls", "--refresh", "--json"] : ["usage", "ls", "--json"];
    const timeout = refreshAll ? REFRESH_ALL_TIMEOUT_MS : LIST_TIMEOUT_MS;
    const stdout = await options.run(args, timeout);
    const parsed = parseUsageList(JSON.parse(stdout));
    const { readings } = await reconcileSnapshot(parsed, gen);
    return readings;
  }

  function seedCache(readings: Reading[], gen: number) {
    if (generation !== gen) return;
    expires = now() + CACHE_TTL_MS;
    pending = Promise.resolve(readings);
  }

  function invalidate() {
    generation += 1;
    expires = 0;
    pending = undefined;
    reportIds = new Map();
    entryKeyById = new Map();
    rawEntries = null;
  }

  return {
    list() {
      if (!pending || now() >= expires) {
        const gen = generation;
        expires = now() + CACHE_TTL_MS;
        const promise = readReports(false, gen).catch((err: unknown) => {
          if (pending === promise) {
            expires = 0;
            pending = undefined;
          }
          throw new Error(cliErrorMessage(err, "Cannot read Paseo usage reports."));
        });
        pending = promise;
      }
      return pending;
    },

    refresh(key) {
      const slot = key ?? "__all__";
      const existing = inFlightRefresh.get(slot);
      if (existing) return existing;

      const promise = (async () => {
        const gen = generation;
        try {
          if (!key) {
            const readings = await readReports(true, gen);
            seedCache(readings, gen);
            return readings;
          }
          let reportId = now() < expires ? reportIds.get(key) : undefined;
          if (!reportId) {
            const fresh = await readReports(false, gen);
            seedCache(fresh, gen);
            reportId = reportIds.get(key);
          }
          if (!reportId) {
            throw new Error(ACCOUNT_UNAVAILABLE_ERROR);
          }
          const inspectStdout = await options.run(["usage", "inspect", reportId, "--refresh", "--json"], REFRESH_ONE_TIMEOUT_MS);
          let patchedEntry: ParsedUsageEntry | null = null;
          try {
            patchedEntry = parseUsageEntry(JSON.parse(inspectStdout));
          } catch {}

          // Patch directly only when the cached snapshot is still fresh and un-invalidated.
          // Replace any overlapping twin entries for the same slot so an unrefreshed duplicate
          // cannot mask a fresh failure on `patchedEntry`.
          if (patchedEntry && rawEntries && now() < expires && generation === gen) {
            const retained = rawEntries.filter((entry) => entry.id !== patchedEntry.id && entryKeyById.get(entry.id) !== key);
            const nextEntries = [...retained, patchedEntry];
            const reconciled = await reconcileSnapshot(nextEntries, gen);
            if (reconciled.reportIds.has(key)) {
              seedCache(reconciled.readings, gen);
              return reconciled.readings;
            }
          }

          const readings = await readReports(false, gen);
          seedCache(readings, gen);
          return readings;
        } catch (err) {
          if (err instanceof Error && err.message === ACCOUNT_UNAVAILABLE_ERROR) throw err;
          invalidate();
          throw new Error(cliErrorMessage(err, key ? "Cannot refresh account usage." : "Cannot refresh Paseo usage reports."));
        } finally {
          inFlightRefresh.delete(slot);
        }
      })();

      inFlightRefresh.set(slot, promise);
      return promise;
    },

    invalidate,
  };
}
