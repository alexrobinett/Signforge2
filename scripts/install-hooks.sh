#!/bin/sh
# package.json's `prepare`: copy .githooks into this clone's own hooks folder and point git at that folder. Hooks
# then change only when someone installs on a tree they trust, never because a branch was checked out. Outside a git
# clone, or when this package is not the clone's root, there is nothing to install.
set -eu
top=$(git rev-parse --show-toplevel 2>/dev/null) || exit 0
# -ef, not a string comparison: on macOS the same folder can be spelled in another case.
[ "$top" -ef . ] || exit 0
common=$(cd "$(git rev-parse --git-common-dir)" && pwd -P)
hooks="$common/hooks"
mkdir -p "$hooks"
for hook in .githooks/*; do
  cp "$hook" "$hooks/"
  chmod +x "$hooks/${hook##*/}"
done

# Clones installed before this script pointed core.hooksPath at the tracked .githooks; exit 5 means it was unset.
git config --local --unset-all core.hooksPath || [ $? -eq 5 ]
# A `pnpm install` on a branch from before this script sets core.hooksPath to .githooks again, in the [core] section.
# A value from an include at the end of the config file comes later and wins, so that cannot re-arm the tree's hooks.
git config --file "$common/hooks.config" core.hooksPath "$hooks"
git config --local --get-all include.path | grep -qxF hooks.config || printf '[include]\n\tpath = hooks.config\n' >> "$common/config"

effective=$(cd "$(git rev-parse --git-path hooks)" 2>/dev/null && pwd -P) || effective=
[ "$effective" = "$hooks" ] || echo "warning: git runs hooks from ${effective:-a missing folder}, not $hooks: a hooksPath set outside this clone's config wins" >&2
