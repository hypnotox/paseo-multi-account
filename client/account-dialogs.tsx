import { settingsRpc } from "@getpaseo/plugin";
import { useRpc, useSettings } from "@getpaseo/plugin/client";
import { Icon, Modal, useToast } from "@getpaseo/plugin/client/ui";
import { errorMessage } from "paseo-plugin-core";
import { type ReactNode, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  type Account,
  type AccountSettings,
  type AddedAccount,
  accountName,
  accountSettings,
  addAccount,
  COLOR_NAMES,
  COLORS,
  type ColorName,
  cleanupAccountRpc,
  isLastEnabledAccount,
  LABEL_MAX_LENGTH,
  labelProblem,
  newAccount,
  PRIMARY_ACCOUNT,
  PROVIDER_LABEL,
  type Provider,
  type ProviderSettingsInput,
  removeAccount,
  updateAccount,
  willReenablePrimaryOnRemove,
} from "../shared/accounts";
import { pruneAccountPinsWithRetry } from "../shared/reconcile";
import { usagePinSettings } from "../shared/usage";
import { Button, Checkbox, TextField, type Theme, ToggleSwitch } from "./ui";

const pinSettingsRpc = settingsRpc(usagePinSettings.id);

/** Saves the provider's next settings object; resolves to why it could not, or null. */
export type SaveProvider = (next: ProviderSettingsInput) => Promise<string | null>;

/** The name an account shows without a label, "Account 2": its number, which session metadata records. */
const numberName = (id: string) => accountName({ id, label: null });

