import type { PluginClientContext } from "@getpaseo/plugin/client";
import { AccountChip } from "./client/account-chip";
import { startPills } from "./client/account-pill";
import { ACCOUNTS_SCREEN, AccountsScreen } from "./client/accounts-screen";
import { CompactAccountsSidebar, DesktopAccountsSidebar } from "./client/sidebar-widget";

export default function contribute(client: PluginClientContext) {
  const cleanups = [
    startPills(client),
    client.addComposerItem({ id: "account", Component: AccountChip }),
    client.addScreen({ id: ACCOUNTS_SCREEN, title: "Accounts", Component: AccountsScreen }),
    client.addSidebarFooterItem({ id: "accounts-desktop", title: "Accounts & usage", Component: DesktopAccountsSidebar }),
    client.addSidebarHeaderItem({ id: "accounts-phone", title: "Accounts & usage (mobile)", Component: CompactAccountsSidebar }),
    client.addCommandCenterItem({
      id: "open-accounts",
      title: "Open accounts",
      icon: "Users",
      keywords: ["accounts", "login", "sign in", "usage", "meters", "pins", "claude", "antigravity", "codex"],
      context: "global",
      onSelect: (context) => context.openScreen({ screenId: ACCOUNTS_SCREEN }),
    }),
  ];
  return () => {
    for (const cleanup of cleanups.reverse()) void cleanup();
  };
}
