// Mirrors a provider's primary account into an added account's directory from a terminal, the way
// the plugin does when a session opens on the account. Runs on Node 22.18 or newer without
// installed dependencies:
//
//   node scripts/mirror.ts <claude|antigravity> <account directory>
//
// Prints what could not be shared and exits 1 in that case.
import { homedir } from "node:os";
import { resolve } from "node:path";
import { antigravityHarness } from "../server/antigravity.ts";
import { claudeHarness } from "../server/claude.ts";
import { expandHome } from "../server/harness.ts";

const [provider, dir] = process.argv.slice(2);
const harnesses = { claude: claudeHarness, antigravity: antigravityHarness };
if (!dir || (provider !== "claude" && provider !== "antigravity")) {
  console.error("Usage: node scripts/mirror.ts <claude|antigravity> <account directory>");
  process.exit(2);
}

const home = homedir();
const issues = await harnesses[provider](home).mirror(resolve(expandHome(dir, home)));
for (const issue of issues) console.error(issue);
process.exit(issues.length > 0 ? 1 : 0);
