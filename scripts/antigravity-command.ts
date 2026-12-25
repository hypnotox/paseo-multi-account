import { isAbsolute } from "node:path";
import { antigravityCommand } from "../server/antigravity.ts";

const [executable, extra] = process.argv.slice(2);
if (extra !== undefined || (executable !== undefined && !isAbsolute(executable))) {
  console.error("Usage: node scripts/antigravity-command.ts [<absolute path to an agy-compatible executable>]");
  process.exit(2);
}

// Print the provider setting for manual review. Never rewrite the host's config.
console.log(JSON.stringify(antigravityCommand(executable)));
