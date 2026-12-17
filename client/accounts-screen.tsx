import { type PluginScreenProps, type PluginSidebarItemProps, useSettings } from "@getpaseo/plugin/client";
import { copyText, Icon, Loading, ProviderIcon, ScrollView, SidebarRow, useToast } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import {
  type Account,
  type AccountSettings,
  accountColor,
  accountName,
  accountSettings,
  accountsOf,
  DEFAULT_SETTINGS,
  defaultAccount,
  hasChoice,
  newAccount,
  PRIMARY_ACCOUNT,
  PROVIDER_LABEL,
  PROVIDERS,
  type Provider,
  type UsageWindow,
} from "../shared/accounts";
import { type AccountDetails, useAccountDetails } from "./account-details";
import { AddAccountDialog, EditAccountDialog, type ProviderSettings, type SaveProvider } from "./account-dialogs";
import { Button, MONOSPACE, Notice, type Theme, tint } from "./ui";
import { resetLabel, toneColor } from "./usage-window";

export const ACCOUNTS_SCREEN = "accounts";

/** The sidebar row that opens the accounts page. */
export function AccountsSidebarItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return (
    <SidebarRow
      icon="Users"
      active={currentScreen?.screenId === ACCOUNTS_SCREEN}
      onPress={() => openScreen({ screenId: ACCOUNTS_SCREEN })}
    />
  );
}

function UsageMeter({ theme, window, color }: { theme: Theme; window: UsageWindow; color: string }) {
  const { colors } = theme;
  const used = window.usedPct === null ? null : Math.max(0, Math.min(100, window.usedPct));
  const fill = window.tone === "danger" || window.tone === "warning" ? toneColor(theme, window.tone) : color;
  const reset = window.resetsAt ? resetLabel(window.resetsAt) : "";
  return (
    <View style={{ gap: 5 }}>
      <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
        <Text style={{ color: colors.foreground, fontSize: 12, fontWeight: "500" }}>{window.label}</Text>
        <View style={{ flex: 1 }} />
        <Text style={{ color: colors.foregroundMuted, fontSize: 12 }} numberOfLines={1}>
          {[used === null ? "?" : `${Math.round(used)}% used`, reset].filter(Boolean).join(" · ")}
        </Text>
      </View>
      <View style={{ height: 6, borderRadius: 3, backgroundColor: tint(color, "2E"), overflow: "hidden" }}>
        {used === null ? null : <View style={{ width: `${used}%`, height: 6, borderRadius: 3, backgroundColor: fill }} />}
      </View>
    </View>
  );
}

interface AccountCardProps {
  theme: Theme;
  account: Account;
  /** What the host reports about the account; null until it answered. */
  details: AccountDetails | null;
  /** The details are being loaded, so missing ones are still coming. */
  loading: boolean;
  isDefault: boolean;
  /** The provider has more than one account, so a default means something. */
  choice: boolean;
  /** A phone-sized layout: the actions go under the name instead of beside it. */
  compact: boolean;
  disabled: boolean;
  makeDefault(): void;
  edit(): void;
}

