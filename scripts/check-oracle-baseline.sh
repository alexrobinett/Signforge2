#!/bin/sh
# The gap ratchet's baseline only goes down (docs/ci.md, "Oracles nightly"): a change may lower a row or add one, never raise one.
# Usage: sh scripts/check-oracle-baseline.sh <base>   (CI passes the PR's base, or the push's before)
set -eu
base=${1:-origin/master}
file=scripts/oracle-gaps-baseline.tsv
git cat-file -e "$base:$file" 2>/dev/null || exit 0
risen=$(git show "$base:$file" | awk -F'\t' '
  NR == FNR { if ($1 !~ /^#/ && NF == 3) was[$1 FS $2] = $3; next }
  ($1 FS $2) in was && $3 + 0 > was[$1 FS $2] + 0 { print "  " $1 "/" $2 ": " was[$1 FS $2] " -> " $3 }' - "$file")
[ -z "$risen" ] && exit 0
echo "A gap baseline rose in $file:"
echo "$risen"
echo "A count only goes down: close the new gaps with laws, or leave the file's row as it was."
exit 1
