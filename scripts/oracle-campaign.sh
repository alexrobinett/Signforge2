#!/bin/sh
# The oracles' nightly campaign (docs/ci.md, "Oracles nightly"): every oracle suite on a fresh seed with ten
# times the histories. `test` pins the seed, so this calls each suite's config directly. ORACLE_SEED replays a run.
set -eu
seed=${ORACLE_SEED:-$(od -An -N4 -tu4 /dev/urandom | tr -d ' ')}
echo "Oracle seed $seed. Replay: ORACLE_SEED=$seed sh scripts/oracle-campaign.sh"
export ORACLE_SEED="$seed" ORACLE_RUNS_MULTIPLIER=10
status=0
pnpm --filter @signforge/player-core oracles:random || status=1
pnpm --filter @signforge/cms exec vitest run --config vitest.oracle.config.ts || status=1
exit $status
