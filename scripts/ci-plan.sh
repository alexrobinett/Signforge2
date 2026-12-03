#!/bin/sh
# CI's plan (docs/ci.md, "What runs"), for $GITHUB_OUTPUT: what `check` runs, whether the CMS e2e runs, and
# what those need installed. `check` and every e2e shard job run it, so they cannot plan by different rules.
# Needs GH_TOKEN with actions: read, a checkout with history, and PR_BASE_SHA on a pull request.
#
# A pull request runs its affected packages' typecheck, tests and lint against the base it merges into; the
# CMS e2e runs on master, and locally before a pull request is marked ready. A push to master runs every
# task, the e2e included, of the packages affected since the newest master commit whose CI passed: each green
# run vouches for the one before it, so nothing a red or cancelled run missed goes untested. With no such
# commit it runs everything, as the nightly and manual runs do. The nightly run is skipped when master has
# not moved since the last nightly that passed. A run that turns green between two jobs' plans can move a
# later job's base forward: that run vouches for what it passed, so the e2e it then skips was run there.
set -eu
tasks='typecheck test test:e2e lint'
base=
affected=
case $GITHUB_EVENT_NAME in
  pull_request)
    tasks='typecheck test lint'
    base=$PR_BASE_SHA
    ;;
  push)
    if shas=$(gh api "repos/$GITHUB_REPOSITORY/actions/workflows/ci.yml/runs?branch=master&status=success&per_page=20" \
      --jq '.workflow_runs[] | select(.event != "pull_request") | .head_sha' 2> "$RUNNER_TEMP/runs.err"); then
      for sha in $shas; do
        if git merge-base --is-ancestor "$sha" HEAD 2>/dev/null; then base=$sha; break; fi
      done
      [ -n "$base" ] || echo "None of the 20 newest green master runs is on a commit HEAD contains: running everything."
    else
      echo "Could not list master's green runs: $(cat "$RUNNER_TEMP/runs.err"). Running everything."
    fi
    ;;
  schedule)
    last=$(gh api "repos/$GITHUB_REPOSITORY/actions/workflows/ci.yml/runs?event=schedule&status=success&per_page=1" --jq '.workflow_runs[0].head_sha // ""') || last=
    if [ "$last" = "$GITHUB_SHA" ]; then
      echo "The last nightly run passed on $GITHUB_SHA: nothing new to run."
      tasks=
    fi
    ;;
esac
# Turbo puts the root package.json (the TypeScript compiler most packages use, tsx, the root scripts) and
# the lockfile's root importer (those versions, and pnpm's) in no package, so --affected would plan nothing
# for a change to them: run everything instead. ci.yml itself is a global dependency in turbo.json; the
# other workflows run no task, so they change nothing here.
root_deps() { git show "$1:pnpm-lock.yaml" | awk '/^  \.:$/ { f = 1; next } /^[^ ]|^  [^ ]/ { f = 0 } f'; }
if [ -n "$base" ] && { ! git diff --quiet "$base" HEAD -- package.json || [ "$(root_deps "$base")" != "$(root_deps HEAD)" ]; }; then
  echo "The root package.json or the lockfile's root importer changed since $base: running everything."
  base=
fi
# Which tasks run, whether `check` needs Chromium (the tests of a package that declares a Playwright
# dependency, or the template harness, launch it), the stress media (the cli's golden test builds
# examples/stress; the tools' publishing test compares against that golden) or the script fonts.
e2e=false
browsers=false
stress_media=false
script_fonts=false
if [ -n "$tasks" ]; then
  [ -z "$base" ] || affected=--affected
  TURBO_SCM_BASE=$base pnpm exec turbo run $tasks $affected --dry=json > "$RUNNER_TEMP/plan.json"
  jq -e '.tasks[] | select(.taskId == "@signforge/cms#test:e2e")' "$RUNNER_TEMP/plan.json" > /dev/null && e2e=true
  for dir in $(jq -r '.tasks[] | select(.command != "<NONEXISTENT>" and .task == "test") | .directory' "$RUNNER_TEMP/plan.json" | sort -u); do
    grep -qE 'playwright|@signforge/template-test' "$dir/package.json" && browsers=true
    case $dir in packages/cli | packages/tools) stress_media=true ;; templates/alert) script_fonts=true ;; esac
  done
fi
{
  echo "base=$base"
  echo "affected=$affected"
  # `check` runs every planned task but the e2e, which the shard jobs run.
  echo "tasks=$(printf '%s' "$tasks" | sed 's/ test:e2e//')"
  echo "e2e=$e2e"
  echo "browsers=$browsers"
  echo "stress_media=$stress_media"
  echo "script_fonts=$script_fonts"
  echo "playwright=$(sed -n 's/^  playwright-core@\([^:(]*\):.*/\1/p' pnpm-lock.yaml | sort -u | paste -sd- -)"
} >> "$GITHUB_OUTPUT"
