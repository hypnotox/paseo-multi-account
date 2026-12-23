import { describe, expect, it } from "vitest";
import {
  type AccountSettings,
  accountName,
  accountSettings,
  accountsOf,
  addAccount,
  CAN_SWITCH_RUNNING,
  DEFAULT_SETTINGS,
  defaultAccount,
  enabledAccountsOf,
  isLastEnabledAccount,
  labelProblem,
  newAccount,
  PRIMARY_ACCOUNT,
  removeAccount,
  resolveAccount,
  resolveDraftAccount,
  setDefaultAccount,
  showDraftChip,
  showSessionPill,
  updateAccount,
  willReenablePrimaryOnRemove,
} from "../shared/accounts.ts";

const parse = (values: unknown) => accountSettings.schema.safeParse(values);
const apply = (base: AccountSettings, provider: "claude" | "antigravity" | "codex", next: unknown): AccountSettings =>
  accountSettings.schema.parse({ ...base, [provider]: next });

/** Claude with accounts 2 and 3 added and 3 as the default; Antigravity untouched. */
const settings: AccountSettings = accountSettings.schema.parse({
  claude: {
    defaultAccount: "3",
    primaryColor: "green",
    added: [
      { id: "2", color: "blue", dir: "~/.claude2" },
      { id: "3", color: "pink", dir: "/srv/claude-three" },
    ],
  },
});

describe("settings", () => {
  it("start with only the primary account of each provider", () => {
    expect(accountsOf(DEFAULT_SETTINGS, "claude")).toEqual([
      { id: PRIMARY_ACCOUNT, color: "orange", dir: null, label: null, disabled: false },
    ]);
    expect(showDraftChip(DEFAULT_SETTINGS, "antigravity")).toBe(false);
    expect(showDraftChip(DEFAULT_SETTINGS, "codex")).toBe(false);
    expect(CAN_SWITCH_RUNNING).toEqual({ claude: true, antigravity: true, codex: false });
  });

  it("reject an added account that takes the primary's id, repeats one, or shares a directory", () => {
    const added = (...accounts: { id: string; dir: string }[]) => ({
      claude: { added: accounts.map((account) => ({ ...account, color: "blue" })) },
    });
    expect(parse(added({ id: "1", dir: "~/.claude2" })).success).toBe(false);
    expect(parse(added({ id: "2", dir: "~/.claude2" }, { id: "2", dir: "~/.claude3" })).success).toBe(false);
    expect(parse(added({ id: "2", dir: "~/.claude2" }, { id: "3", dir: "~/.claude2" })).success).toBe(false);
    expect(parse(added({ id: "2", dir: "~/.claude2" }, { id: "3", dir: "~/.claude3" })).success).toBe(true);
  });

  it("reject a directory that is neither absolute nor under the home directory", () => {
    for (const dir of ["claude2", "./claude2", "~", ""]) {
      expect(parse({ claude: { added: [{ id: "2", color: "blue", dir }] } }).success).toBe(false);
    }
  });

  it("omit disabled flags when false so stored settings remain minimal plain JSON", () => {
    const parsed = parse({
      claude: {
        primaryDisabled: false,
        added: [{ id: "2", color: "blue", dir: "~/.claude2", disabled: false }],
      },
    });
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.claude).not.toHaveProperty("primaryDisabled");
    expect(parsed.data.claude.added[0]).not.toHaveProperty("disabled");
    expect(JSON.parse(JSON.stringify(parsed.data))).toStrictEqual(parsed.data);
  });
});

describe("accounts", () => {
  it("list the primary first, then the added ones", () => {
    expect(accountsOf(settings, "claude").map((account) => account.id)).toEqual(["1", "2", "3"]);
    expect(accountsOf(settings, "claude")[0]).toEqual({ id: "1", color: "green", dir: null, label: null, disabled: false });
  });

  it("resolve a session to its recorded account, or to the default without a usable record", () => {
    expect(resolveAccount(settings, "claude", "2")?.dir).toBe("~/.claude2");
    expect(resolveAccount(settings, "claude", "1")?.dir).toBeNull();
    // Never recorded, and recorded on an account that was removed since.
    expect(resolveAccount(settings, "claude", undefined)?.id).toBe("3");
    expect(resolveAccount(settings, "claude", "7")?.id).toBe("3");
  });

  it("default to the primary when the configured default was removed", () => {
    const removed: AccountSettings = { ...settings, claude: { ...settings.claude, added: [] } };
    expect(defaultAccount(removed, "claude")?.id).toBe(PRIMARY_ACCOUNT);
  });

  it("propose the lowest free number with an unused colour and a sibling directory", () => {
    expect(newAccount(DEFAULT_SETTINGS, "claude")).toEqual({ id: "2", color: "blue", dir: "~/.claude2" });
    expect(newAccount(settings, "claude")).toEqual({ id: "4", color: "purple", dir: "~/.claude4" });
    expect(newAccount(DEFAULT_SETTINGS, "antigravity").dir).toBe("~/.gemini2");
    expect(newAccount(DEFAULT_SETTINGS, "codex").dir).toBe("~/.codex2");
    const gap: AccountSettings = { ...settings, claude: { ...settings.claude, added: settings.claude.added.slice(1) } };
    expect(newAccount(gap, "claude").id).toBe("2");
  });
});

