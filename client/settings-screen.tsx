import { useRpc, useSettings } from "@getpaseo/plugin/client";
import {
  copyText,
  Loading,
  SettingsAction,
  SettingsInput,
  type SettingsInputHandle,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import type { z } from "zod";
import {
  type Account,
  type AccountSettings,
  type AddedAccount,
  accountInfoRpc,
  accountName,
  accountSettings,
  accountsOf,
  COLOR_NAMES,
  COLORS,
  type ColorName,
  DEFAULT_SETTINGS,
  defaultAccount,
  LABEL_MAX_LENGTH,
  labelProblem,
  newAccount,
  PRIMARY_ACCOUNT,
  PROVIDER_LABEL,
  PROVIDERS,
  type Provider,
} from "../shared/accounts";

const COLOR_OPTIONS = COLOR_NAMES.map((value) => ({ label: COLORS[value].label, value }));

type ProviderSettings = AccountSettings[Provider];
type AccountInfo = z.infer<typeof accountInfoRpc.output>["accounts"][number];

/** The name an account shows without a label, "Account 2": its number, which session metadata records. */
const numberName = (id: string) => accountName({ id, label: null });

/** An account's name with its number after a label, so the number stays in view. */
const numberedName = (account: Account) => (account.label === null ? accountName(account) : `${account.label} (account ${account.id})`);

const labelHint = (id: string) => `Shown instead of "${numberName(id)}". Up to ${LABEL_MAX_LENGTH} characters.`;

/** How long a label field waits after the last keystroke before it saves. */
const LABEL_SAVE_DELAY_MS = 700;

/**
 * What the host reports about the provider's accounts, by id: signed-in email, sign-in command and
 * mirror issues. Loaded when the screen opens, when the configured accounts change, and on refresh.
 */
function useAccountInfo(provider: Provider, configured: string, refresh: number): Readonly<Record<string, AccountInfo>> {
  const info = useRpc(accountInfoRpc);
  const [accounts, setAccounts] = useState<Readonly<Record<string, AccountInfo>>>({});
  // biome-ignore lint/correctness/useExhaustiveDependencies: `configured` and `refresh` are the triggers to load again.
  useEffect(() => {
    let live = true;
    info({ provider, withUsage: false }).then(
      (result) => {
        if (live) setAccounts(Object.fromEntries(result.accounts.map((account) => [account.id, account])));
      },
      // The settings stay usable without the status lines.
      () => {},
    );
    return () => {
      live = false;
    };
  }, [info, provider, configured, refresh]);
  return accounts;
}

interface SectionProps {
  provider: Provider;
  settings: AccountSettings;
  /** False until the settings are loaded. */
  ready: boolean;
  /** A save of the settings is running; the controls that save at once wait for it. */
  saving: boolean;
  /** Saves the provider's settings with the patch applied; resolves to why it could not, or null. */
  save(provider: Provider, patch: Partial<ProviderSettings>): Promise<string | null>;
}

interface LabelFieldProps {
  account: Account;
  /** False until the settings are loaded. A running save does not lock the field: typing goes on. */
  ready: boolean;
  /** A save of the settings is running. The field saves after it, from the revision it leaves. */
  saving: boolean;
  /** Saves the text as the account's label; resolves to why it could not, or null. */
  save(label: string): Promise<string | null>;
}

/**
 * An account's label, saved a moment after the last keystroke and when the field goes away. An
 * empty field removes the label; the placeholder is the name the account shows then. A label that
 * cannot be saved stays in the field with the reason under it.
 *
 * The text is the field's own. The saved label never overwrites what the user types, so the spaces
 * the settings trim stay while typing. A label saved on another device replaces the text only when
 * the field holds nothing newer than the label that was replaced.
 */
function LabelField({ account, ready, saving, save }: LabelFieldProps) {
  const saved = account.label ?? "";
  // The input keeps its own text after mounting; a later initial value must not reach it.
  const [initial] = useState(saved);
  const [text, setText] = useState(saved);
  /** The text whose save failed and why, so that it is not tried again until the text changes. */
  const [failure, setFailure] = useState<{ text: string; message: string } | null>(null);
  const input = useRef<SettingsInputHandle>(null);
  const problem = labelProblem(text);
  // The settings trim a label, so spaces around the text are no change to save.
  const unsaved = text.trim() !== saved && problem === null && failure?.text !== text;

  /** What a timer, the unmount and the last effect below need of the latest render. */
  const latest = useRef({ text, unsaved, saving, save });
  useEffect(() => {
    latest.current = { text, unsaved, saving, save };
  });

  useEffect(() => {
    if (!unsaved || !ready || saving) return;
    const timer = setTimeout(() => {
      latest.current.save(text).then(
        (message) => setFailure(message === null ? null : { text, message }),
        (err: unknown) => setFailure({ text, message: err instanceof Error ? err.message : String(err) }),
      );
    }, LABEL_SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [text, unsaved, ready, saving]);

  // Leaving the screen within the delay still saves what was typed. Not during a save: that one is
  // the field's own, or it changes the settings this render's save would start from, as when the
  // account is being removed, and Paseo would refuse the label as a conflict.
  useEffect(
    () => () => {
      const last = latest.current;
      if (last.unsaved && !last.saving) last.save(last.text).catch(() => {});
    },
    [],
  );

  /** The saved label the field saw last, to tell a change made elsewhere from the echo of its own save. */
  const seen = useRef(saved);
  useEffect(() => {
    const before = seen.current;
    seen.current = saved;
    // Text other than the replaced label is the user's own: it stays, and is saved over the change.
    if (saved === before || latest.current.text.trim() !== before) return;
    input.current?.replaceText(saved);
    setText(saved);
  }, [saved]);

  return (
    <SettingsInput
      ref={input}
      label="Label"
      hint={labelHint(account.id)}
      initialValue={initial}
      onChangeText={setText}
      placeholder={numberName(account.id)}
      disabled={!ready}
      error={problem ?? (failure?.text === text ? failure.message : null)}
    />
  );
}

/** The label and directory fields and the button that add the provider's next account. */
function AddAccount({ provider, settings, ready, saving, save }: SectionProps) {
  const proposal = newAccount(settings, provider);
  const disabled = !ready || saving;
  const [label, setLabel] = useState("");
  const [dir, setDir] = useState(proposal.dir);
  const [error, setError] = useState<string | null>(null);
  const add = () => {
    const added: AddedAccount[] = [...settings[provider].added, { ...proposal, label, dir: dir.trim() }];
    save(provider, { added }).then(setError, () => {});
  };
  return (
    <>
      <SettingsInput
        label="New account label"
        hint={labelHint(proposal.id)}
        onChangeText={setLabel}
        placeholder={numberName(proposal.id)}
        disabled={disabled}
      />
      <SettingsInput
        label="New account directory"
        hint={`Where account ${proposal.id} keeps its login on the host. The plugin creates it and links it to account ${PRIMARY_ACCOUNT}'s configuration and conversations.`}
        initialValue={proposal.dir}
        onChangeText={setDir}
        disabled={disabled}
      />
      <SettingsAction
        label={`Add account ${proposal.id}`}
        hint="Another login on the same harness setup. Sign it in afterwards with the command shown here."
        actionLabel="Add"
        onPress={add}
        disabled={disabled}
        error={error}
      />
    </>
  );
}

interface AccountSectionProps {
  provider: Provider;
  account: Account;
  /** What the host reports about the account; undefined until it answered. */
  status: AccountInfo | undefined;
  ready: boolean;
  saving: boolean;
  /** Saves the account's label; resolves to why it could not, or null. */
  saveLabel(label: string): Promise<string | null>;
  saveColor(color: ColorName): void;
  /** Takes an added account out of the settings; the primary account cannot be removed. */
  remove(): void;
}

/** One account's settings: label and colour, and for an added account its sign-in, mirror state and removal. */
function AccountSection({ provider, account, status, ready, saving, saveLabel, saveColor, remove }: AccountSectionProps) {
  const toast = useToast();
  const disabled = !ready || saving;
  // Until the host answered, whether the account is signed in is not known.
  const login = status ? (status.email ?? "not signed in") : "login not checked yet";
  // The host has a sign-in command and mirror issues for added accounts only.
  const signIn = status && !status.email ? status.signIn : null;
  const copy = (command: string) =>
    copyText(command).then(
      () => toast.show("Sign-in command copied."),
      () => toast.error("Could not copy the command."),
    );
  const title = `${PROVIDER_LABEL[provider]} account ${account.id}${account.label === null ? "" : `: ${account.label}`}`;

  return (
    <SettingsSection title={title}>
      <LabelField account={account} ready={ready} saving={saving} save={saveLabel} />
      <SettingsSelect<ColorName>
        label="Colour"
        hint={account.dir === null ? `The harness's own login, ${login}.` : `${account.dir}, ${login}.`}
        value={account.color}
        options={COLOR_OPTIONS}
        onValueChange={saveColor}
        disabled={disabled}
      />
      {signIn ? (
        <SettingsAction
          label="Sign in"
          hint={`Run in a terminal: ${signIn}`}
          actionLabel="Copy command"
          onPress={() => void copy(signIn)}
        />
      ) : null}
      {status && status.issues.length > 0 ? (
        <SettingsRow
          label="Not fully mirrored"
          hint={`These stay account ${account.id}'s own instead of following account ${PRIMARY_ACCOUNT}.`}
          error={status.issues.join("\n")}
        />
      ) : null}
      {account.dir === null ? null : (
        <SettingsAction
          label={`Remove account ${account.id}`}
          hint="Its directory stays on disk. Sessions on it continue on the default account."
          actionLabel="Remove"
          onPress={remove}
          disabled={disabled}
        />
      )}
    </SettingsSection>
  );
}

function ProviderSection(props: SectionProps & { saveError: string | null }) {
  const { provider, settings, ready, saving, save, saveError } = props;
  const [refresh, setRefresh] = useState(0);
  const accounts = accountsOf(settings, provider);
  const { added } = settings[provider];
  const info = useAccountInfo(provider, added.map((account) => `${account.id}=${account.dir}`).join("\n"), refresh);
  const patchAdded = (id: string, patch: Partial<AddedAccount>) =>
    save(provider, { added: added.map((account) => (account.id === id ? { ...account, ...patch } : account)) });
  // The primary's label and colour are settings of the provider; an added account's are in its entry.
  const saveLabel = (account: Account, label: string) =>
    account.dir === null ? save(provider, { primaryLabel: label }) : patchAdded(account.id, { label });
  const saveColor = (account: Account, color: ColorName) =>
    void (account.dir === null ? save(provider, { primaryColor: color }) : patchAdded(account.id, { color }));
  const remove = (id: string) =>
    void save(provider, {
      added: added.filter((account) => account.id !== id),
      ...(settings[provider].defaultAccount === id ? { defaultAccount: PRIMARY_ACCOUNT } : {}),
    });

  return (
    <>
      <SettingsSection title={`${PROVIDER_LABEL[provider]} accounts`}>
        <SettingsSelect
          label="Default account"
          hint={`New ${PROVIDER_LABEL[provider]} sessions use it unless you pick another account in the composer.`}
          value={defaultAccount(settings, provider).id}
          options={accounts.map((account) => ({ label: numberedName(account), value: account.id }))}
          onValueChange={(id) => void save(provider, { defaultAccount: id })}
          disabled={!ready || saving || added.length === 0}
          error={saveError}
        />
        <AddAccount key={newAccount(settings, provider).id} {...props} />
        <SettingsAction
          label="Account status"
          hint="Reads the signed-in logins again and mirrors the added accounts' directories."
          actionLabel="Refresh"
          onPress={() => setRefresh((count) => count + 1)}
        />
      </SettingsSection>
      {accounts.map((account) => (
        <AccountSection
          key={account.id}
          provider={provider}
          account={account}
          status={info[account.id]}
          ready={ready}
          saving={saving}
          saveLabel={(label) => saveLabel(account, label)}
          saveColor={(color) => saveColor(account, color)}
          remove={() => remove(account.id)}
        />
      ))}
    </>
  );
}

export function AccountSettingsScreen() {
  const settings = useSettings(accountSettings);
  if (settings.status === "loading") return <Loading />;
  const ready = settings.status === "ready";
  const values = ready ? settings.values : DEFAULT_SETTINGS;

  const save = async (provider: Provider, patch: Partial<ProviderSettings>): Promise<string | null> => {
    if (!ready) return "The settings are not loaded.";
    const next = accountSettings.schema.safeParse({ ...settings.values, [provider]: { ...settings.values[provider], ...patch } });
    if (!next.success) return next.error.issues[0]?.message ?? "Invalid settings.";
    return (await settings.save(next.data, settings.revision)) ? null : "Could not save the settings.";
  };

  return (
    <>
      {ready ? null : (
        <SettingsSection title="Accounts">
          <SettingsRow label="Settings unavailable" error={settings.error} />
          {settings.status === "invalid" ? (
            <SettingsAction
              label="Reset the settings"
              hint="The stored settings cannot be read. Resetting removes the added accounts from the settings; their directories stay on disk."
              actionLabel="Reset"
              onPress={() => void settings.reset()}
            />
          ) : null}
        </SettingsSection>
      )}
      {PROVIDERS.map((provider) => (
        <ProviderSection
          key={provider}
          provider={provider}
          settings={values}
          ready={ready}
          saving={settings.saving}
          save={save}
          saveError={settings.saveError}
        />
      ))}
    </>
  );
}
