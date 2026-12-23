import { copyText, Icon, ProviderIcon, useToast } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import {
  type Account,
  type AccountSettings,
  accountColor,
  accountName,
  defaultAccount,
  enabledAccountsOf,
  newAccount,
  PRIMARY_ACCOUNT,
  PROVIDER_LABEL,
  type Provider,
  setDefaultAccount,
} from "../shared/accounts";
import { type ManagedOverviewSection, managedAccountKey, type OverviewSection, type UnmanagedOverviewSection } from "../shared/reconcile";
import { displayPlanBadge, type Reading, syncAge } from "../shared/usage";
import { type AccountDetails, useAccountDetails } from "./account-details";
import { AddAccountDialog, EditAccountDialog, type SaveProvider } from "./account-dialogs";
import { Button, type Colors, MONOSPACE, Notice, type Theme, ToggleSwitch, tint, useHighlight } from "./ui";
import { UsageMetricsBody } from "./usage-meters";
import type { RefreshTarget } from "./usage-store";

type RefreshHandler = (target: RefreshTarget, options?: { silentOffline?: boolean }) => void;

function CardRefreshButton({
  colors: c,
  label,
  compact,
  refreshing,
  onPress,
}: {
  colors: Colors;
  label: string;
  compact: boolean;
  refreshing: boolean;
  onPress: () => void;
}) {
  const hover = useHighlight();
  return (
    <Pressable
      {...hover.events}
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={refreshing}
      hitSlop={compact ? 6 : 2}
      onPress={onPress}
      style={({ pressed }) => ({
        width: compact ? 34 : 30,
        height: compact ? 34 : 30,
        borderRadius: 7,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: pressed || hover.active ? c.surface2 : "transparent",
      })}
    >
      {refreshing ? (
        <ActivityIndicator size="small" color={c.foregroundMuted} style={{ transform: [{ scale: 0.75 }] }} />
      ) : (
        <Icon name="RefreshCw" size={14} color={hover.active ? c.foreground : c.foregroundMuted} />
      )}
    </Pressable>
  );
}

