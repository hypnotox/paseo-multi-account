import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, Loading, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { accountSettings, PROVIDERS, type Provider, type ProviderSettingsInput } from "../shared/accounts";
import { buildOverviewSections } from "../shared/reconcile";
import { groups, moveAccount, ordered, togglePin } from "../shared/usage";
import { triggerAccountDetailsRefresh } from "./account-details";
import type { SaveProvider } from "./account-dialogs";
import { ConfigureTab } from "./configure-tab";
import { OverviewTab } from "./overview-tab";
import { Button, type Colors, Notice, useHighlight, useNow } from "./ui";
import { useRefreshWithToast, useUsage } from "./usage-store";

export const ACCOUNTS_SCREEN = "accounts";

type TabId = "overview" | "sidebar";

function tabFromParam(param: string | undefined): TabId {
  return param === "sidebar" || param === "configure" ? "sidebar" : "overview";
}

function TabButton({ label, selected, colors: c, onPress }: { label: string; selected: boolean; colors: Colors; onPress: () => void }) {
  const { active, events } = useHighlight();
  return (
    <Pressable
      {...events}
      accessibilityRole="tab"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={({ pressed }) => ({
        paddingHorizontal: 14,
        paddingVertical: 8,
        borderRadius: 6,
        backgroundColor: selected || pressed || active ? c.surface2 : "transparent",
        opacity: selected ? 1 : pressed ? 0.75 : active ? 0.9 : 0.8,
      })}
    >
      <Text style={{ fontSize: 13, fontWeight: selected ? "600" : "500", color: selected ? c.foreground : c.foregroundMuted }}>
        {label}
      </Text>
    </Pressable>
  );
}