describe("disabled accounts", () => {
  it("keeps existing recorded sessions on a disabled account while routing drafts and new sessions to an enabled account", () => {
    const disabledTwo = apply(settings, "claude", updateAccount(settings, "claude", "2", { label: "", color: "blue", disabled: true }));
    expect(enabledAccountsOf(disabledTwo, "claude").map((a) => a.id)).toEqual(["1", "3"]);
    expect(resolveAccount(disabledTwo, "claude", "2")).toMatchObject({ id: "2", disabled: true });
    expect(resolveDraftAccount(disabledTwo, "claude", "2")).toMatchObject({ id: "3", disabled: false });
    expect(resolveDraftAccount(disabledTwo, "claude", "1")).toMatchObject({ id: "1", disabled: false });
  });

  it("returns null from resolvers when every account is disabled unless an existing session matches a recorded account", () => {
    const allDisabled = accountSettings.schema.parse({
      claude: {
        primaryDisabled: true,
        added: [{ id: "2", color: "blue", dir: "~/.claude2", disabled: true }],
      },
    });
    expect(defaultAccount(allDisabled, "claude")).toBeNull();
    expect(resolveDraftAccount(allDisabled, "claude", "2")).toBeNull();
    expect(resolveAccount(allDisabled, "claude", null)).toBeNull();
    expect(resolveAccount(allDisabled, "claude", "9")).toBeNull();
    expect(resolveAccount(allDisabled, "claude", "1")).toMatchObject({ id: "1", disabled: true });
    expect(resolveAccount(allDisabled, "claude", "2")).toMatchObject({ id: "2", disabled: true });
  });

  it("permanently reassigns the default account when disabling or removing the current default", () => {
    // Account 3 is default; disabling 3 moves default to 1 (first remaining enabled).
    const disabledThree = apply(settings, "claude", updateAccount(settings, "claude", "3", { label: "", color: "pink", disabled: true }));
    expect(disabledThree.claude.defaultAccount).toBe("1");
    // Re-enabling 3 keeps 1 as default.
    const reenabledThree = apply(
      disabledThree,
      "claude",
      updateAccount(disabledThree, "claude", "3", { label: "", color: "pink", disabled: false }),
    );
    expect(reenabledThree.claude.defaultAccount).toBe("1");

    // Disabling primary when it is default moves default to account 2.
    const disabledPrimary = apply(
      disabledThree,
      "claude",
      updateAccount(disabledThree, "claude", "1", { label: "", color: "green", disabled: true }),
    );
    expect(disabledPrimary.claude.defaultAccount).toBe("2");
    expect(isLastEnabledAccount(disabledPrimary, "claude", "2")).toBe(true);

    // Removing the only enabled added account re-enables Account 1 as default.
    expect(willReenablePrimaryOnRemove(disabledPrimary, "claude", "2")).toBe(true);
    const afterRemove = apply(disabledPrimary, "claude", removeAccount(disabledPrimary, "claude", "2"));
    expect(afterRemove.claude.primaryDisabled).toBeUndefined();
    expect(afterRemove.claude.defaultAccount).toBe("1");
    expect(enabledAccountsOf(afterRemove, "claude").map((a) => a.id)).toEqual(["1"]);
  });

  it("refuses to make a disabled account the default and preserves enabled default on add", () => {
    const disabledTwo = apply(settings, "claude", updateAccount(settings, "claude", "2", { label: "", color: "blue", disabled: true }));
    const unchanged = apply(disabledTwo, "claude", setDefaultAccount(disabledTwo, "claude", "2"));
    expect(unchanged.claude.defaultAccount).toBe("3");
    const changed = apply(disabledTwo, "claude", setDefaultAccount(disabledTwo, "claude", "1"));
    expect(changed.claude.defaultAccount).toBe("1");
    const withFour = apply(changed, "claude", addAccount(changed, "claude", { id: "4", color: "purple", dir: "~/.claude4" }));
    expect(withFour.claude.defaultAccount).toBe("1");
    expect(withFour.claude.added.map((a) => a.id)).toEqual(["2", "3", "4"]);
  });

  it("keeps showing draft chip and session pill when one non-primary account is enabled or a session runs on a disabled account", () => {
    // Only primary enabled + disabled added account: hide draft chip and primary pill, show pill for session on disabled 2.
    const onlyPrimaryEnabled = accountSettings.schema.parse({
      claude: { added: [{ id: "2", color: "blue", dir: "~/.claude2", disabled: true }] },
    });
    expect(showDraftChip(onlyPrimaryEnabled, "claude")).toBe(false);
    const [primary, disabledTwo] = accountsOf(onlyPrimaryEnabled, "claude");
    expect(primary && showSessionPill(onlyPrimaryEnabled, "claude", primary)).toBe(false);
    expect(disabledTwo && showSessionPill(onlyPrimaryEnabled, "claude", disabledTwo)).toBe(true);

    // Only added account 2 enabled (primary disabled): keep showing draft chip and both pills.
    const onlyAddedEnabled = accountSettings.schema.parse({
      claude: {
        primaryDisabled: true,
        defaultAccount: "2",
        added: [{ id: "2", color: "blue", dir: "~/.claude2" }],
      },
    });
    expect(showDraftChip(onlyAddedEnabled, "claude")).toBe(true);
    const [disabledPrimary, enabledTwo] = accountsOf(onlyAddedEnabled, "claude");
    expect(disabledPrimary && showSessionPill(onlyAddedEnabled, "claude", disabledPrimary)).toBe(true);
    expect(enabledTwo && showSessionPill(onlyAddedEnabled, "claude", enabledTwo)).toBe(true);
  });
});

