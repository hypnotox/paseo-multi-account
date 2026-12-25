import { type PluginComposerItemProps, useComposer, useSettings } from "@getpaseo/plugin/client";
import { Icon, Modal, useToast } from "@getpaseo/plugin/client/ui";
import { errorMessage } from "paseo-plugin-core";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  ACCOUNT_KEY,
  type Account,
  accountColor,
  accountName,
  accountSettings,
  DEFAULT_SETTINGS,
  enabledAccountsOf,
  isAccountProvider,
  PROVIDER_LABEL,
  recordedAccount,
  resolveDraftAccount,
  showDraftChip,
} from "../shared/accounts";
import { AccountList } from "./account-list";

/**
 * The account chip of a Claude, Antigravity or Codex draft: pressing it opens the account list, and
 * picking one sets the account the new session starts on. On a phone the item is a row in the
 * composer's overflow sheet and lives only while the sheet is open, so it offers the enabled accounts
 * inline there, each by its label or else its bare number, instead of opening a dialog. Running
 * sessions show the account as a pill. Hidden when only the primary account is enabled.
 */
export function AccountChip({ theme, host, layout }: PluginComposerItemProps) {
  const composer = useComposer();
  const settingsState = useSettings(accountSettings);
  const settings = settingsState.status === "ready" ? settingsState.values : DEFAULT_SETTINGS;
  const toast = useToast();
  const [open, setOpen] = useState(false);

  const provider = composer.agent.provider;
  if (composer.context === "agent" || !isAccountProvider(provider) || !showDraftChip(settings, provider)) return null;

  const account = resolveDraftAccount(settings, provider, recordedAccount(composer.agent.metadata, provider));
  if (!account) return null;
  const enabledAccounts = enabledAccountsOf(settings, provider);
  const label = accountName(account);

  const pick = (target: Account) => {
    setOpen(false);
    if (target.id === account.id) return;
    composer.setMetadata({ [ACCOUNT_KEY[provider]]: target.id }).catch((err: unknown) => {
      toast.error(`Could not pick the account: ${errorMessage(err)}`);
    });
  };

  if (layout.compact) {
    return (
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
        <Text style={{ color: theme.colors.foreground, fontSize: 14 }}>{PROVIDER_LABEL[provider]} account</Text>
        {enabledAccounts.map((option) => {
          const selected = option.id === account.id;
          return (
            <Pressable
              key={option.id}
              accessibilityRole="radio"
              accessibilityState={{ selected }}
              accessibilityLabel={accountName(option)}
              onPress={() => pick(option)}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                paddingHorizontal: 12,
                paddingVertical: 6,
                borderRadius: 999,
                borderWidth: 1,
                borderColor: selected ? accountColor(option) : theme.colors.border,
                backgroundColor: selected ? theme.colors.surface2 : theme.colors.surface1,
              }}
            >
              <View accessibilityElementsHidden importantForAccessibility="no">
                <Icon name="UserRound" size={14} color={accountColor(option)} />
              </View>
              <Text style={{ color: theme.colors.foreground, fontSize: 13 }}>{option.label ?? option.id}</Text>
            </Pressable>
          );
        })}
      </View>
    );
  }

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint={`Shows the ${PROVIDER_LABEL[provider]} accounts`}
        onPress={() => setOpen(true)}
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 5,
          paddingHorizontal: 8,
          paddingVertical: 3,
          borderRadius: 999,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface1,
        }}
      >
        <View accessibilityElementsHidden importantForAccessibility="no">
          <Icon name="UserRound" size={14} color={accountColor(account)} />
        </View>
        <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: 12 }}>
          {label}
        </Text>
      </Pressable>
      <Modal title={`${PROVIDER_LABEL[provider]} account`} open={open} onOpenChange={setOpen}>
        <Modal.Content>
          <AccountList
            theme={theme}
            hostId={host.id}
            provider={provider}
            settings={settings}
            current={account.id}
            note={
              enabledAccounts.length === 1
                ? "Only one account is enabled. Manage accounts on the Accounts page."
                : "The new session starts on the account you pick."
            }
            onPick={pick}
          />
        </Modal.Content>
      </Modal>
    </>
  );
}
