# paseo-multi-account

Several logins on one harness setup plus synced usage meters in [Paseo](https://paseo.sh). Each Claude, Antigravity or Codex session runs on the account you pick, and a running Claude or Antigravity session can move to another account, for example after a usage limit, and continue its conversation. The plugin also replaces Paseo's usage view with a unified Accounts & Usage screen and a collapsible sidebar summary synced across devices for all Paseo usage sources.

An added account shares the first account's configuration, plugins, skills and conversations. Only the login differs, so every account behaves like the same harness.

Part of [paseo-plugins](https://github.com/hypnotox/paseo-plugins), a catalog of published Paseo plugins.

## Requirements

- Paseo Git installation and updates need **npm** on the daemon host and access to GitHub. Paseo installs the pinned [paseo-plugin-core](https://github.com/hypnotox/paseo-plugin-core) library automatically. For a local path install, run `npm ci` in the checkout first.
- **Paseo 0.22.4+** with `pluginsEnabled` and `paseo` reachable by the daemon (via `PASEO_CLI` or `PATH`) for usage reports and refreshes.
- **Claude Code** (`claude`) for Claude accounts, **Antigravity's CLI** (`agy`) for Antigravity accounts, **Codex CLI** (`codex`) for Codex accounts, each on the daemon's `PATH`.
- **Python 3.11+** as `python3` on the daemon’s `PATH` for Codex path overrides. Without it, added accounts still launch with the file links alone.
- Developed and checked on Linux. The plugin links files with symbolic links and starts Antigravity through `/bin/sh`.

## Installation

**Switching from `multi-account`?** Disable the old installation first. Back up `~/.paseo/plugin-settings/multi-account/` if present and copy its contents to `~/.paseo/plugin-settings/hypnotox-multi-account/` before installing. Verify the account mappings before reopening sessions.

```bash
paseo daemon config set pluginsEnabled true
paseo plugin install git:hypnotox/paseo-multi-account
```

Run `paseo plugin ls` to confirm `hypnotox-multi-account` is `running`. Each app (desktop and phone) asks once whether to allow the plugin.

- **Update:** `paseo plugin update hypnotox-multi-account`.
- **Remove:** `paseo plugin remove hypnotox-multi-account`. All sessions then run on account 1. The added accounts' directories stay on disk, but Paseo deletes the plugin's settings. After a reinstall, add the accounts again with the same directories, which keep their logins. To keep your accounts, colours, usage labels and sidebar preferences, copy `~/.paseo/plugin-settings/hypnotox-multi-account/` (`accounts.json`, `display.json` and `pins.json`) before removing and put it back before installing.

## Add an account

Account 1 of each provider is the login the harness already has: `~/.claude` for Claude, `~/.gemini` for Antigravity, `~/.codex` for Codex. Every further account gets a directory of its own.

1. Open **Accounts** from the sidebar footer on desktop (or under **Plugins** near the top on a phone), or *Open accounts* in the Command Center. Under the provider, press **Add account**, optionally type a **Label**, check the **Directory** (by default a sibling such as `~/.claude2`), and press **Add account 2**. The plugin creates the directory and links it to account 1.
2. The new account's card shows a sign-in notice with a command. Copy it, run it in a terminal on the host, and sign in with the other login. Credentials stay local to the daemon host: they are never mirrored, stored in plugin settings, or returned to clients (Codex `auth.json` claims are decoded locally for email/account identity, and Paseo's vendored usage sources use local credentials on the host to fetch quota).
3. Press the card's refresh button or **Refresh all**. The card now shows the account's email and usage.

On the same page, **Make default** on a card sets the provider's default account, **Copy start** and **Copy login** copy the terminal commands to launch or sign in any non-conflicting account (including account 1, so you can re-login an account slot without replacing it), and **Edit** sets an account's label, colour and **Enabled** state or removes an added account.

- **Disable an account:** turn **Enabled** off in **Edit**. A disabled account is hidden from new sessions, switching, background mirroring, added-account usage cards and the sidebar usage summary (its saved pins stay preserved if re-enabled); if it was the default, the default moves to the first remaining enabled account. Existing sessions recorded on a disabled account keep running on it (and keep their pill so running Claude and Antigravity sessions can move to an enabled account).
- **Disable a harness:** toggle the switch in the provider's header on the Accounts page (backed by Paseo's own provider setting). While disabled, the harness collapses on the Accounts page and disappears from Paseo's provider picker, sidebar usage summary and default usage cards while keeping your accounts and saved pins intact; trying to disable the last enabled account offers turning off the provider in Paseo instead.
- **Remove an added account:** leaves its directory on disk by default and clears its saved sidebar pin/order; sessions recorded on it stay in Paseo and continue on the default account. Checking **Also delete `<dir>` on disk** in the confirmation removes the added directory (its login, caches and symlinks) without following links into account 1 or touching Paseo sessions; deletion is refused while a live session uses the account or if the directory overlaps another account. Removing the only enabled added account re-enables account 1 as the default.

An account shows as its number, such as **Account 2**, unless you give it a label of up to 24 characters, such as **Work**. Every account, account 1 included, has a card on the Accounts page: press **Edit**, type the label, and press **Save**; an empty label removes it. A label can change at any time; an account's number and directory stay fixed. The page keeps the number next to a label, because this README and the session metadata name accounts by number.

## Use

- **New session:** the composer toolbar of a Claude, Antigravity or Codex draft shows the account, such as **Account 2** or its label. Press it to see every account with email, plan, live quota and an inline refresh button, and pick one before the first message. On a phone, open the composer's overflow sheet and pick the account there by its label, or by its number when it has none.
- **Running session:** a pill above the input shows the session's account. For Claude and Antigravity, press it and pick another account to move the session; the plugin reopens it and the conversation continues (stop a running turn first). For Codex, the pill is read-only and sessions stay on their starting account.
- New sessions normally use the provider's **default account**. With Better Projects on the same host, the draft chip shows **Automatic** until you pick an account. Choose **Automatic** again to clear a pick, including in the phone's overflow sheet. The session keeps the account chosen at creation even if the [defaults](#project-defaults-and-handoffs) change later.
- **Sidebar usage summary:** the **Accounts** sidebar row sits at the bottom of the desktop sidebar (and under **Plugins** near the top on phones) with a chevron button on the right to expand or collapse the usage summary. When the client is configured with more than one host, the row shows the active host's label beside the chevron. Expanded state defaults to open and is remembered per device; collapsing stops background usage polling when the Accounts screen is closed. Managed accounts show their `#N` in their configured colour, percentages show quota used (`—` when unavailable, `*` for a previous reading), and the right column shows sync age (`now`, `15m`, `2h`, `1d`). Hovering a desktop row swaps sync age for a per-account reload button; phones keep a clean single tap target. Turn off Paseo's built-in **Settings → Sidebar → Usage** on each device to avoid showing both summaries.
- **Accounts & Sidebar tabs:** the **Accounts** tab compares managed accounts (with labels, colours, login emails, quota bars, balances, reset times, sync age, mirror/sign-in notices and actions) alongside any other enabled Paseo usage sources (such as OpenCode Go or Copilot) in a 2-column grid, with per-card reload and **Refresh all**. The **Sidebar** tab chooses which metric chips appear in the sidebar and reorders accounts across devices (uncheck every chip to hide an account while keeping its order). Antigravity cards refresh on demand (**Fetch**, card reload or **Refresh all**).

A provider shows no chip or pill when only account 1 is enabled and no running session is on another account. When the single enabled account is an added account, or a running session sits on a disabled account, the chip or pill stays visible so you can see which login it uses.

### Harness settings

The **Accounts** tab lists every harness Paseo reports, including those without usage data. Disabled harnesses stay at the bottom so you can turn them back on. The OpenCode Go switch controls OpenCode in Paseo. For a usage source with no matching harness, the switch only hides or shows its usage in this plugin.

- **Palette:** choose a harness colour for the heading and accounts that inherit it. Existing saved colours stay in place. Choose **Edit → Use harness colour** on an account to make it follow the harness. New accounts inherit a configured harness colour; otherwise the plugin suggests a distinct colour.
- **Tags** lets you rename and reorder usage metrics. Use the up and down arrows to move a metric, then choose **Save**. For example, you can show weekly usage first for Codex and keep five-hour usage first for Claude. **Reset order** restores the default order for that harness. To rename a metric, enter a label such as `5h` for OpenCode Go’s `Rolling`. Clear the field to restore Paseo’s label, including its short form in the sidebar when available.

Labels and metric order sync across devices and apply to all accounts sharing a usage source. Cards, pickers, sidebar chips and the sidebar summary follow that order for the metrics they show. New metrics appear at the end of a custom order. Changing the order leaves pins, account order and reset times intact.

Antigravity refresh stays manual. Each `/usage` call contacts Google, and Paseo documents that the CLI maintainers request user-initiated checks.

### Shared provider commands

On Linux with Node.js 22.18 or newer on the daemon’s `PATH`, Multi Account and [KDE Agent Scopes](https://github.com/hypnotox/paseo-kde-agent-scopes) can share one provider command per harness. This keeps Antigravity subagent tracking available on added accounts and lets both plugins apply their launch settings without taking Paseo’s launch wrapper. Each plugin works independently.

Paseo 0.22.4 skips local Codex usage discovery behind the shared Node.js command. Multi Account checks the command in the daemon’s `config.json` and supplies usage for Account 1 and enabled added accounts, including while session details are open. Direct Codex launches still use Paseo’s built-in primary card. Custom wrappers do not enable this fallback.

From either plugin’s installed directory (`paseo plugin ls`), run once for the providers you use. Omit either provider to configure just the other.

```bash
node node_modules/paseo-plugin-core/dist/setup-launch.js install codex antigravity
paseo daemon reload
```

The installer targets the default daemon home. For a different home, add `--home <path>` to both commands. Custom commands are left alone. To switch from the [dedicated Antigravity command](#antigravity-subagents-on-added-accounts), first save its value and remove only `agents.providers.antigravity.command` in the daemon’s `config.json`. Check that the daemon’s `PATH` resolves the intended `agy` before switching.

Reopen sessions to pick up the change. You can enable or disable either plugin without changing the commands again. To restore the defaults when no plugin needs them, run the same setup command with `remove` in place of `install`, then reload the daemon.

### Antigravity subagents on added accounts

Paseo 0.22.4 skips subagent tracking when a plugin wraps the session command. On Linux, you can opt into a dedicated provider command instead. It points Paseo’s transcript reader and quota checks at the selected account’s `antigravity-cli/` directory. Keep `brain/` mirrored to retain access to transcripts when moving between accounts. Another plugin adding a launch wrap will still prevent tracking.

1. Save the current value of `agents.providers.antigravity.command` in the daemon’s `config.json` if you have one.
2. From the plugin directory shown by `paseo plugin ls`, run the command that matches your setup. It prints a JSON array and leaves your configuration untouched.
   - For `agy` on the daemon’s `PATH`, run `node scripts/antigravity-command.ts`.
   - For an `agy`-compatible executable, run `node scripts/antigravity-command.ts "/absolute/path/to/executable"` with its actual path. The script keeps symlinks intact. The executable must handle `--gemini_dir=…`, `acp`, `--version` and `-p /usage`. If your custom command needs extra arguments or selects an account itself, keep it until you’ve reviewed how it handles these calls.
3. Set `agents.providers.antigravity.command` to that exact array, preserving the other settings. Restart the daemon and reopen the session.

To revert, restore your previous command or remove the setting if you used Paseo’s default. Restart the daemon and reopen the session. The provider command survives plugin removal.

## What an added account shares

Account 1 is the source. The plugin links the added account's directory to it when the account is added, when the plugin starts or its settings change, each time a session opens on the account, and when the account list, the Accounts page or its **Refresh** asks for the accounts' state.

| | Shared with account 1 | The account's own |
|---|---|---|
| **Claude** | `CLAUDE.md`, `settings.json`, `keybindings.json`, `hooks/`, `agents/`, `agent-memory/`, `commands/`, `output-styles/`, `rules/`; plugins (`cache/`, `marketplaces/`, `data/` and the registry files); local skills; conversations and their state (`projects/`, `file-history/`, `session-env/`, `shell-snapshots/`, `todos/`, `tasks/`, `plans/`, `paste-cache/`, `history.jsonl`); from `.claude.json`: MCP servers, project trust, preferences | credentials; identity, entitlement and account caches in `.claude.json`; `plugins/synced/`, `skills/synced/`, `plugins/store/`, `sessions/` |
| **Antigravity** | `config/` (settings, instructions, MCP servers, plugins, projects); `GEMINI.md`; in `antigravity-cli/`: `brain/`, `conversations/`, `annotations/`, `implicit/`, `presence/`, `mcp/`, `plugin_data/`, `keybindings.json`, local `skills/`, `settings.json`, `history.jsonl` | the sign-in token, logs, caches, summary databases, updater and daemon state |
| **Codex** | `AGENTS.md`, `AGENTS.override.md`, `config.toml`, `hooks.json`, `hooks/`, `agents/`, `memories/`, `themes/`, `.tmp/bundled-marketplaces/`, `rules/`, `prompts/`, `plugins/`, local skills; conversations and prompt history (`sessions/`, `archived_sessions/`, `history.jsonl`); SQLite state databases via `CODEX_SQLITE_HOME` | `auth.json`, `installation_id`, `skills/.system/`, `app-server-daemon/`, the rest of `.tmp/`, `log/`, caches |

- **Change configuration on account 1.** A change through a link is a change to account 1 and reaches every account. MCP servers, project trust and preferences in an added account's `.claude.json` are replaced by account 1's at the next mirror.
- **A directory that already has content keeps it, with one exception.** Where a link belongs, the plugin leaves a file or a non-empty directory of the account and lists it under **Not fully mirrored** on the account's card; move the content to account 1 and delete it to share. **The exception:** the harnesses rewrite some files by renaming, which turns a link into a copy, so the plugin replaces a regular file there by the link without asking. These are Claude's `plugins/installed_plugins.json`, `known_marketplaces.json` and `blocklist.json`, and Antigravity's `antigravity-cli/settings.json` and `history.jsonl`. If you add a directory that was a login of its own before, back these files up first.
- **Each login of a provider needs its own directory.** The plugin blocks an added account if its directory overlaps account 1's or resolves to the same directory as another added account. The Accounts page shows the conflict. Remove the conflicting entry and add it again with a directory of its own.

To mirror from a terminal, for example in a script after an update, run the command from the plugin's folder (`paseo plugin ls` shows it). It needs Node 22.18 or newer and no installed dependencies, prints what it could not share, and exits 1 in that case:

```bash
node scripts/mirror.ts claude ~/.claude2
node scripts/mirror.ts antigravity ~/.gemini2
node scripts/mirror.ts codex ~/.codex2
```

When a provider command includes a `codex` executable, the plugin inserts its defaults immediately after that executable so later command-line settings take precedence. For other launchers it inserts them before `app-server`. If neither is identifiable, it leaves the command unchanged.

For Codex, append `--` to launch after a successful mirror, for example `node scripts/mirror.ts codex ~/.codex2 -- app-server`. Arguments after `--` go to Codex. Running `codex` directly with only `CODEX_HOME` skips the launch overrides.

### Codex paths and hook trust

Each added-account launch reads the linked `config.toml` again. It passes Codex temporary overrides for absolute system skill rules under account 1’s `skills/.system/` and the standard `openai-bundled` source when the bundled marketplace is linked. The shared file stays unchanged. Codex replaces arrays as a unit, so the skill override includes the shared list and account-specific paths. A later CLI override of `skills.config` replaces that list.

The launch maps explicit settings for inline hooks in the shared `config.toml` and for hooks in `hooks.json` when that file is also linked. Existing settings for the added account take precedence. When `~/.codex` is a symlink, Codex uses the literal default path for hook keys and the bundled source. Only system skill rules also match the resolved directory. Codex checks the saved trust hash against the current hook. A changed hook needs review. Relaunch the session to pick up changes to these overrides.

## How accounts are kept apart

When an agent opens, Multi Account can host other plugins’ modules in the [shared runtime](https://github.com/hypnotox/paseo-plugin-core/blob/v0.5.0/runtime.md). Multi Account keeps login selection, launch settings and usage reports out of shared hooks and runtime checkpoints. It can select the recorded account even when the runtime is unavailable.

- **Claude:** a session on an added account starts with `CLAUDE_CONFIG_DIR` set to the account's directory.
- **Antigravity:** a session on an added account starts as `agy --gemini_dir=<directory>` with `SSH_CONNECTION` set to `127.0.0.1 0 127.0.0.1 0`. The OS keyring holds only account 1's login, and with an SSH variable set `agy` signs in from a token file in its data directory instead. Shell commands of such a session inherit the variable, so a tool that behaves differently over SSH does so there.
- **Codex:** a session on an added account starts with `CODEX_HOME` set to the account's directory and `CODEX_SQLITE_HOME` set to `~/.codex` (unless `CODEX_SQLITE_HOME` is already set).

The session's account is stored in its metadata under `claudeAccount`, `antigravityAccount` or `codexAccount`, as its number whatever its label.

### Project defaults and handoffs

[Better Projects](https://github.com/hypnotox/paseo-better-projects#agent-defaults) can set a default account for the selected provider on a project, folder or profile. Its picker receives the enabled accounts' provider, number and display name.

On **New workspace**, **Automatic · Work** previews the account for the current project. Switch projects to see the preview change. A missing or disabled project account falls back to the provider default. Select an account by name to pin it, even if it matches the preview. The chip shows just **Automatic** when it cannot predict the choice, such as when the project specifies a different provider. The host resolves the final account at creation.

When Better Projects supplies a default, Multi Account uses the first enabled account in this order.

1. Your explicit pick, even if you selected the provider's usual default.
2. The predecessor's account for a [paseo-continuity](https://github.com/hypnotox/paseo-continuity) handoff.
3. The default from Better Projects for that provider.
4. The provider's default on the Accounts page.

Without a project default, a handoff with no explicit pick still inherits the predecessor's enabled account. Missing or disabled accounts fall back to the provider's default. Project defaults follow the account number, so removing an account and adding a new one under the same number makes the new login eligible for those defaults.

## Limits

- Account 1 is always the harness's default directory. A primary login in a custom `CLAUDE_CONFIG_DIR` or `CODEX_HOME` is not supported.
- Running Codex sessions do not switch accounts mid-conversation: OpenAI binds encrypted reasoning items in Codex rollouts to the originating account/organization, so resuming a thread on another login can fail. Start a new session to use another account.
- Codex email detection and usage cards require file-backed credentials (`auth.json`, Codex's default on Linux). With `cli_auth_credentials_store = "keyring"`, Codex still isolates logins per `CODEX_HOME`, but the plugin cannot read the email or show a usage card.
- Labels appear in this plugin's Accounts screen, Sidebar tab, pickers and accessibility labels, but do not reach Paseo's own built-in usage modal, which names a card by its login's email.
- A new account takes the lowest free number. Sessions recorded on a removed account run on the default account, and on an account added later under the same number.
- Paseo's own Claude or Codex usage card shows an added account's login itself once an app has opened the context details of a session on that account. The plugin then hides its own card for the account. For up to about a minute after the details are first opened, the login can show twice. For up to about two minutes after that session ends, the account can be missing from the usage modal; **Refresh** does not shorten this.

## Development

```bash
npm ci
npm run check
```

Paseo's built-in usage-source code is copied into `server/vendor/` so added accounts get the same usage cards as account 1. After a Paseo update, run `scripts/vendor-paseo-usage.sh` and `npm run check`, and commit the result. See [AGENTS.md](AGENTS.md) for the layout and rules.

## License

AGPL-3.0-only, see [LICENSE](LICENSE). `server/vendor/` holds code from Paseo under the Apache License 2.0, see [NOTICE](NOTICE).