/** Unified card for a managed Claude, Antigravity or Codex account: identity, usage meters, notices, and actions. */
function ManagedAccountCard({
  theme,
  provider,
  account,
  details,
  reading,
  detailsLoading,
  usageRefreshing,
  now,
  isDefault,
  showDefaultBadge,
  canMakeDefault,
  compact,
  disabled,
  makeDefault,
  edit,
  onRefresh,
}: {
  theme: Theme;
  provider: Provider;
  account: Account;
  details: AccountDetails | null;
  reading: Reading | null;
  detailsLoading: boolean;
  usageRefreshing: boolean;
  now: number;
  isDefault: boolean;
  showDefaultBadge: boolean;
  canMakeDefault: boolean;
  compact: boolean;
  disabled: boolean;
  makeDefault(): void;
  edit(): void;
  onRefresh(blocked: boolean): void;
}) {
  const { colors: c } = theme;
  const toast = useToast();
  const [cardWidth, setCardWidth] = useState(0);
  const narrow = compact || (cardWidth > 0 && cardWidth < 460);
  const color = accountColor(account);
  const blocked = details?.blocked ?? false;
  const login =
    details?.email ??
    (blocked ? "Directory unavailable" : details ? "Not signed in" : detailsLoading ? "Checking login…" : "Login unknown");
  const signInNotice = !account.disabled && account.dir !== null && details && !details.email ? details.signIn : null;
  const launchCommand = details?.launch ?? null;
  const signInCommand = details?.signIn ?? null;
  const planBadge = !account.disabled && reading ? displayPlanBadge(reading.title, reading.planLabel) : null;
  const age = !account.disabled && reading ? syncAge(reading.syncedAt, now) : null;
  const refreshing = detailsLoading || usageRefreshing;

  const copy = (command: string, done: string) =>
    copyText(command).then(
      () => toast.show(done),
      () => toast.error("Could not copy the command."),
    );

  const makeDefaultButton =
    canMakeDefault && !isDefault ? (
      <Button theme={theme} label="Make default" variant="ghost" disabled={disabled || blocked} onPress={makeDefault} />
    ) : null;

  return (
    <View
      onLayout={(e) => setCardWidth(e.nativeEvent.layout.width)}
      style={{
        flexGrow: 1,
        gap: 13,
        padding: 15,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: c.border,
        backgroundColor: c.surface1,
        opacity: account.disabled ? 0.72 : 1,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <View
          style={{
            width: 32,
            height: 32,
            borderRadius: 16,
            backgroundColor: tint(color, "26"),
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Icon name="UserRound" size={16} color={color} />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <Text style={{ color: c.foreground, fontSize: 14, fontWeight: "600", flexShrink: 1 }} numberOfLines={1}>
              {accountName(account)}
            </Text>
            {account.label === null ? null : <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>account {account.id}</Text>}
            {account.disabled ? (
              <View style={{ paddingHorizontal: 6, paddingVertical: 1, borderRadius: 999, backgroundColor: c.surface2 }}>
                <Text style={{ color: c.foregroundMuted, fontSize: 11, fontWeight: "600" }}>Disabled</Text>
              </View>
            ) : showDefaultBadge && isDefault ? (
              <View style={{ paddingHorizontal: 6, paddingVertical: 1, borderRadius: 999, backgroundColor: tint(color, "26") }}>
                <Text style={{ color: c.foreground, fontSize: 11, fontWeight: "600" }}>Default</Text>
              </View>
            ) : null}
            {planBadge ? (
              <View style={{ paddingHorizontal: 6, paddingVertical: 1, borderRadius: 5, backgroundColor: c.surface2 }}>
                <Text style={{ color: c.foregroundMuted, fontSize: 11, fontWeight: "500" }}>{planBadge}</Text>
              </View>
            ) : null}
          </View>
          <Text style={{ color: c.foregroundMuted, fontSize: 12 }} numberOfLines={1}>
            {login}
          </Text>
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
          {age && age.short !== "—" ? (
            <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11, fontVariant: ["tabular-nums"], marginRight: 2 }}>
              {age.short === "now" ? "Just synced" : `${age.short} ago`}
            </Text>
          ) : null}
          {!account.disabled ? (
            <CardRefreshButton
              colors={c}
              label={`Refresh ${PROVIDER_LABEL[provider]} ${accountName(account)}`}
              compact={compact}
              refreshing={refreshing}
              onPress={() => onRefresh(blocked)}
            />
          ) : null}
          <Button theme={theme} label="Edit" icon="Pencil" variant="ghost" iconOnly={narrow} disabled={disabled} onPress={edit} />
        </View>
      </View>

      {!account.disabled && reading ? (
        <UsageMetricsBody
          reading={reading}
          now={now}
          colors={c}
          compact={compact}
          refreshing={usageRefreshing}
          fetchLabel={`Fetch ${PROVIDER_LABEL[provider]} ${accountName(account)}`}
          onRefresh={() => onRefresh(blocked)}
        />
      ) : null}

      {signInNotice ? (
        <Notice theme={theme} color={c.statusWarning} icon="LogIn">
          <Text style={{ color: c.foreground, fontSize: 13 }}>
            Sign this account in: run the command in a terminal on the host, then refresh.
          </Text>
          <Text selectable style={{ color: c.foreground, fontSize: 12, fontFamily: MONOSPACE }}>
            {signInNotice}
          </Text>
          <View style={{ flexDirection: "row" }}>
            <Button theme={theme} label="Copy command" icon="Copy" onPress={() => void copy(signInNotice, "Login command copied.")} />
          </View>
        </Notice>
      ) : null}

      {details && details.issues.length > 0 && (!account.disabled || blocked) ? (
        <Notice theme={theme} color={c.statusWarning} icon="TriangleAlert">
          <Text style={{ color: c.foreground, fontSize: 13 }}>
            {blocked
              ? "Directory conflict"
              : `Not fully mirrored. These stay account ${account.id}'s own instead of following account ${PRIMARY_ACCOUNT}:`}
          </Text>
          <Text selectable style={{ color: c.foreground, fontSize: 12, fontFamily: MONOSPACE }}>
            {details.issues.join("\n")}
          </Text>
        </Notice>
      ) : null}

      <View style={{ flex: 1 }} />
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 6,
          paddingTop: 4,
          borderTopWidth: 1,
          borderTopColor: c.border,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 120 }}>
          <Icon name="Folder" size={12} color={c.foregroundMuted} />
          <Text
            selectable
            numberOfLines={1}
            style={{ flex: 1, color: c.foregroundMuted, fontSize: 12, fontFamily: account.dir ? MONOSPACE : undefined }}
          >
            {account.dir ?? "Default directory"}
          </Text>
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4, marginVertical: -4 }}>
          {makeDefaultButton}
          {launchCommand ? (
            <Button
              theme={theme}
              label="Copy start"
              icon="Terminal"
              variant="ghost"
              iconOnly={narrow}
              onPress={() => void copy(launchCommand, "Start command copied.")}
            />
          ) : null}
          {signInCommand ? (
            <Button
              theme={theme}
              label="Copy login"
              icon="LogIn"
              variant="ghost"
              iconOnly={narrow}
              onPress={() => void copy(signInCommand, "Login command copied.")}
            />
          ) : null}
        </View>
      </View>
    </View>
  );
}

