#!/usr/bin/env bash
# Copies Paseo's built-in Claude, Antigravity and Codex usage-source code into server/vendor/, so
# the plugin reports added accounts with the code Paseo uses for the primary one. Paseo builds a
# plugin only from its own folder, so that code cannot be imported from the install.
#
# Usage: scripts/vendor-paseo-usage.sh [builtin-plugins directory]
# Without an argument, the directory is found beside the `paseo` command of a desktop or tarball
# install (<install>/resources/bin/paseo). Run it after a Paseo update, then `npm run check`.
set -euo pipefail

if [ $# -ge 1 ]; then
    src=$1
else
    paseo=$(command -v paseo) || { echo "paseo is not on PATH; pass the builtin-plugins directory" >&2; exit 1; }
    src=$(dirname "$(readlink -f "$paseo")")/../builtin-plugins
fi
[ -d "$src/claude-usage-source" ] && [ -d "$src/antigravity-provider" ] && [ -d "$src/codex-usage-source" ] || {
    echo "$src does not hold Paseo's built-in plugins; pass their directory" >&2; exit 1; }

dest=$(cd "$(dirname "$0")/.." && pwd)/server/vendor
version=$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$src/package.json" | head -n 1)
version=${version:-unknown}

# LICENSE (Paseo's Apache-2.0 text) stays; everything copied is replaced.
rm -rf "$dest/claude" "$dest/antigravity" "$dest/codex"
mkdir -p "$dest/claude/server" "$dest/claude/shared" "$dest/antigravity" "$dest/codex/server" "$dest/codex/shared"

# The copies are not held to this repository's stricter compiler options.
copy() {
    {
        echo "// @ts-nocheck"
        echo "// Copied from Paseo $version (Apache-2.0, see server/vendor/LICENSE) by scripts/vendor-paseo-usage.sh,"
        echo "// which added these three lines. Do not edit; rerun the script."
        cat "$1"
    } > "$2"
}
for name in usage stores rate-limit; do
    copy "$src/claude-usage-source/server/$name.ts" "$dest/claude/server/$name.ts"
done
copy "$src/claude-usage-source/shared/input.ts" "$dest/claude/shared/input.ts"
copy "$src/antigravity-provider/server/usage.ts" "$dest/antigravity/usage.ts"
for name in usage stores; do
    copy "$src/codex-usage-source/server/$name.ts" "$dest/codex/server/$name.ts"
done
copy "$src/codex-usage-source/shared/input.ts" "$dest/codex/shared/input.ts"
cp "$src/claude-usage-source/icon.svg" "$dest/claude/icon.svg"
cp "$src/antigravity-provider/icon.svg" "$dest/antigravity/icon.svg"
cp "$src/codex-usage-source/icon.svg" "$dest/codex/icon.svg"

printf 'Paseo %s: claude-usage-source, antigravity-provider and codex-usage-source from its builtin-plugins.\n' "$version" > "$dest/SOURCE"
echo "Vendored Paseo $version usage sources into $dest"
