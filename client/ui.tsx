import { type PluginHostProps, useHosts } from "@getpaseo/plugin/client";
import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
import { type ReactNode, useEffect, useState } from "react";
import { Platform, Pressable, Text, View } from "react-native";

export type Theme = PluginHostProps["theme"];
export type Colors = Theme["colors"];

export const MONOSPACE = Platform.select({ ios: "Menlo", default: "monospace" });

/** Hex colour with an alpha byte, for tints of an account colour (always hex, unlike theme colours). */
export const tint = (hex: string, alpha: string) => `${hex}${alpha}`;

/** Usage tone colour for percentages (`>= 90` danger, `>= 70` warning, muted when stale or missing). */
export function usageToneColor(colors: Colors, stale: boolean, percent: number | null, fallback: string = colors.foreground): string {
  if (stale || percent === null) return colors.foregroundMuted;
  if (percent >= 90) return colors.statusDanger;
  if (percent >= 70) return colors.statusWarning;
  return fallback;
}

/** Tracks desktop pointer hover state cleanly across Pressables. */
export function useHighlight() {
  const [active, setActive] = useState(false);
  return {
    active,
    events: { onHoverIn: () => setActive(true), onHoverOut: () => setActive(false) },
  };
}

/** Current epoch time refreshed on an interval for relative sync ages and local reset times. */
export function useNow(intervalMs = 15_000): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

/** Returns the active host's display label when more than one host is configured, else null. */
export function useHostLabel(host: PluginHostProps["host"]): string | null {
  const hosts = useHosts();
  if (hosts.length <= 1) return null;
  const label = (hosts.find((entry) => entry.serverId === host.id)?.label ?? host.label).trim();
  return label || null;
}

type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";

interface ButtonProps {
  theme: Theme;
  label: string;
  /** A Lucide icon name shown before the label. */
  icon?: string;
  variant?: ButtonVariant;
  /** Shows only the icon; the label stays the accessible name. */
  iconOnly?: boolean;
  disabled?: boolean;
  onPress(): void;
}

export function Button({ theme, label, icon, variant = "secondary", iconOnly = false, disabled = false, onPress }: ButtonProps) {
  const { colors } = theme;
  const fill: Record<ButtonVariant, { background: string; hover: string; border: string; text: string }> = {
    primary: { background: colors.accent, hover: colors.accent, border: colors.accent, text: colors.accentForeground },
    secondary: { background: colors.surface1, hover: colors.surface2, border: colors.border, text: colors.foreground },
    ghost: { background: "transparent", hover: colors.surface2, border: "transparent", text: colors.foreground },
    danger: { background: colors.statusDanger, hover: colors.statusDanger, border: colors.statusDanger, text: "#FFFFFF" },
  };
  const style = fill[variant];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ hovered, pressed }: { hovered?: boolean; pressed: boolean }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderRadius: 7,
        borderWidth: 1,
        borderColor: style.border,
        backgroundColor: hovered || pressed ? style.hover : style.background,
        opacity: disabled ? 0.5 : pressed && (variant === "primary" || variant === "danger") ? 0.85 : 1,
      })}
    >
      {icon ? <Icon name={icon} size={14} color={style.text} /> : null}
      {icon && iconOnly ? null : <Text style={{ color: style.text, fontSize: 13, fontWeight: "500" }}>{label}</Text>}
    </Pressable>
  );
}

/**
 * A tinted box inside a card for something that needs the user: a sign-in, a mirror problem. The
 * colour may be a theme colour in any CSS format, so the tint is a layer with opacity, not a hex alpha.
 */
export function Notice({ theme, color, icon, children }: { theme: Theme; color: string; icon: string; children: ReactNode }) {
  return (
    <View style={{ borderRadius: 8, borderWidth: 1, borderColor: theme.colors.border, overflow: "hidden" }}>
      <View style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: color, opacity: 0.1 }} />
      <View style={{ position: "absolute", top: 0, bottom: 0, left: 0, width: 3, backgroundColor: color }} />
      <View style={{ flexDirection: "row", gap: 10, padding: 12, paddingLeft: 14 }}>
        <View style={{ paddingTop: 1 }}>
          <Icon name={icon} size={16} color={color} />
        </View>
        <View style={{ flex: 1, gap: 8 }}>{children}</View>
      </View>
    </View>
  );
}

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
      accessibilityState={{ disabled: edge || disabled }}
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

