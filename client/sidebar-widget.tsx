import { type PluginSidebarItemProps, useSettings } from "@getpaseo/plugin/client";
import { Icon, ProviderIcon, ScrollView, SidebarRow } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { ActivityIndicator, Pressable, Text, useWindowDimensions, View } from "react-native";
import type { AccountSettings } from "../shared/accounts";
import { readingColor, readingDisplayName } from "../shared/reconcile";
import { groups, type Reading, sidebarSettings, syncAge } from "../shared/usage";
import { labelsFor, metricLabel, type SourceLabels } from "../shared/usage-display";
import { ACCOUNTS_SCREEN } from "./accounts-screen";
import { type Colors, usageToneColor, useHighlight, useHostLabel, useNow } from "./ui";
import { useUsageDisplay } from "./usage-labels";
import { useRefreshWithToast, useUsage } from "./usage-store";

type AccountWithAge = Reading & { age: ReturnType<typeof syncAge>; labels: SourceLabels };

function metricColor(c: Colors, stale: boolean, muted: boolean, percent: number | null) {
  if (muted) return c.foregroundMuted;
  return usageToneColor(c, stale, percent, c.foreground);
}

function accountAccessibilityLabel(account: AccountWithAge, settings: AccountSettings): string {
  const name = readingDisplayName(account, settings);
  const readings = account.metrics.map((m) => `${metricLabel(m, account.labels)} ${m.value === "—" ? "unavailable" : m.value}`).join(", ");
  return `${name}, ${readings}. ${account.age.description}`;
}

/** Shared provider icon, coloured `#N` identifier, and horizontally scrollable metric readings strip. */
function AccountMetricsStrip({
  hostId,
  account,
  accountSettings,
  colors: c,
  muted,
  lineHeight,
}: {
  hostId: string;
  account: AccountWithAge;
  accountSettings: AccountSettings;
  colors: Colors;
  muted: boolean;
  lineHeight: number;
}) {
  const numberColor = readingColor(account, accountSettings);

  return (
    <>
      <View style={{ width: 20, height: lineHeight, justifyContent: "center" }}>
        <ProviderIcon provider={account.provider} hostId={hostId} size={14} color={c.foreground} />
      </View>
      <Text
        style={{
          width: 26,
          fontSize: 12,
          lineHeight,
          fontWeight: numberColor ? "600" : "400",
          fontVariant: ["tabular-nums"],
          color: numberColor ?? c.foregroundMuted,
        }}
      >
        #{account.number}
      </Text>
      <ScrollView horizontal style={{ flex: 1 }} contentContainerStyle={{ columnGap: 12 }}>
        {account.metrics.map((m) => (
          <View key={m.id} style={{ flexDirection: "row", gap: 5, alignItems: "center", minWidth: 60 }}>
            <Text style={{ fontSize: 12, color: c.foregroundMuted }}>{metricLabel(m, account.labels, "sidebar")}</Text>
            <Text
              style={{
                fontSize: 13,
                lineHeight,
                fontWeight: "600",
                fontVariant: ["tabular-nums"],
                color: metricColor(c, account.stale, muted, m.percent),
              }}
            >
              {m.value}
              {account.stale && m.value !== "—" ? "*" : ""}
            </Text>
          </View>
        ))}
      </ScrollView>
    </>
  );
}

