import type { PluginHostProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import {
  type Account,
  type AccountSettings,
  accountColor,
  accountName,
  accountsOf,
  defaultAccount,
  type Provider,
} from "../shared/accounts";
import { useAccountDetails } from "./account-details";
import { resetLabel, toneColor } from "./usage-window";

type Theme = PluginHostProps["theme"];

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

/** One row per enabled account (plus the current account if soft-disabled): colour, email, plan and quota. */
export function AccountList({ theme, provider, settings, current, note, disabled, onPick }: AccountListProps) {
  const allAccounts = accountsOf(settings, provider);
  const { accounts: details, loading, error } = useAccountDetails(provider, allAccounts);
  const accounts = allAccounts.filter((account) => !account.disabled || account.id === current);
  const defaultId = defaultAccount(settings, provider)?.id ?? null;
  const muted = { color: theme.colors.foregroundMuted, fontSize: 12 };
  return (
    <View style={{ gap: 4, minWidth: 280 }}>
      {accounts.map((account) => {
        const d = details?.[account.id] ?? null;
        const isCurrent = account.id === current;
        const blocked = d?.blocked ?? false;
        const rowDisabled = Boolean(disabled) || account.disabled || (blocked && !isCurrent);
        return (
          <Pressable
            key={account.id}
            accessibilityRole="button"
            accessibilityState={{ selected: isCurrent, disabled: rowDisabled }}
            accessibilityLabel={`${accountName(account)}${account.disabled ? ", disabled" : ""}${d?.email ? `, ${d.email}` : blocked ? ", Directory unavailable" : ""}`}
            disabled={rowDisabled}
            onPress={() => onPick(account)}
            style={({ hovered, pressed }: { hovered?: boolean; pressed: boolean }) => ({
              flexDirection: "row",
              gap: 10,
              padding: 10,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: isCurrent ? accountColor(account) : "transparent",
              backgroundColor: pressed || hovered ? theme.colors.surface2 : "transparent",
              opacity: rowDisabled && !isCurrent ? 0.6 : account.disabled ? 0.78 : 1,
            })}
          >
            <View style={{ paddingTop: 1 }}>
              <Icon name="UserRound" size={18} color={accountColor(account)} />
            </View>
            <View style={{ flex: 1, gap: 2 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600" }}>{accountName(account)}</Text>
                {account.disabled ? (
                  <Text style={muted}>disabled</Text>
                ) : defaultId === account.id ? (
                  <Text style={muted}>default</Text>
                ) : null}
                <View style={{ flex: 1 }} />
                {isCurrent ? <Icon name="Check" size={14} color={theme.colors.foreground} /> : null}
              </View>
              {d === null && loading ? <Text style={muted}>Loading…</Text> : null}
              {d ? (
                <Text style={muted} numberOfLines={1}>
                  {[d.email ?? (blocked ? "Directory unavailable" : "Not signed in"), account.disabled ? null : d.plan]
                    .filter(Boolean)
                    .join(" · ")}
                </Text>
              ) : null}
              {account.disabled ? null : d?.usageError ? <Text style={muted}>{d.usageError}</Text> : null}
              {account.disabled
                ? null
                : d?.windows.map((w) => (
                    <Text key={w.label} style={{ ...muted, color: toneColor(theme, w.tone) }} numberOfLines={1}>
                      {[`${w.label}: ${w.usedPct ?? "?"}% used`, w.resetsAt ? resetLabel(w.resetsAt) : ""].filter(Boolean).join(" · ")}
                    </Text>
                  ))}
            </View>
          </Pressable>
        );
      })}
      {error ? (
        <Text style={muted}>
          {details ? "Could not refresh the accounts" : "Account details unavailable"}: {error}
        </Text>
      ) : null}
      {note ? <Text style={{ ...muted, paddingHorizontal: 10, paddingTop: 2 }}>{note}</Text> : null}
    </View>
  );
}
