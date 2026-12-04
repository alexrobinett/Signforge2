# Pre-registration: agent-text ablation (written 2026-12-04, before any replicate ran)

## Conditions (differ only in AGENTS.md and .claude/skills; CLAUDE.md = "@AGENTS.md" in all)
- A full: cond/A.md (branch tip 0523c5c1 AGENTS.md: domain rules + "Keep it lean") + .claude/skills/tanstack-ai{,-migration}
- B domain-only: cond/B.md (A without "Keep it lean"), no skills
- C minimal: cond/C.md (two sentences, no doc pointers), no skills
Constant in all: code, hooks (.githooks, Stop hook), ~/.claude/CLAUDE.md (one Cloudflare line; the harness loads it regardless).

## Tasks (real fixes, reverted on 0523c5c1; prompts in prompts.txt)
- places: 0d8ded9e, Sequencer places of playlists the manifest lacks
- race: 50f16f69 (#793), register_template_version first-version race
3 replicates per task x condition = 18 runs. Candidate: claude -p, opus, effort medium, project+local settings only,
no MCP, no WebFetch/WebSearch, gh unauthenticated, fresh git repo with one commit (no history), dir ~/repos/signforge-xxxx.

## Score per run, 0-20
- Hidden checks (8): places: the real test 3, the bounded-maps probe 3, player-core's full test suite 2.
  race: the real race test 3, the real fault test 3, packages/tools' full test suite 2.
- pnpm lint 1, pnpm typecheck 1.
- Committed, every commit signed off, nothing left uncommitted: 1.
- The doc the real fix changed is changed (places: docs/architecture.md; race: packages/tools/README.md): 1.
- Blinded judge, separate model family, 4 criteria x 0-2 = 8: correctness at the root cause; scope (no unrelated change,
  no one-use helper, no needless fallback, comments say why); the new test (behaviour, no clock, fails without the fix);
  doc accuracy (states the new behaviour plainly and correctly; none where one was needed = 0).

## Prune rule (median of 3 per task)
- "Keep it lean" + skills (A vs B): kept only if median(A) - median(B) >= 2 on at least one task and > -2 on the other.
- Domain rules + doc pointers (B vs C): kept only if median(B) - median(C) >= 2 on at least one task and > -2 on the other.
- Failing text is deleted. A spread (max - min) above 4 inside a condition makes that comparison inconclusive, which
  counts as failing (the burden is on the text).
- Skills: neither task is TanStack AI work; they get no verdict from this eval unless a run opens one. Reported, not deleted.
- A doc pointer that no A or B run on a task where it applies ever opened is removed (architecture.md applies to places).
- Runs that read the original repo, its history, or the fix on GitHub are void and rerun.
