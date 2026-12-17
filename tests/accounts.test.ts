import { describe, expect, it } from "vitest";
import {
  type AccountSettings,
  accountName,
  accountSettings,
  accountsOf,
  CAN_SWITCH_RUNNING,
  DEFAULT_SETTINGS,
  defaultAccount,
  hasChoice,
  labelProblem,
  newAccount,
  PRIMARY_ACCOUNT,
  resolveAccount,
} from "../shared/accounts.ts";

const parse = (values: unknown) => accountSettings.schema.safeParse(values);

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
    expect(accountsOf(DEFAULT_SETTINGS, "claude")).toEqual([{ id: PRIMARY_ACCOUNT, color: "orange", dir: null, label: null }]);
    expect(hasChoice(DEFAULT_SETTINGS, "antigravity")).toBe(false);
    expect(hasChoice(DEFAULT_SETTINGS, "codex")).toBe(false);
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
});

describe("accounts", () => {
  it("list the primary first, then the added ones", () => {
    expect(accountsOf(settings, "claude").map((account) => account.id)).toEqual(["1", "2", "3"]);
    expect(accountsOf(settings, "claude")[0]).toEqual({ id: "1", color: "green", dir: null, label: null });
  });

  it("resolve a session to its recorded account, or to the default without a usable record", () => {
    expect(resolveAccount(settings, "claude", "2").dir).toBe("~/.claude2");
    expect(resolveAccount(settings, "claude", "1").dir).toBeNull();
    // Never recorded, and recorded on an account that was removed since.
    expect(resolveAccount(settings, "claude", undefined).id).toBe("3");
    expect(resolveAccount(settings, "claude", "7").id).toBe("3");
  });

  it("default to the primary when the configured default was removed", () => {
    const removed: AccountSettings = { ...settings, claude: { ...settings.claude, added: [] } };
    expect(defaultAccount(removed, "claude").id).toBe(PRIMARY_ACCOUNT);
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
    expect(accountName(resolveAccount(parsed.data, "claude", "2"))).toBe("Work");
    expect(accountName(defaultAccount(parsed.data, "claude"))).toBe("Personal");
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
