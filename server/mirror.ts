import { lstat, mkdir, readlink, realpath, rm, rmdir, symlink } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/** One file or directory of the primary account that an added account shares through a link. */
export interface MirrorEntry {
  /** Relative to both account directories. */
  readonly path: string;
  /**
   * Replace a regular file at the target by the link. For files the harness rewrites by renaming
   * a new file into place, which turns the link into a private copy.
   */
  readonly replaceFile?: boolean;
  /**
   * Create the directory in the primary when it is missing there. For directories that must be
   * shared from the start: one the added account creates for itself can no longer be linked.
   */
  readonly createDir?: boolean;
}

const exists = (path: string) =>
  lstat(path).then(
    () => true,
    () => false,
  );

const resolved = (path: string) => realpath(path).catch(() => null);

/**
 * Links `target` to `source` unless something of the account's own is in the way. Returns what
 * was in the way, or null. A missing source is nothing to mirror.
 */
async function linkEntry(source: string, target: string, { replaceFile, createDir }: MirrorEntry): Promise<string | null> {
  if (createDir) await mkdir(source, { recursive: true });
  else if (!(await exists(source))) return null;
  const stat = await lstat(target).catch(() => null);
  if (stat?.isSymbolicLink()) {
    return (await readlink(target)) === source ? null : `${target} links somewhere else; remove it to share ${source}`;
  }
  // Already the same file or directory, reached through a link further up or from the primary's
  // side. Removing the target here would remove the primary's own entry.
  const place = await resolved(source);
  if (stat && place !== null && place === (await resolved(target))) return null;
  if (stat?.isDirectory()) {
    // A directory the harness created empty holds nothing to lose; one with content is the
    // account's own data and stays.
    const removed = await rmdir(target).then(
      () => true,
      () => false,
    );
    if (!removed) return `${target} is a separate directory with content; move the content to ${source} and delete it to share`;
  } else if (stat) {
    if (!replaceFile || !stat.isFile()) return `${target} is a separate file; delete it to share ${source}`;
    await rm(target);
  }
  await mkdir(dirname(target), { recursive: true });
  await symlink(source, target);
  return null;
}

/** True when `child` is the same path as `parent` or lies inside it. */
export function isSameOrAncestor(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return !(path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path));
}

/** True when the directories are the same or one holds the other. */
export function overlaps(a: string, b: string): boolean {
  return isSameOrAncestor(a, b) || isSameOrAncestor(b, a);
}

/** The path with links resolved, including dangling links whose target does not exist yet. */
async function resolveExisting(path: string, seen = new Set<string>()): Promise<string> {
  const real = await resolved(path);
  if (real !== null) return real;
  const parent = dirname(path);
  if (parent === path) return path;
  const base = join(await resolveExisting(parent, seen), basename(path));
  const target = await readlink(base).catch(() => null);
  if (target !== null && !seen.has(base)) {
    seen.add(base);
    return resolveExisting(resolve(dirname(base), target), seen);
  }
  return base;
}

/** Canonical path, resolving links in the existing prefix even if the account is new. */
export const resolveDirectory = (path: string): Promise<string> => resolveExisting(resolve(path));

/** Both directories are canonical. Either one containing the other would mix their files. */
export function primaryOverlap(primary: string, account: string): string | null {
  return overlaps(primary, account)
    ? `${account} overlaps the primary account's directory ${primary}; give the account a directory of its own`
    : null;
}

const reason = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * Makes each entry of `accountDir` a link to the same entry of `primaryDir`, creating the account
 * directory when needed. Idempotent. Returns one message per entry it could not share; an entry
 * that fails does not keep the others from being shared. `finish` mirrors anything that needs a
 * different operation, and runs only after the account directory has passed the overlap check.
 */
export async function mirrorEntries(
  primaryDir: string,
  accountDir: string,
  entries: readonly MirrorEntry[],
  finish?: () => Promise<string | null>,
): Promise<string[]> {
  const primary = await resolved(primaryDir);
  const overlap = primaryOverlap(primary ?? (await resolveDirectory(primaryDir)), await resolveDirectory(accountDir));
  if (overlap) return [overlap];

  const issues: string[] = [];
  if (primary === null) {
    issues.push(`${primaryDir} does not exist, so there is nothing to mirror`);
  } else {
    await mkdir(accountDir, { recursive: true });
    for (const entry of entries) {
      const target = join(accountDir, entry.path);
      const issue = await linkEntry(join(primaryDir, entry.path), target, entry).catch(
        (err: unknown) => `${target} could not be shared: ${reason(err)}`,
      );
      if (issue) issues.push(issue);
    }
  }
  const finalIssue = await finish?.();
  if (finalIssue) issues.push(finalIssue);
  return issues;
}
