import type { PluginClientContext } from "@getpaseo/plugin/client";
import { AccountChip } from "./client/account-chip";
import { startPills } from "./client/account-pill";
import { AccountSettingsScreen } from "./client/settings-screen";

export default function contribute(client: PluginClientContext) {
  const stopPills = startPills(client);
  const removeItem = client.addComposerItem({ id: "account", Component: AccountChip });
  const removeScreen = client.addSettingsScreen({
    id: "accounts",
    title: "Accounts",
    icon: "Users",
    Component: AccountSettingsScreen,
  });
  return () => {
    void removeItem();
    void removeScreen();
    stopPills();
  };
}
