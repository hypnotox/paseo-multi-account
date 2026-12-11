import { type PluginHostProps, usePaseo, useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { z } from "zod";
import {
  type Account,
  type AccountSettings,
  accountColor,
  accountInfoRpc,
  accountLabel,
  accountsOf,
  CLAUDE_USAGE_SOURCE,
  defaultAccount,
  type Provider,
  type UsageWindow,
} from "../shared/accounts";

type Theme = PluginHostProps["theme"];
type Tone = UsageWindow["tone"];

interface AccountDetails {
  email: string | null;
  plan: string | null;
  windows: UsageWindow[];
  /** Why usage is missing, such as a signed-out account. */
  usageError: string | null;
}

/** Details by account id. */
type Accounts = Readonly<Record<string, AccountDetails>>;
type Details = { status: "loading" } | { status: "ready"; accounts: Accounts } | { status: "error"; error: string };
type InfoRpc = (input: z.input<typeof accountInfoRpc.input>) => Promise<z.infer<typeof accountInfoRpc.output>>;
type Paseo = ReturnType<typeof usePaseo>;

/**
 * Details are kept per provider for the app's lifetime: an open list shows the last result at once
 * and refreshes it only when it is older than this, so opening the list does not hit every
 * provider's usage source each time.
 */
const DETAILS_TTL_MS = 5 * 60_000;
/** Paseo's Claude usage source, and this plugin's for added accounts (server/usage-sources.ts). */
const CLAUDE_SOURCES = new Set(["claude", CLAUDE_USAGE_SOURCE]);
/** `configured` names the accounts the details were loaded for, so a changed list loads again. */
const detailsCache = new Map<Provider, { at: number; configured: string; accounts: Accounts }>();
/** By provider and configured accounts, so a request for an older list is not reused for a newer one. */
const pendingDetails = new Map<string, Promise<Accounts>>();

/**
 * Loads each account's email, and for Antigravity its usage, from the plugin server. Claude usage
 * comes from Paseo's usage report, which names each login "Claude (<email>)", from Paseo's own
 * source or this plugin's source for added accounts; when the report or an account's entry is
 * missing, the account keeps its previous windows.
 */
async function fetchDetails(provider: Provider, info: InfoRpc, paseo: Paseo): Promise<Accounts> {
  const previous = detailsCache.get(provider)?.accounts;
  const { accounts } = await info({ provider, withUsage: true });
  // Usage is a nice-to-have: show the accounts even when the report fails.
  const usage = provider === "claude" ? await paseo.providers.listUsage().catch(() => null) : null;
  const result: Record<string, AccountDetails> = {};
  for (const { id, email, usage: own } of accounts) {
    if (own) {
      result[id] = { email, plan: null, windows: own.windows, usageError: own.error };
      continue;
    }
    const report = email
      ? usage?.providers.find((p) => CLAUDE_SOURCES.has(p.providerId) && p.displayName === `Claude (${email})`)
      : undefined;
    const kept = previous?.[id]?.email === email ? previous[id] : null;
    result[id] = report
      ? {
          email,
          plan: report.planLabel ?? null,
          windows: (report.windows ?? []).map((w) => ({
            label: w.label,
            usedPct: w.usedPct ?? null,
            resetsAt: w.resetsAt ?? null,
            tone: w.tone ?? "default",
          })),
          usageError: null,
        }
      : { email, plan: kept?.plan ?? null, windows: kept?.windows ?? [], usageError: null };
  }
  return result;
}

/** One request per provider and account list at a time; the result replaces the cached details. */
function loadDetails(provider: Provider, configured: string, info: InfoRpc, paseo: Paseo): Promise<Accounts> {
  const key = `${provider}\n${configured}`;
  let pending = pendingDetails.get(key);
  if (!pending) {
    pending = fetchDetails(provider, info, paseo)
      .then((accounts) => {
        detailsCache.set(provider, { at: Date.now(), configured, accounts });
        return accounts;
      })
      .finally(() => pendingDetails.delete(key));
    pendingDetails.set(key, pending);
  }
  return pending;
}

function cachedDetails(provider: Provider): Details {
  const cached = detailsCache.get(provider);
  return cached ? { status: "ready", accounts: cached.accounts } : { status: "loading" };
}

function useAccountDetails(provider: Provider, accounts: readonly Account[]): Details {
  const paseo = usePaseo();
  const info = useRpc(accountInfoRpc);
  const [details, setDetails] = useState<Details>(() => cachedDetails(provider));
  const configured = accounts.map((account) => `${account.id}=${account.dir ?? ""}`).join("\n");
  useEffect(() => {
    let live = true;
    const cached = detailsCache.get(provider);
    setDetails(cachedDetails(provider));
    if (cached && cached.configured === configured && Date.now() - cached.at < DETAILS_TTL_MS) return;
    loadDetails(provider, configured, info, paseo).then(
      (accounts) => {
        if (live) setDetails({ status: "ready", accounts });
      },
      (err: unknown) => {
        // A failed refresh keeps showing the cached details.
        if (live && !detailsCache.has(provider)) {
          setDetails({ status: "error", error: err instanceof Error ? err.message : String(err) });
        }
      },
    );
    return () => {
      live = false;
    };
  }, [configured, info, paseo, provider]);
  return details;
}

function resetLabel(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  return `resets ${at.toLocaleString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" })}`;
}

function toneColor(theme: Theme, tone: Tone): string {
  if (tone === "danger") return theme.colors.statusDanger;
  if (tone === "warning") return theme.colors.statusWarning;
  return theme.colors.foregroundMuted;
}

export interface AccountListProps {
  theme: Theme;
  provider: Provider;
  settings: AccountSettings;
  /** The id of the account the session runs on, or will run on for a draft. */
  current: string;
  /** Shown under the list, such as why switching is unavailable. */
  note?: string;
  /** Rows are not pressable while a switch runs or when the session cannot switch. */
  disabled?: boolean;
  onPick(account: Account): void;
}

/** One row per account: colour, email, plan and quota, with the current one marked. */
export function AccountList({ theme, provider, settings, current, note, disabled, onPick }: AccountListProps) {
  const accounts = accountsOf(settings, provider);
  const details = useAccountDetails(provider, accounts);
  const defaultId = defaultAccount(settings, provider).id;
  const muted = { color: theme.colors.foregroundMuted, fontSize: 12 };
  return (
    <View style={{ gap: 4, minWidth: 280 }}>
      {accounts.map((account) => {
        const d = details.status === "ready" ? details.accounts[account.id] : null;
        const isCurrent = account.id === current;
        return (
          <Pressable
            key={account.id}
            accessibilityRole="button"
            accessibilityState={{ selected: isCurrent, disabled: disabled ?? false }}
            accessibilityLabel={`${accountLabel(account.id)}${d?.email ? `, ${d.email}` : ""}`}
            disabled={disabled}
            onPress={() => onPick(account)}
            style={({ hovered, pressed }: { hovered?: boolean; pressed: boolean }) => ({
              flexDirection: "row",
              gap: 10,
              padding: 10,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: isCurrent ? accountColor(account) : "transparent",
              backgroundColor: pressed || hovered ? theme.colors.surface2 : "transparent",
              opacity: disabled && !isCurrent ? 0.6 : 1,
            })}
          >
            <View style={{ paddingTop: 1 }}>
              <Icon name="UserRound" size={18} color={accountColor(account)} />
            </View>
            <View style={{ flex: 1, gap: 2 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600" }}>{accountLabel(account.id)}</Text>
                {defaultId === account.id ? <Text style={muted}>default</Text> : null}
                <View style={{ flex: 1 }} />
                {isCurrent ? <Icon name="Check" size={14} color={theme.colors.foreground} /> : null}
              </View>
              {details.status === "loading" ? <Text style={muted}>Loading…</Text> : null}
              {d ? (
                <Text style={muted} numberOfLines={1}>
                  {[d.email ?? "Not signed in", d.plan].filter(Boolean).join(" · ")}
                </Text>
              ) : null}
              {d?.usageError ? <Text style={muted}>{d.usageError}</Text> : null}
              {d?.windows.map((w) => (
                <Text key={w.label} style={{ ...muted, color: toneColor(theme, w.tone) }} numberOfLines={1}>
                  {[`${w.label}: ${w.usedPct ?? "?"}% used`, w.resetsAt ? resetLabel(w.resetsAt) : ""].filter(Boolean).join(" · ")}
                </Text>
              ))}
            </View>
          </Pressable>
        );
      })}
      {details.status === "error" ? <Text style={muted}>Account details unavailable: {details.error}</Text> : null}
      {note ? <Text style={{ ...muted, paddingHorizontal: 10, paddingTop: 2 }}>{note}</Text> : null}
    </View>
  );
}
