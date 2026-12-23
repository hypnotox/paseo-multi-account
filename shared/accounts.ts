import { defineRpc, defineSettings, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

/** Paseo providers whose login the plugin picks per session. */
export const PROVIDERS = ["claude", "antigravity", "codex"] as const;
export type Provider = (typeof PROVIDERS)[number];

export const PROVIDER_LABEL: Record<Provider, string> = {
  claude: "Claude",
  antigravity: "Antigravity",
  codex: "Codex",
};

/** Whether a running session of the provider can move to another account by reloading. */
export const CAN_SWITCH_RUNNING: Record<Provider, boolean> = {
  claude: true,
  antigravity: true,
  codex: false,
};

export function isAccountProvider(provider: string | null | undefined): provider is Provider {
  return provider === "claude" || provider === "antigravity" || provider === "codex";
}

/** Account colours: mid-tone hues that read on light and dark themes. */
export const COLORS = {
  orange: { label: "Orange", hex: "#E8784F" },
  amber: { label: "Amber", hex: "#E5A00D" },
  green: { label: "Green", hex: "#2FB36B" },
  teal: { label: "Teal", hex: "#14A8A0" },
  blue: { label: "Blue", hex: "#4C8DF6" },
  purple: { label: "Purple", hex: "#A66CF0" },
  pink: { label: "Pink", hex: "#E5609E" },
} as const;
export type ColorName = keyof typeof COLORS;
export const COLOR_NAMES = Object.keys(COLORS) as [ColorName, ...ColorName[]];

/**
 * The id of every provider's primary account: the harness's own login in its default directory.
 * It always exists, and the added accounts mirror it.
 */
export const PRIMARY_ACCOUNT = "1";

/** Account ids are the numbers the apps show for an account without a label: "Account 2". */
const accountId = z.string().regex(/^[1-9][0-9]*$/);

/** The longest label, in characters. */
export const LABEL_MAX_LENGTH = 24;

/**
 * The name the user gives an account, such as "Work". Labels need not be unique. A blank one means
 * no label: it parses to none, and `withoutUndefined` on the object then drops the key, so a stored
 * label is never empty.
 */
const accountLabel = z
  .string()
  .trim()
  .max(LABEL_MAX_LENGTH, `A label has at most ${LABEL_MAX_LENGTH} characters`)
  .transform((label) => (label === "" ? undefined : label))
  .optional();

/** Why the text cannot be an account's label, in the words a save of it is refused with; null when it can. */
export function labelProblem(text: string): string | null {
  const parsed = accountLabel.safeParse(text);
  return parsed.success ? null : (parsed.error.issues[0]?.message ?? "Invalid label.");
}

/** False parses to undefined so `withoutUndefined` omits it from stored settings. */
const disabledFlag = z
  .boolean()
  .transform((disabled) => (disabled ? true : undefined))
  .optional();

/** Drops the keys without a value: Paseo keeps parsed settings only as plain JSON, which has no `undefined`. */
function withoutUndefined<Values extends object>(values: Values): Values {
  // Only an optional key parses to undefined, so the object without it is still a `Values`.
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)) as Values;
}

const addedAccount = z
  .object({
    id: accountId.refine((id) => id !== PRIMARY_ACCOUNT, "The primary account's id is taken"),
    label: accountLabel,
    color: z.enum(COLOR_NAMES),
    /** The account's own directory on the host, absolute or under the home directory as `~/…`. */
    dir: z
      .string()
      .trim()
      .regex(/^(~\/|\/)./, "Use an absolute path or one that starts with ~/"),
    disabled: disabledFlag,
  })
  .transform(withoutUndefined);
export type AddedAccount = z.infer<typeof addedAccount>;

const providerSettings = z
  .object({
    /** New sessions start on it; falls back to the first enabled account when missing or disabled. */
    defaultAccount: accountId.default(PRIMARY_ACCOUNT),
    primaryLabel: accountLabel,
    primaryColor: z.enum(COLOR_NAMES).default("orange"),
    primaryDisabled: disabledFlag,
    added: z
      .array(addedAccount)
      .default([])
      .refine((added) => new Set(added.map((account) => account.id)).size === added.length, "Account ids must be unique")
      .refine((added) => new Set(added.map((account) => account.dir)).size === added.length, "Each account needs its own directory"),
  })
  .transform(withoutUndefined)
  .prefault({});

