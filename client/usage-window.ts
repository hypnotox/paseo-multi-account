import type { PluginHostProps } from "@getpaseo/plugin/client";
import type { UsageWindow } from "../shared/accounts";

type Theme = PluginHostProps["theme"];

/** When a usage window starts over, such as "resets Mon 14:00"; empty for a time that does not parse. */
export function resetLabel(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  return `resets ${at.toLocaleString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" })}`;
}

/** The colour of a usage window's tone; muted when nothing is close to the limit. */
export function toneColor(theme: Theme, tone: UsageWindow["tone"]): string {
  if (tone === "danger") return theme.colors.statusDanger;
  if (tone === "warning") return theme.colors.statusWarning;
  return theme.colors.foregroundMuted;
}
