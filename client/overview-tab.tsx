import { copyText, Icon, ProviderIcon, useToast } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import {
  type Account,
  type AccountSettings,
  accountColor,
  accountName,
  COLORS,
  defaultAccount,
  enabledAccountsOf,
  newAccount,
  PRIMARY_ACCOUNT,
  PROVIDER_LABEL,
  type Provider,
  setDefaultAccount,
} from "../shared/accounts";
import {
  harnessColor,
  type ManagedOverviewSection,
  managedAccountKey,
  type OverviewSection,
  paseoProviderId,
  readingColor,
} from "../shared/reconcile";
import { displayPlanBadge, type Reading, syncAge } from "../shared/usage";
import { type AccountDetails, useAccountDetails } from "./account-details";
import { AddAccountDialog, EditAccountDialog, HarnessColorDialog, type SaveProvider } from "./account-dialogs";
import { Button, type Colors, MONOSPACE, Notice, type Theme, ToggleSwitch, tint, useHighlight } from "./ui";
import { UsageLabelsButton } from "./usage-labels";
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
  hostLabel,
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
  hostLabel: string | null;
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
            Sign this account in: run the command in a terminal on {hostLabel ?? "the host"}, then refresh.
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
  hostId,
  reading,
  settings,
  now,
  colors: c,
  compact,
  refreshing,
  onRefresh,
}: {
  hostId: string;
  reading: Reading;
  settings: AccountSettings;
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
        {compact ? <ProviderIcon provider={reading.provider} hostId={hostId} size={16} color={c.foreground} /> : null}
        <Text
          numberOfLines={1}
          style={{ color: readingColor(reading, settings) ?? c.foreground, fontSize: 14, fontWeight: "600", flexShrink: 1, minWidth: 0 }}
        >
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
  hostLabel,
  section,
  settings,
  setProviderEnabled,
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
  hostLabel: string | null;
  section: ManagedOverviewSection;
  settings: AccountSettings;
  setProviderEnabled(value: boolean): Promise<string | null>;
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
  const defaultId = defaultAccount(settings, provider)?.id ?? null;
  const disabled = !ready || saving;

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
    <>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignContent: "stretch", gap: twoColumns ? gap : 10, flexGrow: 1 }}>
        {section.accounts.map((account) => {
          const reading = section.readingByAccountId.get(account.id) ?? null;
          const slotKey = managedAccountKey(provider, account.id);
          return (
            <View key={account.id} style={{ width: twoColumns ? columnWidth : "100%", flexGrow: 1 }}>
              <ManagedAccountCard
                theme={theme}
                hostLabel={hostLabel}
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
              hostId={hostId}
              reading={reading}
              settings={settings}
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
          hostLabel={hostLabel}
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
    </>
  );
}

function ProviderHeader({
  hostId,
  section,
  theme,
  settings,
  busy,
  onToggle,
  onAdd,
  compact,
}: {
  hostId: string;
  section: OverviewSection;
  theme: Theme;
  settings: AccountSettings;
  busy: boolean;
  onToggle(value: boolean): Promise<string | null>;
  onAdd(): void;
  compact: boolean;
}) {
  const { colors: c } = theme;
  const toast = useToast();
  const [choosingColor, setChoosingColor] = useState(false);
  const standalone = section.kind === "unmanaged" && !section.harness;
  const color = harnessColor(settings, section.provider);
  const readings = section.kind === "managed" ? [...section.readingByAccountId.values(), ...section.extraReadings] : section.readings;
  const toggle = (next: boolean) =>
    void onToggle(next).then(
      (message) => (message === null ? null : toast.error(`Could not update ${section.title}: ${message}`)),
      () => toast.error(`Could not update ${section.title}.`),
    );
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
      <ProviderIcon
        provider={paseoProviderId(section.provider)}
        hostId={hostId}
        size={18}
        color={color ? COLORS[color].hex : c.foreground}
      />
      <Text
        accessibilityRole="header"
        style={{ color: color ? COLORS[color].hex : c.foreground, fontSize: 17, fontWeight: "600", flexShrink: 1 }}
      >
        {section.title}
      </Text>
      {!section.enabled ? (
        <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
          {section.enabled === null ? "Loading…" : standalone ? "Hidden" : "Disabled in Paseo"}
        </Text>
      ) : null}
      <View style={{ height: 1, flex: 1, backgroundColor: c.border }} />
      {section.enabled && section.kind === "managed" ? (
        <Button theme={theme} label="Add account" icon="Plus" iconOnly={compact} disabled={busy} onPress={onAdd} />
      ) : null}
      <Button
        theme={theme}
        label={`Change ${section.title} colour`}
        icon="Palette"
        iconOnly
        disabled={busy}
        onPress={() => setChoosingColor(true)}
      />
      {section.enabled && (section.kind === "managed" || readings.length > 0) ? (
        <UsageLabelsButton provider={section.provider} readings={readings} colors={c} />
      ) : null}
      <ToggleSwitch
        theme={theme}
        label={standalone ? `Show ${section.title} usage` : `Enable ${section.title} in Paseo`}
        value={section.enabled === true}
        disabled={section.enabled === null || busy}
        onValueChange={toggle}
      />
      {choosingColor ? (
        <HarnessColorDialog
          theme={theme}
          title={section.title}
          id={paseoProviderId(section.provider)}
          onClose={() => setChoosingColor(false)}
        />
      ) : null}
    </View>
  );
}

/** Responsive 2-column Accounts & Usage overview across all managed and unmanaged Paseo providers. */
export function OverviewTab({
  theme,
  hostId,
  hostLabel,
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
  hostLabel: string | null;
  sections: readonly OverviewSection[];
  settings: AccountSettings;
  toggling: Readonly<Partial<Record<string, boolean>>>;
  setProviderEnabled(section: OverviewSection, value: boolean): Promise<string | null>;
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
  const [adding, setAdding] = useState<Provider | null>(null);
  const toast = useToast();
  const gap = 14;
  const twoColumns = !compact && gridWidth >= 820;
  const columnWidth = twoColumns ? (gridWidth - gap) / 2 : gridWidth;

  return (
    <View
      onLayout={(e) => setGridWidth(e.nativeEvent.layout.width)}
      style={{ width: "100%", flexDirection: "row", flexWrap: "wrap", columnGap: gap, rowGap: 24 }}
    >
      {sections.map((section) => {
        const count = section.enabled
          ? section.kind === "managed"
            ? section.accounts.length + section.extraReadings.length
            : section.readings.length
          : 0;
        const toggle = (value: boolean) => setProviderEnabled(section, value);
        const busy = !ready || saving || Boolean(toggling[paseoProviderId(section.provider)]);
        return (
          <View key={section.provider} style={{ width: twoColumns && count <= 1 ? columnWidth : "100%", flexGrow: 1, gap: 10 }}>
            <ProviderHeader
              hostId={hostId}
              theme={theme}
              settings={settings}
              section={section}
              busy={busy}
              compact={compact || columnWidth < 440}
              onToggle={toggle}
              onAdd={() => {
                if (section.kind === "managed") setAdding(section.provider);
              }}
            />
            {!section.enabled ? null : section.kind === "managed" ? (
              <ManagedProviderSectionBody
                theme={theme}
                hostId={hostId}
                hostLabel={hostLabel}
                section={section}
                settings={settings}
                setProviderEnabled={toggle}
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
            ) : section.readings.length ? (
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: twoColumns ? gap : 10, flexGrow: 1 }}>
                {section.readings.map((reading) => (
                  <View key={reading.key} style={{ width: twoColumns ? columnWidth : "100%", flexGrow: 1 }}>
                    <UnmanagedUsageCard
                      hostId={hostId}
                      reading={reading}
                      settings={settings}
                      now={now}
                      colors={theme.colors}
                      compact={compact}
                      refreshing={refreshingAll || refreshingKeys.has(reading.key)}
                      onRefresh={() => onRefreshTarget(reading)}
                    />
                  </View>
                ))}
              </View>
            ) : null}
          </View>
        );
      })}
      {adding ? (
        <AddAccountDialog
          key={newAccount(settings, adding).id}
          theme={theme}
          hostLabel={hostLabel}
          provider={adding}
          settings={settings}
          saving={saving}
          save={saveProvider(adding)}
          onClose={(added) => {
            setAdding(null);
            if (added) toast.show(`${accountName({ id: added.id, label: added.label ?? null })} added.`);
          }}
        />
      ) : null}
    </View>
  );
}
