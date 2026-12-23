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
 * multi-account slots. Keeps raw report IDs server-side, tracks full-list TTL independently of
 * single-account inspect patches, serializes snapshot commits so concurrent refreshes rebase onto
 * the latest state, and isolates in-flight operations across `invalidate()` generations.
 */
export function createUsageService(options: UsageServiceOptions): UsageService {
  const now = options.now ?? Date.now;
  let generation = 0;
  let listExpires = 0;
  let reportIds = new Map<string, string>();
  let entryKeyById = new Map<string, string>();
  let rawEntries: ParsedUsageEntry[] | null = null;
  let cachedReadings: Reading[] | null = null;
  let pendingList: { gen: number; promise: Promise<Reading[]> } | undefined;
  let inFlightRefresh = new Map<string, Promise<Reading[]>>();
  let commitTail: Promise<unknown> = Promise.resolve();

  function enqueueCommit<T>(fn: () => Promise<T>): Promise<T> {
    const next = commitTail.then(fn, fn);
    commitTail = next.catch(() => {});
    return next;
  }

  async function readReports(refreshAll: boolean, gen: number): Promise<Reading[]> {
    const args = refreshAll ? ["usage", "ls", "--refresh", "--json"] : ["usage", "ls", "--json"];
    const timeout = refreshAll ? REFRESH_ALL_TIMEOUT_MS : LIST_TIMEOUT_MS;
    const stdout = await options.run(args, timeout);
    const parsed = parseUsageList(JSON.parse(stdout));
    return enqueueCommit(async () => {
      const slots = await options.resolveSlots();
      const reconciled = reconcileUsageEntries(parsed, slots);
      if (generation === gen) {
        rawEntries = parsed;
        reportIds = reconciled.reportIds;
        entryKeyById = reconciled.entryKeyById;
        cachedReadings = reconciled.readings;
        listExpires = now() + CACHE_TTL_MS;
      }
      return reconciled.readings;
    });
  }

  function invalidate() {
    generation += 1;
    listExpires = 0;
    pendingList = undefined;
    reportIds = new Map();
    entryKeyById = new Map();
    rawEntries = null;
    cachedReadings = null;
    inFlightRefresh = new Map();
  }

  return {
    list() {
      if (cachedReadings && now() < listExpires) return Promise.resolve(cachedReadings);
      if (pendingList && pendingList.gen === generation) return pendingList.promise;
      const gen = generation;
      const entry: { gen: number; promise: Promise<Reading[]> } = {
        gen,
        promise: Promise.resolve([]),
      };
      entry.promise = readReports(false, gen)
        .catch((err: unknown) => {
          throw new Error(cliErrorMessage(err, "Cannot read Paseo usage reports."));
        })
        .finally(() => {
          if (pendingList === entry) pendingList = undefined;
        });
      pendingList = entry;
      return entry.promise;
    },

    refresh(key) {
      const slot = key ?? "__all__";
      const refreshMap = inFlightRefresh;
      const existing = refreshMap.get(slot);
      if (existing) return existing;

      const gen = generation;
      const promise = (async () => {
        try {
          if (!key) return await readReports(true, gen);

          let reportId = now() < listExpires ? reportIds.get(key) : undefined;
          if (!reportId) {
            await readReports(false, gen);
            reportId = generation === gen ? reportIds.get(key) : undefined;
          }
          if (!reportId) {
            throw new Error(ACCOUNT_UNAVAILABLE_ERROR);
          }

          const inspectStdout = await options.run(["usage", "inspect", reportId, "--refresh", "--json"], REFRESH_ONE_TIMEOUT_MS);
          let patchedEntry: ParsedUsageEntry | null = null;
          try {
            patchedEntry = parseUsageEntry(JSON.parse(inspectStdout));
          } catch {}

          // Serialize and rebase onto the latest committed snapshot without extending `listExpires`.
          const patchedReadings = await enqueueCommit(async (): Promise<Reading[] | null> => {
            if (!patchedEntry || !rawEntries || now() >= listExpires || generation !== gen) return null;
            const retained = rawEntries.filter((entry) => entry.id !== patchedEntry.id && entryKeyById.get(entry.id) !== key);
            const nextEntries = [...retained, patchedEntry];
            const slots = await options.resolveSlots();
            const reconciled = reconcileUsageEntries(nextEntries, slots);
            if (generation !== gen || !reconciled.reportIds.has(key)) return null;
            rawEntries = nextEntries;
            reportIds = reconciled.reportIds;
            entryKeyById = reconciled.entryKeyById;
            cachedReadings = reconciled.readings;
            return reconciled.readings;
          });
          if (patchedReadings) return patchedReadings;

          return await readReports(false, gen);
        } catch (err) {
          if (err instanceof Error && err.message === ACCOUNT_UNAVAILABLE_ERROR) throw err;
          if (generation === gen) invalidate();
          throw new Error(cliErrorMessage(err, key ? "Cannot refresh account usage." : "Cannot refresh Paseo usage reports."));
        } finally {
          refreshMap.delete(slot);
        }
      })();

      refreshMap.set(slot, promise);
      return promise;
    },

    invalidate,
  };
}
