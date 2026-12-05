# SignForge 2

Digital signage that keeps playing when the network does not. You make content in a web CMS and publish it; screens download everything they need, check it, and play it from their own storage, animated templates included, at 1080p 60 Hz on a Raspberry Pi 4.

![A price promo template playing on the test Pi](docs/images/promo-on-pi.jpg)

*The C-Store promo template, captured on the test Pi (Raspberry Pi 400, Chromium kiosk, 1080p).*

## What makes it different

- **Offline first.** A screen downloads and verifies every file of the next schedule before it switches to it, and evaluates the schedule on its own clock, so a pulled network cable changes nothing on screen. The next spot is loaded fully drawn under the current one, so a half-loaded template is never shown.
- **Immutable manifests.** Publishing compiles one manifest per screen: the schedule for the coming days, every spot, and the SHA-256 of every file. A publish can be rolled back, and the CMS shows which screens run which version.
- **Sandboxed templates.** Templates are self-contained HTML bundles that run in a sandboxed frame with no network. An org's own template is rendered in headless Chromium, in a container with no network, before it can be used. The base templates are held to budgets measured on the Pi ([docs/template-spec.md](docs/template-spec.md)).
- **Ready for agents.** The CMS and agents call the same tool registry. Agents connect over MCP with OAuth and per-org scopes, drafts by default and publishing only when granted, and every call is audited. A built-in agent in the CMS fills spots from a flyer, a photo or a link, using the org's own model key.

## The parts

- **CMS** (`apps/cms`): the web app where people make spots (a template with its data, an image, a video or a web page), put them in playlists, schedule them onto screens, and publish.
- **API** (`apps/api`): the CMS's API, the device API screens sync from, and the MCP server, on Cloudflare Workers with D1, R2 and Durable Objects. Uploaded templates are checked by a third Worker with a Container (`apps/template-check`).
- **Player** (`packages/player`): the web player, the same build on every screen and in the CMS's browser test screen.
- **Screens:**
  - a Raspberry Pi 4 or 400, from the Pi image ([device/pi](device/pi/README.md)): Raspberry Pi OS with the kiosk, the player and its supervisor;
  - an x86_64 mini PC, from the signage OS image ([device/bootc](device/bootc/README.md)): a bootc image that updates itself nightly and rolls back a bad update.

  A screen pairs with the CMS by a code shown on it, and its supervisor updates the player from a signed release channel.

