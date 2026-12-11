import { Icon, Modal } from "@getpaseo/plugin/client/ui";
import { type ReactNode, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  type Account,
  type AccountSettings,
  type AddedAccount,
  accountName,
  COLOR_NAMES,
  COLORS,
  type ColorName,
  LABEL_MAX_LENGTH,
  labelProblem,
  newAccount,
  PRIMARY_ACCOUNT,
  PROVIDER_LABEL,
  type Provider,
} from "../shared/accounts";
import { Button, TextField, type Theme } from "./ui";

export type ProviderSettings = AccountSettings[Provider];

/** Saves the provider's settings with the patch applied; resolves to why it could not, or null. */
export type SaveProvider = (patch: Partial<ProviderSettings>) => Promise<string | null>;

/** The name an account shows without a label, "Account 2": its number, which session metadata records. */
const numberName = (id: string) => accountName({ id, label: null });

const labelHint = (id: string) => `Shown instead of "${numberName(id)}". Up to ${LABEL_MAX_LENGTH} characters.`;

function ColorPicker({ theme, value, onChange }: { theme: Theme; value: ColorName; onChange(color: ColorName): void }) {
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

/** Why a save was refused, in the dialog's body. */
function ErrorText({ theme, error }: { theme: Theme; error: string | null }) {
  return error ? <Text style={{ color: theme.colors.statusDanger, fontSize: 13 }}>{error}</Text> : null;
}

function DialogActions({ children }: { children: ReactNode }) {
  return <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8, paddingTop: 4 }}>{children}</View>;
}

interface AddAccountDialogProps {
  theme: Theme;
  provider: Provider;
  settings: AccountSettings;
  /** A save of the settings is running. */
  saving: boolean;
  save: SaveProvider;
  /** Called with the new account once it is saved, or with null on cancel. */
  onClose(added: AddedAccount | null): void;
}

/** The label and directory of the provider's next account. */
export function AddAccountDialog({ theme, provider, settings, saving, save, onClose }: AddAccountDialogProps) {
  const proposal = newAccount(settings, provider);
  const [label, setLabel] = useState("");
  const [dir, setDir] = useState(proposal.dir);
  const [error, setError] = useState<string | null>(null);
  const problem = labelProblem(label);
  const add = () => {
    const trimmed = label.trim();
    const account: AddedAccount = { ...proposal, ...(trimmed ? { label: trimmed } : {}), dir: dir.trim() };
    save({ added: [...settings[provider].added, account] }).then(
      (message) => (message === null ? onClose(account) : setError(message)),
      (err: unknown) => setError(err instanceof Error ? err.message : String(err)),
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
          hint={`Where account ${proposal.id} keeps its login on the host.`}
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
  provider: Provider;
  account: Account;
  settings: AccountSettings;
  saving: boolean;
  save: SaveProvider;
  onClose(): void;
}

/** An account's label and colour, and the removal of an added account. */
export function EditAccountDialog({ theme, provider, account, settings, saving, save, onClose }: EditAccountDialogProps) {
  const [label, setLabel] = useState(account.label ?? "");
  const [color, setColor] = useState(account.color);
  const [error, setError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const problem = labelProblem(label);
  const { added, defaultAccount } = settings[provider];

  const run = (patch: Partial<ProviderSettings>) =>
    save(patch).then(
      (message) => (message === null ? onClose() : setError(message)),
      (err: unknown) => setError(err instanceof Error ? err.message : String(err)),
    );
  // The primary's label and colour are settings of the provider; an added account's are in its entry.
  const saveChanges = () =>
    run(
      account.dir === null
        ? { primaryLabel: label, primaryColor: color }
        : { added: added.map((entry) => (entry.id === account.id ? { ...entry, label, color } : entry)) },
    );
  const remove = () =>
    run({
      added: added.filter((entry) => entry.id !== account.id),
      ...(defaultAccount === account.id ? { defaultAccount: PRIMARY_ACCOUNT } : {}),
    });

  return (
    <Modal title={`${PROVIDER_LABEL[provider]} account ${account.id}`} open onOpenChange={(open) => (open || saving ? null : onClose())}>
      <Modal.Content>
        <TextField
          theme={theme}
          label="Label"
          value={label}
          onChangeText={setLabel}
          placeholder={numberName(account.id)}
          hint={labelHint(account.id)}
          error={problem}
        />
        <ColorPicker theme={theme} value={color} onChange={setColor} />
        <ErrorText theme={theme} error={error} />
        {confirmRemove ? (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 19 }}>
            Remove account {account.id}? Its directory {account.dir} stays on disk with its login. Sessions on it continue on the default
            account.
          </Text>
        ) : null}
        <DialogActions>
          {account.dir === null ? null : confirmRemove ? (
            <>
              <Button theme={theme} label="Keep" variant="ghost" disabled={saving} onPress={() => setConfirmRemove(false)} />
              <Button theme={theme} label="Remove" icon="Trash2" variant="danger" disabled={saving} onPress={remove} />
            </>
          ) : (
            <Button theme={theme} label="Remove…" icon="Trash2" variant="ghost" onPress={() => setConfirmRemove(true)} />
          )}
          {confirmRemove ? null : (
            <>
              <View style={{ flex: 1 }} />
              <Button theme={theme} label="Cancel" variant="ghost" disabled={saving} onPress={onClose} />
              <Button theme={theme} label="Save" variant="primary" disabled={saving || problem !== null} onPress={saveChanges} />
            </>
          )}
        </DialogActions>
      </Modal.Content>
    </Modal>
  );
}