const labelHint = (id: string) => `Shown instead of "${numberName(id)}". Up to ${LABEL_MAX_LENGTH} characters.`;
function ColorPicker({ theme, value, onChange }: { theme: Theme; value: ColorName | undefined; onChange(color: ColorName): void }) {
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "500" }}>Colour</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {COLOR_NAMES.map((name) => {
          const selected = name === value;
          return (
            <Pressable
              key={name}
              accessibilityRole="radio"
              accessibilityLabel={COLORS[name].label}
              accessibilityState={{ selected }}
              onPress={() => onChange(name)}
              style={{
                width: 30,
                height: 30,
                borderRadius: 15,
                padding: 2,
                borderWidth: 2,
                borderColor: selected ? COLORS[name].hex : "transparent",
              }}
            >
              <View
                style={{
                  flex: 1,
                  borderRadius: 13,
                  backgroundColor: COLORS[name].hex,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                {selected ? <Icon name="Check" size={14} color="#FFFFFF" /> : null}
              </View>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

export function HarnessColorDialog({ theme, title, id, onClose }: { theme: Theme; title: string; id: string; onClose(): void }) {
  const config = useSettings(accountSettings);
  const [picked, setPicked] = useState<ColorName | null>();
  const current = config.status === "ready" ? config.values.colors[id] : undefined;
  const save = async () => {
    if (config.status !== "ready" || picked === undefined) return;
    const colors = { ...config.values.colors };
    if (picked) colors[id] = picked;
    else delete colors[id];
    if (await config.save({ ...config.values, colors }, config.revision)) onClose();
  };
  return (
    <Modal
      title={`${title} colour`}
      open
      onOpenChange={(open) => {
        if (!open && !config.saving) onClose();
      }}
    >
      <Modal.Content>
        <ColorPicker theme={theme} value={picked === undefined ? current : (picked ?? undefined)} onChange={setPicked} />
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
          Applies to the heading and accounts without their own colour.
        </Text>
        <ErrorText
          theme={theme}
          error={config.status === "invalid" || config.status === "error" ? config.error : (config.saveError ?? null)}
        />
        <DialogActions>
          <Button theme={theme} label="Reset" variant="ghost" disabled={config.saving} onPress={() => setPicked(null)} />
          <Button theme={theme} label="Cancel" disabled={config.saving} onPress={onClose} />
          <Button
            theme={theme}
            label="Save"
            variant="primary"
            disabled={config.status !== "ready" || config.saving || picked === undefined}
            onPress={() => void save()}
          />
        </DialogActions>
      </Modal.Content>
    </Modal>
  );
}

/** Why a save was refused, in the dialog's body. */
function ErrorText({ theme, error }: { theme: Theme; error: string | null }) {
  return error ? <Text style={{ color: theme.colors.statusDanger, fontSize: 13 }}>{error}</Text> : null;
}

function DialogActions({ children }: { children: ReactNode }) {
  return <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8, paddingTop: 4 }}>{children}</View>;
}

interface AddAccountDialogProps {
  theme: Theme;
  hostLabel?: string | null;
  provider: Provider;
  settings: AccountSettings;
  /** A save of the settings is running. */
  saving: boolean;
  save: SaveProvider;
  /** Called with the new account once it is saved, or with null on cancel. */
  onClose(added: AddedAccount | null): void;
}

/** The label and directory of the provider's next account. */
export function AddAccountDialog({ theme, hostLabel, provider, settings, saving, save, onClose }: AddAccountDialogProps) {
  const readPins = useRpc(pinSettingsRpc.read);
  const writePins = useRpc(pinSettingsRpc.write);
  const proposal = newAccount(settings, provider);
  const [label, setLabel] = useState("");
  const [dir, setDir] = useState(proposal.dir);
  const [error, setError] = useState<string | null>(null);
  const problem = labelProblem(label);
  const add = () => {
    const trimmed = label.trim();
    const account: AddedAccount = { ...proposal, ...(trimmed ? { label: trimmed } : {}), dir: dir.trim() };
    save(addAccount(settings, provider, account)).then(
      async (message) => {
        if (message !== null) {
          setError(message);
          return;
        }
        // Clear any leftover pin/order entry for a recycled account number before showing the new slot.
        await pruneAccountPinsWithRetry({
          provider,
          accountId: account.id,
          read: () => readPins({}),
          write: (input) => writePins(input),
        });
        onClose(account);
      },
      (err: unknown) => setError(errorMessage(err)),
    );
  };
  return (
    <Modal title={`Add a ${PROVIDER_LABEL[provider]} account`} open onOpenChange={(open) => (open || saving ? null : onClose(null))}>
      <Modal.Content>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 19 }}>
          Another login on the same {PROVIDER_LABEL[provider]} setup. The plugin creates the directory and links it to account{" "}
          {PRIMARY_ACCOUNT}'s configuration and conversations; you sign it in afterwards.
        </Text>
        <TextField
          theme={theme}
          label="Label"
          value={label}
          onChangeText={setLabel}
          placeholder={numberName(proposal.id)}
          hint={labelHint(proposal.id)}
          error={problem}
        />
        <TextField
          theme={theme}
          label="Directory"
          value={dir}
          onChangeText={(text) => {
            setDir(text);
            setError(null);
          }}
          hint={`Where account ${proposal.id} keeps its login on ${hostLabel ?? "the host"}.`}
          monospace
        />
        <ErrorText theme={theme} error={error} />
        <DialogActions>
          <Button theme={theme} label="Cancel" variant="ghost" disabled={saving} onPress={() => onClose(null)} />
          <Button
            theme={theme}
            label={`Add account ${proposal.id}`}
            icon="Plus"
            variant="primary"
            disabled={saving || problem !== null || dir.trim() === ""}
            onPress={add}
          />
        </DialogActions>
      </Modal.Content>
    </Modal>
  );
}

interface EditAccountDialogProps {
  theme: Theme;
  hostLabel?: string | null;
  provider: Provider;
  account: Account;
  settings: AccountSettings;
  /** True when the account's directory conflicts with another account's; directory cleanup is unavailable. */
  blocked: boolean;
  saving: boolean;
  save: SaveProvider;
  /** Turns the provider off in Paseo's own settings; resolves to an error message or null. */
  disableProvider(): Promise<string | null>;
  onClose(): void;
}

/** An account's label, colour and enabled state, and the removal (with optional cleanup) of an added account. */
export function EditAccountDialog({
  theme,
  hostLabel,
  provider,
  account,
  settings,
  blocked,
  saving,
  save,
  disableProvider,
  onClose,
}: EditAccountDialogProps) {
  const cleanup = useRpc(cleanupAccountRpc);
  const readPins = useRpc(pinSettingsRpc.read);
  const writePins = useRpc(pinSettingsRpc.write);
  const toast = useToast();
  const [label, setLabel] = useState(account.label ?? "");
  const [color, setColor] = useState(
    account.id === PRIMARY_ACCOUNT ? settings[provider].primaryColor : settings[provider].added.find((a) => a.id === account.id)?.color,
  );
  const [enabled, setEnabled] = useState(!account.disabled);
  const [error, setError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [deleteDirectory, setDeleteDirectory] = useState(false);
  const [busy, setBusy] = useState(false);
  const problem = labelProblem(label);
  const pending = saving || busy;
  const lastEnabled = isLastEnabledAccount(settings, provider, account.id);
  const effectiveEnabled = lastEnabled ? true : enabled;
  const reenablePrimary = willReenablePrimaryOnRemove(settings, provider, account.id);
  const providerLabel = PROVIDER_LABEL[provider];

  const saveChanges = () => {
    setError(null);
    save(updateAccount(settings, provider, account.id, { label, color, disabled: !effectiveEnabled })).then(
      (message) => (message === null ? onClose() : setError(message)),
      (err: unknown) => setError(errorMessage(err)),
    );
  };

  const turnOffProvider = () => {
    setBusy(true);
    setError(null);
    disableProvider()
      .then(
        (message) => {
          if (message === null) {
            toast.show(`${providerLabel} disabled in Paseo.`);
            onClose();
          } else {
            setError(message);
          }
        },
        (err: unknown) => setError(errorMessage(err)),
      )
      .finally(() => setBusy(false));
  };

  const remove = () => {
    setBusy(true);
    setError(null);
    (async () => {
      const saveError = await save(removeAccount(settings, provider, account.id));
      if (saveError !== null) {
        setError(saveError);
        return;
      }
      const pinCleanup = await pruneAccountPinsWithRetry({
        provider,
        accountId: account.id,
        read: () => readPins({}),
        write: (input) => writePins(input),
      });
      if (!pinCleanup.ok) {
        toast.show(`${accountName(account)} removed, but its sidebar pins could not be cleared: ${pinCleanup.error}`, {
          variant: "warning",
        });
      }
      if (deleteDirectory && !blocked && account.dir !== null) {
        try {
          const { removed } = await cleanup({ provider, accountId: account.id });
          toast.show(removed ? `${accountName(account)} removed and ${account.dir} deleted.` : `${accountName(account)} removed.`);
        } catch (err) {
          toast.error(`${accountName(account)} removed, but ${account.dir} was kept: ${errorMessage(err)}`);
        }
      }
      onClose();
    })()
      .catch((err: unknown) => setError(errorMessage(err)))
      .finally(() => setBusy(false));
  };

  return (
    <Modal title={`${providerLabel} account ${account.id}`} open onOpenChange={(open) => (open || pending ? null : onClose())}>
      <Modal.Content>
        <TextField
          theme={theme}
          label="Label"
          value={label}
          onChangeText={setLabel}
          placeholder={numberName(account.id)}
          hint={labelHint(account.id)}
          error={problem}
          disabled={pending}
        />
        <ColorPicker theme={theme} value={color} onChange={setColor} />
        <Checkbox
          theme={theme}
          label="Use harness colour"
          value={!color}
          onValueChange={(inherit) => setColor(inherit ? undefined : account.color)}
        />
        <View style={{ gap: 8 }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "500" }}>Enabled</Text>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
                {lastEnabled
                  ? `At least one account stays enabled while ${providerLabel} is on.`
                  : effectiveEnabled
                    ? "Available for new sessions, switching and usage."
                    : "Hidden from new sessions and usage. Existing sessions on this account keep running."}
              </Text>
            </View>
            <ToggleSwitch
              theme={theme}
              label={`Enable ${accountName(account)}`}
              value={effectiveEnabled}
              disabled={pending || lastEnabled}
              onValueChange={setEnabled}
            />
          </View>
          {lastEnabled ? (
            <View style={{ flexDirection: "row" }}>
              <Button
                theme={theme}
                label={`Turn off ${providerLabel} in Paseo`}
                icon="Power"
                variant="secondary"
                disabled={pending}
                onPress={turnOffProvider}
              />
            </View>
          ) : null}
        </View>
        <ErrorText theme={theme} error={error} />
        {confirmRemove ? (
          <View style={{ gap: 10 }}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 19 }}>
              Remove account {account.id}? Sessions recorded on it stay in Paseo and continue on the default account.
              {reenablePrimary ? ` Account ${PRIMARY_ACCOUNT} will be re-enabled as the default.` : ""}
              {blocked ? ` Its directory ${account.dir} conflicts with another account and will stay on ${hostLabel ?? "disk"}.` : ""}
            </Text>
            {blocked ? null : (
              <Checkbox
                theme={theme}
                label={`Also delete ${account.dir} on ${hostLabel ?? "disk"}`}
                hint={`Deletes its login, caches and symlinks. Account ${PRIMARY_ACCOUNT}'s shared configuration and conversations stay untouched.`}
                value={deleteDirectory}
                disabled={pending}
                onValueChange={setDeleteDirectory}
              />
            )}
          </View>
        ) : null}
        <DialogActions>
          {account.dir === null ? null : confirmRemove ? (
            <>
              <Button
                theme={theme}
                label="Keep"
                variant="ghost"
                disabled={pending}
                onPress={() => {
                  setConfirmRemove(false);
                  setDeleteDirectory(false);
                }}
              />
              <Button theme={theme} label="Remove" icon="Trash2" variant="danger" disabled={pending} onPress={remove} />
            </>
          ) : (
            <Button theme={theme} label="Remove…" icon="Trash2" variant="ghost" disabled={pending} onPress={() => setConfirmRemove(true)} />
          )}
          {confirmRemove ? null : (
            <>
              <View style={{ flex: 1 }} />
              <Button theme={theme} label="Cancel" variant="ghost" disabled={pending} onPress={onClose} />
              <Button theme={theme} label="Save" variant="primary" disabled={pending || problem !== null} onPress={saveChanges} />
            </>
          )}
        </DialogActions>
      </Modal.Content>
    </Modal>
  );
}
