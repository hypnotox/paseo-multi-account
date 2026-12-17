import type { PluginClientContext } from "@getpaseo/plugin/client";
import { AccountChip } from "./client/account-chip";
import { startPills } from "./client/account-pill";
import { ACCOUNTS_SCREEN, AccountsScreen, AccountsSidebarItem } from "./client/accounts-screen";

export default function contribute(client: PluginClientContext) {
  const cleanups = [
    startPills(client),
    client.addComposerItem({ id: "account", Component: AccountChip }),
    client.addScreen({ id: ACCOUNTS_SCREEN, title: "Accounts", Component: AccountsScreen }),
    client.addSidebarHeaderItem({ id: "accounts", title: "Accounts", Component: AccountsSidebarItem }),
    client.addCommandCenterItem({
      id: "open-accounts",
      title: "Open accounts",
      icon: "Users",
      keywords: ["accounts", "login", "sign in", "usage", "claude", "antigravity", "codex"],
      context: "global",
      onSelect: (context) => context.openScreen({ screenId: ACCOUNTS_SCREEN }),
    }),
  ];
  return () => {
    for (const cleanup of cleanups.reverse()) void cleanup();
  };
}
