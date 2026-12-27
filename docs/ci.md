# CI

Two jobs in `.github/workflows/ci.yml`, `check` and `e2e`, on pull requests that are ready for review, on pushes to `master`, nightly and by hand, and two more, `oracles` and `oracle-gaps`, nightly and by hand only ([Oracles nightly](#oracles-nightly)). (The player release workflows, run by hand only, are in [Player releases](#player-releases), the signage OS image's and its weekly scan in [Device OS image](#device-os-image), the Pi image's in [Pi image](#pi-image), and the dependency scan in [CVE scan](#cve-scan).) `check` runs Turbo's tasks (typecheck, test and the CMS ESLint) and the repo-wide checks. `e2e` is the CMS end-to-end run, split across seven runners that start beside `check` ([The CMS e2e's shards](#the-cms-e2es-shards)).

- **A pull request** runs typecheck, test and lint for the packages its diff affects. When the CMS or a package it depends on is among them, the `e2e` jobs run the CMS end-to-end run (`test:e2e`) too, on their seven runners beside `check`. So run locally only the specs you changed or that cover what you changed (`pnpm --filter @signforge/cms test:e2e e2e/<name>.spec.ts`), not the whole run: from 2026-11-07 to 2026-12-25 agents ran the whole e2e 344 times on one Mac, 35 hours of Playwright's own time at a median of 5.7 minutes, often several checkouts at once.
- **A draft pull request** runs nothing: the jobs are skipped. Marking it ready (`gh pr ready <n>`) starts the run.
- **A push to `master`** runs every task, the CMS end-to-end run included, of the packages affected since the newest `master` commit whose CI passed. Each green run vouches for the one before it, so what a red or cancelled run did not get through runs again on the next push. When none of the 20 newest green non-PR runs is on a commit HEAD contains, or the Actions API cannot be read (the log says why), it runs everything, and so it does when the root `package.json` or the lockfile's root importer changed since that commit (see [What "affected" means](#what-affected-means)). A red `master` run is fixed first, before more merges.
- **The nightly run** (07:30 UTC) and **a manual run** (Actions, CI, "Run workflow", or `gh workflow run ci.yml`) run every task, so nothing an affected run leaves out goes untested for long. Tasks whose inputs did not change replay from the Turbo cache; the e2e always runs. The nightly run does nothing when the last nightly run passed on the same commit. Beside them, `oracles` runs the oracle tests on a fresh seed and `oracle-gaps` the gap ratchet.
- **A change to docs and Markdown only** (`docs/**`, `**/*.md`, but not `fonts/README.md`, which the compiler's fonts test checks) starts no run on `master`. On a pull request it runs the install and the repo-wide checks, about a minute, with no package's tasks: `master` requires `check` ([Required status check](#required-status-check)), and a pull request that started no run would wait for it forever.

**Agents** open pull requests as drafts (`gh pr create --draft`), run their local checks (`pnpm lint`, `pnpm typecheck`, the tests of what they touched and the CMS e2e specs that cover it), push their fixes, and only then mark the pull request ready. Every push to a ready pull request runs CI, and a new push cancels the run in progress, so push to a ready pull request only what it needs. Runs are grouped by event and ref. A push to `master` never cancels the run in progress: it waits behind it, and a newer push replaces it in the queue, so a master run always finishes and the demo deploy that follows a green one can start. A master push never touches the nightly or a manual run either.

## What runs

1. Install, with the pnpm store restored from the cache.
2. The repo-wide checks, a few seconds each, on every run: Biome lint, the format check on changed files, knip, jscpd, `turbo boundaries`, the contract-commit check, the template-dependency check, packages/db's import-boundary scan, the Pi's Python tests (`device/pi/test_*.py`), and the CMS deploy config: the player and the CMS built for demo, whose generated Wrangler config must equal `apps/cms/deploy/wrangler.demo.expected.json` ([Deploying](#deploying)).
3. The plan (`scripts/ci-plan.sh`, which every `e2e` job runs too, so they plan by the same rules) picks the base `--affected` compares against (a pull request's base; on `master`, the newest commit whose CI passed, found with the Actions API; none on a nightly or manual run), then `turbo run … --dry=json` lists the tasks that will run (on a pull request, `test:e2e` only when the diff affects the CMS). `check` runs them all but `test:e2e`; the `e2e` jobs run the CMS e2e only when the plan has it. Chromium is installed only if one of them is the test of a package that declares a Playwright dependency or the template harness (today the player, the CMS, media, tools, template-check, the look kit and every template).
4. The stress media, only if the cli's or the tools' tests run (see [Stress media](#stress-media)).
5. `turbo run typecheck test lint --affected --summarize`, without `--affected` on a nightly or manual run, with Turbo's cache restored from earlier runs. The job may run 40 minutes: with every cache cold, typecheck, test and lint took 13 on the 4-core runner (47057964627; 15–21 on the 2-core one, #254 and #201). Before #796 the job ran the CMS e2e too, which took 12.2 of a `master` run's 14 minutes (47045243363).
6. `check`'s timing summary on the run's page: each step's time, then each Turbo task's time and whether it came from the cache (`scripts/ci-summary.sh`). When GitHub's API fails to give the step times, the summary says so in one line and the step still passes. The `e2e` jobs write none: each one's time is on the run's page, and Playwright's list of tests is in its log.
7. Beside `check`, each `e2e` job installs, runs the plan, and runs its part of the CMS e2e: see [The CMS e2e's shards](#the-cms-e2es-shards).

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

- **pnpm store**: restored on every run, keyed by the lockfile, falling back to the newest store. It is saved only from `check` on `master`: an upload took up to a minute, and a pull request would pay that again on each new lockfile.
- **Playwright**: the headless shell (`playwright install --only-shell chromium`, which every browser test uses), keyed by the Playwright version in the lockfile. Saved by `check`, restored by the `e2e` jobs. System packages are installed only when the shell links a library the runner lacks. On GitHub's Ubuntu 24.04 image none is missing, which saves the 15 s apt run.
- **Script fonts** (#230): when the Alert's browser tests run, `fonts-thai-tlwg` and `fonts-noto-core` are installed with apt, not cached. Its tests check that the clipping takes no ink from real scripts' marks (Thai tone marks, Arabic and Hebrew points), and need fonts that draw those scripts: without them the glyphs are empty boxes and the check passes on nothing. The runner's image may have none, and the shell's own system packages are not installed when nothing is missing (above). CJK is not needed: its cases check regions, not ink. Other tasks do not pay for it. The `e2e` jobs install them too: `spots.spec.ts` fills an Alert with U+FDFD and waits for the shrink warning, which an empty box never draws. Before the split the e2e shared `check`'s runner and got them whenever the Alert's tests were planned.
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
- **CI.** The `check` job passes the repository variable `TURBO_TEAM` and the secrets `TURBO_API`, `TURBO_TOKEN` and `TURBO_REMOTE_CACHE_SIGNATURE_KEY` to Turbo. `TURBO_API` is a secret because it names where the token is sent: someone who could set a variable could otherwise collect the token. The token is passed only when `TURBO_API` is set, so it never reaches Turbo's default server, which is Vercel's. While `TURBO_API` is unset, Turbo says "Remote caching disabled" and every task runs. A pull request from a fork gets no secrets, so its tasks run without the cache.
- **Laptops.** Read-only, with the read token. Keep it out of the repository, for example in `~/.config/signforge/turbo.env`, mode 600:

  ```sh
  export TURBO_API=https://signforge-turbo-cache.signforge-spike-m3-platform.workers.dev
  export TURBO_TEAM=signforge
  export TURBO_TOKEN=$(cat ~/.config/signforge/TURBO_READ_TOKEN)
  export TURBO_REMOTE_CACHE_SIGNATURE_KEY=$(cat ~/.config/signforge/TURBO_REMOTE_CACHE_SIGNATURE_KEY)
  ```

  The root scripts load that file themselves when it is there (`scripts/turbo.sh`): `pnpm typecheck`, `pnpm test`, `pnpm lint` and `pnpm turbo run <task> --filter=<package>`. `pnpm exec turbo` does not, so use `pnpm turbo`. Turbo reads the cache and keeps writing only its local `.turbo/cache`. `SIGNFORGE_TURBO_ENV` names another file, and `SIGNFORGE_TURBO_ENV=/dev/null` runs without the remote cache. In a new checkout of `master` with an empty local cache, `turbo run typecheck test` replayed 64 of 64 tasks in 1.6 s with the file loaded, and without it ran them all in 5 m 21 s and about 1,780 CPU-seconds (2026-12-25, an 18-core Mac, one run each).
- **Setting it up.** Done on 2026-11-23: the Worker is `https://signforge-turbo-cache.signforge-spike-m3-platform.workers.dev`. To build it again, the owner runs these from `infra/turbo-cache`, after `wrangler login`:
  1. `pnpm exec wrangler r2 bucket create signforge-turbo-cache`
  2. `pnpm exec wrangler r2 bucket lifecycle add signforge-turbo-cache expire-30-days --expire-days 30 --force`
  3. Generate each secret into a file only you can read, and never paste it into a chat, an issue or a log: `(umask 077; mkdir -p ~/.config/signforge; for s in TURBO_TOKEN TURBO_READ_TOKEN TURBO_REMOTE_CACHE_SIGNATURE_KEY; do openssl rand -hex 32 > ~/.config/signforge/$s; done)`
  4. `pnpm exec wrangler secret put TURBO_TOKEN < ~/.config/signforge/TURBO_TOKEN`, and the same for `TURBO_READ_TOKEN`. The Worker never sees the signature key.
  5. `pnpm exec wrangler deploy`. It prints the Worker's URL.
  6. GitHub: `gh secret set TURBO_TOKEN < ~/.config/signforge/TURBO_TOKEN`, `gh secret set TURBO_REMOTE_CACHE_SIGNATURE_KEY < ~/.config/signforge/TURBO_REMOTE_CACHE_SIGNATURE_KEY`, `gh variable set TURBO_TEAM --body signforge`, and last `gh secret set TURBO_API --body <the URL>`, which turns it on.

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

In a full run of every task with the remote cache warm (45147984299, on this branch), the e2e took 6.2 min beside the others and the job 11 m 51 s. CI keeps 3 workers: 8 runs of 8 passed at 3. Four saved under a minute, and leave the API, the CMS and Chromium's GPU process no core of their own. That was one runner; the run is now split across seven ([below](#the-cms-e2es-shards)). On an 18-core Mac, 3 workers take 3.8–4.6 min (5.6 under `vite dev`).

What #283 changed beside the build, and why:
- `axe()` reads the CMS's own document once in each theme with the players' frames left out, and the frames alone, in the light theme, inside the fade guard. The guard used to cover the whole page, and on CI that one analysis outlasted a 4 s spot, so a fade began during each of its 5 tries (`playlists.spec.ts`, 2 runs of 7).
- Specs make their orgs through Better Auth's endpoint (`createOrg` in `e2e/helpers.ts`); only `sign-in-and-orgs.spec.ts` makes one through the page.
- No test sleeps or asserts on elapsed time: the waits are on requests, the page's state, or the page's clock (`page.clock` in `session-ended.spec.ts`).
- A failed test keeps its trace. Playwright 1.65 starts a trace chunk on every open context at each test, so the contexts a serial spec makes in `beforeAll` are traced too. CI's e2e artifact has the HTML report (`playwright-report`), with each test's time.
- The setup refuses an API or CMS port something already holds, found by binding it on 127.0.0.1 and ::1 (`portTaken`): an HTTP probe of 127.0.0.1 missed a CMS on ::1. Teardown kills each server's process group after SIGTERM.

On a 2-core runner (#249, 2026-11-22, runs 45107471407 and 45109633670), 2 or 3 workers failed 7 runs of 8, on timeouts and fades, and 1 worker took 22–26 min: Chromium drawing the real player on the stages used most of the CPU.

## The CMS e2e's shards

The `e2e` jobs split the CMS e2e across seven runners, each a matrix entry of the `e2e` job, started beside `check`. Each installs, runs the plan (`scripts/ci-plan.sh`) and, when the plan has `@signforge/cms#test:e2e`, restores Playwright and runs `pnpm --filter @signforge/cms test:e2e` with its own arguments. Its setup builds the player and the CMS, starts its own API with a fresh database and seeds the templates, as on a laptop, so the job builds nothing first. Turbo's `test:e2e` depends on its dependencies' `typecheck`, which leaves no files: `check` runs those, and a failure there fails the run.

- `e2e 1` to `e2e 6`: `--project=desktop --project=phone --shard=i/6`. Playwright shards whole spec files when tests are not fully parallel, cutting at equal test counts, so a shard's time is that of the specs it happens to hold. Six was measured against four: four put overview, playlists, publishing, schedule and integrations in one shard, whose e2e step took 4 m 34 s against about 3 m 20 s for the others (47055566054). `playwright test --list --shard=i/6` shows which specs each one holds.
- `e2e poller`: `--project=poller --no-deps`, `table-sources.spec.ts` alone. The `poller` project depends on `desktop` because the real poller polls every org's due sources while other specs write their polls by hand. Playwright 1.65 runs a project's dependencies whole in any shard that holds one of its tests, so `--shard` over every project put all 176 `desktop` tests and the 4 `poller` tests in shard 1 and left two shards empty (`playwright test --list --shard=i/4`). On its own runner the spec still runs alone, with a database no other spec touched, which is what the dependency was for.

On a failure each job uploads its results as `cms-e2e-<shard>`. A failed shard does not cancel the others (`fail-fast: false`), and the workflow's concurrency group covers the whole run, so the e2e jobs wait, run and are cancelled with `check`.

Measured with every task's cache warm, as on a `master` push (run 47059841528, a manual run, 2026-12-03): `check` 1 m 04 s (65 of 65 Turbo tasks from the cache), the e2e jobs 2 m 06 s to 5 m 07 s, and the run 5 m 07 s from its first job's start to its last job's end. Before the split, `master` run 47045243363 took about 14 minutes, 12.2 of them the e2e. Each job spends about 40 s on checkout, install and Playwright, 10–30 s on the script fonts' apt run, and about a minute of its e2e step on the setup (the builds, the API, the seed). The e2e steps took 1 m 10 s to 4 m 21 s in that run and 1 m 02 s to 4 m 57 s in the one before (47057964627): the slowest is whichever shard holds the long serial specs (spots and spot-sources; playlists, publishing and schedule), and a runner's speed varies by a minute between runs.

## Oracles nightly

The oracle tests (TanStack Oracles: `packages/player-core/oracles/`, `apps/cms/oracles/`) run on every change inside each package's `test`, on the pinned seed `20261204`. The `oracles` and `oracle-gaps` jobs add what is too slow or too random for that, and run only when `github.event_name` is `schedule` or `workflow_dispatch`: a pull request or a push never starts them, and the plan step in `oracles` (`scripts/ci-plan.sh`) skips the rest, `oracle-gaps` included, on a nightly when the last nightly passed on the same commit, as `check` does.

- **The campaign** (`scripts/oracle-campaign.sh`) runs every oracle suite on a fresh seed with ten times the histories (`ORACLE_RUNS_MULTIPLIER=10`). Its first line is the seed. To replay a failed night locally: `ORACLE_SEED=<seed> sh scripts/oracle-campaign.sh`, or one package: `ORACLE_SEED=<seed> ORACLE_RUNS_MULTIPLIER=10 pnpm --filter @signforge/cms exec vitest run --config vitest.oracle.config.ts` (player-core: `pnpm --filter @signforge/player-core oracles:random` with the same variables). A failing law also prints its own replay line. A fresh seed that fails is a finding: file an issue with the seed.
- **The gap ratchet** (`scripts/oracle-gaps.sh`) runs `oracle-gaps` at seed `20261203` on each source file listed in `scripts/oracle-gaps-baseline.tsv`. `oracle-gaps` exits 0 whatever it finds, so the script compares each file's gaps with its row and fails when they rise, when a listed file is gone, or when the check is refused or a law fails its baseline; it names the file and prints the new gaps. After each row it prints `time <file>: <seconds>s`. In CI each row is a job of its own, `gaps <package> <source>` in the `oracle-gaps` matrix, which the `oracles` job fills from the baseline's rows; it runs even when the campaign failed, and one row's failure does not stop another. A row gets `ORACLE_GAPS_ROW_MINUTES` (default 40): past it the script stops `oracle-gaps` and fails the row with `FAIL <file>: over the 40-minute row limit; judged <k> of <n> mutants`, from the run's last progress line (`judged no mutant yet` before its first, which comes after 25 mutants), before the job's 50-minute limit could end it without a name. CI runs three mutants at a time (`ORACLE_GAPS_CONTEXTS: 3`): on four CPUs that judged a mutant 18% faster than `oracle-gaps`' default of two, and four or six were no faster. Unset, as locally, `oracle-gaps` picks the machine's CPUs minus two. Locally: `sh scripts/oracle-gaps.sh` for every row, one at a time, or `sh scripts/oracle-gaps.sh apps/cms src/lib/schedule.ts` for one.
- **Lowering a baseline.** When a file's gaps drop, the ratchet still passes and prints `LOWER <file>: <n> gaps, baseline <m>`. Set that row to `<n>` in the change that closed them. A source file a new oracle owns gets a row with its measured count. A count never goes up: `check` runs `scripts/check-oracle-baseline.sh`, which fails a change that raises a row.

`oracle-gaps` (`@tanstack/oracles` 0.0.1) bundles each workspace dependency into its state folder in the OS temp directory and leaves `@signforge/contract` out of the bundle, so the CMS's `@signforge/feeds` and `@signforge/media-check` bundles cannot find it and every mutant comes back blocked (#807). The script gives each package a temp directory of its own with the package's `node_modules` linked into it, which Node's lookup reaches from the state folder.

Measured locally on an 18-core Mac, 2026-12-03: the ratchet 10 m 06 s to 10 m 20 s for its 18 files (about 3,100 CPU-seconds), the counts the same in both runs; the campaign 25 s. On the runner (manual run 47249909639, 2026-12-04): the job 33 m 31 s, the campaign 1 m 25 s, the ratchet 31 m 31 s with the same counts. That job's 60-minute limit then held the whole ratchet. On every nightly from 2026-12-04, after `apps/cms/oracles/schedule-week.oracle.ts` went from 20 s to 92 s unmutated, it ran out on `apps/cms src/lib/schedule.ts` (373 mutants): in 48253525372 the eight rows before it took about 2.5 min each, the campaign about 3, and schedule.ts sat 38 min until the limit cancelled the run, so the rows after it got no verdict. Hence a job and a limit per row. Locally, 2026-12-09: `apps/cms src/lib/audit.ts` 271 s.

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

`.github/workflows/deploy-demo.yml` deploys the `demo` environment to Cloudflare (at `https://<CMS_HOSTNAME>`) after `CI` succeeds on `master`, or on manual dispatch. It runs in dependency order: `signforge-template-check` (container image + Worker), D1 migrations on `signforge-demo`, `signforge-api-demo`, `signforge-cms-demo` (with the player build), and `pnpm seed:templates` when `SF_DEMO_ADMIN_TOKEN` is configured. The deployment's own values are not in the configs: the workflow renders them in from the variables below with `scripts/render-wrangler.ts` and deploys the rendered configs (docs/self-hosting.md, "Your values"; `.env.example` says what each is).

The Cloudflare API token can replace every Worker and read every org's data, so it never shares a runner with this repository's dependencies. Three jobs:

- `build` holds no secret. It installs, builds the player and the CMS, and bundles the API and the template check with `wrangler deploy --dry-run --outdir dist/worker`, which needs no credentials and none of the placeholders' values. It uploads `apps/template-check/dist` (the bundle, and the runner the container image copies), `apps/api/dist/worker` and `apps/cms/dist` as the artifact `deploy`.
- `deploy` runs in the GitHub environment `demo`. It checks out the commit for the configs, the migrations and `scripts/render-wrangler.ts`, downloads the artifact into `$RUNNER_TEMP`, and copies only its three `dist` folders into `apps/`, so the artifact cannot overwrite a tracked file or add one (Wrangler loads a `.env` from the step's folder). The CMS's `dist/server/wrangler.json` is generated in `build`, and Wrangler acts on all of it in the step that holds the token. That covers a `build.command`, which it runs, the Worker's name, routes and bindings, and the paths of the files it uploads. So before the render the job fails unless that config equals `apps/cms/deploy/wrangler.demo.expected.json`, value for value, keys sorted (`scripts/cms-deploy-config.sh`). The only exceptions are `configPath` and `userConfigPath`, which must name this checkout's `apps/cms/wrangler.jsonc`. The check covers the config, not the code: the Worker bundle and the client assets are what `build` made, and they are what the deploy uploads. `check` in CI builds the CMS for demo and compares the same file on every run, so a change that alters the generated config, such as a Cloudflare Vite plugin upgrade, fails in its pull request. Regenerate the file with `pnpm cms:deploy-config`. The job then installs Wrangler alone with npm, at the version `pnpm-lock.yaml` has, with no install scripts. There is no workspace install in this job: an install script could write `$GITHUB_ENV` and so reach the later steps that hold the token. It renders the configs with Node 26, which runs the script without `tsx`, and uploads each Worker with `--no-bundle`. template-check's config runs `pnpm build` before every deploy, for `wrangler dev`, so the job deploys a copy without that line. Wrangler builds the container image here, with Docker, from the artifact's `dist`. `CLOUDFLARE_API_TOKEN` is set on the four Wrangler steps only.
- `seed` pushes the base templates. The CLI builds each template from source, so this job installs everything; it runs in the `demo` environment for `SF_DEMO_ADMIN_TOKEN` and `WORKERS_DEV_SUBDOMAIN`, which it holds on its one step, and it is given no Cloudflare credential.

A Wrangler upgrade in the lockfile needs the same version in the `deploy` job's install step.

Secrets of the `demo` environment (`gh secret set <NAME> --env demo`):
- `CLOUDFLARE_API_TOKEN`, with only what the deploy uses (docs/self-hosting.md, "GitHub Actions").
- `CLOUDFLARE_ACCOUNT_ID`.
- `D1_DATABASE_ID`, `CMS_HOSTNAME` and `EMAIL_FROM`. A run with any unset fails at its render step, before it deploys anything.
- `SF_DEMO_ADMIN_TOKEN` and `WORKERS_DEV_SUBDOMAIN` (optional: `seed` pushes the base templates after the deploy, to the API's `workers.dev` address).
- `PAIR_DIRECTORY` (optional), and `EMAIL_DAILY_LIMIT` (optional: the messages the API may send a day; set it to the account's Email Sending quota; empty, 100).

Two reasons put them in the environment and not in the repository. A repository secret can be read by a workflow file pushed on any branch, and an environment's secret only by a job the environment lets run: if a credential was a repository secret first, delete that copy (`gh secret delete <NAME>`), or the move changes nothing. And the values that are no credential still steer the deploy: `CMS_HOSTNAME` becomes the origin the API trusts for sign-in, `WORKERS_DEV_SUBDOMAIN` names the host the admin token is sent to, and `D1_DATABASE_ID` picks the database. Fewer people and tokens can set a secret than a variable, so none of them is a variable. GitHub masks them in the logs.

The `demo` environment allows `master` only (Settings → Environments → `demo` → "Deployment branches and tags"), so a manual run from another branch is refused before it gets a secret. A fork sets this up itself: the first run creates the environment with no rule. It has no required reviewer, so a merge to `master` deploys without a click. To require approval before every deploy, tick "Required reviewers" there and add yourself, with "Prevent self-review" off so you can approve your own runs. A run then asks twice, for `deploy` and for `seed`.

## CVE scan

`.github/workflows/cve-scan.yml` runs `pnpm audit --audit-level moderate` on the lockfile (no install), daily at 06:00 UTC, on every push to `master` that changes `pnpm-lock.yaml`, and by hand (`gh workflow run cve-scan.yml`). The run's page lists what it found. A report that does not parse fails the job, so a broken scan never reads as clean; findings do not fail it.

When it finds advisories at moderate or above, it posts them to a T3 Code webhook task on a maintainer's machine (`T3_CVE_WEBHOOK_URL`, a secret of the environment `cve-scan`, which allows `master` only: `gh secret set T3_CVE_WEBHOOK_URL --env cve-scan`, and no copy among the repository's secrets; whoever holds the URL can start the task). That task checks the run and the open pull requests labelled `security`, and if they do not already cover the findings it hands the fix to an agent on the agent devbox. The agent:
- updates within range first, then raises the parent, then adds a `pnpm.overrides` entry only if neither works;
- runs lint, typecheck, knip, jscpd and the unit tests;
- opens one pull request labelled `security`. It never merges and never deploys;
- turns a fix that needs a breaking major version into an issue labelled `security` and `needs-triage`.

T3 holds a request that arrives while that machine is offline and runs it when it is back, unless it is more than a day old; the next day's scan sends it again. This scan does not cover the signage OS image, whose Fedora packages are updated only when the image is rebuilt: it has its own scan ([Image scan](#image-scan)).

## Required status check

`master` has a ruleset, named `master` (Settings › Rules): no force push, no deletion, and every change through a pull request, with no approval required and no bypass, the owner's included. The player releases depend on it: their environment trusts `master` only (see [Player releases](#player-releases)).

It requires `check`, the CI workflow's job, to have passed on the pull request's head, not that the branch is up to date with `master` (the `e2e` jobs are not required: a shard that fails shows red on the pull request and does not block the merge, so read them before merging). So the workflow has no `paths:` filter on pull requests: a required check that never starts sits pending forever. A draft's skipped job counts as passed, and a draft cannot be merged anyway.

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
3. **The environment secret `PLAYER_RELEASE_API`** (set). This is the demo API's origin, with no trailing slash: `gh secret set PLAYER_RELEASE_API --env player-release --body https://<demo API host>`. It is a secret because it names where the admin secret is sent.
4. **The bucket and a deploy.** `signforge-releases-demo` must exist (`pnpm exec wrangler r2 bucket create signforge-releases-demo` in `apps/api`) before the API is deployed with its `PLAYER_RELEASES` binding.

A run's log and summary are public, like the repository. The workflows print release numbers, hashes and short screen hashes, never a screen's id, an org's name or the account id.

## Device OS image

`device-os.yml` builds the signage OS image for mini PCs ([device/bootc](../device/bootc/README.md)) with podman and pushes it to GHCR as `ghcr.io/<owner>/signforge-os`. It runs `pnpm build:player` first, set up as the player release workflow's build job is: the image carries that build, and the Pi's supervisor, updater and player server from `device/pi`.

- **A push to `master`** that touches `device/bootc/`, one of the six `device/pi` files the image copies (`supervisor.py`, `updater.py`, `player_web.py`, `wifi_setup.py`, `player-release.pub`, `player-release.floor`) or the workflow, or a manual run with no input, builds the image, pushes it as `:canary` and as `:<commit SHA>`, and scans it ([Image scan](#image-scan)). A change to the player alone builds no image: screens take player updates from the signed release channel ([Player releases](#player-releases)). The repository secret `SIGNFORGE_KIOSK_URL`, when set, is the URL the kiosk opens, `http://127.0.0.1:8090/index.html?content=https://<api-host>/v1/device`; otherwise the Containerfile's placeholder, whose API is `api.example.com`. The build refuses a value that is not one line starting `http://127.0.0.1:8090/index.html?`, since a second line would be another setting of the kiosk, Chromium's flags included; the Pi image's build does the same. The check does not choose the API, which is why the value is a secret, though nothing in it is confidential: whoever can set it names the server new images pair with. Devices on `:canary` take it in their next nightly window.
- **A manual run with `promote`** set to a commit SHA tags that commit's image `:stable` with `skopeo copy`: the same bytes a canary ran, never a rebuild. It takes only a full SHA, not `:canary`, which may have moved on since. The `gate` job first resolves the tag to a digest and scans it; `stable` copies that digest, and only if the gate passed.

`canary` and `stable` write with the run's `GITHUB_TOKEN` (`packages: write`), and hold no other secret. `scan` and `gate` run the scanners and hold only `contents: read`. Devices, and the scans, pull without a token only while the package is public.

### Image scan

`device/release/scan.sh` scans the image by digest, reading it from GHCR: syft writes its SBOM (SPDX JSON) and grype matches the SBOM against its vulnerability database, which includes Fedora's advisories. Both are pinned with their sha256 in `device/release/tools.sh`. Not trivy: 0.77.0 (2026-12-01) still finds no OS in this image ("Unsupported os") and scans only its Go binaries. Each scan keeps `signforge-os.spdx.json`, `signforge-os.vulns.json`, `signforge-os.vulns.txt` and `summary.md` as the run's artifact, and puts the summary on the run's page: counts by severity, with and without a fix, and each critical and high with a fix.

- **After each canary push**, the `scan` job scans the pushed digest. It reports and never fails on findings: a canary is how a fix gets tried.
- **At promotion**, `gate` scans the candidate against grype's database as it is then, since a canary may wait days, and fails the run before `:stable` moves when the image has a critical in one of Fedora's packages (an rpm) with a fix released. A rebuild picks such a fix up, so a new canary is the remedy. Everything else is reported, not blocking: a critical with no fix (nothing could be promoted instead), and one in a Go module or Python library inside a Fedora binary, whose fix reaches the image only when Fedora rebuilds that package.
- **Weekly**, `device-os-scan.yml` (Mondays 07:00 UTC, and by hand: `gh workflow run device-os-scan.yml`) scans what `:canary` and `:stable` point at now, since new CVEs land against images already published; a tag not pushed yet is skipped. When one has a critical or high with a fix in Fedora's packages, it opens that tag's issue labelled `security` ("Signage OS image :<tag> has vulnerabilities a rebuild fixes"), or updates the open one, and closes it when a later scan finds none. The fix is a rebuild, and a rebuild ships to screens, so the workflow never starts one: a person does, by a push to `master` that touches the image or a manual run of `device-os.yml`, then promotes the canary.

A scan step that fails, a registry or database download say, fails its job: a broken scan never reads as clean.

## Pi image

`pi-image.yml` builds the Raspberry Pi 4 image ([device/pi/image](../device/pi/README.md#the-pi-image)) on an `ubuntu-24.04-arm` runner, since pi-gen builds an arm64 root natively only. It runs on a pull request that changes `device/pi/` or the workflow, and by hand (Actions, "Pi image", "Run workflow"). A newer push to the same pull request cancels the older run.

It runs `pnpm build:player`, then `device/pi/image/build.sh ci-<run number>`, with the kiosk URL from the repository secret `SIGNFORGE_KIOSK_URL` when set (a pull request from a fork gets no secrets, so it builds with the placeholder), then `device/pi/image/check.sh` on the image, loop-mounted read only: the units run as `kiosk`, the root units run and read nothing under `/home` and only root can write `/usr/lib/signforge`, cage allows no VT switching, the polkit rule names `kiosk`, the services are enabled, `kiosk`'s password is locked and it has no sudo. The build's time and size and the checks' lines are on the run's summary page. The image is kept as the run's artifact `signforge-pi-ci-<run number>` for 3 days. It publishes nothing and holds only a read token.
