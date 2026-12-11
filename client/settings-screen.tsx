import { useRpc, useSettings } from "@getpaseo/plugin/client";
import {
  copyText,
  Loading,
  SettingsAction,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import type { z } from "zod";
import {
  type AccountSettings,
  type AddedAccount,
  accountInfoRpc,
  accountLabel,
  accountSettings,
  accountsOf,
  COLOR_NAMES,
  COLORS,
  type ColorName,
  DEFAULT_SETTINGS,
  defaultAccount,
  newAccount,
  PRIMARY_ACCOUNT,
  PROVIDER_LABEL,
  PROVIDERS,
  type Provider,
} from "../shared/accounts";

const COLOR_OPTIONS = COLOR_NAMES.map((value) => ({ label: COLORS[value].label, value }));

type ProviderSettings = AccountSettings[Provider];
type AccountInfo = z.infer<typeof accountInfoRpc.output>["accounts"][number];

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
  disabled: boolean;
  /** Saves the provider's settings with the patch applied; resolves to why it could not, or null. */
  save(provider: Provider, patch: Partial<ProviderSettings>): Promise<string | null>;
}

/** The directory field and button that add the provider's next account. */
function AddAccount({ provider, settings, disabled, save }: SectionProps) {
  const proposal = newAccount(settings, provider);
  const [dir, setDir] = useState(proposal.dir);
  const [error, setError] = useState<string | null>(null);
  const add = () => {
    const added: AddedAccount[] = [...settings[provider].added, { ...proposal, dir: dir.trim() }];
    save(provider, { added }).then(setError, () => {});
  };
  return (
    <>
      <SettingsInput
        label="New account directory"
        hint={`Where account ${proposal.id} keeps its login on the host. The plugin creates it and links it to account ${PRIMARY_ACCOUNT}'s configuration and conversations.`}
        initialValue={proposal.dir}
        onChangeText={setDir}
        disabled={disabled}
        error={error}
      />
      <SettingsAction
        label={`Add account ${proposal.id}`}
        hint="Another login on the same harness setup. Sign it in afterwards with the command shown here."
        actionLabel="Add"
        onPress={add}
        disabled={disabled}
      />
    </>
  );
}

function ProviderSection(props: SectionProps & { saveError: string | null }) {
  const { provider, settings, disabled, save, saveError } = props;
  const toast = useToast();
  const [refresh, setRefresh] = useState(0);
  const accounts = accountsOf(settings, provider);
  const { added, primaryColor } = settings[provider];
  const info = useAccountInfo(provider, added.map((account) => `${account.id}=${account.dir}`).join("\n"), refresh);
  // Until the host answered, whether an account is signed in is not known.
  const login = (id: string) => (info[id] ? (info[id].email ?? "not signed in") : "login not checked yet");
  const patchAdded = (id: string, patch: Partial<AddedAccount>) =>
    void save(provider, { added: added.map((account) => (account.id === id ? { ...account, ...patch } : account)) });
  const remove = (id: string) =>
    void save(provider, {
      added: added.filter((account) => account.id !== id),
      ...(settings[provider].defaultAccount === id ? { defaultAccount: PRIMARY_ACCOUNT } : {}),
    });
  const copy = (command: string) =>
    copyText(command).then(
      () => toast.show("Sign-in command copied."),
      () => toast.error("Could not copy the command."),
    );

  return (
    <>
      <SettingsSection title={`${PROVIDER_LABEL[provider]} accounts`}>
        <SettingsSelect
          label="Default account"
          hint={`New ${PROVIDER_LABEL[provider]} sessions use it unless you pick another account in the composer.`}
          value={defaultAccount(settings, provider).id}
          options={accounts.map((account) => ({ label: accountLabel(account.id), value: account.id }))}
          onValueChange={(id) => void save(provider, { defaultAccount: id })}
          disabled={disabled || added.length === 0}
          error={saveError}
        />
        <SettingsSelect<ColorName>
          label={`${accountLabel(PRIMARY_ACCOUNT)} colour`}
          hint={`The harness's own login, ${login(PRIMARY_ACCOUNT)}.`}
          value={primaryColor}
          options={COLOR_OPTIONS}
          onValueChange={(color) => void save(provider, { primaryColor: color })}
          disabled={disabled}
        />
        <AddAccount key={newAccount(settings, provider).id} {...props} />
        <SettingsAction
          label="Account status"
          hint="Reads the signed-in logins again and mirrors the added accounts' directories."
          actionLabel="Refresh"
          onPress={() => setRefresh((count) => count + 1)}
        />
      </SettingsSection>
      {added.map((account) => {
        const label = accountLabel(account.id);
        const status = info[account.id];
        const signIn = status && !status.email ? status.signIn : null;
        return (
          <SettingsSection key={account.id} title={`${PROVIDER_LABEL[provider]} ${label.toLowerCase()}`}>
            <SettingsSelect<ColorName>
              label="Colour"
              hint={`${account.dir}, ${login(account.id)}.`}
              value={account.color}
              options={COLOR_OPTIONS}
              onValueChange={(color) => patchAdded(account.id, { color })}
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
            <SettingsAction
              label={`Remove account ${account.id}`}
              hint="Its directory stays on disk. Sessions on it continue on the default account."
              actionLabel="Remove"
              onPress={() => remove(account.id)}
              disabled={disabled}
            />
          </SettingsSection>
        );
      })}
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
          disabled={!ready || settings.saving}
          save={save}
          saveError={settings.saveError}
        />
      ))}
    </>
  );
}
