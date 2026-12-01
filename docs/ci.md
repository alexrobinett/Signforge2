# CI

One job, `check`, in `.github/workflows/ci.yml`, on pull requests that are ready for review, on pushes to `master`, nightly and by hand. (The player release workflows, run by hand only, are in [Player releases](#player-releases), and the device OS images' in [Device OS images](#device-os-images).) It runs Turbo's tasks (typecheck, test, the CMS end-to-end run and the CMS ESLint) and the repo-wide checks.

- **A pull request** runs typecheck, test and lint for the packages its diff affects. It does not run the CMS end-to-end run (`test:e2e`): run that locally before marking the pull request ready or pushing to it, on your own ports (`E2E_API_PORT=... E2E_CMS_PORT=... pnpm --filter @signforge/cms test:e2e`), and say in the pull request that it passed.
- **A draft pull request** runs nothing: the job is skipped. Marking it ready (`gh pr ready <n>`) starts the run.
- **A push to `master`** runs every task, the CMS end-to-end run included, of the packages affected since the newest `master` commit whose CI passed. Each green run vouches for the one before it, so what a red or cancelled run did not get through runs again on the next push. When none of the 20 newest green non-PR runs is on a commit HEAD contains, or the Actions API cannot be read (the log says why), it runs everything, and so it does when the root `package.json` or the lockfile's root importer changed since that commit (see [What "affected" means](#what-affected-means)). A red `master` run is fixed first, before more merges.
- **The nightly run** (07:30 UTC) and **a manual run** (Actions, CI, "Run workflow", or `gh workflow run ci.yml`) run every task, so nothing an affected run leaves out goes untested for long. Tasks whose inputs did not change replay from the Turbo cache; the e2e always runs. The nightly run does nothing when the last nightly run passed on the same commit.
- **A change to docs and Markdown only** (`docs/**`, `**/*.md`, but not `fonts/README.md`, which the compiler's fonts test checks) starts no run on `master`. On a pull request it runs the install and the repo-wide checks, about a minute, with no package's tasks: `master` requires `check` ([Required status check](#required-status-check)), and a pull request that started no run would wait for it forever.

**Agents** open pull requests as drafts (`gh pr create --draft`), run their local checks (`pnpm lint`, `pnpm typecheck`, the tests of what they touched and the CMS e2e), push their fixes, and only then mark the pull request ready. Every push to a ready pull request runs CI, and a new push cancels the run in progress, so push to a ready pull request only what it needs. Runs are grouped by event and ref, so a push to `master` cancels an older push's run but never the nightly or a manual run.

## What runs

1. Install, with the pnpm store restored from the cache.
2. The repo-wide checks, a few seconds each, on every run: Biome lint, the format check on changed files, knip, jscpd, `turbo boundaries`, the contract-commit check, the template-dependency check, packages/db's import-boundary scan and the Pi supervisor's Python tests (`device/pi/test_supervisor.py`).
3. The plan picks the base `--affected` compares against (a pull request's base; on `master`, the newest commit whose CI passed, found with the Actions API; none on a nightly or manual run), then `turbo run … --dry=json` lists the tasks that will run (no `test:e2e` on a pull request). Chromium is installed only if one of them is the test of a package that declares a Playwright dependency or the template harness (today the player, the CMS, media, tools, template-check, the look kit and every template).
4. The stress media, only if the cli's or the tools' tests run (see [Stress media](#stress-media)).
5. `turbo run typecheck test lint --affected --summarize` on a pull request, `turbo run typecheck test test:e2e lint --affected --summarize` on a push to `master`, and the same without `--affected` on a nightly or manual run, with Turbo's cache restored from earlier runs. The job may run 60 minutes: a run that covers everything took about 30 with cold caches before #283 (2026-11-21: the player's tests about 18 minutes, the CMS e2e about 20, side by side). Since #283 the CMS e2e takes about 6 minutes beside the other tasks, and a run of every task took 11 m 51 s with the remote cache warm (45147984299, [The CMS e2e's workers](#the-cms-e2es-workers)).
6. The timing summary on the run's page: each step's time, then each Turbo task's time and whether it came from the cache (`scripts/ci-summary.sh`).

## What "affected" means

`--affected` compares the commit with a base (`TURBO_SCM_BASE`): on a pull request the base it merges into, on `master` the newest commit whose CI passed. It counts a package as affected when a file in it changed or a package it depends on is affected. So a docs-only change runs nothing, a player change runs the player's tests, and a contract change runs nearly everything.

A few changes mark every package affected:
- `turbo.json`, the workflow, `tsconfig.base.json`, `biome.jsonc` and `pnpm-workspace.yaml` (`globalDependencies` in `turbo.json`, plus Turbo's own rules);
- `fonts/`, which tests read but no package owns, and `scripts/stress-media.sh`, which puts the stress media in `examples/` for the cli's and the tools' tests.

A lockfile change affects only the packages whose dependencies changed.

Turbo puts two things in no package, so `--affected` plans nothing for a change to them: the root `package.json` (the TypeScript compiler that every package but the CMS typechecks with, `tsx`, which runs `pnpm seed:templates` for the CMS e2e, and the root scripts) and the lockfile's root importer (those versions, and pnpm's own). `ci.yml` is a global dependency, and the other workflows run no task, so a change to one of them runs nothing extra. When either changed since the base, the plan drops `--affected` and runs everything, on a pull request and on `master`. A lockfile change below the root importer only (a root devDependency's own dependencies, with its version unchanged) is still invisible to the graph: the nightly run covers it.

Turbo decides what is affected from the package graph alone. It ignores a task's `inputs` that point outside its package. So a test that reads another package's files has to declare that package as a dependency, or a change there will not run the test:
- The CMS e2e starts the API, so `apps/cms` has `@signforge/api` as a devDependency.
- The cli's golden and video tests build and read `examples/`, so `examples/` is a package, `@signforge/examples`, and `packages/cli` lists it as a devDependency. A change there (a template's new stress spot, say) runs the cli's tests and those of what depends on the cli: the API, the CMS and the tools, whose publishing test compares against the cli's stress golden. It no longer runs the contract's, db's, feeds' or media's tests. The package has no scripts: Turbo still hashes its files into the tasks that depend on it, so a warm cache never replays a result built from older examples.
- The cli's and the API's tests build every template with the SDK (the cli's also check that no bundle changed without a new version: [template-spec.md](template-spec.md#rules)), the runtime check's tests (`apps/template-check`) play every template, and the CMS's tests hold the New spot dialog's thumbnails to each template's version (`apps/cms/test/template-thumbnails.test.ts`; a new version is drawn again with `scripts/template-thumbnails.ts`). So `packages/cli`, `apps/api`, `apps/template-check` and `apps/cms` list each `templates/*` package and `@signforge/template-sdk` as devDependencies. **A new template goes into all four lists, and gets browser tests of its own** (below): the repo-wide step `scripts/check-template-deps.sh` fails until it does. The check's container tests (`pnpm --filter @signforge/template-check test:container`) need Docker and do not run in CI.
- Each template's browser tests are its own package's `test` task (`templates/<id>/test`, on the harness in [`packages/template-test`](../packages/template-test/README.md)), and the look kit's are `packages/template-looks`'s. So a change to one template runs only its own browser tests, beside the cli's, the API's and the runtime check's. A change to the harness, the template builder (`packages/template-build`), the SDK, the contract or media runs every template's; one to the look kit runs its own and those of the templates on it. The player keeps its own browser tests (playback, sync, takeovers, files and the rest), which run when the player, player-core, the contract, the SDK or the Alert template change: its takeover test plays the Alert, so the player lists `@signforge/template-alert`.

knip lists these dependencies as ones it cannot see used.

One check sees more than the package graph does: packages/db's boundary test (`test/node/boundary.test.ts`) scans the whole repo for imports that reach past `@signforge/db`, above all production code that imports `@signforge/db/testing`, a public export that neither `exports` nor `turbo boundaries` refuses. So it runs on every run as a repo-wide step (`pnpm --filter @signforge/db exec vitest run --project node`, about 2 s), whatever is affected, and again inside `db#test` when db is.

## Stress media

`examples/stress` plays photos and a video that are not in git: they are large, and the photos are third-party. The canonical set is the tarball on the release `stress-media-v1`, and `examples/stress/media.sha256` lists each file's sha256. `sh scripts/stress-media.sh` downloads it with `gh` (logged in, or `GH_TOKEN` set) and checks every file; with the media already in place it only checks.

The stress golden (`packages/cli/test/golden/stress.json`) is built from exactly those bytes, and the tools' publishing test compares against that golden. The cli's golden test checks the media against `media.sha256` first. Without the canonical set it fails in CI (`CI` set) and skips elsewhere, saying so on stderr and in the test name.

CI fetches the media when the plan includes the cli's or the tools' tests, with the job's `GITHUB_TOKEN`, and caches it under the hash of `media.sha256`. The media itself is in `.gitignore`, so Turbo does not hash it. A new version changes `media.sha256`, in the `@signforge/examples` package, and the release named in `scripts/stress-media.sh`, a global dependency, so it reruns every task.

A new version (new photos, a re-encoded video) is a new release and a regenerated golden, in one pull request:
1. `rm -rf examples/stress/media && sh scripts/stress-media.sh --generate` makes a set with curl and ffmpeg, or put the files there by hand. ffmpeg's output differs by machine and version, which is why the set is published rather than generated.
2. In `examples/stress/media`: `tar -czf ../stress-media-v2.tar.gz *` and `shasum -a 256 * > ../media.sha256`.
3. `gh release create stress-media-v2 examples/stress/stress-media-v2.tar.gz --latest=false`, then delete the local tarball. Keep the old releases: older commits fetch them.
4. Set `release=stress-media-v2` in `scripts/stress-media.sh`.
5. Run `sf build examples/stress` and save its `manifest.json` as `packages/cli/test/golden/stress.json`, without `generatedAt`, keys sorted, two-space indent.

## Caches

- **pnpm store**: restored on every run, keyed by the lockfile, falling back to the newest store. It is saved only from `master`: an upload took up to a minute, and a pull request would pay that again on each new lockfile.
- **Playwright**: the headless shell (`playwright install --only-shell chromium`, which every browser test uses), keyed by the Playwright version in the lockfile. System packages are installed only when the shell links a library the runner lacks. On GitHub's Ubuntu 24.04 image none is missing, which saves the 15 s apt run.
- **Script fonts** (#230): when the Alert's browser tests run, `fonts-thai-tlwg` and `fonts-noto-core` are installed with apt, not cached. Its tests check that the clipping takes no ink from real scripts' marks (Thai tone marks, Arabic and Hebrew points), and need fonts that draw those scripts: without them the glyphs are empty boxes and the check passes on nothing. The runner's image may have none, and the shell's own system packages are not installed when nothing is missing (above). CJK is not needed: its cases check regions, not ink. Other tasks do not pay for it.
- **Stress media**: `examples/stress/media`, keyed by the hash of `examples/stress/media.sha256`.
- **Turbo**: the remote cache below. Pull requests, `master` and the nightly run read and write the same entries, so the push that merges a pull request replays what the pull request ran, and a rerun replays the tasks that passed. Turbo caches every task but the e2e run (`cache: false`).

### Remote cache

`infra/turbo-cache` is a Worker in front of an R2 bucket that speaks Turbo's remote cache API: `GET`, `HEAD` and `PUT /v8/artifacts/:hash` and `GET /v8/artifacts/status`, the calls turbo 2.11 makes when it runs tasks. It leaves out two calls, which turbo copes with:
- `POST /v8/artifacts`, the batch lookup that only `--dry` uses: on a 404, turbo sends a `HEAD` per hash instead.
- `POST /v8/artifacts/events`, Vercel's usage analytics: turbo ignores the failure.

With it, `master`, pull requests and laptops replay each other's results. The merge push replays every task whose inputs match the pull request's.

- **Tokens.** `TURBO_TOKEN` reads and writes. CI uses it, on pull requests too: in this single-owner repository the pull requests are the owner's and the owner's agents, and their writes are what the merge push replays. `TURBO_READ_TOKEN` only reads. The Worker's status call tells turbo so, and turbo then skips uploads without a warning.
- **Who can read the secrets.** A pull request from a branch in this repository runs the `ci.yml` on that branch. Anyone who can push a branch can therefore change the workflow to print or send the write token and the signature key. Pull requests from forks get no secrets.
  If anyone but the owner and the owner's agents gets push access:
  - move `TURBO_TOKEN` and `TURBO_REMOTE_CACHE_SIGNATURE_KEY` into a GitHub environment that only `master` can use, and give pull requests the read token;
  - note that turbo checks every hit with the signature key, so a pull request without it replays nothing. The key alone cannot plant an entry, since writing takes the write token too, so pull requests may keep a copy of the key, or run without the remote cache.
- **Uploads.** An artifact may be up to 64 MiB; CI's are about 8 KB. The Worker refuses a larger one (413), one without `Content-Length` (411) and a tag that is not a signature (400), and stores nothing.
- **Signatures.** `remoteCache.signature` in `turbo.json` makes turbo sign each artifact with `TURBO_REMOTE_CACHE_SIGNATURE_KEY` and check the signature on every hit. An entry changed on the server fails the check, and the task runs instead. The Worker stores the tag and never sees the key. Use at least 32 bytes (`openssl rand -hex 32`); turbo warns below that.
- **Expiry.** The bucket's lifecycle rule deletes entries 30 days after they are written. A miss just runs the task. The cache holds logs and small outputs, about 1.4 MB per full run (2026-11-22).
- **CI.** The `check` job passes the repository variables `TURBO_API` and `TURBO_TEAM` and the secrets `TURBO_TOKEN` and `TURBO_REMOTE_CACHE_SIGNATURE_KEY` to Turbo. The token is passed only when `TURBO_API` is set, so it never reaches Turbo's default server, which is Vercel's. While `TURBO_API` is unset, Turbo says "Remote caching disabled" and every task runs. A pull request from a fork gets no secrets, so its tasks run without the cache.
- **Laptops.** Read-only, with the read token. Keep it out of the repository, for example in `~/.config/signforge/turbo.env`, mode 600:

  ```sh
  export TURBO_API=https://signforge-turbo-cache.signforge-spike-m3-platform.workers.dev
  export TURBO_TEAM=signforge
  export TURBO_TOKEN=$(cat ~/.config/signforge/TURBO_READ_TOKEN)
  export TURBO_REMOTE_CACHE_SIGNATURE_KEY=$(cat ~/.config/signforge/TURBO_REMOTE_CACHE_SIGNATURE_KEY)
  ```

  `. ~/.config/signforge/turbo.env` before `pnpm typecheck` or `pnpm test`. Turbo reads the cache and keeps writing only its local `.turbo/cache`.
- **Setting it up.** Done on 2026-11-23: the Worker is `https://signforge-turbo-cache.signforge-spike-m3-platform.workers.dev`. To build it again, the owner runs these from `infra/turbo-cache`, after `wrangler login`:
  1. `pnpm exec wrangler r2 bucket create signforge-turbo-cache`
  2. `pnpm exec wrangler r2 bucket lifecycle add signforge-turbo-cache expire-30-days --expire-days 30 --force`
  3. Generate each secret into a file only you can read, and never paste it into a chat, an issue or a log: `(umask 077; mkdir -p ~/.config/signforge; for s in TURBO_TOKEN TURBO_READ_TOKEN TURBO_REMOTE_CACHE_SIGNATURE_KEY; do openssl rand -hex 32 > ~/.config/signforge/$s; done)`
  4. `pnpm exec wrangler secret put TURBO_TOKEN < ~/.config/signforge/TURBO_TOKEN`, and the same for `TURBO_READ_TOKEN`. The Worker never sees the signature key.
  5. `pnpm exec wrangler deploy`. It prints the Worker's URL.
  6. GitHub: `gh secret set TURBO_TOKEN < ~/.config/signforge/TURBO_TOKEN`, `gh secret set TURBO_REMOTE_CACHE_SIGNATURE_KEY < ~/.config/signforge/TURBO_REMOTE_CACHE_SIGNATURE_KEY`, `gh variable set TURBO_TEAM --body signforge`, and last `gh variable set TURBO_API --body <the URL>`, which turns it on.

- **Rotating one secret.** Regenerate only that one: `(umask 077; openssl rand -hex 32 > ~/.config/signforge/<NAME>)`. Then put it where it is used:
  - `TURBO_TOKEN`: `pnpm exec wrangler secret put TURBO_TOKEN < ~/.config/signforge/TURBO_TOKEN` (from `infra/turbo-cache`), then `gh secret set TURBO_TOKEN < ~/.config/signforge/TURBO_TOKEN`. A CI run between the two gets a 401 and runs its tasks without the remote cache.
  - `TURBO_READ_TOKEN`: `pnpm exec wrangler secret put TURBO_READ_TOKEN < ~/.config/signforge/TURBO_READ_TOKEN`. Laptops pick it up from the file the next time they source `turbo.env`.
  - `TURBO_REMOTE_CACHE_SIGNATURE_KEY`: `gh secret set TURBO_REMOTE_CACHE_SIGNATURE_KEY < ~/.config/signforge/TURBO_REMOTE_CACHE_SIGNATURE_KEY`. The Worker never sees it. Every entry fails its check until CI has written it again, so the next runs rerun everything once.

## Keeping it fast

- Declare what a test reads. A test that reads files outside its package needs that package as a dependency, or the directory in `globalDependencies` if no package owns it (better: make it a package, as `examples/` is). Otherwise a change there either skips the test on pull requests and on pushes to `master`, until the nightly run, or, with a warm cache, replays a stale result.
- Keep the repo-wide checks repo-wide only while they take seconds. Anything slower should become a Turbo task in the package it checks.
- Keep the workflow's `paths:` filter to files no test reads. A file a test reads that the filter leaves out (as `fonts/README.md` is put back) would change without a run.
- The player's tests were the longest task: about 14 minutes on GitHub's two-core runner (2026-11-22), most of it `browser/templates.test.ts` (about 13.5 min), which played every template, so any template change ran all of it. Each template's browser tests are now their own task (#272, [below](#per-template-tests-272)), so a pull request that changes one template runs only that one. The slowest is the Info frame's, about 4 m 40 s on a laptop, for its 288 rail × crawl × toggle settings; the rest take 5 s to 1 min. The player's own browser tests are about 2 min on a laptop. A change to the harness, the builder, the SDK or the contract still runs every template's, each in its own task.
- Every template change adds a spot to `examples/stress/spots`. While `examples/**` was a global dependency, the push that merged it reran every task of every package: of five `master` runs measured on 2026-11-21 and 22, three replayed nothing from the cache, one replayed 2 of 43 tasks and one 26 of 43. Now `examples/` is a package ([What "affected" means](#what-affected-means)), so such a push reruns the cli's tests and those of its dependents, not the contract's, db's, feeds' or media's.

## The API's workerd tests: no module cache on disk

`apps/api/vitest.config.ts` sets `fsModuleCache: false`. Vitest 5 turns that cache on by default, and with it the API's suite crashed ("Worker exited unexpectedly during started state") whenever a worker started after another had finished. That happens when there are more test files than workers, or with `--maxWorkers`. Each file still gets a fresh worker and its own workerd. The trouble is the start of the second one:
- With the cache on, a new worker asks Vitest for every module it already has on disk (`fetchWarmModules`). Vitest answers with paths to the cached files.
- workerd cannot read those paths. So `@cloudflare/vitest-plugin` (1.8.4) reads them in Node and inlines all the code into one WebSocket message.
- For the API that message was 32.35 MiB: 2,199 modules, measured 2026-11-18. That is over workerd's 32 MiB message limit, so workerd closes the socket (code 1009, "Message is too large") and Vitest reports the worker as exited.

Without the cache on disk, the warm list is empty, and each module is fetched on its own (the largest is 1.5 MiB). packages/tools' warm message was 11 MiB and packages/db's under 0.25 MiB, so they keep the cache. If either one starts to crash the same way, give it the same setting. The bug is in the plugin: drop the setting once the plugin sends warm modules in pieces.

## The CMS e2e's workers

`apps/cms/playwright.config.ts` runs the e2e's specs side by side, three at a time, on a laptop and on CI, but each spec's own tests in order (`fullyParallel: false`). It runs against the built CMS: `global-setup.ts` builds it (about 3 s) and serves the built Worker with `vite preview`. Under `vite dev` each module compiled on its first request, which is what the warm-up, the 30 s hydration waits and most of the specs' `test.setTimeout` calls were for (#283).

GitHub's `ubuntu-24.04` runner has 4 cores for this repository since it went public (2026-11-23). On it, every run below passed. Each is the CMS e2e alone on its own runner, from the `e2e-measure` workflow #283 used and then removed (Playwright's own time):

| Setup | 1 worker | 2 workers | 3 workers | 4 workers |
| --- | --- | --- | --- | --- |
| `vite dev`, as on `master` before #283 (run 45124512959) | 18.5, 16.3 min | 10.2, 10.2 | 11.8, 8.7 | |
| Built CMS (run 45125869629) | 15.2, 16.5 | 8.1, 7.8 | 6.6, 7.2 | |
| Built CMS, cheaper `axe`, orgs through the API (runs 45146239608, 45147142350) | | | 5.9, 6.0, 7.5, 5.9, 6.0, 5.9, 7.4, 7.7 | 5.3, 5.4, 6.1, 5.3 |

In a full run of every task with the remote cache warm (45147984299, on this branch), the e2e took 6.2 min beside the others and the job 11 m 51 s. CI keeps 3 workers: 8 runs of 8 passed at 3. Four saved under a minute, and leave the API, the CMS and Chromium's GPU process no core of their own. Sharding does not pay: Playwright shards by spec when tests are not fully parallel, so two shards split the run 69 tests to 1 (6.9 min against 0.5), and each shard job repeats the install and the setup. On an 18-core Mac, 3 workers take 3.8–4.6 min (5.6 under `vite dev`).

What #283 changed beside the build, and why:
- `axe()` reads the CMS's own document once in each theme with the players' frames left out, and the frames alone, in the light theme, inside the fade guard. The guard used to cover the whole page, and on CI that one analysis outlasted a 4 s spot, so a fade began during each of its 5 tries (`playlists.spec.ts`, 2 runs of 7).
- Specs make their orgs through Better Auth's endpoint (`createOrg` in `e2e/helpers.ts`); only `sign-in-and-orgs.spec.ts` makes one through the page.
- No test sleeps or asserts on elapsed time: the waits are on requests, the page's state, or the page's clock (`page.clock` in `session-ended.spec.ts`).
- A failed test keeps its trace. Playwright 1.65 starts a trace chunk on every open context at each test, so the contexts a serial spec makes in `beforeAll` are traced too. CI's e2e artifact has the HTML report (`playwright-report`), with each test's time.
- The setup refuses an API or CMS port something already holds, found by binding it on 127.0.0.1 and ::1 (`portTaken`): an HTTP probe of 127.0.0.1 missed a CMS on ::1. Teardown kills each server's process group after SIGTERM.

On a 2-core runner (#249, 2026-11-22, runs 45107471407 and 45109633670), 2 or 3 workers failed 7 runs of 8, on timeouts and fades, and 1 worker took 22–26 min: Chromium drawing the real player on the stages used most of the CPU.

## Measured

On GitHub's `ubuntu-24.04` runner, 2026-11-22. It has four cores for a public repository, as this one is since 2026-11-23, and two for a private one; the measurements below are from the two-core runner. On two cores Vitest runs one test file at a time unless a config asks for more, and the `turbo run` step passes `--concurrency=100%`, one task per core: with Turbo's default of 10, the 13 template test tasks each start a Chromium at once and browser tests miss their waits. Times are the job's, from its start to its end; Turbo is the `turbo run` step.

The week before this workflow (2026-11-15 to 22, from the Actions API): 333 pull request runs, 2,602 minutes (2,760 billed, each job rounded up to a minute), and 105 `master` runs, 1,230 minutes (1,284 billed). Setup and the repo-wide checks take about 45 s of each run (checkout 2–6 s, pnpm 8–11 s, Node 4–7 s, store 6–9 s, install 3–6 s, the checks about 10 s). The rest is Turbo's tasks.

| Run | Before | After |
| --- | ---: | ---: |
| Draft pull request | the affected tasks on every push | job skipped, 0 minutes (45108818670) |
| Docs-only pull request or push | about a minute on a pull request, every task on `master`: 10 such runs, 43 minutes in the week | no run (#255); a pull request runs again, about a minute, since `master` requires `check` |
| Pull request, every task with a cold cache (no e2e) | 21 m 01 s, Turbo 19 m 58 s (#201, 44979171863) | 15 m 07 s, Turbo 14 m 06 s (#254, 45108976002) |
| `player:test` in that run | 1,168 s, one file at a time | 817 s, two files at a time (`templates.test.ts` 809 s beside the other 22) |
| Pull request, typical | about 4 min (#195 4 m 24 s, #246 3 m 55 s: 45069709571, 45104405919) | the same: what it affects |
| Push to `master` | every task: 14–31 min (44944143395 30 m 11 s, 44976726090 31 m 05 s, 45070332774 13 m 43 s, whose e2e failed after 10 min) | the tasks affected since the last green commit. In the week, 62 of the 105 pushes (741 minutes) changed no global dependency, template, contract, SDK, player or CLI |
| Nightly | none | every task, the Turbo cache replaying what did not change; skipped when the last nightly passed on the same commit |

The slowest tasks with cold caches (44944143395): `player:test` 1,161 s, the CMS e2e about 27 min beside them (one Playwright worker then; 6–7.5 min with three since #283: [The CMS e2e's workers](#the-cms-e2es-workers)), `api:test` 481 s, `tools:test` 248 s, `template-check:test` 157 s, `db:test` 126 s, `cms:lint` 153 s. The API's 28 files spend 103 s in their tests and the rest in each file's module transform (no module cache on disk, above) and setup.

TypeScript is 7.0.2, the native compiler, so there is nothing to gain from `@typescript/native-preview`: `tsc -p apps/api` takes 0.98 s on a laptop against 4.2 s with TypeScript 5.9.3, and every typecheck in the repo takes 7 s. In CI a typecheck takes 1–80 s only because it shares two cores with the tests.

Bun would not help. Install and setup are about 30 s of the run, and the slow tasks run in workerd (the API, tools and db through Cloudflare's Vitest pool), in Chromium (the player, the CMS e2e, template-check) and in Node, whatever installs the packages.

## Per-template tests (#272)

Before, `packages/player/browser/templates.test.ts` played every template inside `player:test`, so any template change ran all of it: 809 s of an 817 s `player:test` on CI's runner (#254, run 45108976002), and 517 s of 519 s on a laptop (2026-11-22). Now each template's tests are its own package's task, on the harness in `packages/template-test`. On the same laptop, at the PR's head:

| Task | Time | Tests |
| --- | ---: | ---: |
| `player:test` before (with templates.test.ts) | 519 s | 321 |
| `player:test` after | 114 s | 183 |
| All 13 template tasks together, `--force` | 4 m 48 s | 283 |
| `template-info-frame:test` | 282 s | 27 |
| `template-photo-promo:test` | 58 s | 37 |
| `template-countdown:test`, `template-room-status:test` | 43 s each | 18, 11 |
| `template-clock:test` | 5 s | 20 |

A change to `templates/clock` alone now runs `template-clock:test` (5 s) beside the cli's, the API's, the tools', the runtime check's and the CMS unit tests, and no longer `player:test`. The template tasks have more tests than templates.test.ts had (283, from 138) because the brand-colour checks that played six templates in one test now run per template.

## Deploying

`.github/workflows/deploy-demo.yml` deploys the `demo` environment to Cloudflare (`https://demo.signforge.alexrobinett.dev`) after `CI` succeeds on `master`, or on manual dispatch. It runs in dependency order: `signforge-template-check` (container image + Worker), D1 migrations on `signforge-demo`, `signforge-api-demo`, the player and CMS builds, `signforge-cms-demo`, and `pnpm seed:templates` when `SF_DEMO_ADMIN_TOKEN` is configured.

Required GitHub Actions repository secrets (environments need GitHub Pro on a private repository):
- `CLOUDFLARE_API_TOKEN` (Workers Scripts, Containers, D1, R2 and Queues edit permissions)
- `CLOUDFLARE_ACCOUNT_ID`
- `SF_DEMO_ADMIN_TOKEN` (optional: seeds base templates after deploy)

## Required status check

`master` has a ruleset, named `master` (Settings › Rules): no force push, no deletion, and every change through a pull request, with no approval required and no bypass, the owner's included. The player releases depend on it: their environment trusts `master` only (see [Player releases](#player-releases)).

It requires `check`, the CI workflow's job, to have passed on the pull request's head; not that the branch is up to date with `master`. So the workflow has no `paths:` filter on pull requests: a required check that never starts sits pending forever. A draft's skipped job counts as passed, and a draft cannot be merged anyway.

## Player releases

Two workflows put a player build on demo's screens through the device supervisor (#628). Both run by hand only (Actions, then the workflow, then "Run workflow"), never on a pull request. Every job that holds a secret runs in the protected `player-release` environment, so no secret is read until its reviewer approves that job. Those jobs run none of this repository's code or dependencies, only tools on the runner: openssl and curl, plus jq for the canary table. CI holds no Cloudflare credential. The API stores and registers releases (`/v1/player-releases`, docs/backend-plan.md).

- **Player release** (`player-release.yml`) has two jobs.
  - `build` has no environment and no secret. It builds `dist/player` with the run's number as its release number (`SF_PLAYER_RELEASE`), packs the tarball as the contract states it (`packages/cli/src/player-release.ts`), and writes the manifest.
  - `publish` first checks the artifact. Its manifest must name this run's number and format 1, and its tarball must be the size and hash the manifest says, at most 8 MiB (the most the API stores on the Free plan). It then signs the manifest's exact bytes with Ed25519 (`openssl pkeyutl -sign -rawin`). It then sends the manifest, the signature and the tarball to `POST /v1/player-releases/register`. The API checks the number again, the signature against demo's release key, and the tarball against the manifest. It stores the tarball in the `signforge-releases-demo` bucket and registers the release on `canary`. Re-running `publish` after a failure finishes the job.
  - The run number only goes up and needs no secret. The API takes only a number above the newest registered, so renaming the workflow file, which starts the count again at 1, would leave every later release refused.
  - **What the approval does not cover.** The reviewer approves the run, not the bytes. A poisoned dependency in `build` could still get one malicious player signed, as it could in any build it ran in. It cannot choose that player's release number: both `publish` and the API check it against the run's. A canary installs it first, and promotion needs a person.
- **Player promote** (`player-promote.yml`; input: the release number) also has two jobs, each approved on its own.
  - The first lists every canary screen by a short hash of its id: the release it runs and for how long, the releases it rolled back, and its last sync. It fails when a newer release is registered (promote that one instead: a canary is offered only the newest, so it may skip one), when no screen is a canary, when no canary has run exactly this release through the supervisor's 15-minute health gate, or when a canary rolled it back. The API refuses the promote for the same reasons.
  - The second moves the release to `stable`. Approve it only after reading the first job's summary.

Only demo is set up. When prod is, sign one release once and register it in both, so the release numbers stay one line.

`sh scripts/player-release-proof.sh [updater.py]` runs the same pack and the same openssl signing on your machine, with the contract's test-only key and no secret. It checks the result with WebCrypto, with Python `cryptography`, and with the supervisor's `read_manifest` and `extract`.

### Setting it up

1. **The environment `player-release`.** Create it before any dispatch, because dispatching first creates it with no protection. Give it a required reviewer, with "Prevent self-review" off so the owner can approve their own runs, and "Allow administrators to bypass configured protection rules" unticked. Under deployment branches, allow `master` only. A `master` ruleset ([Required status check](#required-status-check)) keeps a changed workflow from being pushed to `master` directly.
2. **Two environment secrets:**
   - `PLAYER_RELEASE_SIGNING_KEY` holds the Ed25519 private key, PKCS#8 PEM. Make it on your machine, so the private key goes only into the secret:

     ```sh
     umask 077
     openssl genpkey -algorithm ed25519 -out player-release.key
     openssl pkey -in player-release.key -pubout -out device/pi/player-release.pub
     gh secret set PLAYER_RELEASE_SIGNING_KEY --env player-release < player-release.key
     rm player-release.key
     ```

     Its public key goes in two places. One is `PLAYER_RELEASE_PUBLIC_KEY` in `apps/api/wrangler.jsonc`: the PEM's body on one line. The other is `device/pi/player-release.pub`; the API's tests fail if the two differ. Committing the `.pub` turns updates on, because `scripts/deploy-pi.sh` copies it to each screen. A lost or leaked key needs a new pair in all three places, then `deploy-pi.sh` on each screen.
   - `PLAYER_RELEASE_ADMIN_SECRET` is a random value, also set as the demo Worker's secret of the same name. Set it on both at once, without printing it, from `apps/api`:

     ```sh
     s=$(openssl rand -hex 32)
     printf %s "$s" | pnpm exec wrangler secret put PLAYER_RELEASE_ADMIN_SECRET --env demo
     printf %s "$s" | gh secret set PLAYER_RELEASE_ADMIN_SECRET --env player-release
     unset s
     ```
3. **The environment variable `PLAYER_RELEASE_API`** (set). This is the demo API's origin, with no trailing slash: `gh variable set PLAYER_RELEASE_API --env player-release --body https://<demo API host>`.
4. **The bucket and a deploy.** `signforge-releases-demo` must exist (`pnpm exec wrangler r2 bucket create signforge-releases-demo` in `apps/api`) before the API is deployed with its `PLAYER_RELEASES` binding.

A run's log and summary are public, like the repository. The workflows print release numbers, hashes and short screen hashes, never a screen's id, an org's name or the account id.

## Device OS images

`device-os.yml` releases both device OS images from one commit, as one numbered release, `device-os-<n>`, where `<n>` is the run's number:
- the x86_64 signage OS image for mini PCs ([device/bootc](../device/bootc/README.md)), built with podman and pushed to GHCR as `ghcr.io/<owner>/signforge-os`;
- the Raspberry Pi 4 image ([device/pi](../device/pi/README.md#the-pi-image)), Raspberry Pi OS Lite 64-bit built with Raspberry Pi's pi-gen and SignForge's stage, on an arm64 runner (`ubuntu-24.04-arm`), since pi-gen builds natively only;
- the x86_64 USB installer ISO, when the repository variable `SIGNFORGE_INSTALLER_SSH_KEY` is set (below).

Both images carry the same player build, made once by the `player` job as the player release workflow's build job makes it, and the supervisor, updater and player server from `device/pi`.

- **A push to `master`** that touches `device/bootc/`, `device/pi/image/`, `device/release/`, what a screen runs from `device/pi` (the supervisor, updater, player server and Wi-Fi setup, `kiosk.sh`, `tune.sh`, `packages`, the units, the polkit rule, the release key and floor) or the workflow, or a manual run with no input, builds both images. A change to the player alone builds none: screens take player updates from the signed release channel ([Player releases](#player-releases)). Neither does a change to the Pi's measurement tools, which the next image carries as they are. Then:
  1. The build jobs, `x86`, `pi` and `iso`, hold no write token, since they run third-party code: the player's dependencies (in `player`), dnf in the Containerfile, pi-gen's apt, bootc-image-builder. `x86` builds the image and hands it on as an OCI archive, `pi` builds `signforge-pi-<n>.img.xz`, and each writes its image's SBOM and scans it ([Security scans](#security-scans)). `iso` builds the installer from `x86`'s archive.
  2. `publish`, once they have, and only on `master`, runs none of their code. It pushes the x86 image by its commit, `:<commit SHA>`, and the ISO; attests each artifact's provenance; publishes the GitHub release `device-os-<n>` as a prerelease, the canary: the Pi image, each image's SBOM and vulnerability report, the x86 image's digest (`signforge-os.digest`) and `SHA256SUMS`; and moves the x86 image's `:canary` to that digest. Screens on `:canary` take it in their next nightly window. A failed build publishes nothing and moves nothing. A manual run on another branch builds and keeps its artifacts for 7 days, and publishes nothing.
- **A manual run with `promote`** set to a release's number (`gh workflow run device-os.yml -f promote=<n>`) makes that release stable without building anything. It runs in the protected environment `device-os-stable`, whose reviewer approves it first, as `player-release.yml`'s publish job is approved. It downloads the release and checks `SHA256SUMS`; checks with `gh attestation verify` that the Pi image and the x86 image were attested by this workflow from `master`; runs the security gate on the release's SBOMs; and only then copies the x86 image's digest to `:stable` with `skopeo copy`, tags the installer `:stable`, and makes the release a full release, marked latest. The bytes are the canary's, by digest, never a rebuild. Promoting an older release is how `:stable` goes back.

The repository variables:
- `SIGNFORGE_KIOSK_URL`, required for a release: the URL both images' kiosks open, `http://127.0.0.1:8090/index.html?content=https://<api-host>/v1/device`. On `master` the run fails at its first step without it, since a screen on the placeholder, whose API is `api.example.com`, pairs with nothing; a run on another branch uses the placeholder.
- `SIGNFORGE_WIFI_COUNTRY`, optional: the Pi image's Wi-Fi regulatory domain, two letters; `US` otherwise. Raspberry Pi OS keeps the radio off until one is set, and the Wi-Fi setup from a phone needs it on. Raspberry Pi Imager's own setting replaces it on a card it writes.
- `SIGNFORGE_INSTALLER_SSH_KEY`, optional: the public key the installer puts in root's `authorized_keys`. A released ISO is the same for every site, so it holds no Wi-Fi network (a screen sets that up from a phone) and the time zone UTC; the key is the one thing it needs, and a public key is not a secret. Without the variable no ISO is built. The ISO is past the 2 GiB a release asset may be, so it goes to GHCR as an OCI artifact, `ghcr.io/<owner>/signforge-os-installer:<n>`; `oras pull` fetches it. A machine it installs follows `:stable`, even from a canary release's ISO, since the installer names the image it was built from (`build-iso.sh`, `ISO_NO_PULL`).

Only `publish` and `promote` write, with the run's `GITHUB_TOKEN`, and the workflow holds no other secret: `packages: write` for GHCR, `contents: write` for the release, `id-token` and `attestations: write` for the attestations. Create the environment `device-os-stable` before the first promotion, with a required reviewer, "Prevent self-review" off and administrators not exempt, and `master` the only deployment branch; dispatching first creates it with no protection. Screens pull without a token only while the `signforge-os` package is public, and `oras pull` and `gh attestation verify oci://…` work without one only while both packages are.

**Cost.** One release runs the player build, then the x86 and Pi builds side by side, the ISO after the x86 build, then `publish`. This repository is public, so GitHub's standard runners, `ubuntu-24.04-arm` among them, cost no minutes; were it private, they would be billed per minute, arm64 at a lower rate than x86 on GitHub's current price list. None of it has run on a runner yet. On a 4-core arm64 Mac (Colima), pi-gen built the Pi image in 5 m 20 s, its work peaking at 12.4 GB, and the image is 837 MB; the x86 Containerfile, emulated on the same Mac with Docker, built in 7 m 21 s (dnf 5 min, `dracut -f` 101 s) to a 1.8 GB image. A guess for a runner, from that and the steps' sizes: 5 minutes for the player, 20 to 40 for each image, 15 to 25 for the ISO, 5 to 10 for `publish`, so about 1.5 to 2 runner-hours a release.

### Security scans

Each release's images are scanned by `device/release/scan.sh`, which holds the policy below, with syft for the SBOM and grype for the vulnerabilities, both at versions `device/release/tools.sh` pins with their hashes. Not trivy: it does not scan Fedora ("Unsupported os"), and grype reads Fedora's advisories.
- **What is scanned.** The x86 image's OCI archive, the bytes `publish` pushes; the Pi image's root partition, from the image file as written to a card. Each SBOM is SPDX JSON, `<image>.spdx.json`, kept with the release: grype finds the same matches in it as in the image (checked on a Debian image, 468 and 468).
- **The policy.** A critical vulnerability in one of the distribution's own packages (an rpm or a deb) with a fix released blocks promotion to stable: a rebuild picks the fix up, so a new canary is the remedy. Everything else is reported. That includes a critical with a fix in a Go module or Python library inside a distribution's binary, whose fix is upstream's and reaches the image only when Fedora or Debian rebuilds that package. The x86 image had 31 of those when it was built here (podman's Go dependencies and pillow) and none in its rpms; blocking on them would hold stable back with nothing to do but wait. Nor does a critical with no fix block: nothing could be promoted instead. At build the scan only reports, since a canary is how a fix gets tried. The gate runs at promotion, against grype's database as it is then, since a canary may wait days, and on the SBOMs, so no image is pulled again. A match the gate should not count (a false match, say) goes in a `.grype.yaml` ignore rule with its reason, by pull request.
- **Where it is reported.** In each job's summary, the release notes (per image: what blocks, other criticals with a fix, and all matches), and the reports `<image>.vulns.json` beside the SBOMs. Not GitHub code scanning: it is free on this public repository, but an image's findings are at paths inside the image, which match no file here, and the release holds the reports.
- **Raspberry Pi's packages.** The Pi image is Debian 13 to grype, and Raspberry Pi's own builds carry `+rpt` versions, which sort just after Debian's and so match its advisories. Chromium does not: Raspberry Pi's has an epoch Debian's has not (`1:156.0.8078.114-1~deb13u1+rpt1`), which sorts it after every fix, so grype reported nothing for it. `scan.sh` gives grype Chromium as Debian's version of the same build, and the SBOM keeps the real one. Checked on a built image: as shipped, no match, and the gate passes; with Chromium one release behind Debian's newest, 228 lines of critical fixes, and the gate fails.
- **What it does not see.** The Pi's kernel (`linux-image-*-rpi-*`, 6.18 on a 6.12 Debian) has no Debian data to match: its only matches are negligible ones with no fix. The firmware is the same. The player build is a bundle with no package manifest, so its JavaScript dependencies are not in the SBOM; the player has its own release channel.

**Provenance and signing.** `publish` attests each artifact with `actions/attest-build-provenance`: the x86 image by digest, the attestation pushed beside it in GHCR, and the Pi image and the ISO by file. `gh attestation verify <file> --repo <owner>/Signforge2` checks one, and promotion checks them. Screens do not check a signature yet, and making a mini PC check one is its own change:
- The attestations are keyless, signed with a certificate that names this workflow. A screen's `/etc/containers/policy.json` cannot check that: containers/image matches a Fulcio certificate by `subjectEmail` only (`containers-policy.json(5)`), and a GitHub Actions certificate holds the workflow's URI, not an email.
- So a screen would check a long-lived key, as the player releases' Ed25519 key is checked: a cosign key pair, its private key a secret only `publish` reads, each image signed when it is pushed, and the public key with a `sigstoreSigned` policy and `use-sigstore-attachments` in the image.
- bootc enforces a policy only for an image switched to with `--enforce-container-sigpolicy`, and the installer switches without it (`bootc switch --mutate-in-place`), so the kickstart and every installed screen move too. And a screen that cannot fetch a signature takes no update, which wants a VM test before it ships.

A Pi is written once, by a person, who can check the file with `gh attestation verify` first.
