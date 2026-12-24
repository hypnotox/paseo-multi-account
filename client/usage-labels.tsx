import { useSettings } from "@getpaseo/plugin/client";
import { Modal } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import { isAccountProvider, PROVIDER_LABEL } from "../shared/accounts";
import { defaultPins, type Reading, usagePinSettings } from "../shared/usage";
import { editLabels, labelColumns, labelsFor, metricLabel, usageDisplaySettings } from "../shared/usage-display";
import { Button, type Colors, TextField } from "./ui";

export function useUsageLabels() {
  const display = useSettings(usageDisplaySettings);
  return display.status === "ready" ? display.values.labels : {};
}

interface UsageLabelsProps {
  provider: string;
  readings: readonly Reading[];
  colors: Colors;
}

export function UsageLabelsButton({ provider, readings, colors }: UsageLabelsProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button theme={{ colors }} label={`Usage labels for ${provider}`} icon="Tags" iconOnly onPress={() => setOpen(true)} />
      {open ? <UsageLabelsDialog provider={provider} readings={readings} colors={colors} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function UsageLabelsDialog({ provider, readings, colors, onClose }: UsageLabelsProps & { onClose(): void }) {
  const theme = { colors };
  const display = useSettings(usageDisplaySettings);
  const pinConfig = useSettings(usagePinSettings);
  const [changes, setChanges] = useState<Record<string, string>>({});
  const pins = pinConfig.status === "ready" ? (pinConfig.values.pins ?? defaultPins(readings)) : [];
  const labels = display.status === "ready" ? labelsFor(display.values.labels, provider) : {};
  const values = { ...labels, ...changes };
  const columns = labelColumns(provider, readings, pins, values);
  const title = isAccountProvider(provider)
    ? PROVIDER_LABEL[provider]
    : (readings[0]?.title ?? pins.find((pin) => pin.provider === provider)?.title ?? provider);
  const loading = display.status === "loading" || pinConfig.status === "loading";
  const ready = !loading && display.status === "ready";
  const error = display.status === "invalid" || display.status === "error" ? display.error : display.saveError;

  const save = async () => {
    if (display.status !== "ready" || display.saving) return;
    const labels = editLabels(display.values.labels, provider, changes);
    if (await display.save({ labels }, display.revision)) onClose();
  };

  return (
    <Modal
      title={`${title} usage labels`}
      open
      onOpenChange={(open) => {
        if (!open && !display.saving) onClose();
      }}
    >
      <Modal.Content>
        <Text style={{ color: colors.foregroundMuted, fontSize: 13, lineHeight: 18 }}>
          Each label applies to all {title} accounts, including in the sidebar. Clear a field to restore Paseo’s labels.
        </Text>
        {loading ? <Text style={{ color: colors.foregroundMuted }}>Loading labels…</Text> : null}
        {pinConfig.status === "error" || pinConfig.status === "invalid" ? (
          <Text style={{ color: colors.statusWarning }}>Cannot load saved pins. Offline labels may be missing.</Text>
        ) : null}
        {ready && !columns.length ? <Text style={{ color: colors.foregroundMuted }}>Fetch usage to see available labels.</Text> : null}
        {ready &&
          columns.map((metric) => {
            const name = metricLabel(metric, {});
            return (
              <TextField
                key={metric.id}
                theme={theme}
                label={name === metric.id ? name : `${name} (${metric.id})`}
                placeholder="Use Paseo label"
                value={Object.hasOwn(values, metric.id) ? (values[metric.id] ?? "") : ""}
                disabled={display.saving}
                onChangeText={(text) => setChanges((prev) => ({ ...prev, [metric.id]: text }))}
              />
            );
          })}
        {error ? <Text style={{ color: colors.statusDanger }}>{error}</Text> : null}
        <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
          <Button theme={theme} label="Cancel" disabled={display.saving} onPress={onClose} />
          <Button
            theme={theme}
            label="Save"
            variant="primary"
            disabled={!ready || display.saving || !Object.keys(changes).length}
            onPress={() => void save()}
          />
        </View>
      </Modal.Content>
    </Modal>
  );
}
