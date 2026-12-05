#!/bin/sh
# build-base.sh <task> <outdir>: the branch tip with one real fix reverted, as plain files (no git yet).
set -eu
WT=$(git -C "$(dirname "$0")" rev-parse --show-toplevel); REF=0523c5c1
task=$1; out=$2
rm -rf "$out"; mkdir -p "$out"
git -C "$WT" archive "$REF" | tar -x -C "$out"
case $task in
  places) git -C "$WT" show 0d8ded9e | (cd "$out" && git apply -R) ;;
  race)
    git -C "$WT" show 50f16f69 -- packages/tools/src packages/tools/test | (cd "$out" && git apply -R)
    python3 - "$out/packages/tools/README.md" <<'PY'
import sys; p=sys.argv[1]; s=open(p).read()
cut=" So is the second of two registers of different first versions of a template that did not exist, with `details.templateId` naming the template the first created; registered again, its version joins that template."
assert cut in s; open(p,'w').write(s.replace(cut,''))
PY
    ;;
esac
