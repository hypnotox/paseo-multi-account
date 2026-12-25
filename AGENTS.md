# Agent guide

`paseo-multi-account` is a Paseo plugin that runs each Claude, Antigravity or Codex session on one of several logins, moves running Claude or Antigravity sessions between them, and provides a unified Accounts & Usage screen with a collapsible, cross-device synced sidebar usage summary across all Paseo usage sources. An added account's directory mirrors the primary account's, so every account is the same harness setup with another login. The repository root is the plugin, which Paseo compiles directly. User-facing behaviour is in [README.md](README.md).

## Layout

Split across two domains (Accounts and Usage) plus a thin reconciliation/integration layer:

- `index.server.ts`: composition root in the daemon. Registers `accounts` and `pins` host settings, lifecycle hooks, RPCs (`accounts.*` and `usage.*`) and added-account usage sources.
- `index.client.tsx`: client composition root. Registers composer chip, session pills, unified `Accounts` screen, desktop sidebar footer / phone sidebar header widget, and Command Center action.
- `shared/`: pure contracts and domain models (may not import Node built-ins or `@getpaseo/client`/`@getpaseo/protocol`):
  - `shared/accounts.ts`: Accounts domain — `accountSettings`, `accountsOf`, `resolveAccount`, `newAccount`, `accountName` (the only place that builds an account's display name), `accountInfoRpc` (host state/commands/mirroring only), `cleanupAccountRpc`, `accountSettingsFeed`, metadata keys and usage source IDs.
  - `shared/usage.ts`: Usage domain — `usagePinSettings` (host-scoped `pins` + `order`), `sidebarSettings` (device-scoped `open`), `Reading`/`ReadingMetric` schemas, `listUsageRpc`/`refreshUsageRpc`, metric formatting, sorting, default summary pin selection, grouping and move helpers.
  - `shared/reconcile.ts`: integration layer — managed slot keys (`account:<provider>:<id>`), reactive client account binding (`resolveReadingAccount`), active provider + managed-slot visibility filtering (`visibleUsage`), pin pruning on account removal, and Overview section/card ordering (`buildOverviewSections`).
- `server/`:
  - Accounts domain: `harness.ts` (`AccountHarness` + `hashKey`), `claude.ts`, `antigravity.ts`, `codex.ts` (launch, mirror, email, deterministic local `usageKeys`, CLI commands), `mirror.ts`, `claude-profile.ts`, `mirror-runner.ts`, `account-directories.ts`, `usage-sources.ts` (added-account usage sources built on `server/vendor/`, recording discovered keys per directory).
  - Usage domain: `usage-parser.ts` (Zod-validated Paseo CLI JSON parser, allowlisted `classifyErrorDetail`, OpenCode 401 filter), `usage-cli.ts` (`createUsageService` with injectable CLI runner, independent 30s list TTL, serialized inspect rebasing and generation-isolated `invalidate()`).
  - Integration: `reconcile-usage.ts` (binds parsed Paseo usage entries to configured managed slots via exact local/discovered keys with guarded email fallback, deduplicates built-in vs `multi-account-*` overlap, omits soft-disabled slots, and keeps unmanaged logins on opaque hashed keys).
- `scripts/mirror.ts`: the same mirror as a terminal command, run by plain Node. For that, `server/` imports its own modules with `.ts` specifiers and the harness modules import only Node built-ins and types.
- `client/`:
  - Accounts domain: `account-chip.tsx` (drafts), `account-pill.tsx` (running sessions), `account-list.tsx` (shared by dialog and popover, backed by `account-details.ts` + `usage-store.ts`), `account-details-core.ts` + `account-details.ts` (pure `(hostId, provider)`-isolated `accounts.info` store and React hook with imperative refresh triggers), `account-dialogs.tsx` (add/edit/remove modals, pruning removed slot pins).
  - Usage domain: `usage-store-core.ts` (pure host-keyed store registry with strict `0 ↔ 1` subscriber polling lifecycle, stale-on-remount refresh, and `deriveUsageView` loading projection), `usage-store.ts` (React hooks + toast helper), `usage-meters.tsx` (reusable quota bars, balances, manual Fetch and status captions), `configure-tab.tsx` (Sidebar pin & order editor).
  - Integration & shared UI: `provider-watch.ts` + `provider-enabled.ts` (shared ref-counted per-host provider store handling compact/hash-only updates and isolated Paseo enable toggles), `overview-tab.tsx` (responsive 2-column managed & unmanaged provider sections/cards), `accounts-screen.tsx` (unified 2-tab `Accounts` + `Sidebar` screen shell keyed by active host), `sidebar-widget.tsx` (combined `Accounts` `SidebarRow` with multi-host label, trailing chevron and collapsible usage summary), `ui.tsx` (shared controls, hover, tone colours, host label hook, clock tick).

## Repository rules

- Tests and probes never touch a real login directory (`~/.claude*`, `~/.gemini*`, `~/.codex*`). Tests give the harnesses a temporary home; `tests/server.test.ts` stubs `HOME` and checks it before the plugin starts.
- The mirror never deletes content of an account: only a missing entry, an empty directory, or a regular file of an entry marked `replaceFile` may be replaced, and never an entry that already resolves to the primary's own. Keep `tests/mirror.test.ts` covering that.
- A key of `.claude.json` that holds a credential or belongs to one login goes into `OWN_KEY` in `server/claude-profile.ts`; every other key is copied from the primary.
- Credentials are never read into settings, logs, RPC results or tests. The plugin reports a login's email only.
- Do not edit `server/vendor/`; rerun `scripts/vendor-paseo-usage.sh`. The copies are excluded from Biome and knip and carry `// @ts-nocheck`.
- Keep the Paseo plugin ID `hypnotox-multi-account` stable for settings and app consent. Preserve the metadata keys `claudeAccount`, `antigravityAccount` and `codexAccount` for existing sessions.
- Probe Paseo behaviour only with a throwaway daemon home or throwaway agents, never by installing, reloading or reconfiguring the user's live plugin or daemon without the user's approval.
- Server code must run under Node's type stripping (no enums or parameter properties). Source files (`index.*`, `server/`, `client/`, `shared/`) may not import `@getpaseo/client` or `@getpaseo/protocol`, not even types; derive SDK types from `PluginClientContext` and validate CLI JSON with Zod at the boundary.
- Never commit machine-specific absolute paths. Docs describe how the plugin and Paseo behave in general; do not record anyone's local setup or run logs.
- Use Conventional Commits with one concern per commit, through ordinary `git commit` with the existing Git identity and signing configuration.

## Paseo constraints behind the design

- `agent.open.before` may change `env` and the launch `wrap`, but not metadata; it runs on every create, resume and reload. Moving a session is therefore "set the metadata key, then `reload()`".
- Antigravity's `--gemini_dir` has to follow `agy`. The usual `/bin/sh -c` launch wrap re-orders the command. The [shared provider commands](README.md#shared-provider-commands) and the [dedicated Antigravity command](README.md#antigravity-subagents-on-added-accounts) preserve subagent tracking by leaving the wrap unset. Keep launch contributions in the adapter so account settings stay out of shared runtime hooks and checkpoints.
- A composer item mounts on a phone only while the composer's overflow sheet is open. Pills are therefore registered per agent from the plugin's own agent-list subscription, and the chip shows inline buttons on a compact layout instead of opening a dialog from the sheet.
- Client code outside React cannot use `useSettings`; the pills get the settings from the `accounts.settings` subscription, which the server feeds from `settings.subscribe`.
- Paseo's own usage sources find the login of a provider's configured launch, and a session's login only for an agent a client listed usage for by id, which the app does while the session's context details are open. For those agents Paseo sends every usage source a session-scope `discover` call with the session's launch environment. Usage-source ids are global across plugins and a usage `discover` gets no Paseo handle, so that call is the only sign that Paseo shows an added Claude or Codex account itself; the plugin's source then leaves out its own card for that account. `server/usage-sources.ts` holds the timing and its reasons.
- Paseo 0.22.4's plugin SDK (`PaseoApi.providers`) exposes only legacy `listUsage()` without report IDs, `syncedAt`, `lastSuccessful`, `not_fetched`, balances or per-report refresh. `server/usage-cli.ts` therefore reads full reports via `paseo usage ls` / `inspect` (`PASEO_CLI` or `paseo` on `PATH`, keeping raw report IDs server-side) behind an injectable runner so it can move to an SDK RPC if Paseo adds one.
- Desktop places the combined Accounts & usage widget in `addSidebarFooterItem` (usage summary above the bottom-anchored `SidebarRow` so toggling the chevron does not shift the button under the cursor); phones place it in `addSidebarHeaderItem` under **Plugins** (row above summary). Collapsed/expanded state uses device-scoped `sidebarSettings` (`scope: "device"`), unmounting the summary when collapsed so zero background polling runs.

## Commands and gates

- Run `npm ci` with Node 22.18 or newer. Pin the [core library](https://github.com/hypnotox/paseo-plugin-core) by Git tag and `plugin-ci.yml` to that tag's commit. Pin `plugin-release.yml` independently. Commit the lockfile with dependency changes.
- `npm run check`: formatting, lint, types, dead code and tests; CI runs the same. `npm run format` applies formatting and import order. Use `npx vitest run <file>` for narrow feedback.

Before committing, review the full diff, then run `npm run check`.
