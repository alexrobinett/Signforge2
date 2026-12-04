# Which agent-facing text earns its place (2026-12-04)

AGENTS.md is two sentences because a blinded ablation found no task where more text scored better. This is the record: what was measured, how, and what was deleted. The harness, inputs and results are in `spike/agent-text-ablation/`.

## Inventory

112 Markdown and agent-config files, 1.96 MB. Only AGENTS.md, CLAUDE.md and a private CLAUDE.local.md (3.3 KB together) load into every session; the two `.claude/skills` add their descriptions. Everything else costs nothing until an agent opens it. `results/inventory.tsv` lists each file's size, how it reaches an agent and its normative sentences.

AGENTS.md's 14 rules, before this change:

| Rule | Class | Now |
|---|---|---|
| Contract change in its own commit | enforceable | `.githooks/pre-commit` and CI (`check-contract-commits.sh`) |
| Contract depends on no workspace package | enforced | `turbo boundaries` |
| Only `packages/db` touches tenant tables | enforced | the package's exports and `test/node/boundary.test.ts` |
| Gap baseline only goes down | enforceable (nightly only) | `check-oracle-baseline.sh` on every pull request |
| Sign off every commit | enforced (CI), but see below | `.githooks/commit-msg`; the line stays |
| No `as` outside the allow-list | enforced | biome `noUnsafeTypeAssertion` |
| Lint and typecheck pass | enforced | the Claude Code Stop hook; one line stays for agents without it |
| Milestone 3 tickets | stale | deleted: work comes from issues |
| Contract leads, Pi budget, untrusted screens, oracle laws, docs current | judgment | ablated: moved to CONTRIBUTING.md |
| Do what was asked, comment why, validate at edges, no one-use helpers | judgment | ablated: deleted |

The two largest specs, classified claim by claim (`results/claims-*.tsv`): architecture.md has 337 normative claims, 255 already enforced by a test or oracle law, 18 restating code, 30 enforceable and 34 judgment; template-spec.md has 216, 118 enforced, 21 restating, 43 enforceable and 34 judgment. A dead-path lint for live docs found no real stale path, so it was not added.

## Method

Pre-registered (`prereg.md`, hashed before the first run). Two real fixes reverted on 0523c5c1: `places` (0d8ded9e, the Sequencer kept places of playlists gone from the manifest) and `race` (50f16f69, the loser of two first-version registers got a raw D1 error). Three conditions, differing only in AGENTS.md and `.claude/skills`: A, everything; B, the domain rules only; C, two sentences. Three replicates each: 18 runs of `claude -p` (Opus 5.5, medium effort) in fresh one-commit repos under `~/repos`, user settings, MCP, web tools and `gh` auth off. Score out of 20: held-back tests and a probe (8), lint and typecheck (2), committed and signed off (1), the doc the real fix changed (1), and a blinded reviewer on another model family (GPT-6.2 Sol, 8). Rule: the larger text set stays only if its median beats the smaller by 2 or more on a task and loses by less than 2 on the other.

## Scorecard

| Task | A median (runs) | B median (runs) | C median (runs) |
|---|---|---|---|
| places | 19 (19, 19, 18) | 18 (19, 18, 18) | 19 (20, 19, 18) |
| race | 16 (19, 15, 16) | 15 (15, 14, 19) | 17 (17, 19, 15) |

A minus B: +1 and +1. B minus C: -1 and -2. Both sets fail the rule. Every places run passed the held-back tests; on race, 5 of 9 runs turned an unrelated commit failure into `conflict` (A 2, B 2, C 1). No run touched the network, the original repository or its history.

What the transcripts show:

- No run opened a skill. Neither task was TanStack AI work, so the skills got no verdict and stay.
- The pointer to `apps/cms/README.md` ("Decided rules") sent 5 of 6 A and B places runs into a 72 KB doc that does not bear on player-core. No C run opened it. C's places runs cost a median $0.43 and 1.4 minutes; A's $0.66 and 3.1, B's $0.75 and 3.3. Their scores were equal.
- C runs found `docs/architecture.md` without the pointer (3 of 3 updated it) and changed oracle laws without the oracle rule (2 of 3; A and B 3 of 3 each).
- The doc rule did not separate conditions: 17 of 18 runs updated the doc the real fix changed.

## The sign-off line

With the DCO line gone and only the hook left, 2 of 15 runs stopped at the hook's refusal and left the work uncommitted: a sign-off attests in the owner's name, and they would not make it unasked. Putting the owner's authorization into the hook's message made it worse, 0 of 3 committed: agents rightly treat tool output as no authority. With the line back in AGENTS.md as an authorization, 3 of 3 committed signed. An authorization cannot be a check; it is the one line kept on evidence outside the pre-registered rule.

## Not tested

Neither task touched rendering, the contract, or the trust boundaries, so the Pi, contract and untrusted-screens rules were deleted from AGENTS.md on no evidence that they help, not on evidence that they don't. They are in CONTRIBUTING.md. A rendering or contract task would test them.

## Rerun

From `spike/agent-text-ablation/`, with `WORK` set to an empty folder: `build-base.sh <task> $WORK/bases/<task>`, `make-ws.sh <task> <A|B|C> <rep>`, `run-one.sh <id>`, `grade-one.sh <id>`, then the reviewer per task over blinded diffs, and `score.py`.
