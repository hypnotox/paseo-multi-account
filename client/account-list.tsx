import { Icon } from "@getpaseo/plugin/client/ui";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import {
  type Account,
  type AccountSettings,
  accountColor,
  accountName,
  accountsOf,
  defaultAccount,
  PROVIDER_LABEL,
  type Provider,
} from "../shared/accounts";
import { managedAccountKey } from "../shared/reconcile";
import { displayPlanBadge, formatReset, metricComparator, metricOrderFor, statusCaption, syncAge } from "../shared/usage";
import { labelsFor, metricLabel } from "../shared/usage-display";
import { useAccountDetails } from "./account-details";
import { type Theme, usageToneColor, useNow } from "./ui";
import { useUsageDisplay } from "./usage-labels";
import { useHostUsage, useRefreshWithToast } from "./usage-store";

export interface AccountListProps {
  theme: Theme;
  hostId: string;
  provider: Provider;
  settings: AccountSettings;
  /** Null for a draft that follows the automatic selection. */
  current: string | null;
  automatic?: { label: string; color: string; onPick(): void };
  /** Shown under the list, such as why switching is unavailable. */
  note?: string;
  /** Rows are not pressable while a switch runs or when the session cannot switch. */
  disabled?: boolean;
  onPick(account: Account): void;
}

/** One row per enabled account (plus the current account if soft-disabled): colour, email, plan and live quota. */
export function AccountList({ theme, hostId, provider, settings, current, note, disabled, onPick, automatic }: AccountListProps) {
  const { colors: c } = theme;
  const display = useUsageDisplay();
  const labels = labelsFor(display.labels, provider);
  const compare = metricComparator(metricOrderFor(display.metricOrders, provider));
  const allAccounts = accountsOf(settings, provider);
  const { accounts: details, loading, error } = useAccountDetails(hostId, provider, allAccounts);
  const { reports, refreshingKeys, refreshingAll, refreshAccount } = useHostUsage(hostId);
  const handleRefresh = useRefreshWithToast(refreshAccount, settings);
  const now = useNow(15_000);
  const accounts = allAccounts.filter((account) => !account.disabled || account.id === current);
  const defaultId = defaultAccount(settings, provider)?.id ?? null;
  const muted = { color: c.foregroundMuted, fontSize: 12 };

  return (
    <View style={{ gap: 4, minWidth: 280 }}>
      {automatic ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ selected: current === null }}
          onPress={automatic.onPick}
          style={({ pressed }) => ({
            flexDirection: "row",
            alignItems: "center",
            gap: 10,
            padding: 10,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: current === null ? automatic.color : "transparent",
            backgroundColor: pressed ? c.surface2 : "transparent",
          })}
        >
          <Icon name="UserRound" size={18} color={automatic.color} />
          <View style={{ flex: 1 }}>
            <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600" }}>{automatic.label}</Text>
            <Text style={muted}>Use the project or provider default</Text>
          </View>
          {current === null ? <Icon name="Check" size={14} color={c.foreground} /> : null}
        </Pressable>
      ) : null}
      {accounts.map((account) => {
        const d = details?.[account.id] ?? null;
        const slotKey = managedAccountKey(provider, account.id);
        const reading = reports?.find((r) => r.key === slotKey) ?? null;
        const isCurrent = account.id === current;
        const blocked = d?.blocked ?? false;
        const rowDisabled = Boolean(disabled) || account.disabled || (blocked && !isCurrent);
        const windows = reading ? reading.metrics.filter((m) => m.kind === "window").sort(compare) : [];
        const plan = reading ? displayPlanBadge(reading.title, reading.planLabel) : null;
        const caption = reading ? statusCaption(reading) : null;
        const age = reading?.syncedAt ? syncAge(reading.syncedAt, now) : null;
        const isRefreshing = refreshingAll || refreshingKeys.has(slotKey);
        const canRefresh = !account.disabled && !blocked && reading !== null;

        return (
          <View key={account.id} style={{ flexDirection: "row", alignItems: "flex-start", gap: 4 }}>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: isCurrent, disabled: rowDisabled }}
              accessibilityLabel={`${accountName(account)}${account.disabled ? ", disabled" : ""}${d?.email ? `, ${d.email}` : blocked ? ", Directory unavailable" : ""}`}
              disabled={rowDisabled}
              onPress={() => onPick(account)}
              style={({ hovered, pressed }: { hovered?: boolean; pressed: boolean }) => ({
                flex: 1,
                flexDirection: "row",
                gap: 10,
                padding: 10,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: isCurrent ? accountColor(account) : "transparent",
                backgroundColor: pressed || hovered ? c.surface2 : "transparent",
                opacity: rowDisabled && !isCurrent ? 0.6 : account.disabled ? 0.78 : 1,
              })}
            >
              <View style={{ paddingTop: 1 }}>
                <Icon name="UserRound" size={18} color={accountColor(account)} />
              </View>
              <View style={{ flex: 1, gap: 2 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600" }}>{accountName(account)}</Text>
                  {account.disabled ? (
                    <Text style={muted}>disabled</Text>
                  ) : defaultId === account.id ? (
                    <Text style={muted}>default</Text>
                  ) : null}
                  <View style={{ flex: 1 }} />
                  {isCurrent ? <Icon name="Check" size={14} color={c.foreground} /> : null}
                </View>
                {d === null && loading ? <Text style={muted}>Loading…</Text> : null}
                {d ? (
                  <Text style={muted} numberOfLines={1}>
                    {[d.email ?? (blocked ? "Directory unavailable" : "Not signed in"), account.disabled ? null : plan]
                      .filter(Boolean)
                      .join(" · ")}
                  </Text>
                ) : null}
                {account.disabled
                  ? null
                  : windows.map((w) => {
                      const reset = w.reset ? formatReset(w.reset, now) : null;
                      return (
                        <Text
                          key={w.id}
                          style={{
                            ...muted,
                            fontVariant: ["tabular-nums"],
                            color: usageToneColor(c, reading?.stale ?? false, w.percent, c.foregroundMuted),
                          }}
                          numberOfLines={1}
                        >
                          {[
                            `${metricLabel(w, labels)}: ${w.value}${reading?.stale && w.value !== "—" ? "*" : ""}`,
                            reset ? `resets ${reset}` : "",
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </Text>
                      );
                    })}
                {!account.disabled && (caption || (reading?.stale && age && age.short !== "—")) ? (
                  <Text style={muted} numberOfLines={1}>
                    {[caption, age && age.short !== "—" && age.short !== "now" ? `${age.short} ago` : null].filter(Boolean).join(" · ")}
                  </Text>
                ) : null}
              </View>
            </Pressable>
            {canRefresh ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Refresh ${PROVIDER_LABEL[provider]} ${accountName(account)} usage`}
                disabled={isRefreshing}
                onPress={() => void handleRefresh(reading)}
                style={({ hovered, pressed }: { hovered?: boolean; pressed: boolean }) => ({
                  width: 30,
                  height: 30,
                  marginTop: 7,
                  borderRadius: 7,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: pressed || hovered ? c.surface2 : "transparent",
                })}
              >
                {isRefreshing ? (
                  <ActivityIndicator size="small" color={c.foregroundMuted} style={{ transform: [{ scale: 0.7 }] }} />
                ) : (
                  <Icon name="RefreshCw" size={13} color={c.foregroundMuted} />
                )}
              </Pressable>
            ) : null}
          </View>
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
