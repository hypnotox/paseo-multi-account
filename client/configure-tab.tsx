import { Icon, ProviderIcon } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { AccountSettings } from "../shared/accounts";
import { readingColor, readingDisplayName, resolveReadingAccount } from "../shared/reconcile";
import { choicesFor, type PinnedMetric, type Reading, type Selection } from "../shared/usage";
import { labelsFor, metricLabel, type SourceLabels } from "../shared/usage-display";
import { type Colors, usageToneColor, useHighlight } from "./ui";
import { useUsageLabels } from "./usage-labels";

function MoveButton({
  colors: c,
  step,
  label,
  edge,
  disabled,
  compact,
  onPress,
}: {
  colors: Colors;
  step: -1 | 1;
  label: string;
  edge: boolean;
  disabled: boolean;
  compact: boolean;
  onPress: () => void;
}) {
  const { active, events } = useHighlight();
  const earlier = step === -1;
  const size = compact ? 34 : 28;
  return (
    <Pressable
      {...events}
      accessibilityRole="button"
      accessibilityLabel={`Move ${label} ${earlier ? "earlier" : "later"}`}
      disabled={edge || disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        width: size,
        height: size,
        justifyContent: "center",
        alignItems: "center",
        borderRadius: 7,
        borderWidth: 1,
        borderColor: !edge && (active || pressed) ? c.foregroundMuted : c.border,
        backgroundColor: !edge && (active || pressed) ? c.surface2 : "transparent",
        opacity: edge ? 0.35 : 1,
      })}
    >
      <Icon name={earlier ? "ArrowUp" : "ArrowDown"} size={14} color={active ? c.foreground : c.foregroundMuted} />
    </Pressable>
  );
}

function MetricChip({
  item,
  label,
  row,
  accountLabel,
  checked,
  disabled,
  colors: c,
  onToggle,
}: {
  item: PinnedMetric;
  label: string;
  row: Reading;
  accountLabel: string;
  checked: boolean;
  disabled: boolean;
  colors: Colors;
  onToggle: () => void;
}) {
  const { active, events } = useHighlight();
  const live = row.metrics.find((m) => m.id === item.id);
  const value = live?.value;
  const showValue = Boolean(value && value !== "—");
  const valueColor = checked ? usageToneColor(c, row.stale, live?.percent ?? null, c.foreground) : c.foregroundMuted;

  return (
    <Pressable
      {...events}
      accessibilityRole="checkbox"
      accessibilityState={{ checked }}
      aria-checked={checked}
      accessibilityLabel={`${accountLabel}, ${label}${showValue ? `, ${value}` : ""}`}
      disabled={disabled}
      onPress={onToggle}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        maxWidth: "100%",
        gap: 6,
        paddingHorizontal: 9,
        paddingVertical: 5,
        borderRadius: 7,
        borderWidth: 1,
        borderColor: checked ? c.accent : active ? c.foregroundMuted : c.border,
        backgroundColor: pressed || active || checked ? c.surface2 : "transparent",
        opacity: disabled ? 0.6 : 1,
      })}
    >
      <View
        style={{
          width: 14,
          height: 14,
          borderRadius: 4,
          borderWidth: 1,
          alignItems: "center",
          justifyContent: "center",
          borderColor: checked ? c.accent : c.foregroundMuted,
          backgroundColor: checked ? c.accent : "transparent",
        }}
      >
        {checked ? <Icon name="Check" size={11} color={c.accentForeground} /> : null}
      </View>
      <Text
        style={{
          fontSize: 12,
          flexShrink: 1,
          fontWeight: checked ? "600" : "400",
          color: checked ? c.foreground : c.foregroundMuted,
        }}
      >
        {label}
      </Text>
      {showValue ? (
        <Text
          style={{
            fontSize: 12,
            fontWeight: "600",
            fontVariant: ["tabular-nums"],
            color: valueColor,
          }}
        >
          {value}
          {row.stale ? "*" : ""}
        </Text>
      ) : null}
    </Pressable>
  );
}