function DesktopAccountRow({
  hostId,
  account,
  accountSettings,
  colors: c,
  muted,
  refreshing,
  onOpen,
  onRefresh,
}: {
  hostId: string;
  account: AccountWithAge;
  accountSettings: AccountSettings;
  colors: Colors;
  muted: boolean;
  refreshing: boolean;
  onOpen: () => void;
  onRefresh: () => void;
}) {
  const [leftHover, setLeftHover] = useState(false);
  const [rightHover, setRightHover] = useState(false);
  const [focused, setFocused] = useState(false);
  const hovered = leftHover || rightHover;
  const showReload = hovered || focused || refreshing;
  const displayName = readingDisplayName(account, accountSettings);

  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        minHeight: 24,
        paddingHorizontal: 4,
        borderRadius: 6,
        backgroundColor: hovered ? c.surface1 : "transparent",
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Open accounts. ${accountAccessibilityLabel(account, accountSettings)}`}
        onHoverIn={() => setLeftHover(true)}
        onHoverOut={() => setLeftHover(false)}
        onPress={onOpen}
        style={({ pressed }) => ({
          flex: 1,
          minWidth: 0,
          paddingRight: 6,
          flexDirection: "row",
          alignItems: "center",
          opacity: pressed ? 0.65 : 1,
        })}
      >
        <AccountMetricsStrip hostId={hostId} account={account} accountSettings={accountSettings} colors={c} muted={muted} lineHeight={22} />
      </Pressable>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={showReload ? `Refresh ${displayName}` : `Open accounts. ${displayName}`}
        disabled={refreshing}
        onHoverIn={() => setRightHover(true)}
        onHoverOut={() => setRightHover(false)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onPress={showReload ? onRefresh : onOpen}
        style={({ pressed }) => ({
          width: 36,
          height: 22,
          borderRadius: 5,
          alignItems: "flex-end",
          justifyContent: "center",
          paddingRight: showReload ? 4 : 0,
          backgroundColor: showReload && (pressed || rightHover) ? c.surface2 : "transparent",
          opacity: refreshing ? 0.8 : 1,
        })}
      >
        {refreshing ? (
          <ActivityIndicator size="small" color={c.foregroundMuted} style={{ transform: [{ scale: 0.7 }] }} />
        ) : showReload ? (
          <Icon name="RefreshCw" size={13} color={rightHover ? c.foreground : c.foregroundMuted} />
        ) : (
          <Text
            numberOfLines={1}
            style={{
              textAlign: "right",
              fontSize: 12,
              lineHeight: 22,
              fontVariant: ["tabular-nums"],
              color: c.foregroundMuted,
            }}
          >
            {account.age.short}
          </Text>
        )}
      </Pressable>
    </View>
  );
}

/** Mounted only while the sidebar usage panel is expanded so collapsed sidebars do zero background polling. */
function SidebarUsageSummary({
  theme: { colors: c },
  host,
  hostLabel,
  openScreen,
  layout,
}: PluginSidebarItemProps & { hostLabel: string | null }) {
  const { height } = useWindowDimensions();
  const { accounts, rows, pins, order, loading, usageError, configError, refreshingKeys, refreshingAll, refreshAccount } = useUsage(
    host.id,
  );
  const now = useNow(15_000);
  const fallbackHighlight = useHighlight();
  const handleRefresh = useRefreshWithToast(refreshAccount, accounts);
  const { labels, metricOrders } = useUsageDisplay();

  const providers = groups(rows, pins, order, metricOrders).map((group) =>
    group.map((account) => ({
      ...account,
      age: syncAge(account.syncedAt, now),
      labels: labelsFor(labels, account.provider),
    })),
  );
  const statusMessage = usageError ?? configError ?? (loading ? "Loading usage…" : null);
  const openOverview = () => openScreen({ screenId: ACCOUNTS_SCREEN });
  const openSidebarConfig = () => openScreen({ screenId: ACCOUNTS_SCREEN, params: { tab: "sidebar" } });

  if (layout.compact) {
    const description = providers.flat().map((account) => accountAccessibilityLabel(account, accounts));
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={[
          hostLabel ? `Open accounts and usage for ${hostLabel}` : "Open accounts and usage",
          statusMessage,
          ...description,
        ]
          .filter(Boolean)
          .join(". ")}
        onPress={providers.length ? openOverview : openSidebarConfig}
        style={({ pressed }) => ({
          paddingVertical: 6,
          paddingHorizontal: 8,
          gap: 7,
          borderRadius: 8,
          backgroundColor: pressed ? c.surface2 : "transparent",
          opacity: pressed ? 0.65 : 1,
        })}
      >
        {statusMessage || !providers.length ? (
          <Text style={{ color: c.foregroundMuted, fontSize: 13 }}>{statusMessage ?? "Choose usage pins"}</Text>
        ) : null}
        {providers.map((group) => (
          <View key={group[0]?.key} style={{ gap: 3 }}>
            {group.map((account) => (
              <View key={account.key} style={{ flexDirection: "row", alignItems: "center" }}>
                <AccountMetricsStrip
                  hostId={host.id}
                  account={account}
                  accountSettings={accounts}
                  colors={c}
                  muted={Boolean(statusMessage)}
                  lineHeight={19}
                />
                <Text
                  numberOfLines={1}
                  style={{
                    minWidth: 36,
                    marginLeft: 6,
                    textAlign: "right",
                    fontSize: 12,
                    lineHeight: 19,
                    fontVariant: ["tabular-nums"],
                    color: c.foregroundMuted,
                  }}
                >
                  {account.age.short}
                </Text>
              </View>
            ))}
          </View>
        ))}
      </Pressable>
    );
  }

  return (
    <ScrollView style={{ maxHeight: height * 0.45, flexGrow: 0 }}>
      <View style={{ paddingVertical: 4, paddingHorizontal: 4, gap: 6 }}>
        {statusMessage || !providers.length ? (
          <Pressable
            {...fallbackHighlight.events}
            accessibilityRole="button"
            accessibilityLabel={
              statusMessage
                ? `${hostLabel ? `Open accounts for ${hostLabel}` : "Open accounts"}. ${statusMessage}`
                : hostLabel
                  ? `Choose usage pins for ${hostLabel}`
                  : "Choose usage pins"
            }
            onPress={statusMessage ? openOverview : openSidebarConfig}
            style={({ pressed }) => ({
              paddingVertical: 5,
              paddingHorizontal: 6,
              borderRadius: 6,
              backgroundColor: pressed ? c.surface2 : fallbackHighlight.active ? c.surface1 : "transparent",
            })}
          >
            <Text style={{ color: c.foregroundMuted, fontSize: 13 }}>{statusMessage ?? "Choose usage pins"}</Text>
          </Pressable>
        ) : null}
        {providers.map((group) => (
          <View key={group[0]?.key} style={{ gap: 2 }}>
            {group.map((account) => (
              <DesktopAccountRow
                key={account.key}
                hostId={host.id}
                account={account}
                accountSettings={accounts}
                colors={c}
                muted={Boolean(statusMessage)}
                refreshing={refreshingAll || refreshingKeys.has(account.key)}
                onOpen={openOverview}
                onRefresh={() => void handleRefresh(account)}
              />
            ))}
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

/**
 * Combined Accounts navigation row and collapsible usage summary:
 * - Desktop (`addSidebarFooterItem`): usage panel expands above the bottom-anchored Accounts row so
 *   the row and chevron stay fixed at the bottom edge when toggling.
 * - Mobile (`addSidebarHeaderItem`): Accounts row sits above the usage panel so it expands downward.
 */
function AccountsSidebarWidget(props: PluginSidebarItemProps) {
  const { theme, currentScreen, openScreen, layout } = props;
  const { colors: c } = theme;
  const hostLabel = useHostLabel(props.host);
  const sidebarConfig = useSettings(sidebarSettings);
  const [fallbackOpen, setFallbackOpen] = useState(true);
  const [optimisticOpen, setOptimisticOpen] = useState<boolean | null>(null);
  const chevronHover = useHighlight();

  const loadingSettings = sidebarConfig.status === "loading";
  const busy = loadingSettings || sidebarConfig.saving;
  const storedOpen = sidebarConfig.status === "ready" ? sidebarConfig.values.open : loadingSettings ? false : fallbackOpen;
  const isOpen = optimisticOpen ?? storedOpen;
  const chevronIcon = layout.compact ? (isOpen ? "ChevronUp" : "ChevronDown") : isOpen ? "ChevronDown" : "ChevronUp";

  const toggleOpen = () => {
    if (busy) return;
    const next = !isOpen;
    if (sidebarConfig.status === "ready") {
      setOptimisticOpen(next);
      void sidebarConfig.save({ open: next }, sidebarConfig.revision).finally(() => setOptimisticOpen(null));
    } else {
      setFallbackOpen(next);
    }
  };

  const chevron = (
    <Pressable
      {...chevronHover.events}
      accessibilityRole="button"
      accessibilityLabel={isOpen ? "Hide usage summary" : "Show usage summary"}
      accessibilityState={{ expanded: isOpen, disabled: busy }}
      disabled={busy}
      hitSlop={4}
      onPress={toggleOpen}
      style={({ pressed }) => ({
        width: 24,
        height: 24,
        borderRadius: 6,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: !busy && (pressed || chevronHover.active) ? c.surface2 : "transparent",
        opacity: busy ? 0.5 : 1,
      })}
    >
      <Icon name={chevronIcon} size={14} color={chevronHover.active ? c.foreground : c.foregroundMuted} />
    </Pressable>
  );

  const trailing = hostLabel ? (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
      <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11, maxWidth: 110 }}>
        {hostLabel}
      </Text>
      {chevron}
    </View>
  ) : (
    chevron
  );

  const row = (
    <SidebarRow
      icon="Users"
      label="Accounts"
      active={currentScreen?.screenId === ACCOUNTS_SCREEN}
      onPress={() => openScreen({ screenId: ACCOUNTS_SCREEN })}
      trailing={trailing}
    />
  );

  const summary = isOpen ? <SidebarUsageSummary {...props} hostLabel={hostLabel} /> : null;

  return (
    <View style={{ gap: isOpen ? 2 : 0 }}>
      {layout.compact ? (
        <>
          {row}
          {summary}
        </>
      ) : (
        <>
          {summary}
          {row}
        </>
      )}
    </View>
  );
}

/** Desktop sidebar footer widget (renders nothing on compact/mobile layouts). */
export function DesktopAccountsSidebar(props: PluginSidebarItemProps) {
  if (props.layout.compact) return null;
  return <AccountsSidebarWidget {...props} />;
}

/** Compact/mobile sidebar header widget under Plugins (renders nothing on desktop layouts). */
export function CompactAccountsSidebar(props: PluginSidebarItemProps) {
  if (!props.layout.compact) return null;
  return <AccountsSidebarWidget {...props} />;
}
