import { join } from "node:path";
import type { PluginLaunchWrap } from "@getpaseo/plugin/server";
import type { AccountUsage } from "../shared/accounts.ts";

export type Env = Record<string, string>;

/** What an open of a session changes so that the harness runs on one account. */
interface AccountLaunch {
  env: Env;
  wrap?: PluginLaunchWrap;
}

/**
 * How one provider's harness keeps several logins apart. The primary account is the harness's own
 * login in its default directory; an added account lives in a directory of its own, which mirrors
 * the primary in everything except the login. `dir` is that directory, and null names the primary.
 */
export interface AccountHarness {
  /** The default account's data directory on the host. */
  readonly primaryDir: string;
  /**
   * The environment, and where the harness needs one a launch wrap, that make a session run on the
   * account. For the primary it removes what an added account's launch set, because a daemon
   * started from inside such a session inherits it; `addedDirs` are all added accounts' directories.
   */
  launch(env: Env, dir: string | null, addedDirs: readonly string[]): AccountLaunch;
  /**
   * Makes an added account's directory share the primary's configuration and history, creating it
   * when needed. Idempotent. Returns one message per thing it could not share.
   */
  mirror(dir: string): Promise<string[]>;
  /** The email the account is signed in with; null when signed out or unknown. */
  email(dir: string | null): Promise<string | null>;
  /** The shell command, for fish and POSIX shells, that signs the account in (primary or added). */
  signInCommand(dir: string | null): string;
  /** The shell command, for fish and POSIX shells, that starts the harness on the account. */
  launchCommand(dir: string | null): string;
  /** For a harness whose Paseo usage report is refreshed by hand: the account's usage, fetched now or cached. */
  usage?(dir: string | null, email?: string | null): Promise<AccountUsage>;
}

/** The absolute path of a configured account directory, which is absolute or starts with `~/`. */
export function expandHome(dir: string, home: string): string {
  return dir.startsWith("~/") ? join(home, dir.slice(2)) : dir;
}

/** A word for a command line the user copies into a shell: quoted unless it is plainly safe. */
export function shellWord(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
}
