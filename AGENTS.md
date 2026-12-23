# Agent guide

`paseo-multi-account` is a Paseo plugin that runs each Claude, Antigravity or Codex session on one of several logins and moves running Claude or Antigravity sessions between them. An added account's directory mirrors the primary account's, so every account is the same harness setup with another login. The repository root is the plugin, which Paseo compiles directly. User-facing behaviour is in [README.md](README.md).

## Layout

- `index.server.ts`: composition root in the daemon. Registers the settings, the lifecycle hooks, the RPCs and the usage sources.
- `shared/accounts.ts`: settings schema, the account model (`accountsOf`, `resolveAccount`, `newAccount`), the name the apps show for an account (`accountName`: its label, else "Account N"; build that name nowhere else), RPC contracts and metadata keys. Both sides use it; it may not import Node built-ins.
- `server/harness.ts`: the `AccountHarness` interface. `server/claude.ts`, `server/antigravity.ts` and `server/codex.ts` implement it: how a launch selects an account, what the mirror shares, how to read the login and sign in.
- `server/mirror.ts`: the link rules. `server/claude-profile.ts`: the `.claude.json` merge. `server/mirror-runner.ts`: one mirror run per directory at a time, exclusive locking for cleanup, never failing an open. `server/account-directories.ts`: host-side directory resolution, conflict checks and safe removed-directory cleanup.
- `scripts/mirror.ts`: the same mirror as a terminal command, run by plain Node. For that, `server/` imports its own modules with `.ts` specifiers and the harness modules import only Node built-ins and types.
- `server/usage-sources.ts`: usage cards for added accounts, built on `server/vendor/`.
- `client/`: `account-chip.tsx` (drafts), `account-pill.tsx` (running sessions), `account-list.tsx` (shared by dialog and popover), `account-details.ts` (each account's login, usage, commands and mirror state, cached per provider; shared by the list and the page), `provider-enabled.ts` (Paseo's own provider enabled toggle), `accounts-screen.tsx` (the Accounts page and its sidebar row) with `account-dialogs.tsx`, `ui.tsx` for the page's controls, and `usage-window.ts` (usage reset times and tone colours, shared by the list and the page).

## Repository rules

- Tests and probes never touch a real login directory (`~/.claude*`, `~/.gemini*`, `~/.codex*`). Tests give the harnesses a temporary home; `tests/server.test.ts` stubs `HOME` and checks it before the plugin starts.
- The mirror never deletes content of an account: only a missing entry, an empty directory, or a regular file of an entry marked `replaceFile` may be replaced, and never an entry that already resolves to the primary's own. Keep `tests/mirror.test.ts` covering that.
- A key of `.claude.json` that holds a credential or belongs to one login goes into `OWN_KEY` in `server/claude-profile.ts`; every other key is copied from the primary.
- Credentials are never read into settings, logs, RPC results or tests. The plugin reports a login's email only.
- Do not edit `server/vendor/`; rerun `scripts/vendor-paseo-usage.sh`. The copies are excluded from Biome and knip and carry `// @ts-nocheck`.
- The plugin id stays `multi-account` and the metadata keys stay `claudeAccount`, `antigravityAccount` and `codexAccount`: settings, each app's consent and existing sessions depend on them.
- Probe Paseo behaviour only with a throwaway daemon home or throwaway agents, never by installing, reloading or reconfiguring the user's live plugin or daemon without the user's approval.
- Server code must run under Node's type stripping (no enums or parameter properties). Client code may not import `@getpaseo/client` or `@getpaseo/protocol`, not even types; derive such types from `PluginClientContext`.
- Never commit machine-specific absolute paths. Docs describe how the plugin and Paseo behave in general; do not record anyone's local setup or run logs.
- Use Conventional Commits with one concern per commit, through ordinary `git commit` with the existing Git identity and signing configuration.

## Paseo constraints behind the design

- `agent.open.before` may change `env` and the launch `wrap`, but not metadata; it runs on every create, resume and reload. Moving a session is therefore "set the metadata key, then `reload()`".
- A launch `wrap` is the only way to add an argument: Antigravity's `--gemini_dir` has to follow `agy`, so the wrap is a `/bin/sh -c` that re-orders the command.
- A composer item mounts on a phone only while the composer's overflow sheet is open. Pills are therefore registered per agent from the plugin's own agent-list subscription, and the chip shows inline buttons on a compact layout instead of opening a dialog from the sheet.
- Client code outside React cannot use `useSettings`; the pills get the settings from the `accounts.settings` subscription, which the server feeds from `settings.subscribe`.
- Paseo's own usage sources find the login of a provider's configured launch, and a session's login only for an agent a client listed usage for by id, which the app does while the session's context details are open. For those agents Paseo sends every usage source a session-scope `discover` call with the session's launch environment. Usage-source ids are global across plugins and a usage `discover` gets no Paseo handle, so that call is the only sign that Paseo shows an added Claude or Codex account itself; the plugin's source then leaves out its own card for that account. `server/usage-sources.ts` holds the timing and its reasons.

## Commands and gates

- `npm install`: development dependencies only; there is no lockfile. Development needs Node 22.18 or newer.
- `npm run check`: formatting, lint, types, dead code and tests; CI runs the same. `npm run format` applies formatting and import order. Use `npx vitest run <file>` for narrow feedback.

Before committing, review the full diff, then run `npm run check`.