/** Unified Accounts & Usage screen: manages multi-account harnesses, shows all usage meters, and configures sidebar pins. */
export function AccountsScreen({ theme, host, layout, params }: PluginScreenProps) {
  const { colors: c } = theme;
  const toast = useToast();
  const [tab, setTab] = useState<TabId>(() => tabFromParam(params.tab));
  const refreshHover = useHighlight();
  const now = useNow(15_000);

  useEffect(() => {
    if (params.tab !== undefined) setTab(tabFromParam(params.tab));
  }, [params.tab]);

  const {
    pinConfig,
    accountConfig,
    accounts,
    providerState,
    overviewRows,
    rows,
    pins,
    allPins,
    order,
    loading,
    usageError,
    configError,
    refreshingKeys,
    refreshingAll,
    refreshAccount,
    refreshAll,
  } = useUsage(host.id);

  const handleRefreshTarget = useRefreshWithToast(refreshAccount, accounts);

  if (accountConfig.status === "loading") return <Loading />;

  const accountsReady = accountConfig.status === "ready";
  const saveProvider =
    (provider: Provider): SaveProvider =>
    async (nextProvider: ProviderSettingsInput) => {
      if (!accountsReady) return "The settings are not loaded.";
      const next = accountSettings.schema.safeParse({ ...accountConfig.values, [provider]: nextProvider });
      if (!next.success) return next.error.issues[0]?.message ?? "Invalid settings.";
      return (await accountConfig.save(next.data, accountConfig.revision)) ? null : "Could not save the settings.";
    };

  async function handleRefreshAll() {
    for (const provider of PROVIDERS) {
      if (providerState.enabled?.get(provider) !== false) {
        triggerAccountDetailsRefresh(host.id, provider);
      }
    }
    try {
      await refreshAll();
    } catch {
      toast.error("Couldn't refresh usage reports");
    }
  }

  const sections = buildOverviewSections({
    settings: accounts,
    readings: overviewRows,
    order,
    providerEnabled: providerState.enabled,
    providerLabels: providerState.labels,
  });

  const missing = groups(rows, pins)
    .flat()
    .filter((p) => !rows.some((r) => r.key === p.key));
  const offlineKeys = new Set(missing.map((m) => m.key));
  const configAccounts = ordered([...rows, ...missing], order);

  const padding = layout.compact ? 12 : 24;
  const bannerError = tab === "sidebar" ? (configError ?? usageError) : usageError;

  return (
    <View style={{ flex: 1, backgroundColor: c.surface0, paddingHorizontal: padding }}>
      <View style={{ width: "100%", maxWidth: 1040, alignSelf: "center", paddingVertical: layout.compact ? 10 : 18 }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
          <View
            accessibilityRole="tablist"
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 2,
              padding: 3,
              borderRadius: 9,
              borderWidth: 1,
              borderColor: c.border,
              backgroundColor: c.surface1,
            }}
          >
            <TabButton label="Accounts" selected={tab === "overview"} colors={c} onPress={() => setTab("overview")} />
            <TabButton label="Sidebar" selected={tab === "sidebar"} colors={c} onPress={() => setTab("sidebar")} />
          </View>

          <Pressable
            {...refreshHover.events}
            accessibilityRole="button"
            accessibilityLabel="Refresh all accounts and usage"
            disabled={refreshingAll}
            onPress={() => void handleRefreshAll()}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              height: 36,
              paddingHorizontal: 13,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: c.border,
              backgroundColor: pressed || refreshHover.active ? c.surface2 : c.surface1,
              opacity: refreshingAll ? 0.75 : 1,
            })}
          >
            {refreshingAll ? (
              <ActivityIndicator size="small" color={c.foregroundMuted} style={{ transform: [{ scale: 0.75 }] }} />
            ) : (
              <Icon name="RefreshCw" size={13} color={refreshHover.active ? c.foreground : c.foregroundMuted} />
            )}
            <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "500" }}>
              {refreshingAll ? "Refreshing…" : layout.compact ? "Refresh" : "Refresh all"}
            </Text>
          </Pressable>
        </View>
      </View>

      <ScrollView
        key={tab}
        style={{ flex: 1, alignSelf: "center", width: "100%", maxWidth: 1040 }}
        contentContainerStyle={{ gap: 18, paddingTop: 4, paddingBottom: padding + 8 }}
      >
        {accountConfig.saveError ? (
          <Notice theme={theme} color={c.statusDanger} icon="CircleAlert">
            <Text style={{ color: c.foreground, fontSize: 13 }}>The last change was not saved: {accountConfig.saveError}</Text>
          </Notice>
        ) : null}

        {accountsReady ? null : (
          <Notice theme={theme} color={c.statusDanger} icon="CircleAlert">
            <Text style={{ color: c.foreground, fontSize: 13 }}>The account settings are unavailable: {accountConfig.error}</Text>
            {accountConfig.status === "invalid" ? (
              <>
                <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
                  The stored settings cannot be read. Resetting removes the added accounts from the settings; their directories stay on
                  disk.
                </Text>
                <View style={{ flexDirection: "row" }}>
                  <Button theme={theme} label="Reset the settings" variant="danger" onPress={() => void accountConfig.reset()} />
                </View>
              </>
            ) : null}
          </Notice>
        )}

        {bannerError ? <Text style={{ color: c.statusWarning, fontSize: 13 }}>{bannerError}</Text> : null}

        {tab === "overview" ? (
          <OverviewTab
            theme={theme}
            hostId={host.id}
            sections={sections}
            settings={accounts}
            toggling={providerState.toggling}
            setProviderEnabled={async (section, value) => {
              const harness = section.kind === "managed" ? section.provider : section.harness;
              if (harness) return providerState.setEnabled(harness, value);
              if (!accountsReady) return "The settings are not loaded.";
              const hidden = new Set(accounts.hiddenSources);
              if (value) hidden.delete(section.provider);
              else hidden.add(section.provider);
              return (await accountConfig.save({ ...accounts, hiddenSources: [...hidden] }, accountConfig.revision))
                ? null
                : "Could not save visibility.";
            }}
            ready={accountsReady}
            saving={accountConfig.saving}
            saveProvider={saveProvider}
            compact={layout.compact}
            now={now}
            refreshingKeys={refreshingKeys}
            refreshingAll={refreshingAll}
            onRefreshTarget={(target, opts) => void handleRefreshTarget(target, opts)}
          />
        ) : loading ? (
          <Text style={{ color: c.foregroundMuted, fontSize: 13 }}>Loading usage…</Text>
        ) : pinConfig.status === "ready" ? (
          <ConfigureTab
            accounts={configAccounts}
            accountSettings={accounts}
            offlineKeys={offlineKeys}
            pins={pins}
            disabled={pinConfig.saving}
            compact={layout.compact}
            colors={c}
            onMove={(index, step) =>
              void pinConfig.save({ ...pinConfig.values, order: moveAccount(configAccounts, order, index, step) }, pinConfig.revision)
            }
            onSelect={(row, metric) => void pinConfig.save({ order, pins: togglePin(allPins, row, metric) }, pinConfig.revision)}
          />
        ) : pinConfig.status === "invalid" ? (
          <Notice theme={theme} color={c.statusDanger} icon="CircleAlert">
            <Text style={{ color: c.foreground, fontSize: 13 }}>The sidebar pin settings cannot be read: {pinConfig.error}</Text>
            <View style={{ flexDirection: "row" }}>
              <Button theme={theme} label="Reset sidebar pins" variant="danger" onPress={() => void pinConfig.reset()} />
            </View>
          </Notice>
        ) : pinConfig.status === "loading" ? (
          <Text style={{ color: c.foregroundMuted, fontSize: 13 }}>Loading settings…</Text>
        ) : null}
      </ScrollView>
    </View>
  );
}