/** Usage-only card for unmanaged Paseo usage sources (e.g. OpenCode Go, Copilot, or extra Pi/OpenCode logins). */
function UnmanagedUsageCard({
  reading,
  now,
  colors: c,
  compact,
  refreshing,
  onRefresh,
}: {
  reading: Reading;
  now: number;
  colors: Colors;
  compact: boolean;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const age = syncAge(reading.syncedAt, now);
  const planBadge = displayPlanBadge(reading.title, reading.planLabel);

  return (
    <View
      style={{
        backgroundColor: c.surface1,
        flexGrow: 1,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: c.border,
        overflow: "hidden",
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 15, paddingRight: 10, paddingTop: 10 }}>
        {compact ? <ProviderIcon provider={reading.provider} size={16} color={c.foreground} /> : null}
        <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 14, fontWeight: "600", flexShrink: 1, minWidth: 0 }}>
          Account {reading.number}
        </Text>
        {planBadge ? (
          <View style={{ backgroundColor: c.surface2, borderRadius: 5, paddingHorizontal: 6, paddingVertical: 1 }}>
            <Text style={{ color: c.foregroundMuted, fontSize: 11, fontWeight: "500" }}>{planBadge}</Text>
          </View>
        ) : null}
        <View style={{ flex: 1 }} />
        <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11, fontVariant: ["tabular-nums"] }}>
          {age.short === "now" ? "Just synced" : age.short === "—" ? "" : `${age.short} ago`}
        </Text>
        <CardRefreshButton
          colors={c}
          label={`Refresh ${reading.title} account ${reading.number}`}
          compact={compact}
          refreshing={refreshing}
          onPress={onRefresh}
        />
      </View>
      <View style={{ paddingHorizontal: 15, paddingTop: 8, paddingBottom: 15 }}>
        <UsageMetricsBody
          reading={reading}
          now={now}
          colors={c}
          compact={compact}
          refreshing={refreshing}
          fetchLabel={`Fetch ${reading.title} account ${reading.number}`}
          onRefresh={onRefresh}
        />
      </View>
    </View>
  );
}