describe("labels", () => {
  /** Claude's primary account and its account 2, each with the given label when one is passed. */
  const labelled = (primaryLabel?: string, label?: string) =>
    parse({
      claude: {
        ...(primaryLabel === undefined ? {} : { primaryLabel }),
        added: [{ id: "2", color: "blue", dir: "~/.claude2", ...(label === undefined ? {} : { label }) }],
      },
    });
  const names = (values: AccountSettings) => accountsOf(values, "claude").map(accountName);

  it("are optional: an account without one is named by its number", () => {
    // `settings` is a document from before labels existed.
    expect(accountsOf(settings, "claude").map((account) => account.label)).toEqual([null, null, null]);
    expect(names(settings)).toEqual(["Account 1", "Account 2", "Account 3"]);
  });

  it("name the primary and the added accounts, trimmed", () => {
    const parsed = labelled("  Personal ", " Work\t");
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(accountsOf(parsed.data, "claude").map((account) => account.label)).toEqual(["Personal", "Work"]);
    expect(names(parsed.data)).toEqual(["Personal", "Work"]);
    const resolved = resolveAccount(parsed.data, "claude", "2");
    const fallback = defaultAccount(parsed.data, "claude");
    expect(resolved ? accountName(resolved) : null).toBe("Work");
    expect(fallback ? accountName(fallback) : null).toBe("Personal");
    // The other provider's accounts keep their own names.
    expect(accountsOf(parsed.data, "antigravity").map(accountName)).toEqual(["Account 1"]);
  });

  it("mean none when empty or blank, and are then not stored", () => {
    for (const blank of ["", "   ", "\n\t"]) {
      const parsed = labelled(blank, blank);
      expect(parsed.success).toBe(true);
      if (!parsed.success) return;
      expect(parsed.data.claude).not.toHaveProperty("primaryLabel");
      expect(parsed.data.claude.added[0]).not.toHaveProperty("label");
      // Paseo keeps parsed settings only when they are plain JSON, which has no undefined value.
      expect(JSON.parse(JSON.stringify(parsed.data))).toStrictEqual(parsed.data);
      expect(names(parsed.data)).toEqual(["Account 1", "Account 2"]);
    }
  });

  it("have at most 24 characters after trimming", () => {
    const longest = "x".repeat(24);
    expect(labelled(longest, `  ${longest}  `).success).toBe(true);
    expect(labelled(`${longest}x`).success).toBe(false);
    expect(labelled(undefined, `${longest}x`).success).toBe(false);
  });

  it("report why a typed label cannot be saved, by the settings' own rule", () => {
    const longest = "x".repeat(24);
    for (const text of ["", "  ", "Work", "Work ", ` ${longest} `]) expect(labelProblem(text)).toBeNull();
    const problem = labelProblem(`${longest}x`);
    expect(problem).toBe("A label has at most 24 characters");
    // The same text is refused, with the same message, when it is saved.
    const refused = labelled(`${longest}x`);
    expect(refused.success ? null : refused.error.issues[0]?.message).toBe(problem);
  });

  it("need not be unique", () => {
    expect(labelled("Work", "Work").success).toBe(true);
  });

  it("are not proposed for a new account", () => {
    const parsed = labelled("Personal", "Work");
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(newAccount(parsed.data, "claude")).toStrictEqual({ id: "3", color: "green", dir: "~/.claude3" });
  });
});
