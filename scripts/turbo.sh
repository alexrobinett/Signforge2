#!/bin/sh
# The root scripts' turbo (`pnpm typecheck`, `pnpm test`, `pnpm lint`, `pnpm turbo ...`): on a machine that
# has the remote cache's read-only settings (docs/ci.md, "Remote cache", Laptops), it loads them, so a new
# checkout replays what CI already ran instead of running it again. CI sets TURBO_API itself, and a machine
# without the file runs as before. SIGNFORGE_TURBO_ENV names another file; set it to /dev/null to run without.
set -eu
env_file=${SIGNFORGE_TURBO_ENV:-$HOME/.config/signforge/turbo.env}
if [ -z "${TURBO_API:-}" ] && [ -r "$env_file" ]; then
  . "$env_file"
fi
exec turbo "$@"
