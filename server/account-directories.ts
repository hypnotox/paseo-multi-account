import { resolve } from "node:path";
import type { AddedAccount } from "../shared/accounts.ts";
import { expandHome } from "./harness.ts";
import { primaryOverlap, resolveDirectory } from "./mirror.ts";

interface AccountDirectory {
  /** Use the configured spelling for launches and discovery. */
  dir: string;
  issue: string | null;
}

/** Resolves the directories on the daemon host, where home and symlinks have meaning. */
export async function accountDirectories(
  home: string,
  primaryDir: string,
  added: readonly AddedAccount[],
): Promise<Map<string, AccountDirectory>> {
  if (added.length === 0) return new Map();
  const [primary, entries] = await Promise.all([
    resolveDirectory(primaryDir),
    Promise.all(
      added.map(async ({ id, dir }) => {
        const absolute = resolve(expandHome(dir, home));
        return { id, dir: absolute, canonical: await resolveDirectory(absolute) };
      }),
    ),
  ]);
  return new Map(
    entries.map(({ id, dir, canonical }) => {
      const other = entries.find((entry) => entry.id !== id && entry.canonical === canonical);
      const issue =
        primaryOverlap(primary, canonical) ??
        (other
          ? `Account ${id} and account ${other.id} resolve to the same directory (${canonical}); remove one account and add it again with its own directory`
          : null);
      return [id, { dir, issue }];
    }),
  );
}
