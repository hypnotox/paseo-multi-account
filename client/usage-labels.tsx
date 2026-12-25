import { useSettings } from "@getpaseo/plugin/client";
import { Modal } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import { isAccountProvider, PROVIDER_LABEL } from "../shared/accounts";
import { defaultPins, metricOrderFor, moveInOrder, type Reading, usagePinSettings } from "../shared/usage";
import { editDisplay, labelColumns, labelsFor, metricLabel, usageDisplaySettings } from "../shared/usage-display";
import { Button, type Colors, MoveButtons, TextField } from "./ui";

export function useUsageDisplay() {
  const display = useSettings(usageDisplaySettings);
  return display.status === "ready" ? display.values : { labels: {}, metricOrders: {} };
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
      <Button theme={{ colors }} label={`Usage labels and order for ${provider}`} icon="Tags" iconOnly onPress={() => setOpen(true)} />
      {open ? <UsageLabelsDialog provider={provider} readings={readings} colors={colors} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function UsageLabelsDialog({ provider, readings, colors, onClose }: UsageLabelsProps & { onClose(): void }) {
  const theme = { colors };
  const display = useSettings(usageDisplaySettings);
  const pinConfig = useSettings(usagePinSettings);
  const [changes, setChanges] = useState<Record<string, string>>({});
  const [draftOrder, setDraftOrder] = useState<string[] | null>(null);
  const pins = pinConfig.status === "ready" ? (pinConfig.values.pins ?? defaultPins(readings)) : [];
  const labels = display.status === "ready" ? labelsFor(display.values.labels, provider) : {};
  const values = { ...labels, ...changes };
  const order = draftOrder ?? (display.status === "ready" ? metricOrderFor(display.values.metricOrders, provider) : []);
  const columns = labelColumns(provider, readings, pins, values, order);
  const columnIds = columns.map((column) => column.id);
  const move = (index: number, step: -1 | 1) => setDraftOrder(moveInOrder(columnIds, order, index, step));
  const title = isAccountProvider(provider)
    ? PROVIDER_LABEL[provider]
    : (readings[0]?.title ?? pins.find((pin) => pin.provider === provider)?.title ?? provider);
  const loading = display.status === "loading" || pinConfig.status === "loading";
  const ready = !loading && display.status === "ready";
  const error = display.status === "invalid" || display.status === "error" ? display.error : display.saveError;

  const save = async () => {
    if (display.status !== "ready" || display.saving) return;
    const next = editDisplay(display.values, provider, changes, draftOrder);
    if (await display.save(next, display.revision)) onClose();
  };

  return (
    <Modal
      title={`${title} usage labels and order`}
      open
      onOpenChange={(open) => {
        if (!open && !display.saving) onClose();
      }}
    >
      <Modal.Content>
        <Text style={{ color: colors.foregroundMuted, fontSize: 13, lineHeight: 18 }}>
          Use the arrows to reorder metrics for all {title} accounts, including in the sidebar. Clear a field to restore Paseo’s label.
        </Text>
        {loading ? <Text style={{ color: colors.foregroundMuted }}>Loading metrics…</Text> : null}
        {pinConfig.status === "error" || pinConfig.status === "invalid" ? (
          <Text style={{ color: colors.statusWarning }}>Cannot load saved pins. Offline metrics may be missing.</Text>
        ) : null}
        {ready && !columns.length ? <Text style={{ color: colors.foregroundMuted }}>Fetch usage to see available metrics.</Text> : null}
        {ready &&
          columns.map((metric, index) => {
            const name = metricLabel(metric, {});
            const label = name === metric.id ? name : `${name} (${metric.id})`;
            return (
              <View key={metric.id} style={{ flexDirection: "row", alignItems: "flex-end", gap: 8 }}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <TextField
                    theme={theme}
                    label={label}
                    placeholder="Use Paseo label"
                    value={Object.hasOwn(values, metric.id) ? (values[metric.id] ?? "") : ""}
                    disabled={display.saving}
                    onChangeText={(text) => setChanges((prev) => ({ ...prev, [metric.id]: text }))}
                  />
                </View>
                {columns.length > 1 ? (
                  <MoveButtons
                    colors={colors}
                    label={label}
                    first={index === 0}
                    last={index === columns.length - 1}
                    disabled={display.saving}
                    compact
                    onMove={(step) => move(index, step)}
                  />
                ) : null}
              </View>
            );
          })}
        {error ? <Text style={{ color: colors.statusDanger }}>{error}</Text> : null}
        <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 }}>
          {ready && order.length > 0 ? (
            <Button theme={theme} label="Reset order" variant="ghost" disabled={display.saving} onPress={() => setDraftOrder([])} />
          ) : null}
          <Button theme={theme} label="Cancel" disabled={display.saving} onPress={onClose} />
          <Button
            theme={theme}
            label="Save"
            variant="primary"
            disabled={!ready || display.saving || (draftOrder === null && !Object.keys(changes).length)}
            onPress={() => void save()}
          />
        </View>
      </Modal.Content>
    </Modal>
  );
}
