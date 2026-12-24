import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { compareMetricOrder, type PinnedMetric, type Selection } from "./usage.ts";

/** Custom labels are keyed by normalized usage source, then metric ID, never by login or pin. */
export const usageDisplaySettings = defineSettings({
  id: "display",
  scope: "host",
  version: 1,
  schema: z.object({
    labels: z.record(z.string(), z.record(z.string(), z.string())).default({}),
  }),
});

type UsageLabels = z.infer<typeof usageDisplaySettings.schema>["labels"];
export type SourceLabels = Readonly<Record<string, string>>;

export function labelsFor(labels: UsageLabels, provider: string): SourceLabels {
  return Object.hasOwn(labels, provider) ? (labels[provider] ?? {}) : {};
}

/** Keep the status that Antigravity reports only as a suffix on its full label. */
const DISABLED = " · Disabled";

export function metricLabel(metric: PinnedMetric, labels: SourceLabels, surface: "full" | "sidebar" = "full"): string {
  const override = Object.hasOwn(labels, metric.id) ? labels[metric.id]?.trim() : undefined;
  const short = metric.label.trim() ? metric.label : null;
  const full = metric.fullLabel?.trim() ? metric.fullLabel : short || metric.id;
  const label = override || (surface === "sidebar" && short) || full;
  return full.endsWith(DISABLED) && !label.endsWith(DISABLED) ? label + DISABLED : label;
}

/** Edit only the fields changed in the dialog, preserving other sources and unseen columns. */
export function editLabels(labels: UsageLabels, provider: string, changes: SourceLabels): UsageLabels {
  const source = { ...labelsFor(labels, provider) };
  for (const [id, value] of Object.entries(changes)) {
    const label = value.trim();
    if (label) source[id] = label;
    else delete source[id];
  }
  const next = { ...labels };
  if (Object.keys(source).length) next[provider] = source;
  else delete next[provider];
  return next;
}

/** Prefer live names, retaining offline pins and even overrides whose source no longer reports the metric. */
export function labelColumns(
  provider: string,
  readings: readonly Pick<Selection, "provider" | "metrics">[],
  pins: readonly Selection[],
  labels: SourceLabels,
): PinnedMetric[] {
  const columns = new Map<string, PinnedMetric>();
  for (const id of Object.keys(labels)) columns.set(id, { id, label: id });
  for (const row of [...pins, ...readings]) {
    if (row.provider !== provider) continue;
    for (const metric of row.metrics) columns.set(metric.id, metric);
  }
  return [...columns.values()].sort(compareMetricOrder);
}
