import type { Provider } from "../shared/accounts.ts";
import type { AccountHarness } from "./harness.ts";

/** Runs the mirror of added accounts' directories. */
export interface Mirrors {
  /**
   * Mirrors the primary account into the directory and returns what could not be shared. Never
   * rejects: a session opens on its account even when the mirror failed. Calls for a directory
   * that is being mirrored share that run.
   */
  run(provider: Provider, dir: string): Promise<string[]>;
}

export function createMirrors(harnesses: Record<Provider, AccountHarness>, warn: (message: string) => void): Mirrors {
  const running = new Map<string, Promise<string[]>>();
  /** What each directory's last run reported, to log a set of issues once, not at every open. */
  const reported = new Map<string, string>();

  function run(provider: Provider, dir: string): Promise<string[]> {
    const key = `${provider}:${dir}`;
    const current = running.get(key);
    if (current) return current;
    const started = harnesses[provider]
      .mirror(dir)
      .catch((err: unknown) => [`${dir} could not be mirrored: ${err instanceof Error ? err.message : String(err)}`])
      .then((issues) => {
        const report = issues.join("\n  ");
        if (issues.length > 0 && report !== reported.get(key)) {
          warn(`${provider} account directory ${dir} does not fully mirror the primary:\n  ${report}`);
        }
        reported.set(key, report);
        running.delete(key);
        return issues;
      });
    running.set(key, started);
    return started;
  }

  return { run };
}