export type ProviderSettingsInput = NonNullable<z.input<typeof providerSettings>>;

export const accountSettings = defineSettings({
  id: "accounts",
  scope: "host",
  version: 1,
  schema: z.object({ claude: providerSettings, antigravity: providerSettings, codex: providerSettings }),
});
export type AccountSettings = z.infer<typeof accountSettings.schema>;

/** Settings before they load, or when the stored document is invalid: only the primary accounts. */
export const DEFAULT_SETTINGS: AccountSettings = accountSettings.schema.parse({});

/** One login of a provider. */
export interface Account {
  readonly id: string;
  /** The name the user gave the account; null when it has none. */
  readonly label: string | null;
  readonly color: ColorName;
  /** The account's own directory as configured; null for the primary account. */
  readonly dir: string | null;
  readonly disabled: boolean;
}

function primaryOf(settings: AccountSettings, provider: Provider): Account {
  const { primaryLabel, primaryColor, primaryDisabled } = settings[provider];
  return { id: PRIMARY_ACCOUNT, label: primaryLabel ?? null, color: primaryColor, dir: null, disabled: primaryDisabled === true };
}

/** The provider's accounts, the primary first. */
export function accountsOf(settings: AccountSettings, provider: Provider): Account[] {
  const added = settings[provider].added.map(({ id, label, color, dir, disabled }) => ({
    id,
    label: label ?? null,
    color,
    dir,
    disabled: disabled === true,
  }));
  return [primaryOf(settings, provider), ...added];
}

/** The provider's enabled accounts, the primary first when enabled. */
export function enabledAccountsOf(settings: AccountSettings, provider: Provider): Account[] {
  return accountsOf(settings, provider).filter((account) => !account.disabled);
}

/** The enabled account new sessions of the provider start on, or null when none are enabled. */
export function defaultAccount(settings: AccountSettings, provider: Provider): Account | null {
  const enabled = enabledAccountsOf(settings, provider);
  const { defaultAccount: id } = settings[provider];
  return enabled.find((account) => account.id === id) ?? enabled[0] ?? null;
}

/**
 * The account an existing session runs on: the one recorded in its metadata while that is still
 * configured (even when soft-disabled), otherwise the provider's enabled default, or null when
 * none are enabled.
 */
export function resolveAccount(settings: AccountSettings, provider: Provider, recorded: unknown): Account | null {
  return accountsOf(settings, provider).find((account) => account.id === recorded) ?? defaultAccount(settings, provider);
}

/**
 * The account a new session or draft starts on: the recorded account only while it is still
 * enabled, otherwise the provider's enabled default, or null when none are enabled.
 */
export function resolveDraftAccount(settings: AccountSettings, provider: Provider, recorded: unknown): Account | null {
  return enabledAccountsOf(settings, provider).find((account) => account.id === recorded) ?? defaultAccount(settings, provider);
}

/**
 * Show the draft composer chip when the user has a choice of enabled accounts, or when the single
 * enabled account is an added account rather than the primary.
 */
export function showDraftChip(settings: AccountSettings, provider: Provider): boolean {
  const enabled = enabledAccountsOf(settings, provider);
  return enabled.length > 1 || (enabled.length === 1 && enabled[0]?.id !== PRIMARY_ACCOUNT);
}

/**
 * Show the running-session pill when the draft chip would show, or when the session runs on a
 * disabled or non-primary account so the user sees its login and can move it.
 */
export function showSessionPill(settings: AccountSettings, provider: Provider, account: Account): boolean {
  return showDraftChip(settings, provider) || account.disabled || account.id !== PRIMARY_ACCOUNT;
}

/** True when `id` is the only enabled account of the provider. */
export function isLastEnabledAccount(settings: AccountSettings, provider: Provider, id: string): boolean {
  const enabled = enabledAccountsOf(settings, provider);
  return enabled.length === 1 && enabled[0]?.id === id;
}

