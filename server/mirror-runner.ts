import { resolve } from "node:path";
import type { Provider } from "../shared/accounts.ts";
import type { AccountHarness } from "./harness.ts";

/** Runs the mirror of added accounts' directories. */
export interface Mirrors {
  /**
   * Mirrors the primary account into the directory and returns what could not be shared. Never
   * rejects: a session opens on its account even when the mirror failed. Calls for a directory
   * that is being mirrored share that run. When `shouldRun` is given, it is checked after any
   * exclusive lock clears so stale runs never recreate a cleaned or disabled directory.
   */
  run(provider: Provider, dir: string, shouldRun?: () => boolean | Promise<boolean>): Promise<string[]>;
  /**
   * Drains any in-flight mirror for `(provider, dir)`, prevents concurrent mirror runs from
   * interleaving, clears its reported-issue cache, and runs `task`.
   */
  exclusive<T>(provider: Provider, dir: string, task: () => Promise<T>): Promise<T>;
  /** Drops cached issue reports for every `(provider, dir)` key not in `keepKeys`. */
  prune(keepKeys: ReadonlySet<string>): void;
}

export const mirrorKey = (provider: Provider, dir: string) => `${provider}:${resolve(dir)}`;

export function createMirrors(harnesses: Record<Provider, AccountHarness>, warn: (message: string) => void): Mirrors {
  const running = new Map<string, { promise: Promise<string[]>; stale: boolean }>();
  const locks = new Map<string, Promise<unknown>>();
  /** What each directory's last run reported, to log a set of issues once, not at every open. */
  const reported = new Map<string, string>();

  function run(provider: Provider, dir: string, shouldRun?: () => boolean | Promise<boolean>): Promise<string[]> {
    const key = mirrorKey(provider, dir);
    const current = running.get(key);
    if (current) return current.promise;
    const waitFor = locks.get(key);
    const entry = { promise: Promise.resolve<string[]>([]), stale: false };
    entry.promise = (async () => {
      if (waitFor) await waitFor.catch(() => {});
      if (shouldRun && !(await shouldRun())) return [];
      const issues = await harnesses[provider]
        .mirror(dir)
        .catch((err: unknown) => [`${dir} could not be mirrored: ${err instanceof Error ? err.message : String(err)}`]);
      if (!entry.stale) {
        const report = issues.join("\n  ");
        if (issues.length > 0 && report !== reported.get(key)) {
          warn(`${provider} account directory ${dir} does not fully mirror the primary:\n  ${report}`);
        }
        reported.set(key, report);
      }
      return issues;
    })().finally(() => {
      if (running.get(key) === entry) running.delete(key);
    });
    running.set(key, entry);
    return entry.promise;
  }

  function exclusive<T>(provider: Provider, dir: string, task: () => Promise<T>): Promise<T> {
    const key = mirrorKey(provider, dir);
    const previousLock = locks.get(key);
    const inFlight = running.get(key);
    if (inFlight) inFlight.stale = true;
    const done = (async () => {
      if (previousLock) await previousLock.catch(() => {});
      if (inFlight) await inFlight.promise.catch(() => {});
      reported.delete(key);
      return await task();
    })();
    const settled = done.then(
      () => {},
      () => {},
    );
    locks.set(key, settled);
    void settled.finally(() => {
      if (locks.get(key) === settled) locks.delete(key);
    });
    return done;
  }

  function prune(keepKeys: ReadonlySet<string>) {
    for (const [key, entry] of running) {
      if (!keepKeys.has(key)) entry.stale = true;
    }
    for (const key of reported.keys()) {
      if (!keepKeys.has(key)) reported.delete(key);
    }
  }

  return { run, exclusive, prune };
}