function ConfigureCard({
  row,
  labels,
  accountSettings,
  selected,
  offline,
  first,
  last,
  wide,
  disabled,
  compact,
  colors: c,
  onMove,
  onSelect,
}: {
  row: Reading;
  labels: SourceLabels;
  accountSettings: AccountSettings;
  selected: readonly PinnedMetric[];
  offline: boolean;
  first: boolean;
  last: boolean;
  wide: boolean;
  disabled: boolean;
  compact: boolean;
  colors: Colors;
  onMove: (step: -1 | 1) => void;
  onSelect: (item: PinnedMetric) => void;
}) {
  const bound = resolveReadingAccount(row, accountSettings);
  const displayName = readingDisplayName(row, accountSettings);
  const dotColor = readingColor(row, accountSettings);
  const choices = choicesFor(row, selected);
  const summary = selected.length ? `${selected.length} pinned` : "Hidden";
  const controls = (
    <View style={{ flexDirection: "row", gap: 4 }}>
      {([-1, 1] as const).map((step) => (
        <MoveButton
          key={step}
          colors={c}
          step={step}
          label={displayName}
          edge={step === -1 ? first : last}
          disabled={disabled}
          compact={compact}
          onPress={() => onMove(step)}
        />
      ))}
    </View>
  );

  return (
    <View
      style={{
        backgroundColor: c.surface1,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: c.border,
        paddingHorizontal: 12,
        paddingVertical: 9,
        gap: 8,
        flexDirection: wide ? "row" : "column",
        alignItems: wide ? "center" : "stretch",
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, width: wide ? 280 : "100%" }}>
        <ProviderIcon provider={row.provider} size={16} color={c.foreground} />
        {dotColor ? <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: dotColor }} /> : null}
        <View style={{ flex: 1, flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8 }}>
          <Text style={{ color: c.foreground, fontSize: 14, fontWeight: "600" }} numberOfLines={1}>
            {displayName}
          </Text>
          {bound?.label ? <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>#{bound.id}</Text> : null}
          <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
            {summary}
            {offline ? " · Offline" : ""}
          </Text>
        </View>
        {!wide ? controls : null}
      </View>

      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, ...(wide ? { flex: 1 } : {}) }}>
        {choices.map((item) => (
          <MetricChip
            key={item.id}
            item={item}
            label={metricLabel(item, labels)}
            row={row}
            accountLabel={displayName}
            checked={selected.some((m) => m.id === item.id)}
            disabled={disabled}
            colors={c}
            onToggle={() => onSelect(item)}
          />
        ))}
        {!choices.length ? <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>No readings available</Text> : null}
      </View>
      {wide ? controls : null}
    </View>
  );
}

/** Configures which metrics appear in the sidebar usage panel and the synced account order. */
export function ConfigureTab({
  accounts,
  accountSettings,
  offlineKeys,
  pins,
  disabled,
  compact,
  colors: c,
  onMove,
  onSelect,
}: {
  accounts: readonly Reading[];
  accountSettings: AccountSettings;
  offlineKeys: ReadonlySet<string>;
  pins: readonly Selection[];
  disabled: boolean;
  compact: boolean;
  colors: Colors;
  onMove: (index: number, step: -1 | 1) => void;
  onSelect: (row: Reading, metric: PinnedMetric) => void;
}) {
  const [wide, setWide] = useState(false);
  const labels = useUsageLabels();
  return (
    <View onLayout={(e) => setWide(e.nativeEvent.layout.width >= 760)} style={{ width: "100%", gap: 8 }}>
      <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
        Choose sidebar readings and move accounts with the arrows. Changes sync across devices. Turn off Paseo's built-in sidebar usage
        under Settings → Sidebar → Usage to avoid showing both.
      </Text>
      {!accounts.length ? <Text style={{ color: c.foregroundMuted, fontSize: 13 }}>No usage accounts found.</Text> : null}
      {accounts.map((row, index) => (
        <ConfigureCard
          key={row.key}
          row={row}
          labels={labelsFor(labels, row.provider)}
          accountSettings={accountSettings}
          selected={pins.find((pin) => pin.key === row.key)?.metrics ?? []}
          offline={offlineKeys.has(row.key)}
          first={index === 0}
          last={index === accounts.length - 1}
          wide={wide}
          disabled={disabled}
          compact={compact}
          colors={c}
          onMove={(step) => onMove(index, step)}
          onSelect={(metric) => onSelect(row, metric)}
        />
      ))}
    </View>
  );
}
