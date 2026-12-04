# SignForge 2

Digital signage: a CMS publishes immutable manifests, and an offline-first web player on a Raspberry Pi 4 plays them. `docs/architecture.md` is the design; scripts live in `package.json`. A change is done when `pnpm lint` and `pnpm typecheck` pass.

## Rules no check catches

Hooks, lints and CI enforce the mechanical rules, and their errors name the fix. These need judgment:

- **The contract leads.** `packages/contract` defines every shape a screen sees, and the backend produces exactly that. A change that needs a new shape changes the contract first.
- **The Pi sets the budget.** Performance claims are measured on the Pi 4 at 1080p 60 Hz, not on a laptop: a Mac draws every template at 0% dropped frames and hides regressions. Template and player changes that touch rendering need a Pi measurement (`device/pi/isolate.py`), with numbers in the PR. The measured rules are in `docs/template-spec.md`.
- **Screens are untrusted territory and so are templates.** Templates run sandboxed with no network; URL spots are https pages on another origin; the device supervisor acts only with its token. Keep those boundaries when touching the player, SDK or device scripts.
- **Oracle laws change with their code.** Logic the oracle tests cover (`packages/player-core`, `apps/cms/oracles/`) changes together with its laws. A law cites a doc, the contract or an issue, never the code; a behaviour no source settles is the owner's question, not yours to choose. Decisions are recorded in `apps/cms/README.md` ("Decided rules") and `docs/architecture.md` (Sequencer).
- **Docs are plain and current.** Update the doc a change makes wrong, in the same change.

## Keep it lean

- **Do what was asked.** No extra files, options or flexibility nobody asked for; a refactor goes in its own change.
- **Comment why, not what.** Add no docstrings or comments to code you did not change.
- **Validate only at the edges.** Parse untrusted input once, where it enters; inside, trust the types. No fallbacks for cases that cannot happen; a fallback that is needed gets a name and a reason.
- **No helpers for one use.** A wrapper that only forwards, or a function called once that hides nothing, is noise: call what exists.