/** True when removing added account `id` would leave no enabled account, so account 1 re-enables. */
export function willReenablePrimaryOnRemove(settings: AccountSettings, provider: Provider, id: string): boolean {
  return id !== PRIMARY_ACCOUNT && isLastEnabledAccount(settings, provider, id);
}

function enabledIdsOf(input: ProviderSettingsInput): string[] {
  const ids: string[] = [];
  if (!input.primaryDisabled) ids.push(PRIMARY_ACCOUNT);
  for (const account of input.added ?? []) {
    if (!account.disabled) ids.push(account.id);
  }
  return ids;
}

function withReconciledDefault(input: ProviderSettingsInput, preferred: string): ProviderSettingsInput {
  const enabled = enabledIdsOf(input);
  const nextDefault = enabled.includes(preferred) ? preferred : (enabled[0] ?? PRIMARY_ACCOUNT);
  return { ...input, defaultAccount: nextDefault };
}

/** Appends a new added account to the provider's settings and preserves a valid enabled default. */
export function addAccount(settings: AccountSettings, provider: Provider, account: AddedAccount): ProviderSettingsInput {
  const current = settings[provider];
  const next: ProviderSettingsInput = { ...current, added: [...current.added, account] };
  return withReconciledDefault(next, current.defaultAccount);
}

/**
 * Updates an account's label, colour and disabled state, permanently reassigning `defaultAccount`
 * to the first remaining enabled account when disabling the current default.
 */
export function updateAccount(
  settings: AccountSettings,
  provider: Provider,
  id: string,
  changes: { label: string; color: ColorName; disabled: boolean },
): ProviderSettingsInput {
  const current = settings[provider];
  const next: ProviderSettingsInput =
    id === PRIMARY_ACCOUNT
      ? { ...current, primaryLabel: changes.label, primaryColor: changes.color, primaryDisabled: changes.disabled }
      : {
          ...current,
          added: current.added.map((entry) =>
            entry.id === id ? { ...entry, label: changes.label, color: changes.color, disabled: changes.disabled } : entry,
          ),
        };
  return withReconciledDefault(next, current.defaultAccount);
}

/**
 * Removes an added account from the provider's settings. If it was the only enabled account,
 * account 1 is re-enabled so the provider never lands in a zero-enabled state.
 */
export function removeAccount(settings: AccountSettings, provider: Provider, id: string): ProviderSettingsInput {
  const current = settings[provider];
  const added = current.added.filter((entry) => entry.id !== id);
  const reenablePrimary = willReenablePrimaryOnRemove(settings, provider, id);
  const next: ProviderSettingsInput = {
    ...current,
    added,
    ...(reenablePrimary ? { primaryDisabled: false } : {}),
  };
  return withReconciledDefault(next, current.defaultAccount);
}

/** Sets the provider's default account when `id` names an enabled account. */
export function setDefaultAccount(settings: AccountSettings, provider: Provider, id: string): ProviderSettingsInput {
  const current = settings[provider];
  const enabled = enabledAccountsOf(settings, provider).some((account) => account.id === id);
  return withReconciledDefault(current, enabled ? id : current.defaultAccount);
}

/**
 * The name the apps show for an account: its label, or "Account 2" by its number without one.
 * The only place that names an account.
 */
export function accountName(account: Pick<Account, "id" | "label">): string {
  return account.label ?? `Account ${account.id}`;
}

export function accountColor(account: Account): string {
  return COLORS[account.color].hex;
}

/** Where the provider's harness keeps its data by default; a new account gets a sibling of it. */
const DEFAULT_DIR_PREFIX: Record<Provider, string> = {
  claude: "~/.claude",
  antigravity: "~/.gemini",
  codex: "~/.codex",
};

/** Colours for new accounts, most distinct from the primary's default orange first. */
const NEW_ACCOUNT_COLORS: readonly ColorName[] = ["blue", "green", "purple", "teal", "pink", "amber", "orange"];

/**
 * A new added account for the provider: the lowest free number, a colour none of its accounts
 * uses yet, and a directory beside the harness's own, such as `~/.claude2`. It has no label.
 */
