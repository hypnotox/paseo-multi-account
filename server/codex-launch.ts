import type { PluginLaunchWrap } from "@getpaseo/plugin/server";

// Paseo compiles the plugin directly, without installing runtime packages or providing a path
// to sibling scripts. Use Python's standard TOML parser in the launch process. Only the narrow
// overrides reach argv, never the rest of the user's config. Keep the original CLI args last.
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
    prefix = str(primary / "skills/.system") + "/"
    if any(entry.keys() - {"path", "name", "enabled"} for entry in entries):
        return
    paths = {entry.get("path") for entry in entries}
    additions = []
    for entry in entries:
        path = entry.get("path", "")
        if path.startswith(prefix) and ".." not in Path(path).parts:
            local = str(home / Path(path).relative_to(primary))
            if local not in paths:
                additions.append(dict(entry, path=local))
    if additions:
        overrides.extend(["-c", "skills.config=[" + ",".join(map(table, entries + additions)) + "]"])

def hooks(state):
    if not shared("hooks.json"):
        return
    prefix = str(primary / "hooks.json") + ":"
    aliases = []
    for key, entry in state.items():
        suffix = key.removeprefix(prefix)
        if suffix == key or not re.fullmatch(r"[a-z_]+:[0-9]+:[0-9]+", suffix):
            continue
        local = str(home / "hooks.json") + ":" + suffix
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
        skills(config.get("skills", {}).get("config", []))
        hooks(config.get("hooks", {}).get("state", {}))
        bundled = ".tmp/bundled-marketplaces"
        source = bundled + "/openai-bundled"
        market = config.get("marketplaces", {}).get("openai-bundled", {})
        if market.get("source") == str(primary / source) and shared(bundled) and (home / source).is_dir():
            overrides.extend(["-c", "marketplaces.openai-bundled.source=" + quote(str(home / source))])
    except (OSError, ValueError, TypeError, AttributeError):
        print("multi-account: could not read Codex path settings", file=sys.stderr)

os.execvp(command, [command, *overrides, *args])
`;

export function codexWrap(primaryDir: string): PluginLaunchWrap {
  const start = `if command -v python3 >/dev/null; then exec python3 -I -c "$0" "$@"; fi
echo "multi-account: Codex path overrides need Python 3.11+" >&2
shift
exec "$@"`;
  return ["/bin/sh", "-c", start, launch, primaryDir];
}
