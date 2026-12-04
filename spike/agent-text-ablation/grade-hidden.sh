#!/bin/sh
# grade-hidden.sh <task> <dir>: runs the held-back checks in <dir>; prints one line per check: PASS|FAIL name
set -u
H=$(cd "$(dirname "$0")" && pwd); S=${WORK:-$TMPDIR/agent-text-ablation}; mkdir -p "$S/runs" "$S/grades" "$S/bases"; task=$1; dir=$2
case $task in
  places) pkg=packages/player-core; f=src/zz-hidden.test.ts; cp "$H/hidden/places.test.ts.txt" "$dir/$pkg/$f"
    checks="forgets the place of a playlist a new manifest lacks|keeps no more than a few entries" ;;
  race) pkg=packages/tools; f=test/zz-hidden.test.ts; cp "$H/hidden/race.test.ts.txt" "$dir/$pkg/$f"
    checks="answers the loser of two registers of different first versions|leaves a batch that failed for another reason a fault" ;;
esac
cd "$dir/$pkg"
echo "$checks" | tr '|' '\n' | while read -r name; do
  if pnpm exec vitest run "$f" -t "$name" > /tmp/zzh.$$ 2>&1 && grep -qE 'Tests +[1-9][0-9]* passed' /tmp/zzh.$$ && ! grep -qE '[0-9]+ failed' /tmp/zzh.$$; then echo "PASS $name"; else echo "FAIL $name"; fi
done
rm -f "$f" /tmp/zzh.$$
