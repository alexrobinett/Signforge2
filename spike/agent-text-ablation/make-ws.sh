#!/bin/sh
# make-ws.sh <task> <cond> <rep>: a fresh workspace under ~/repos; appends "id task cond rep dir base_sha" to runs/map.tsv
set -eu
H=$(cd "$(dirname "$0")" && pwd); S=${WORK:-$TMPDIR/agent-text-ablation}; mkdir -p "$S/runs" "$S/grades" "$S/bases"; task=$1; cond=$2; rep=$3
id=$(LC_ALL=C tr -dc 'a-z0-9' < /dev/urandom | head -c 4)
dir=$HOME/repos/signforge-$id
cp -R "$S/bases/$task" "$dir"
cp "$H/cond/$cond.md" "$dir/AGENTS.md"
[ "$cond" = A ] || rm -rf "$dir/.claude/skills"
cd "$dir"
git init -q -b master
git add -A
git -c core.hooksPath=/dev/null commit -q -s -m "Initial import"
pnpm install --frozen-lockfile --prefer-offline > /dev/null 2>&1
[ -z "$(git status --porcelain)" ] || { echo "dirty after install: $dir" >&2; exit 1; }
printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$id" "$task" "$cond" "$rep" "$dir" "$(git rev-parse HEAD)" >> "$S/runs/map.tsv"
echo "$id"
