import { Pressable, Text, View } from "react-native";
import { formatReset, metricComparator, metricOrderFor, type Reading, type ReadingMetric, statusCaption } from "../shared/usage";
import { labelsFor, metricLabel } from "../shared/usage-display";
import { type Colors, usageToneColor, useHighlight } from "./ui";
import { useUsageDisplay } from "./usage-labels";

function WindowMeter({
  metric,
  label,
  stale,
  now,
  colors: c,
}: {
  metric: ReadingMetric;
  label: string;
  stale: boolean;
  now: number;
  colors: Colors;
}) {
  const reset = metric.reset ? formatReset(metric.reset, now) : null;
  const pct = metric.percent;
  const clamped = pct === null ? 0 : Math.max(0, Math.min(100, pct));

  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
        <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "500", flexShrink: 1 }}>{label}</Text>
        {reset ? <Text style={{ color: c.foregroundMuted, fontSize: 12, flexShrink: 1 }}>Resets {reset}</Text> : null}
        <View style={{ flex: 1 }} />
        <Text
          style={{
            fontSize: 15,
            fontWeight: "600",
            fontVariant: ["tabular-nums"],
            color: usageToneColor(c, stale, pct, c.foreground),
          }}
        >
          {metric.value}
          {stale && metric.value !== "—" ? "*" : ""}
        </Text>
      </View>
      <View style={{ height: 6, borderRadius: 999, overflow: "hidden" }}>
        <View style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: c.foreground, opacity: 0.1 }} />
        {pct !== null ? (
          <View
            style={{
              height: "100%",
              width: `${clamped}%`,
              borderRadius: 999,
              backgroundColor: usageToneColor(c, stale, pct, c.statusSuccess),
            }}
          />
        ) : null}
      </View>
    </View>
  );
}

/** Quota window bars, balances, manual Fetch button, and status caption for one usage reading. */
export function UsageMetricsBody({
  reading,
  now,
  colors: c,
  compact,
  refreshing,
  fetchLabel,
  onRefresh,
}: {
  reading: Reading;
  now: number;
  colors: Colors;
  compact: boolean;
  refreshing: boolean;
  fetchLabel: string;
  onRefresh: () => void;
}) {
  const fetchHover = useHighlight();
  const display = useUsageDisplay();
  const labels = labelsFor(display.labels, reading.provider);
  const order = metricOrderFor(display.metricOrders, reading.provider);
  const metrics = [...reading.metrics].sort(metricComparator(order));
  const hasWindows = metrics.some((m) => m.kind === "window");
  const caption = statusCaption(reading);
  const isManualUnfetched = reading.status === "not_fetched" && !reading.metrics.length;

  return (
    <View style={{ gap: 12 }}>
      {metrics.map((metric, index) => {
        const label = metricLabel(metric, labels);
        const previous = metrics[index - 1];
        const divider = previous && previous.kind !== metric.kind;
        return (
          <View key={metric.id} style={divider ? { paddingTop: 10, borderTopWidth: 1, borderTopColor: c.border } : undefined}>
            {metric.kind === "window" ? (
              <WindowMeter metric={metric} label={label} stale={reading.stale} now={now} colors={c} />
            ) : (
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  marginTop: index && !hasWindows && !compact ? 6 : 0,
                }}
              >
                <Text style={{ color: c.foregroundMuted, fontSize: 13, flexShrink: 1 }}>{label}</Text>
                <Text
                  style={{
                    fontSize: hasWindows ? 14 : 15,
                    fontWeight: "600",
                    fontVariant: ["tabular-nums"],
                    color: reading.stale ? c.foregroundMuted : c.foreground,
                  }}
                >
                  {metric.value}
                </Text>
              </View>
            )}
          </View>
        );
      })}

      {isManualUnfetched ? (
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <Text style={{ color: c.foregroundMuted, fontSize: 12, flex: 1 }}>
            {reading.refreshMode === "manual" ? "Manual refresh" : "Not fetched yet"}
          </Text>
          <Pressable
            {...fetchHover.events}
            accessibilityRole="button"
            accessibilityLabel={fetchLabel}
            disabled={refreshing}
            onPress={onRefresh}
            style={({ pressed }) => ({
              paddingHorizontal: 10,
              paddingVertical: 4,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: c.border,
              backgroundColor: pressed || fetchHover.active ? c.surface2 : "transparent",
              opacity: refreshing ? 0.5 : 1,
            })}
          >
            <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "500" }}>{refreshing ? "Fetching…" : "Fetch"}</Text>
          </Pressable>
        </View>
      ) : caption ? (
        <Text
          style={{
            fontSize: 12,
            lineHeight: 16,
            color:
              !reading.metrics.length && (reading.status === "error" || reading.status === "unavailable")
                ? c.statusWarning
                : c.foregroundMuted,
          }}
        >
          {caption}
        </Text>
      ) : !reading.metrics.length ? (
        <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>No readings reported</Text>
      ) : null}
    </View>
  );
}
