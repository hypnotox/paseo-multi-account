import { usePaseo, useRpc } from "@getpaseo/plugin/client";
import { useEffect, useState } from "react";
import type { z } from "zod";
import { type Account, accountInfoRpc, CLAUDE_USAGE_SOURCE, CODEX_USAGE_SOURCE, type Provider, type UsageWindow } from "../shared/accounts";

/** What the host and Paseo's usage report say about one account. */
export interface AccountDetails {
  email: string | null;
  plan: string | null;
  windows: UsageWindow[];
  /** Why usage is missing, such as a signed-out account. */
  usageError: string | null;
  /** The shell command that signs the account in. Null for a blocked account. */
  signIn: string | null;
  /** The shell command that starts the harness on the account. Null for a blocked account. */
  launch: string | null;
  /** True when the account's directory conflicts with another account's and cannot be used. */
  blocked: boolean;
  /** Directory conflicts or entries the account cannot share with the primary. */
  issues: string[];
}

/** Details by account id. */
type Accounts = Readonly<Record<string, AccountDetails>>;
type InfoRpc = (input: z.input<typeof accountInfoRpc.input>) => Promise<z.infer<typeof accountInfoRpc.output>>;
type Paseo = ReturnType<typeof usePaseo>;

/**
 * Details are kept per provider for the app's lifetime: an open list shows the last result at once
 * and refreshes it only when it is older than this, so opening the list does not hit every
 * provider's usage source each time.
 */
const DETAILS_TTL_MS = 5 * 60_000;
/** Providers whose usage comes from Paseo's usage report, which names each login "<label> (<email>)". */
const PASEO_USAGE: Partial<Record<Provider, { sources: ReadonlySet<string>; label: string }>> = {
  claude: { sources: new Set(["claude", CLAUDE_USAGE_SOURCE]), label: "Claude" },
  codex: { sources: new Set(["codex", CODEX_USAGE_SOURCE]), label: "Codex" },
};
/** `configured` names the accounts the details were loaded for, so a changed list loads again. */
const detailsCache = new Map<Provider, { at: number; configured: string; accounts: Accounts }>();
/** Latest `configured` signature seen per provider so a slow older fetch never overwrites a newer cache entry. */
const latestConfigured = new Map<Provider, string>();
/** By provider, configured accounts and step, so a request for an older list is not reused for a newer one. */
const pendingDetails = new Map<string, Promise<Accounts>>();

/**
 * Loads each account's email, sign-in command and mirror issues from the plugin server; asking
 * mirrors the added accounts' directories again. With `withUsage`, it also loads usage: Antigravity's
 * from the plugin server, Claude's and Codex's from Paseo's usage report, which names each login
 * "<Provider> (<email>)", from Paseo's own source or this plugin's source for added accounts.
 * Without it, or when the report or an account's entry is missing, an account keeps its previous usage.
 */
async function fetchDetails(
  provider: Provider,
  disabledIds: ReadonlySet<string>,
  withUsage: boolean,
  info: InfoRpc,
  paseo: Paseo,
): Promise<Accounts> {
  const previous = detailsCache.get(provider)?.accounts;
  const { accounts } = await info({ provider, withUsage });
  // Usage is a nice-to-have: show the accounts even when the report fails. Skip entirely when every account is disabled.
  const paseoUsage = PASEO_USAGE[provider];
  const anyEnabled = accounts.some(({ id }) => !disabledIds.has(id));
  const usage = withUsage && anyEnabled && paseoUsage ? await paseo.providers.listUsage().catch(() => null) : null;
  const result: Record<string, AccountDetails> = {};
  for (const { id, email, usage: own, signIn, launch, blocked, issues } of accounts) {
    if (disabledIds.has(id)) {
      result[id] = { email, plan: null, windows: [], usageError: null, signIn, launch, blocked, issues };
      continue;
    }
    const kept = previous?.[id]?.email === email ? previous[id] : null;
    const report =
      email && paseoUsage
        ? usage?.providers.find((p) => paseoUsage.sources.has(p.providerId) && p.displayName === `${paseoUsage.label} (${email})`)
        : undefined;
    if (own) {
      result[id] = { email, plan: null, windows: own.windows, usageError: own.error, signIn, launch, blocked, issues };
    } else if (report) {
      const windows = (report.windows ?? []).map((w) => ({
        label: w.label,
        usedPct: w.usedPct ?? null,
        resetsAt: w.resetsAt ?? null,
        tone: w.tone ?? "default",
      }));
      result[id] = { email, plan: report.planLabel ?? null, windows, usageError: null, signIn, launch, blocked, issues };
    } else {
      const usageError = withUsage ? null : (kept?.usageError ?? null);
      result[id] = { email, plan: kept?.plan ?? null, windows: kept?.windows ?? [], usageError, signIn, launch, blocked, issues };
    }
  }
  return result;
}

