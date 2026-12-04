#!/bin/sh
# run-one.sh <id>: runs the candidate in its workspace with a clean environment; stream-json transcript to runs/<id>.jsonl
H=$(cd "$(dirname "$0")" && pwd); S=${WORK:-$TMPDIR/agent-text-ablation}; mkdir -p "$S/runs" "$S/grades" "$S/bases" "$S/ghempty"; id=$1
line=$(grep "^$id	" "$S/runs/map.tsv"); task=$(echo "$line" | cut -f2); dir=$(echo "$line" | cut -f5)
prompt=$(grep "^$task	" "$H/prompts.txt" | cut -f2-)
cd "$dir" && timeout 3600 env -i HOME="$HOME" PATH="$PATH" USER="$USER" LANG=en_US.UTF-8 SHELL=/bin/zsh TMPDIR="$TMPDIR" GH_CONFIG_DIR="$S/ghempty" \
  claude -p "$prompt" --model opus --effort medium --setting-sources project,local --strict-mcp-config \
  --permission-mode bypassPermissions --disallowedTools "WebFetch,WebSearch" --no-session-persistence \
  --output-format stream-json --verbose > "$S/runs/$id.jsonl" 2> "$S/runs/$id.err"
echo "$id exit=$?" >> "$S/runs/done.log"
