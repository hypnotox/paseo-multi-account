import { describe, expect, it } from "vitest";
import {
  type AccountSettings,
  accountSettings,
  accountsOf,
  DEFAULT_SETTINGS,
  defaultAccount,
  hasChoice,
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
    expect(accountsOf(DEFAULT_SETTINGS, "claude")).toEqual([{ id: PRIMARY_ACCOUNT, color: "orange", dir: null }]);
    expect(hasChoice(DEFAULT_SETTINGS, "antigravity")).toBe(false);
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
    expect(accountsOf(settings, "claude")[0]).toEqual({ id: "1", color: "green", dir: null });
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
    const gap: AccountSettings = { ...settings, claude: { ...settings.claude, added: settings.claude.added.slice(1) } };
    expect(newAccount(gap, "claude").id).toBe("2");
  });
});