/**
 * One request per provider, account list and step at a time. Only a result with usage is cached:
 * the logins alone are a preview of it.
 */
function loadDetails(
  provider: Provider,
  configured: string,
  disabledIds: ReadonlySet<string>,
  withUsage: boolean,
  info: InfoRpc,
  paseo: Paseo,
): Promise<Accounts> {
  const key = `${provider}\n${configured}\n${withUsage}`;
  let pending = pendingDetails.get(key);
  if (!pending) {
    pending = fetchDetails(provider, disabledIds, withUsage, info, paseo)
      .then((accounts) => {
        if (withUsage && latestConfigured.get(provider) === configured) {
          detailsCache.set(provider, { at: Date.now(), configured, accounts });
        }
        return accounts;
      })
      .finally(() => pendingDetails.delete(key));
    pendingDetails.set(key, pending);
  }
  return pending;
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export interface AccountDetailsState {
  /** By account id; null before anything loaded. An account added since the last load has no entry yet. */
  accounts: Accounts | null;
  /** A load runs, the first one or a refresh. */
  loading: boolean;
  /** Why the last load failed; the accounts then stay as they were. */
  error: string | null;
  /** Loads the details again however fresh the cached ones are. */
  refresh(): void;
}

/**
 * The provider's account details: the cached ones at once, loaded again when stale, changed or
 * refreshed, and with `reloadOnMount` also when the component mounts. A load shows the logins first,
 * which are quick, then the usage, which can take many seconds.
 */
export function useAccountDetails(
  provider: Provider,
  accounts: readonly Account[],
  { reloadOnMount = false }: { reloadOnMount?: boolean } = {},
): AccountDetailsState {
  const paseo = usePaseo();
  const info = useRpc(accountInfoRpc);
  const [details, setDetails] = useState<Accounts | null>(() => detailsCache.get(provider)?.accounts ?? null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** How often a load was asked for; any ask skips the cache's freshness check. */
  const [refreshes, setRefreshes] = useState(reloadOnMount ? 1 : 0);
  const configured = accounts.map((account) => `${account.id}=${account.dir ?? ""}:${account.disabled ? 0 : 1}`).join("\n");
  const disabledKey = accounts
    .filter((account) => account.disabled)
    .map((account) => account.id)
    .join(",");
  useEffect(() => {
    let live = true;
    latestConfigured.set(provider, configured);
    const disabledIds = new Set(disabledKey ? disabledKey.split(",") : []);
    const cached = detailsCache.get(provider);
    setDetails(cached?.accounts ?? null);
    const fresh = refreshes === 0 && cached?.configured === configured && Date.now() - cached.at < DETAILS_TTL_MS;
    // A load the previous run started may have been cut off; this run decides alone.
    setLoading(!fresh);
    if (fresh) return;
    setError(null);
    let withUsage = false;
    loadDetails(provider, configured, disabledIds, false, info, paseo).then(
      (accounts) => {
        // The usage may have arrived first; the logins alone would hide it again.
        if (live && !withUsage) setDetails(accounts);
      },
      () => {},
    );
    loadDetails(provider, configured, disabledIds, true, info, paseo)
      .then(
        (accounts) => {
          withUsage = true;
          if (live) setDetails(accounts);
        },
        (err: unknown) => {
          if (live) setError(errorText(err));
        },
      )
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [configured, disabledKey, info, paseo, provider, refreshes]);
  return { accounts: details, loading, error, refresh: () => setRefreshes((count) => count + 1) };
}
