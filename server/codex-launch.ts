import type { PluginLaunchWrap } from "@getpaseo/plugin/server";

// Paseo compiles the plugin directly, without installing runtime packages or providing a path
// to sibling scripts. Use Python's standard TOML parser in the launch process. Only the narrow
// overrides reach argv, never the rest of the user's config. Preserve launcher arguments.
const launch = String.raw`
import json, os, re, sys
from pathlib import Path

primary, command, *args = sys.argv[1:]
try:
    import tomllib
except ImportError:
    print("multi-account: Codex path overrides need Python 3.11+", file=sys.stderr)
    os.execvp(command, [command, *args])

primary = Path(primary)
home = Path(os.environ["CODEX_HOME"]).resolve()
overrides = []

def shared(name):
    target = home / name
    try:
        return target.is_symlink() and target.resolve(strict=True) == (primary / name).resolve(strict=True)
    except (OSError, RuntimeError):
        return False

def quote(value):
    return json.dumps(value, ensure_ascii=False).replace("\x7f", "\\u007f")

def table(values):
    return "{" + ",".join(quote(k) + "=" + quote(v) for k, v in values.items()) + "}"

def skills(entries):
    # CLI arrays replace the entire list. Preserve name rules and unrelated paths.
    if any(entry.keys() - {"path", "name", "enabled"} for entry in entries):
        return
    paths = {entry.get("path") for entry in entries}
    additions = []
    for entry in entries:
        path = Path(entry.get("path", ""))
        if ".." in path.parts:
            continue
        for root in roots:
            if path.is_relative_to(root / "skills/.system"):
                relative = path.relative_to(root)
                local = str(home / relative)
                if local not in paths and (root == resolved or str(resolved / relative) not in paths):
                    additions.append(dict(entry, path=local))
                break
    if additions:
        overrides.extend(["-c", "skills.config=[" + ",".join(map(table, entries + additions)) + "]"])

def hooks(state):
    # The caller already verified config.toml. A separate hooks.json must pass its own check.
    files = ["config.toml"]
    if shared("hooks.json"):
        files.append("hooks.json")
    # Without CODEX_HOME Codex uses the lexical default, even if it is a symlink.
    # A resolved key may hold an approval the primary does not use.
    sources = {str(primary / name): name for name in files}
    aliases = []
    for key, entry in state.items():
        match = re.fullmatch(r"(.+)(:[a-z_]+:[0-9]+:[0-9]+)", key, re.DOTALL)
        if not match or match[1] not in sources:
            continue
        name = sources[match[1]]
        local = str(home / name) + match[2]
        if local in state:
            continue
        # Codex checks the saved digest against the current command. Never derive one here.
        values = {}
        if isinstance(entry.get("enabled"), bool):
            values["enabled"] = entry["enabled"]
        digest = entry.get("trusted_hash", "")
        if re.fullmatch(r"sha256:[0-9a-f]{64}", digest):
            values["trusted_hash"] = digest
        if values:
            aliases.append(quote(local) + "=" + table(values))
    if aliases:
        overrides.extend(["-c", "hooks.state={" + ",".join(aliases) + "}"])

if shared("config.toml"):
    try:
        with (primary / "config.toml").open("rb") as file:
            config = tomllib.load(file)
        resolved = primary.resolve(strict=True)
        roots = (resolved, primary) if resolved != primary else (primary,)
        skills(config.get("skills", {}).get("config", []))
        hooks(config.get("hooks", {}).get("state", {}))
        bundled = ".tmp/bundled-marketplaces"
        source = bundled + "/openai-bundled"
        market = config.get("marketplaces", {}).get("openai-bundled", {})
        if market.get("source") == str(primary / source) and shared(bundled) and (home / source).is_dir():
            overrides.extend(["-c", "marketplaces.openai-bundled.source=" + quote(str(home / source))])
    except (OSError, ValueError, TypeError, AttributeError):
        print("multi-account: could not read Codex path settings", file=sys.stderr)

# A configured launch may start with env or another launcher. Keep explicit Codex
# flags after our defaults. For opaque launchers only the subcommand is identifiable.
argv = [command, *args]
server = argv.index("app-server") if "app-server" in argv else len(argv)
for index, word in enumerate(argv[:server]):
    if "=" not in word and os.path.basename(word) in ("codex", "codex.exe"):
        argv[index + 1:index + 1] = overrides
        break
else:
    if server < len(argv):
        argv[server:server] = overrides
os.execvp(command, argv)
`;

export function codexWrap(primaryDir: string): PluginLaunchWrap {
  const start = `if command -v python3 >/dev/null; then exec python3 -I -c "$0" "$@"; fi
echo "multi-account: Codex path overrides need Python 3.11+" >&2
shift
exec "$@"`;
  return ["/bin/sh", "-c", start, launch, primaryDir];
}
