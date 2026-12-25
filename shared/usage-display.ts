import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { metricComparator, type PinnedMetric, type Selection } from "./usage.ts";

/** Labels and metric order are shared by all logins of a normalized usage source. */
export const usageDisplaySettings = defineSettings({
  id: "display",
  scope: "host",
  version: 1,
  schema: z.object({
    labels: z.record(z.string(), z.record(z.string(), z.string())).default({}),
    metricOrders: z.record(z.string(), z.array(z.string())).default({}),
  }),
});

type UsageDisplay = z.infer<typeof usageDisplaySettings.schema>;
type UsageLabels = UsageDisplay["labels"];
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

/** A null draft leaves the latest order untouched. An empty draft restores the default. */
export function editDisplay(display: UsageDisplay, provider: string, changes: SourceLabels, order: string[] | null): UsageDisplay {
  const labels = editLabels(display.labels, provider, changes);
  const metricOrders = { ...display.metricOrders };
  if (order?.length) metricOrders[provider] = order;
  else if (order !== null) delete metricOrders[provider];
  return { labels, metricOrders };
}

/** Prefer live names, retaining offline pins and even overrides whose source no longer reports the metric. */
export function labelColumns(
  provider: string,
  readings: readonly Pick<Selection, "provider" | "metrics">[],
  pins: readonly Selection[],
  labels: SourceLabels,
  order: readonly string[] = [],
): PinnedMetric[] {
  const columns = new Map<string, PinnedMetric>();
  for (const id of Object.keys(labels)) columns.set(id, { id, label: id });
  for (const row of [...pins, ...readings]) {
    if (row.provider !== provider) continue;
    for (const metric of row.metrics) columns.set(metric.id, metric);
  }
  return [...columns.values()].sort(metricComparator(order));
}