export function MoveButtons({
  colors,
  label,
  first,
  last,
  disabled,
  compact,
  onMove,
}: {
  colors: Colors;
  label: string;
  first: boolean;
  last: boolean;
  disabled: boolean;
  compact: boolean;
  onMove: (step: -1 | 1) => void;
}) {
  return (
    <View style={{ flexDirection: "row", gap: 4 }}>
      {([-1, 1] as const).map((step) => (
        <MoveButton
          key={step}
          colors={colors}
          step={step}
          label={label}
          edge={step === -1 ? first : last}
          disabled={disabled}
          compact={compact}
          onPress={() => onMove(step)}
        />
      ))}
    </View>
  );
}

interface TextFieldProps {
  theme: Theme;
  label: string;
  value: string;
  onChangeText(text: string): void;
  placeholder?: string;
  hint?: string;
  error?: string | null;
  disabled?: boolean;
  monospace?: boolean;
}

/** A labelled single-line input with a hint, or the error in its place. */
export function TextField({ theme, label, value, onChangeText, placeholder, hint, error, disabled, monospace }: TextFieldProps) {
  const { colors } = theme;
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "500" }}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={colors.foregroundMuted}
        editable={!disabled}
        autoCapitalize="none"
        autoCorrect={false}
        style={{
          color: colors.foreground,
          backgroundColor: colors.surface0,
          borderWidth: 1,
          borderColor: error ? colors.statusDanger : colors.border,
          borderRadius: 7,
          paddingHorizontal: 10,
          paddingVertical: 8,
          fontSize: 14,
          fontFamily: monospace ? MONOSPACE : undefined,
        }}
      />
      {error ? (
        <Text style={{ color: colors.statusDanger, fontSize: 12 }}>{error}</Text>
      ) : hint ? (
        <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{hint}</Text>
      ) : null}
    </View>
  );
}

interface ToggleSwitchProps {
  theme: Theme;
  label: string;
  value: boolean;
  disabled?: boolean;
  onValueChange(value: boolean): void;
}

/** A compact themed switch usable in headers and modal rows across web and native. */
export function ToggleSwitch({ theme, label, value, disabled = false, onValueChange }: ToggleSwitchProps) {
  const { colors } = theme;
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked: value, disabled }}
      disabled={disabled}
      onPress={() => onValueChange(!value)}
      style={{
        width: 38,
        height: 22,
        borderRadius: 11,
        padding: 2,
        justifyContent: "center",
        alignItems: value ? "flex-end" : "flex-start",
        backgroundColor: value ? colors.accent : colors.border,
        opacity: disabled ? 0.5 : 1,
      }}
    >
      <View
        style={{
          width: 18,
          height: 18,
          borderRadius: 9,
          backgroundColor: "#FFFFFF",
        }}
      />
    </Pressable>
  );
}

interface CheckboxProps {
  theme: Theme;
  label: string;
  hint?: string;
  value: boolean;
  disabled?: boolean;
  onValueChange(value: boolean): void;
}

/** A labelled checkbox for opt-in destructive actions inside dialogs. */
export function Checkbox({ theme, label, hint, value, disabled = false, onValueChange }: CheckboxProps) {
  const { colors } = theme;
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      accessibilityState={{ checked: value, disabled }}
      disabled={disabled}
      onPress={() => onValueChange(!value)}
      style={{ flexDirection: "row", alignItems: "flex-start", gap: 10, opacity: disabled ? 0.5 : 1 }}
    >
      <View
        style={{
          width: 18,
          height: 18,
          marginTop: 1,
          borderRadius: 4,
          borderWidth: 1,
          borderColor: value ? colors.accent : colors.border,
          backgroundColor: value ? colors.accent : colors.surface0,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        {value ? <Icon name="Check" size={12} color={colors.accentForeground} /> : null}
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "500" }}>{label}</Text>
        {hint ? <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>{hint}</Text> : null}
      </View>
    </Pressable>
  );
}