function AccountCard({ theme, account, details, loading, isDefault, choice, compact, disabled, makeDefault, edit }: AccountCardProps) {
  const { colors } = theme;
  const toast = useToast();
  const color = accountColor(account);
  const blocked = details?.blocked ?? false;
  const login =
    details?.email ?? (blocked ? "Directory unavailable" : details ? "Not signed in" : loading ? "Checking login…" : "Login unknown");
  const signIn = details && !details.email ? details.signIn : null;
  const copy = (command: string) =>
    copyText(command).then(
      () => toast.show("Sign-in command copied."),
      () => toast.error("Could not copy the command."),
    );
  const makeDefaultButton =
    choice && !isDefault ? (
      <Button theme={theme} label="Make default" variant="ghost" disabled={disabled || blocked} onPress={makeDefault} />
    ) : null;

  return (
    <View
      style={{
        gap: 14,
        padding: 16,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface1,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <View
          style={{
            width: 36,
            height: 36,
            borderRadius: 18,
            backgroundColor: tint(color, "26"),
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Icon name="UserRound" size={18} color={color} />
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <Text style={{ color: colors.foreground, fontSize: 15, fontWeight: "600" }} numberOfLines={1}>
              {accountName(account)}
            </Text>
            {account.label === null ? null : <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>account {account.id}</Text>}
            {choice && isDefault ? (
              <View style={{ paddingHorizontal: 7, paddingVertical: 2, borderRadius: 999, backgroundColor: tint(color, "26") }}>
                <Text style={{ color: colors.foreground, fontSize: 11, fontWeight: "600" }}>Default</Text>
              </View>
            ) : null}
          </View>
          <Text style={{ color: colors.foregroundMuted, fontSize: 13 }} numberOfLines={1}>
            {[login, details?.plan].filter(Boolean).join(" · ")}
          </Text>
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          {compact ? null : makeDefaultButton}
          <Button theme={theme} label="Edit" icon="Pencil" variant="ghost" iconOnly={compact} disabled={disabled} onPress={edit} />
        </View>
      </View>

      {details && (details.windows.length > 0 || details.usageError) ? (
        <View style={{ gap: 10 }}>
          {details.windows.map((window) => (
            <UsageMeter key={window.label} theme={theme} window={window} color={color} />
          ))}
          {details.usageError ? <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{details.usageError}</Text> : null}
        </View>
      ) : null}

      {signIn ? (
        <Notice theme={theme} color={colors.statusWarning} icon="LogIn">
          <Text style={{ color: colors.foreground, fontSize: 13 }}>
            Sign this account in: run the command in a terminal on the host, then refresh.
          </Text>
          <Text selectable style={{ color: colors.foreground, fontSize: 12, fontFamily: MONOSPACE }}>
            {signIn}
          </Text>
          <View style={{ flexDirection: "row" }}>
            <Button theme={theme} label="Copy command" icon="Copy" onPress={() => void copy(signIn)} />
          </View>
        </Notice>
      ) : null}

      {details && details.issues.length > 0 ? (
        <Notice theme={theme} color={colors.statusWarning} icon="TriangleAlert">
          <Text style={{ color: colors.foreground, fontSize: 13 }}>
            {blocked
              ? "Directory conflict"
              : `Not fully mirrored. These stay account ${account.id}'s own instead of following account ${PRIMARY_ACCOUNT}:`}
          </Text>
          <Text selectable style={{ color: colors.foreground, fontSize: 12, fontFamily: MONOSPACE }}>
            {details.issues.join("\n")}
          </Text>
        </Notice>
      ) : null}

      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: compact && makeDefaultButton ? 30 : undefined }}>
        <Icon name="Folder" size={12} color={colors.foregroundMuted} />
        <Text selectable style={{ flex: 1, color: colors.foregroundMuted, fontSize: 12, fontFamily: account.dir ? MONOSPACE : undefined }}>
          {account.dir ?? "The harness's own login"}
        </Text>
        {/* On a phone the name column has no room beside it; the card's foot has. */}
        {compact ? <View style={{ marginVertical: -6 }}>{makeDefaultButton}</View> : null}
      </View>
    </View>
  );
}

interface ProviderGroupProps {
  theme: Theme;
  provider: Provider;
  settings: AccountSettings;
  /** False until the settings are loaded. */
  ready: boolean;
  saving: boolean;
  save: SaveProvider;
  compact: boolean;
}

function ProviderGroup({ theme, provider, settings, ready, saving, save, compact }: ProviderGroupProps) {
  const { colors } = theme;
  const toast = useToast();
  const accounts = accountsOf(settings, provider);
  // The page asks on every visit, which also mirrors the added accounts again.
  const { accounts: details, loading, error, refresh } = useAccountDetails(provider, accounts, { reloadOnMount: true });
  const [editing, setEditing] = useState<Account | null>(null);
  const [adding, setAdding] = useState(false);
  const defaultId = defaultAccount(settings, provider).id;
  const choice = hasChoice(settings, provider);
  const disabled = !ready || saving;
  const makeDefault = (id: string) =>
    save({ defaultAccount: id }).then(
      (message) => (message === null ? null : toast.error(message)),
      () => toast.error("Could not save the settings."),
    );

  return (
    <View style={{ gap: 12 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <ProviderIcon provider={provider} size={18} color={colors.foreground} />
        <Text style={{ color: colors.foreground, fontSize: 17, fontWeight: "600" }}>{PROVIDER_LABEL[provider]}</Text>
        <View style={{ flex: 1 }} />
        <Button
          theme={theme}
          label={loading ? "Refreshing…" : "Refresh"}
          icon="RefreshCw"
          variant="ghost"
          iconOnly={compact}
          disabled={loading}
          onPress={refresh}
        />
        <Button theme={theme} label="Add account" icon="Plus" disabled={disabled} onPress={() => setAdding(true)} />
      </View>
      {accounts.map((account) => (
        <AccountCard
          key={account.id}
          theme={theme}
          account={account}
          details={details?.[account.id] ?? null}
          loading={loading}
          isDefault={account.id === defaultId}
          choice={choice}
          compact={compact}
          disabled={disabled}
          makeDefault={() => void makeDefault(account.id)}
          edit={() => setEditing(account)}
        />
      ))}
      {error ? (
        <Text style={{ color: colors.statusDanger, fontSize: 12 }}>
          {details ? "Could not refresh the accounts" : "Account details unavailable"}: {error}
        </Text>
      ) : null}
      {editing ? (
        <EditAccountDialog
          key={editing.id}
          theme={theme}
          provider={provider}
          account={editing}
          settings={settings}
          saving={saving}
          save={save}
          onClose={() => setEditing(null)}
        />
      ) : null}
      {adding ? (
        <AddAccountDialog
          // Another device may take the proposed number meanwhile; the dialog then starts over with the next.
          key={newAccount(settings, provider).id}
          theme={theme}
          provider={provider}
          settings={settings}
          saving={saving}
          save={save}
          onClose={(added) => {
            setAdding(false);
            if (added) toast.show(`${accountName({ id: added.id, label: added.label ?? null })} added.`);
          }}
        />
      ) : null}
    </View>
  );
}

/** Every provider's accounts as cards: login, usage, default, and what needs the user. */
export function AccountsScreen({ theme, layout }: PluginScreenProps) {
  const settings = useSettings(accountSettings);
  const { colors } = theme;
  if (settings.status === "loading") return <Loading />;
  const ready = settings.status === "ready";
  const values = ready ? settings.values : DEFAULT_SETTINGS;

  const save = (provider: Provider) => async (patch: Partial<ProviderSettings>) => {
    if (!ready) return "The settings are not loaded.";
    const next = accountSettings.schema.safeParse({ ...settings.values, [provider]: { ...settings.values[provider], ...patch } });
    if (!next.success) return next.error.issues[0]?.message ?? "Invalid settings.";
    return (await settings.save(next.data, settings.revision)) ? null : "Could not save the settings.";
  };

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.surface0 }}
      contentContainerStyle={{ padding: layout.compact ? 16 : 32, alignItems: "center" }}
    >
      <View style={{ width: "100%", maxWidth: 720, gap: 32 }}>
        <Text style={{ color: colors.foregroundMuted, fontSize: 13, lineHeight: 19 }}>
          Each Claude, Antigravity or Codex session runs on one of these logins. Pick the account in the composer before the first message;
          running Claude and Antigravity sessions can also move with the pill above the input. Added accounts share account{" "}
          {PRIMARY_ACCOUNT}'s configuration and conversations.
        </Text>
        {settings.saveError ? (
          <Notice theme={theme} color={colors.statusDanger} icon="CircleAlert">
            <Text style={{ color: colors.foreground, fontSize: 13 }}>The last change was not saved: {settings.saveError}</Text>
          </Notice>
        ) : null}
        {ready ? null : (
          <Notice theme={theme} color={colors.statusDanger} icon="CircleAlert">
            <Text style={{ color: colors.foreground, fontSize: 13 }}>The settings are unavailable: {settings.error}</Text>
            {settings.status === "invalid" ? (
              <>
                <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                  The stored settings cannot be read. Resetting removes the added accounts from the settings; their directories stay on
                  disk.
                </Text>
                <View style={{ flexDirection: "row" }}>
                  <Button theme={theme} label="Reset the settings" variant="danger" onPress={() => void settings.reset()} />
                </View>
              </>
            ) : null}
          </Notice>
        )}
        {PROVIDERS.map((provider) => (
          <ProviderGroup
            key={provider}
            theme={theme}
            provider={provider}
            settings={values}
            ready={ready}
            saving={settings.saving}
            save={save(provider)}
            compact={layout.compact}
          />
        ))}
      </View>
    </ScrollView>
  );
}
