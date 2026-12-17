// Mirrors a provider's primary account into an added account's directory from a terminal, the way
// the plugin does when a session opens on the account. Runs on Node 22.18 or newer without
// installed dependencies:
//
//   node scripts/mirror.ts <claude|antigravity|codex> <account directory>
//
// Prints what could not be shared and exits 1 in that case.
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { antigravityHarness } from "../server/antigravity.ts";
import { claudeHarness } from "../server/claude.ts";
import { codexHarness } from "../server/codex.ts";
import { expandHome } from "../server/harness.ts";

const [provider, dir, separator, ...args] = process.argv.slice(2);
const harnesses = { claude: claudeHarness, antigravity: antigravityHarness, codex: codexHarness };
if (
  !dir ||
  (separator !== undefined && (provider !== "codex" || separator !== "--")) ||
  (provider !== "claude" && provider !== "antigravity" && provider !== "codex")
) {
  console.error("Usage: node scripts/mirror.ts <claude|antigravity|codex> <account directory> [-- <codex args...>]");
  process.exit(2);
}

const home = homedir();
const harness = harnesses[provider](home);
const account = resolve(expandHome(dir, home));
const issues = await harness.mirror(account);
for (const issue of issues) console.error(issue);
if (issues.length) process.exit(1);
if (separator === "--") {
  const { env, wrap } = harness.launch(process.env as Record<string, string>, account, [account]);
  const [command, ...argv] = [...(wrap ?? []), "codex", ...args] as [string, ...string[]];
  // Replace Node so signals from the caller reach the app-server directly.
  if (process.execve && wrap) process.execve(command, [command, ...argv], env);
  const result = spawnSync(command, argv, { env, stdio: "inherit" });
  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
}
