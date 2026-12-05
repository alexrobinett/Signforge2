#!/bin/sh
# package.json's `prepare`: copy .githooks into this clone's own hooks folder and stop git reading hooks from
# the tree. Hooks then change only when someone installs on a tree they trust, never because a branch was
# checked out. Outside a git clone, or when this package is not the clone's root, there is nothing to install.
set -eu
top=$(git rev-parse --show-toplevel 2>/dev/null) || exit 0
[ "$top" = "$(pwd -P)" ] || exit 0
# Clones installed before this script pointed core.hooksPath at the tracked .githooks; exit 5 means it was unset.
git config --local --unset-all core.hooksPath || [ $? -eq 5 ]
hooks="$(git rev-parse --path-format=absolute --git-common-dir)/hooks"
mkdir -p "$hooks"
cp .githooks/* "$hooks/"
