import { lstat, rm } from "node:fs/promises";
import { resolve } from "node:path";
import type { AddedAccount } from "../shared/accounts.ts";
import { expandHome } from "./harness.ts";
import { isSameOrAncestor, overlaps, primaryOverlap, resolveDirectory } from "./mirror.ts";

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

export interface RemoveAddedDirectoryOptions {
  home: string;
  /** The removed added account's directory path (absolute or `~/…`). */
  dir: string;
  /** All providers' primary directories, none of which may overlap the target. */
  primaryDirs: readonly string[];
  /** All remaining configured added directories across every provider, none of which may overlap the target. */
  protectedDirs: readonly string[];
}

/**
 * Safely deletes a removed added account's directory on disk without following symbolic links into
 * account 1. Refuses `$HOME` or its ancestors, symlinked roots, non-directories, any provider's
 * primary directory, or any other configured added account's directory. Returns `true` when the
 * directory was removed and `false` when it was already absent.
 */
export async function removeAddedAccountDirectory({
  home,
  dir,
  primaryDirs,
  protectedDirs,
}: RemoveAddedDirectoryOptions): Promise<boolean> {
  const target = resolve(expandHome(dir, home));
  const stat = await lstat(target).catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT") return null;
    throw err;
  });
  if (stat === null) return false;
  if (stat.isSymbolicLink()) throw new Error(`Refusing to delete ${target}: path is a symbolic link`);
  if (!stat.isDirectory()) throw new Error(`Refusing to delete ${target}: path is not a directory`);

  const [canonicalTarget, canonicalHome, canonicalPrimaries, canonicalProtected] = await Promise.all([
    resolveDirectory(target),
    resolveDirectory(home),
    Promise.all(primaryDirs.map((path) => resolveDirectory(path))),
    Promise.all(protectedDirs.map((path) => resolveDirectory(resolve(expandHome(path, home))))),
  ]);

  if (isSameOrAncestor(canonicalTarget, canonicalHome)) {
    throw new Error(`Refusing to delete ${target}: directory is or contains home (${canonicalHome})`);
  }
  for (const primary of canonicalPrimaries) {
    if (overlaps(canonicalTarget, primary)) {
      throw new Error(`Refusing to delete ${target}: overlaps primary directory ${primary}`);
    }
  }
  for (const other of canonicalProtected) {
    if (overlaps(canonicalTarget, other)) {
      throw new Error(`Refusing to delete ${target}: overlaps another configured account directory ${other}`);
    }
  }

  await rm(target, { recursive: true, force: true });
  return true;
}
