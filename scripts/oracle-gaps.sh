#!/bin/sh
# The oracles' gap ratchet (docs/ci.md, "Oracles nightly"). For each source file in
# scripts/oracle-gaps-baseline.tsv, runs `oracle-gaps` at the fixed seed and fails when the file's gaps rise
# above its baseline, or when the file or its oracles are gone. `oracle-gaps` itself exits 0 whatever its
# gaps, so the ratchet is this comparison. A count that drops passes, and says to lower the baseline.
# With a package and a source, it checks only that row. A row that runs past ORACLE_GAPS_ROW_MINUTES (default
# 40) is stopped and fails with how far it got, so CI's job timeout never ends a row without naming it.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
baseline=$root/scripts/oracle-gaps-baseline.tsv
seed=20261203
case $# in
  0) only= ;;
  2) only=$1/$2 ;;
  *) echo "usage: sh scripts/oracle-gaps.sh [<package> <source>]" >&2; exit 2 ;;
esac
minutes=${ORACLE_GAPS_ROW_MINUTES:-40}
case $minutes in '' | 0?* | *[!0-9]*) echo "ORACLE_GAPS_ROW_MINUTES is not a whole number of minutes: $minutes" >&2; exit 2 ;; esac
# ORACLE_GAPS_CONTEXTS sets how many mutants run at once; unset, oracle-gaps picks the machine's CPUs minus 2.
contexts=${ORACLE_GAPS_CONTEXTS:-}
case $contexts in 0* | *[!0-9]*) echo "ORACLE_GAPS_CONTEXTS is not a positive whole number: $contexts" >&2; exit 2 ;; esac
tmp=$(mktemp -d)
pid=
trap 'rm -rf "$tmp"' EXIT
# Stopped from outside, stop the running row's oracle-gaps too, or it runs on, orphaned, to the end of its row.
stop() {
  [ -z "$pid" ] || { kill -TERM "$pid" 2> /dev/null; wait "$pid" 2> /dev/null; }
  exit "$1"
}
trap 'stop 143' TERM
trap 'stop 130' INT
tab=$(printf '\t')
status=0
found=
while IFS=$tab read -r pkg source allowed; do
  case $pkg in '#'* | '') continue ;; esac
  file=$pkg/$source
  [ -z "$only" ] || [ "$file" = "$only" ] || continue
  found=1
  if [ ! -f "$root/$file" ]; then
    echo "FAIL $file: in the baseline but not in the repo. Remove its row only if no oracle should own it."
    status=1
    continue
  fi
  # oracle-gaps bundles each workspace dependency into its state folder under the OS temp directory and leaves
  # @signforge/contract external, so the CMS's @signforge/feeds and @signforge/media-check bundles cannot
  # resolve it from there and every mutant comes back blocked (an oracle-gaps bug in @tanstack/oracles 0.0.1;
  # see #807's evidence). A temp directory of our own, with the package's node_modules in it, lets Node's
  # parent-directory lookup find it.
  export TMPDIR="$tmp/$(printf '%s' "$pkg" | tr / -)"
  [ -d "$TMPDIR" ] || { mkdir "$TMPDIR" && ln -s "$root/$pkg/node_modules" "$TMPDIR/node_modules"; }
  log=$TMPDIR/$(printf '%s' "$source" | tr / -).log
  # The bin itself rather than `pnpm exec`, so $! is the oracle-gaps process: on SIGTERM it stops every process
  # its run started, then exits 143. The loop polls rather than sleeping in a background killer, which could
  # outlive the row and signal a PID that has since been reused.
  start=$(date +%s)
  "$root/$pkg/node_modules/.bin/oracle-gaps" --package "$root/$pkg" --source "$source" --config vitest.oracle.config.ts --seed "$seed" ${contexts:+--contexts "$contexts"} < /dev/null > "$log" 2>&1 &
  pid=$!
  over=
  while kill -0 "$pid" 2> /dev/null; do
    if [ $(($(date +%s) - start)) -ge $((minutes * 60)) ]; then
      over=1
      kill -TERM "$pid" 2> /dev/null || :
      break
    fi
    sleep 1
  done
  code=0
  wait "$pid" || code=$?
  pid=
  gaps=$(sed -n 's/^oracle-gaps: done completed, \([0-9]*\) gaps.*/\1/p' "$log" | tail -n 1)
  # Each line comes on stdout and stderr alike, hence the awk that drops repeats.
  if [ -n "$over" ]; then
    judged=$(sed -n 's/^oracle-gaps: progress \(judged [0-9]* of [0-9]* mutants\).*/\1/p' "$log" | tail -n 1)
    echo "FAIL $file: over the $minutes-minute row limit; ${judged:-judged no mutant yet}"
    status=1
  elif [ "$code" != 0 ] || [ -z "$gaps" ]; then
    echo "FAIL $file: the gap check did not complete (exit $code). The log's end:"
    awk '!seen[$0]++' "$log" | grep -v '^oracle-gaps: progress' | tail -n 30
    status=1
  elif [ "$gaps" -gt "$allowed" ]; then
    echo "FAIL $file: $gaps gaps, baseline $allowed. The oracles now let more mutants through:"
    awk '/^oracle-gaps: gap/ && !seen[$0]++' "$log"
    status=1
  elif grep -q '^oracle-gaps: done completed, .* gaps (provisional)' "$log"; then
    echo "FAIL $file: an oracle file fails at seed $seed with no mutant active, so the count is provisional:"
    awk '/^oracle-gaps: (baseline|blocked|note provisional)/ && !seen[$0]++' "$log"
    status=1
  elif [ "$gaps" -lt "$allowed" ]; then
    echo "LOWER $file: $gaps gaps, baseline $allowed. Set its baseline to $gaps in scripts/oracle-gaps-baseline.tsv."
  else
    echo "ok $file: $gaps gaps"
  fi
  echo "time $file: $(($(date +%s) - start))s"
done < "$baseline"
if [ -n "$only" ] && [ -z "$found" ]; then
  echo "FAIL $only: no such row in scripts/oracle-gaps-baseline.tsv"
  exit 1
fi
exit $status
