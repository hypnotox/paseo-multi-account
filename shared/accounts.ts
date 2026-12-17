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
  })
  .transform(withoutUndefined);
export type AddedAccount = z.infer<typeof addedAccount>;

const providerSettings = z
  .object({
    /** New sessions start on it; the primary account when the id is no longer configured. */
    defaultAccount: accountId.default(PRIMARY_ACCOUNT),
    primaryLabel: accountLabel,
    primaryColor: z.enum(COLOR_NAMES).default("orange"),
    added: z
      .array(addedAccount)
      .default([])
      .refine((added) => new Set(added.map((account) => account.id)).size === added.length, "Account ids must be unique")
      .refine((added) => new Set(added.map((account) => account.dir)).size === added.length, "Each account needs its own directory"),
  })
  .transform(withoutUndefined)
  .prefault({});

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
}

function primaryOf(settings: AccountSettings, provider: Provider): Account {
  const { primaryLabel, primaryColor } = settings[provider];
  return { id: PRIMARY_ACCOUNT, label: primaryLabel ?? null, color: primaryColor, dir: null };
}

/** The provider's accounts, the primary first. */
export function accountsOf(settings: AccountSettings, provider: Provider): Account[] {
  const added = settings[provider].added.map(({ id, label, color, dir }) => ({ id, label: label ?? null, color, dir }));
  return [primaryOf(settings, provider), ...added];
}

/** The account new sessions of the provider start on. */
export function defaultAccount(settings: AccountSettings, provider: Provider): Account {
  const { defaultAccount: id } = settings[provider];
  return accountsOf(settings, provider).find((account) => account.id === id) ?? primaryOf(settings, provider);
}

/**
 * The account a session runs on: the one recorded in its metadata while that is still configured,
 * otherwise the provider's default.
 */
export function resolveAccount(settings: AccountSettings, provider: Provider, recorded: unknown): Account {
  return accountsOf(settings, provider).find((account) => account.id === recorded) ?? defaultAccount(settings, provider);
}

/** A provider with only its primary account has nothing to pick. */
export function hasChoice(settings: AccountSettings, provider: Provider): boolean {
  return settings[provider].added.length > 0;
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
 * - `usage`: only for a signed-in Antigravity account, whose Paseo usage report is refreshed by hand. For Claude and
 *   Codex the client reads Paseo's report, which names each login "<Provider> (<email>)".
 * - `signIn`: the shell command that signs an added account in. Null for the primary or a blocked account.
 * - `blocked`: true when the account's directory conflicts with another account's and cannot be used.
 * - `issues`: directory conflicts or entries the added account cannot share with the primary. Asking mirrors
 *   an available directory again, as opening a session on the account does.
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
        blocked: z.boolean().default(false),
        issues: z.array(z.string()),
      }),
    ),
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