export function newAccount(settings: AccountSettings, provider: Provider): AddedAccount {
  const accounts = accountsOf(settings, provider);
  const ids = new Set(accounts.map((account) => account.id));
  let number = 2;
  while (ids.has(String(number))) number += 1;
  const used = new Set(accounts.map((account) => account.color));
  const color = NEW_ACCOUNT_COLORS.find((name) => !used.has(name)) ?? "blue";
  return { id: String(number), color, dir: `${DEFAULT_DIR_PREFIX[provider]}${number}` };
}

const tone = z.enum(["default", "warning", "danger", "ok"]);
const usageWindow = z.object({
  label: z.string(),
  usedPct: z.number().nullable(),
  resetsAt: z.string().nullable(),
  tone,
});
export type UsageWindow = z.infer<typeof usageWindow>;

const accountUsage = z.object({ windows: z.array(usageWindow), error: z.string().nullable() });
export type AccountUsage = z.infer<typeof accountUsage>;

/**
 * What the host knows about each configured account of a provider.
 * - `email`: the signed-in login; null when signed out or unknown.
 * - `usage`: only for a signed-in enabled Antigravity account, whose Paseo usage report is refreshed by hand. For
 *   Claude and Codex the client reads Paseo's report, which names each login "<Provider> (<email>)".
 * - `signIn`: the shell command that signs the account in (primary or added). Null for a blocked account.
 * - `launch`: the shell command that launches the harness on the account (primary or added). Null for a blocked account.
 * - `blocked`: true when the account's directory conflicts with another account's and cannot be used.
 * - `issues`: directory conflicts or entries the added account cannot share with the primary. Asking mirrors
 *   an available enabled directory again, as opening a session on the account does.
 */
export const accountInfoRpc = defineRpc({
  name: "accounts.info",
  input: z.object({
    provider: z.enum(PROVIDERS),
    /** False leaves `usage` out, for callers that do not show it: fetching it is slow. */
    withUsage: z.boolean(),
  }),
  output: z.object({
    accounts: z.array(
      z.object({
        id: z.string(),
        email: z.string().nullable(),
        usage: accountUsage.optional(),
        signIn: z.string().nullable(),
        launch: z.string().nullable(),
        blocked: z.boolean().default(false),
        issues: z.array(z.string()),
      }),
    ),
  }),
});

/**
 * Safely deletes a removed added account's directory on the host after it has been removed from
 * settings. The server resolves the directory from its own record of removed accounts and refuses
 * if the account is still configured, in use by a live session, or overlaps another directory.
 */
export const cleanupAccountRpc = defineRpc({
  name: "accounts.cleanup",
  input: z.object({
    provider: z.enum(PROVIDERS),
    accountId: accountId.refine((id) => id !== PRIMARY_ACCOUNT, "The primary account's directory cannot be removed"),
  }),
  output: z.object({
    removed: z.boolean(),
  }),
});

/**
 * The settings as the host has them: once on subscribe, then after every change. For client code
 * outside React, which cannot use the settings hook.
 */
export const accountSettingsFeed = defineSubscription({
  name: "accounts.settings",
  input: z.object({}),
  event: accountSettings.schema,
});

/** Agent metadata key holding the id of the account the session should use, per provider. */
export const ACCOUNT_KEY: Record<Provider, string> = {
  claude: "claudeAccount",
  antigravity: "antigravityAccount",
  codex: "codexAccount",
};

/** The account id recorded on a session, if any. It may name an account that was removed since. */
export function recordedAccount(metadata: Readonly<Record<string, unknown>> | undefined, provider: Provider): string | null {
  const value = metadata?.[ACCOUNT_KEY[provider]];
  return typeof value === "string" ? value : null;
}

/** The id of the plugin's usage source for added Claude accounts; Paseo's own is "claude". */
export const CLAUDE_USAGE_SOURCE = "multi-account-claude";

/** The id of the plugin's usage source for added Codex accounts; Paseo's own is "codex". */
export const CODEX_USAGE_SOURCE = "multi-account-codex";