/** Mounted only while Paseo has the managed provider enabled so disabled harnesses skip polling and mirroring. */
function ManagedProviderSectionBody({
  theme,
  hostId,
  section,
  settings,
  togglingProvider,
  setProviderEnabled,
  toggleProvider,
  ready,
  saving,
  save,
  compact,
  twoColumns,
  columnWidth,
  gap,
  now,
  refreshingKeys,
  refreshingAll,
  onRefreshTarget,
}: {
  theme: Theme;
  hostId: string;
  section: ManagedOverviewSection;
  settings: AccountSettings;
  togglingProvider: boolean;
  setProviderEnabled(value: boolean): Promise<string | null>;
  toggleProvider(next: boolean): void;
  ready: boolean;
  saving: boolean;
  save: SaveProvider;
  compact: boolean;
  twoColumns: boolean;
  columnWidth: number;
  gap: number;
  now: number;
  refreshingKeys: ReadonlySet<string>;
  refreshingAll: boolean;
  onRefreshTarget: RefreshHandler;
}) {
  const { colors: c } = theme;
  const toast = useToast();
  const { provider } = section;
  const enabledCount = enabledAccountsOf(settings, provider).length;
  const {
    accounts: details,
    loading: detailsLoading,
    error,
    refresh: refreshDetails,
  } = useAccountDetails(hostId, provider, section.accounts, { reloadOnMount: true });
  const [editing, setEditing] = useState<Account | null>(null);
  const [adding, setAdding] = useState(false);
  const defaultId = defaultAccount(settings, provider)?.id ?? null;
  const disabled = !ready || saving;
  const totalCards = section.accounts.length + section.extraReadings.length;

  const makeDefault = (id: string) =>
    save(setDefaultAccount(settings, provider, id)).then(
      (message) => (message === null ? null : toast.error(message)),
      () => toast.error("Could not save the settings."),
    );

  const refreshManagedCard = (account: Account, reading: Reading | null, blocked: boolean) => {
    refreshDetails();
    if (blocked) return;
    const target: RefreshTarget = reading ?? {
      key: managedAccountKey(provider, account.id),
      provider,
      title: section.title,
      number: Number(account.id),
      accountId: account.id,
    };
    onRefreshTarget(target, { silentOffline: reading === null });
  };

  return (
    <View style={{ width: twoColumns && totalCards === 1 ? columnWidth : "100%", flexGrow: 1, gap: 10 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 9, flexWrap: "wrap" }}>
        <ProviderIcon provider={provider} size={18} color={c.foreground} />
        <Text accessibilityRole="header" style={{ color: c.foreground, fontSize: 17, fontWeight: "600" }}>
          {section.title}
        </Text>
        <View style={{ height: 1, flex: 1, backgroundColor: c.border, minWidth: 16 }} />
        <Button theme={theme} label="Add account" icon="Plus" iconOnly={compact} disabled={disabled} onPress={() => setAdding(true)} />
        <ToggleSwitch
          theme={theme}
          label={`Enable ${section.title} in Paseo`}
          value={true}
          disabled={togglingProvider}
          onValueChange={toggleProvider}
        />
      </View>

      <View style={{ flexDirection: "row", flexWrap: "wrap", alignContent: "stretch", gap: twoColumns ? gap : 10, flexGrow: 1 }}>
        {section.accounts.map((account) => {
          const reading = section.readingByAccountId.get(account.id) ?? null;
          const slotKey = managedAccountKey(provider, account.id);
          return (
            <View key={account.id} style={{ width: twoColumns ? columnWidth : "100%", flexGrow: 1 }}>
              <ManagedAccountCard
                theme={theme}
                provider={provider}
                account={account}
                details={details?.[account.id] ?? null}
                reading={reading}
                detailsLoading={detailsLoading}
                usageRefreshing={refreshingAll || refreshingKeys.has(slotKey)}
                now={now}
                isDefault={account.id === defaultId}
                showDefaultBadge={section.accounts.length > 1}
                canMakeDefault={enabledCount > 1 && !account.disabled}
                compact={compact}
                disabled={disabled}
                makeDefault={() => void makeDefault(account.id)}
                edit={() => setEditing(account)}
                onRefresh={(blocked) => refreshManagedCard(account, reading, blocked)}
              />
            </View>
          );
        })}

        {section.extraReadings.map((reading) => (
          <View key={reading.key} style={{ width: twoColumns ? columnWidth : "100%", flexGrow: 1 }}>
            <UnmanagedUsageCard
              reading={reading}
              now={now}
              colors={c}
              compact={compact}
              refreshing={refreshingAll || refreshingKeys.has(reading.key)}
              onRefresh={() => onRefreshTarget(reading)}
            />
          </View>
        ))}
      </View>

      {error ? (
        <Text style={{ color: c.statusDanger, fontSize: 12 }}>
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
          blocked={details?.[editing.id]?.blocked ?? false}
          saving={saving}
          save={save}
          disableProvider={() => setProviderEnabled(false)}
          onClose={() => setEditing(null)}
        />
      ) : null}

      {adding ? (
        <AddAccountDialog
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

function ManagedProviderSection(props: Omit<Parameters<typeof ManagedProviderSectionBody>[0], "toggleProvider">) {
  const { theme, section, togglingProvider, setProviderEnabled } = props;
  const { colors: c } = theme;
  const toast = useToast();
  const toggleProvider = (next: boolean) =>
    void setProviderEnabled(next).then(
      (message) => (message === null ? null : toast.error(`Could not update ${section.title}: ${message}`)),
      () => toast.error(`Could not update ${section.title}.`),
    );

  if (section.enabled === true) return <ManagedProviderSectionBody {...props} toggleProvider={toggleProvider} />;

  return (
    <View
      style={{
        width: "100%",
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        paddingVertical: 10,
        paddingHorizontal: 14,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: c.border,
        backgroundColor: c.surface1,
        opacity: section.enabled === false ? 0.78 : 1,
      }}
    >
      <ProviderIcon provider={section.provider} size={18} color={c.foregroundMuted} />
      <Text style={{ color: c.foregroundMuted, fontSize: 16, fontWeight: "600" }}>{section.title}</Text>
      <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{section.enabled === null ? "Loading…" : "Disabled in Paseo"}</Text>
      <View style={{ flex: 1 }} />
      <ToggleSwitch
        theme={theme}
        label={`Enable ${section.title} in Paseo`}
        value={false}
        disabled={section.enabled === null || togglingProvider}
        onValueChange={toggleProvider}
      />
    </View>
  );
}

function UnmanagedProviderSection({
  section,
  colors: c,
  compact,
  twoColumns,
  columnWidth,
  gap,
  now,
  refreshingKeys,
  refreshingAll,
  onRefreshTarget,
}: {
  section: UnmanagedOverviewSection;
  colors: Colors;
  compact: boolean;
  twoColumns: boolean;
  columnWidth: number;
  gap: number;
  now: number;
  refreshingKeys: ReadonlySet<string>;
  refreshingAll: boolean;
  onRefreshTarget: RefreshHandler;
}) {
  return (
    <View style={{ width: twoColumns && section.readings.length === 1 ? columnWidth : "100%", flexGrow: 1, gap: 10 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 9 }}>
        <ProviderIcon provider={section.provider} size={18} color={c.foreground} />
        <Text accessibilityRole="header" style={{ color: c.foreground, fontSize: 17, fontWeight: "600" }}>
          {section.title}
        </Text>
        <View style={{ height: 1, flex: 1, backgroundColor: c.border, marginLeft: 3 }} />
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignContent: "stretch", gap: twoColumns ? gap : 10, flexGrow: 1 }}>
        {section.readings.map((reading) => (
          <View key={reading.key} style={{ width: twoColumns ? columnWidth : "100%", flexGrow: 1 }}>
            <UnmanagedUsageCard
              reading={reading}
              now={now}
              colors={c}
              compact={compact}
              refreshing={refreshingAll || refreshingKeys.has(reading.key)}
              onRefresh={() => onRefreshTarget(reading)}
            />
          </View>
        ))}
      </View>
    </View>
  );
}

/** Responsive 2-column Accounts & Usage overview across all managed and unmanaged Paseo providers. */
export function OverviewTab({
  theme,
  hostId,
  sections,
  settings,
  toggling,
  setProviderEnabled,
  ready,
  saving,
  saveProvider,
  compact,
  now,
  refreshingKeys,
  refreshingAll,
  onRefreshTarget,
}: {
  theme: Theme;
  hostId: string;
  sections: readonly OverviewSection[];
  settings: AccountSettings;
  toggling: Readonly<Partial<Record<Provider, boolean>>>;
  setProviderEnabled(provider: Provider, value: boolean): Promise<string | null>;
  ready: boolean;
  saving: boolean;
  saveProvider(provider: Provider): SaveProvider;
  compact: boolean;
  now: number;
  refreshingKeys: ReadonlySet<string>;
  refreshingAll: boolean;
  onRefreshTarget: RefreshHandler;
}) {
  const [gridWidth, setGridWidth] = useState(0);
  const gap = 14;
  const twoColumns = !compact && gridWidth >= 820;
  const columnWidth = twoColumns ? (gridWidth - gap) / 2 : gridWidth;

  return (
    <View
      onLayout={(e) => setGridWidth(e.nativeEvent.layout.width)}
      style={{ width: "100%", flexDirection: "row", flexWrap: "wrap", columnGap: gap, rowGap: 24 }}
    >
      {sections.map((section) =>
        section.kind === "managed" ? (
          <ManagedProviderSection
            key={section.provider}
            theme={theme}
            hostId={hostId}
            section={section}
            settings={settings}
            togglingProvider={Boolean(toggling[section.provider])}
            setProviderEnabled={(value) => setProviderEnabled(section.provider, value)}
            ready={ready}
            saving={saving}
            save={saveProvider(section.provider)}
            compact={compact}
            twoColumns={twoColumns}
            columnWidth={columnWidth}
            gap={gap}
            now={now}
            refreshingKeys={refreshingKeys}
            refreshingAll={refreshingAll}
            onRefreshTarget={onRefreshTarget}
          />
        ) : (
          <UnmanagedProviderSection
            key={section.provider}
            section={section}
            colors={theme.colors}
            compact={compact}
            twoColumns={twoColumns}
            columnWidth={columnWidth}
            gap={gap}
            now={now}
            refreshingKeys={refreshingKeys}
            refreshingAll={refreshingAll}
            onRefreshTarget={onRefreshTarget}
          />
        ),
      )}
    </View>
  );
}