The design is in [docs/architecture.md](docs/architecture.md); what the CMS does so far is under [Milestone 3 so far](docs/architecture.md#milestone-3-so-far).

## A quick look in the browser

The player and the demo content, with no backend. Needs Node 26 and pnpm (the version is pinned in `package.json`).

```sh
pnpm install
pnpm build                                  # player into dist/player, examples/demo into dist/content
python3 -m http.server -d dist 8000         # any static server
# open http://localhost:8000/player/?content=../content
```

## Host your own

Self-hosting means running SignForge on your own Cloudflare account (Workers Paid, for the template check's Container). That is the one supported way: the backend is built on Cloudflare's Workers, D1, R2 and Durable Objects.

Screens are the other half. SignForge's published screen images and player releases are meant to work for anyone, with the server a screen talks to set per org. Today the server address is baked into the image, so the published images are tied to the owner's server for now: a self-hoster builds their own until the server becomes something you set at setup ([#762](https://github.com/alexrobinett/Signforge2/issues/762)).

[docs/self-hosting.md](docs/self-hosting.md) lists every resource, secret and setting, the order to deploy them, what to build for your screens, and what is still tied to the owner's deployment.

## Licence

SignForge is licensed under AGPL-3.0-only (see `LICENSE`). You may run, change and host it. If you run it as a service for others, you must offer those users the source of the version you run, your changes included. Fonts and other third-party files keep their own licences, which sit beside them (for example `fonts/*/OFL.txt`).

## Measured on the Pi

Performance is judged on a Raspberry Pi 400 (Pi 4 class) at 1080p 60 Hz, never on a laptop, which draws every template without dropping a frame. The template budgets: at most 1% dropped frames over a play, no frame over 50 ms after play starts, ready within 500 ms from cache, and a 600 kB bundle.

The latest full run (2026-11-18, commit 0d4b75a, the 16-spot stress playlist with video, weather, feeds and a menu board, 290 s per run):

| Measure | Result | Budget |
| --- | --- | --- |
| Dropped frames overall, cut / 600 ms fade (3 runs each) | 0.35–0.43% / 0.43–0.46% | 1% |
| Prepare (load to ready), median per run | 220–233 ms | 500 ms |
| First prepare after a kiosk restart | 596–850 ms | 500 ms |
| Worst frame | 300 ms | 50 ms |
| Kernel start to first spot | 22.0 s | |
| Peak temperature | 56.4 C, never throttled | |

Still over budget: the first prepare after a kiosk restart, a news template loading under a playing video, and single long frames. Video is 1080p30 H.264, decoded in hardware; 1080p60 and 4K output drop too many frames on a Pi. Every run, setting and earlier baseline is in [spike/pi-perf/RESULTS.md](spike/pi-perf/RESULTS.md).

## Developing

### Repository

```
apps/api            Cloudflare Worker: CMS API, device API, MCP
apps/cms            TanStack Start CMS
apps/template-check Worker and container: the runtime check of uploaded templates
packages/contract   every shape a screen sees: manifest, template protocol, budgets, checks
packages/player     the web player; packages/player-core holds its pure logic
packages/template-sdk  what a template imports to talk to the player
packages/template-looks  the four looks a template can offer: type, fonts, motion and toggles
packages/template-build  builds a template directory into the one HTML file a screen loads (`sf build`'s builder)
packages/template-test  the harness each template's own browser tests run on
packages/compiler   org data and a screen into a manifest
packages/cli        `sf`: build, push and seed templates and content
packages/db, tools, media, feeds   tenancy-scoped data access, the tool registry, image handling, feed normalising
templates/          the base templates
device/pi           kiosk, supervisor, Pi image and measurement scripts
device/bootc        the signage OS image for x86_64 mini PCs
spike/              measurement spikes and their results
docs/               design, plans, tickets and reviews
```

### Running it

```sh
pnpm install
sh scripts/stress-media.sh                  # the stress example's photos and video, from a GitHub release (needs gh)
pnpm typecheck && pnpm lint && pnpm test
```

Without the stress media the stress golden test skips, loudly; CI fetches it and fails without it ([docs/ci.md](docs/ci.md#stress-media)).

- **API and CMS locally:** [apps/cms/README.md](apps/cms/README.md#run-it-locally). The API's Wrangler config has no default environment: local work names `--env dev` (the package scripts do), deploys `--env demo` or `--env prod`. Registering an org template locally needs the runtime check running too ([apps/template-check/README.md](apps/template-check/README.md#locally)).
- **On the test Pi:** `pnpm build && pnpm deploy:pi`; measure playback with `sh scripts/pi-measure.sh`, one template with `device/pi/isolate.py` ([device/pi/README.md](device/pi/README.md#measuring)).

### Conventions

- [AGENTS.md](AGENTS.md) is what an agent needs that no file or check gives it: what SignForge is, when a change is done, and the owner's sign-off authorization. The rules are in [CONTRIBUTING.md](CONTRIBUTING.md#the-rules); hooks (`.githooks`, which `pnpm install` copies into the clone), lints and CI enforce the mechanical ones. [docs/research/agent-text-ablation.md](docs/research/agent-text-ablation.md) is why it is that short.
- `pnpm lint` (Biome, warnings fail, then the CMS's ESLint) and `pnpm typecheck` must pass. The formatter checks only files a change touches: `pnpm format:check`, `pnpm format` to fix.
- No narrowing `x as T` outside tests, `packages/db/src` and the contract's validators; the files that had them are listed in `biome.jsonc`, and that list only shrinks.
- `pnpm knip` (unused code), `pnpm dupes` (copied code), `pnpm exec turbo boundaries` (imports across packages), `sh scripts/check-contract-commits.sh <base>` (contract changes in their own commit), `sh scripts/check-oracle-baseline.sh <base>` (no oracle gap baseline rises) and `sh scripts/check-template-deps.sh` run in CI too.
- CI runs only what a pull request's diff affects, and everything on `master`; its checks, the remote cache and the release workflows are in [docs/ci.md](docs/ci.md).
- Work is cut into tickets in [docs/tickets/](docs/tickets/README.md).
