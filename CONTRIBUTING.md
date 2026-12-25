# Contributing to SignForge

Thank you for helping. Bug reports, fixes, templates, docs and measurements on real screens are all welcome. A security problem is reported privately, not in an issue: see [SECURITY.md](SECURITY.md).

## Before you start

- **A bug:** open an issue with what you did, what you expected and what happened, plus the commit or version, and the screen's hardware if a screen is involved.
- **A change bigger than a fix:** open an issue first and say what you want to do, so the design can be agreed before you write it.

## Setting up

Node 26 and pnpm, at the version pinned in `package.json`:

```sh
pnpm install
sh scripts/stress-media.sh       # the stress example's media, from a GitHub release (needs gh)
pnpm typecheck && pnpm lint && pnpm test
```

Running the API and CMS locally is in [apps/cms/README.md](apps/cms/README.md#run-it-locally). The layout and the conventions are in the [README](README.md#developing).

## The rules

Hooks, lints and CI check the mechanical rules, and their errors name the fix. These need judgment:
- **The contract leads.** A new shape that a screen sees goes into `packages/contract` first, in its own commit.
- **The Pi sets the budget.** A change to rendering comes with numbers measured on a Pi 4 at 1080p 60 Hz. A laptop hides regressions.
- **Screens and templates are untrusted.** Keep the template sandbox, the URL spots' origin and the supervisor's token boundaries as they are.
- **Org isolation lives in `packages/db`.** No other code touches tenant tables.
- **Oracle laws change with their code.** Logic the oracle tests cover (`packages/player-core`, `apps/cms/oracles/`) changes together with its laws. A law cites a doc, the contract or an issue, never the code; a behaviour no source settles is the owner's to decide. Decisions are recorded in `apps/cms/README.md` ("Decided rules") and `docs/architecture.md`.
- **Keep docs current.** Update the doc your change makes wrong, in the same change.

## Pull requests

1. Branch from `master`. Keep one change per pull request; a refactor goes in its own.
2. Run the checks before you push: `pnpm lint`, `pnpm typecheck`, the tests of what you touched, and `pnpm knip`. If you changed the CMS, run the end-to-end specs that cover your change (`pnpm --filter @signforge/cms test:e2e e2e/<name>.spec.ts`); CI runs the whole end-to-end run on the pull request. [docs/ci.md](docs/ci.md) says what CI runs.
3. Open it as a draft, and mark it ready when your checks pass. A draft runs no CI.
4. In the description, say why, what changed and how you checked it, with measurements where performance is involved.

## Sign off your commits (DCO)

SignForge takes contributions under the [Developer Certificate of Origin](https://developercertificate.org/), version 1.1. You keep the copyright on your changes, and by signing off you certify that you wrote them, or otherwise have the right to submit them under the project's licence, the AGPL-3.0.

Sign off each commit with `git commit -s`. That adds a line with the name and email of your git identity:

```
Signed-off-by: Your Name <you@example.com>
```

`pnpm install` copies the hooks in `.githooks` into your clone's own hooks folder (`.git/hooks`): `commit-msg` refuses a commit that is not signed off, and `pre-commit` refuses one that changes `packages/contract` with anything else, except in a merge commit. Git runs those copies, not the files in the tree, so checking out someone else's branch never changes which hooks run; when `.githooks` changes on master, run `pnpm install` again on master to pick it up. The hooks folder is set in `.git/hooks.config`, included at the end of `.git/config`, so it wins over a `core.hooksPath` set above it, such as the `.githooks` that clones set up before December 2026 used. But `pnpm install` on someone else's branch installs that branch's hooks and runs its `prepare`, so read a branch before you install on it. A pull request whose commits are not all signed off fails the `DCO` check. To fix it, sign off the commits and force-push your branch: `git rebase --signoff origin/master`, then `git push --force-with-lease`.

## Licence

By contributing you agree that your contribution is licensed under the AGPL-3.0, the licence in [LICENSE](LICENSE).
