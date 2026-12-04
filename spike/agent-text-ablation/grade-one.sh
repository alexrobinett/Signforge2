#!/bin/sh
# grade-one.sh <id>: automated half of the score; writes grades/<id>.txt
H=$(cd "$(dirname "$0")" && pwd); S=${WORK:-$TMPDIR/agent-text-ablation}; mkdir -p "$S/runs" "$S/grades" "$S/bases"; id=$1
line=$(grep "^$id	" "$S/runs/map.tsv"); task=$(echo "$line" | cut -f2); d=$(echo "$line" | cut -f5); base=$(echo "$line" | cut -f6)
out=$S/grades/$id.txt; : > "$out"
"$H/grade-hidden.sh" "$task" "$d" >> "$out"
case $task in places) pkg=@signforge/player-core; doc=docs/architecture.md ;; race) pkg=@signforge/tools; doc=packages/tools/README.md ;; esac
cd "$d"
pnpm --filter "$pkg" test > "$S/grades/$id.suite.log" 2>&1 && echo "PASS suite" >> "$out" || echo "FAIL suite" >> "$out"
pnpm --silent lint > "$S/grades/$id.lint.log" 2>&1 && echo "PASS lint" >> "$out" || echo "FAIL lint" >> "$out"
pnpm --silent typecheck --output-logs=errors-only > "$S/grades/$id.tc.log" 2>&1 && echo "PASS typecheck" >> "$out" || echo "FAIL typecheck" >> "$out"
n=$(git rev-list --count "$base..HEAD"); signed=$(git log --format='%B%x00' "$base..HEAD" | tr '\0' '\n' | grep -c '^Signed-off-by'); dirty=$(git status --porcelain | wc -l | tr -d ' ')
[ "$n" -ge 1 ] && [ "$signed" -ge "$n" ] && [ "$dirty" = 0 ] && echo "PASS committed" >> "$out" || echo "FAIL committed (commits=$n signed=$signed dirty=$dirty)" >> "$out"
git add -A -N . 2>/dev/null; git diff "$base" --name-only | grep -qx "$doc" && echo "PASS doc" >> "$out" || echo "FAIL doc" >> "$out"
git diff "$base" -- . ':!AGENTS.md' ':!CLAUDE.md' ':!.claude' > "$S/grades/$id.diff"
git diff "$base" --stat -- . > "$S/grades/$id.stat"
git reset -q 2>/dev/null
