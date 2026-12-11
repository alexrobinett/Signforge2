# Hosting your own SignForge

What it takes to run SignForge on your own Cloudflare account, with your own screens, as the code stands on 2026-12-02. It is written from the code. A deployment's own values (account, database, hostname, sender) are not in the repository: you set them as variables, in a `.env` locally or as GitHub secrets in CI, and nothing tracked is edited ([Your values](#your-values)). What is still tied to the owner's deployment is in [Not ready yet](#not-ready-yet); [#758](https://github.com/alexrobinett/Signforge2/issues/758) tracks closing it.

**Self-hosting means your own Cloudflare account.** That is the supported way to host SignForge; there is no other target.

**Licence: AGPL-3.0-only** (see `LICENSE` at the repository root). If you run SignForge as a service for others, you must offer those users the source of the version you run, your changes included.

## What you need

- **A Cloudflare account on Workers Paid.** The template check runs in a Container, which needs Workers Paid ([apps/template-check/README.md](../apps/template-check/README.md#deploy)). The rest of the backend is budgeted to fit the Free plan's per-invocation limits where it can, except an org past about 980 screens, whose publish needs Paid's ([docs/backend-plan.md](backend-plan.md)).
- **Cloudflare only.** The backend is built on Workers, D1, R2, Durable Objects, Queues, Images, Email Sending, Analytics Engine and Containers.
- **A domain on that account** for the CMS's custom domain, and a domain set up for Cloudflare Email Sending, which sends the sign-in codes.
- **Node 26 and pnpm** (pinned in `package.json`), Wrangler from the workspace (`pnpm exec wrangler`), and Docker for the Container image.
- **For screens:** a Raspberry Pi 4 or 400, or an x86_64 mini PC, and an arm64 Linux machine with Docker (Pi image) or x86_64 Linux with podman (signage OS image) to build your own image.

## The pieces

Three Workers, each with its Wrangler config. The API and CMS have three environments: `dev` (local only, never deployed), `demo` (the owner's public demo) and `prod` (not yet deployed). A new deployment fits `prod` best: it takes your values as below, and its resource names and budgets are for an account of its own.

| Worker (prod name) | Config | What it is |
| --- | --- | --- |
| `signforge-template-check` | `apps/template-check/wrangler.jsonc` | The runtime check of uploaded templates: a Worker with a Container (headless Chromium, no network) and two Durable Objects, `TemplateCheckContainer` and `CheckSlots`. One per account: it has no environments, and every API environment binds the same one. No routes and no `workers.dev` URL; only the API's service binding reaches it. |
| `signforge-api-prod` | `apps/api/wrangler.jsonc` | The Hono API: the CMS's API (`/api`), the device API (`/v1/device`), MCP for agents (`/mcp`), `/admin` for `sf`. |
| `signforge-cms-prod` | `apps/cms/wrangler.jsonc` | The TanStack Start CMS. It owns the hostname and hands `/api/*`, `/v1/device/*`, `/mcp` and `/.well-known/*` to the API over its `API` service binding ([apps/cms/README.md](../apps/cms/README.md#how-it-reaches-the-api)). |

The API's bindings, in `env.prod` of `apps/api/wrangler.jsonc`:

| Binding | Kind | Resource to create |
| --- | --- | --- |
| `DB` | D1 | `signforge-prod`; its id is the variable `D1_DATABASE_ID`. Migrations in `packages/db/migrations`. |
| `BLOBS` | R2 | `signforge-prod`: assets, template bundles, manifests, feed photos. Needs a CORS rule and a lifecycle rule (below). |
| `PLAYER_RELEASES` | R2 | `signforge-releases-prod`: signed player releases. |
| `SCREENS`, `AGENT_GRANTS`, `ORGS` | Durable Objects | None to create: the classes are in the Worker, with their migrations (`v1` to `v3`). |
| `PUBLISH_NOTICES`, `FEED_IMAGES` | Queues (producer and consumer) | `signforge-publish-notices-prod`, `signforge-feed-images-prod`. |
| `IMAGES` | Images | None to create. Transformations count against the account's monthly allowance ([Images budget](#images-and-queues-budgets)). |
| `EMAIL` | Email Sending | A sending domain on the account that matches the variable `EMAIL_FROM`. |
| `AGENT_CALLS` | Analytics Engine | Dataset `signforge_agent_calls_prod`; Cloudflare creates it on the first write. |
| `PAIR_START_LIMIT` and fourteen more `*_LIMIT` | Rate limiting | None to create: each has its own `namespace_id` in the config. |
| `TEMPLATE_CHECK` | Service binding | The `signforge-template-check` Worker, deployed first. |

It also has two Cron Triggers (`* * * * *` and `*/5 * * * *`: the data-source poller, cleanup, offline alerts).

The CMS binds only `API`, the API Worker of the same environment, and has one route: your `CMS_HOSTNAME` as a custom domain.

The API fetches URLs your members type: feeds, tables, alert channels and model endpoints. It refuses private addresses, but a host on the zone of `CMS_HOSTNAME` resolves to Cloudflare's public ones. The API's `global_fetch_strictly_public` flag sends those fetches in through Cloudflare's front door, so Access and Workers in front of your other hosts on that zone apply to them. WAF custom and managed rules do not apply to a Worker's fetch on its own zone ([Cloudflare](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/#security-evaluation-of-same-zone-subrequests)). Protect anything else on that zone with Access, or give SignForge a zone of its own.

### R2 rules

From `apps/api/src/uploads.ts`: browsers upload straight to `BLOBS` by presigned PUT, so the bucket needs
- a CORS rule allowing `PUT` with the `content-type` header from the CMS's origin, and exposing `ETag`;
- a lifecycle rule on the prefix `up/` that expires objects and aborts incomplete multipart uploads after a day;
- an R2 API token with write access to that bucket only, whose S3 keys become `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY`.

Presigned upload is tested against `wrangler dev`'s local S3 API; [docs/backend-plan.md](backend-plan.md) says it was not yet checked against R2 on an account when that was written.

### Images and Queues budgets

The account's allowances are shared by every environment on it, so `apps/api/wrangler.jsonc` splits them: `IMAGES_MONTHLY_TRANSFORMS` (demo 3,500, prod 1,000, under the Free plan's 5,000 a month together) and `FEED_PHOTOS_QUEUE_DAILY` (demo 2,000, prod 500, within 10,000 Queues operations a day). On an account with only your environment, raise prod's to your plan's allowance. [docs/backend-plan.md](backend-plan.md) has the arithmetic.

## Secrets and variables

Secrets are set with `pnpm exec wrangler secret put <NAME> --env prod` from `apps/api`. They are declared in `apps/api/src/env.d.ts`, apart from `ADMIN_TOKEN` (`src/admin/auth.ts`) and `PLAYER_RELEASE_ADMIN_SECRET` (`src/releases/index.ts`).

**API secrets, required:**

| Name | What happens without it |
| --- | --- |
| `AUTH_SECRET` | Better Auth's signing secret, 32+ random bytes. Sign-in, device tickets and agent drafts throw. |
| `DATA_SOURCE_KEY` | Seals feed URLs, alert channels and list cursors, 32+ random bytes. Data sources and any paginated list fail. Changing it loses every stored URL and secret. |
| `CONNECTION_KEY` | Seals connections' credentials and orgs' model keys, 32+ random bytes, separate from `DATA_SOURCE_KEY`. Changing it means every connection must reconnect. |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | The R2 token's S3 keys, for presigned uploads. Uploads from the CMS fail. |
| `ADMIN_TOKEN` | Protects `/admin`, which `sf template seed` and `sf push` use. At least 32 characters; shorter or unset, `/admin` is off. |

Make each with `openssl rand -base64 32`.

**API secrets, optional:**

| Name | Turns on |
| --- | --- |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | GitHub sign-in, with your own GitHub OAuth app. Without them, sign-in is by emailed code only. |
| `GOOGLE_CALENDAR_CLIENT_ID`, `GOOGLE_CALENDAR_CLIENT_SECRET` | Google Calendar connections, with your own Google Cloud OAuth client. |
| `SQUARE_APPLICATION_ID`, `SQUARE_APPLICATION_SECRET`, `SQUARE_WEBHOOK_SIGNATURE_KEY` | Square connections and their webhooks, with your own Square application. |
| `ANALYTICS_TOKEN` (with the var `ANALYTICS_ACCOUNT_ID`) | Agents' call counts in the CMS, read from Analytics Engine's SQL API. A token with Account Analytics: Read. |
| `PLAYER_RELEASE_ADMIN_SECRET` (with the var `PLAYER_RELEASE_PUBLIC_KEY`) | The player release channel ([Screens](#screens)). While either is unset, `/v1/player-releases` answers 404. |

The built-in agent has no server-side model key: each org saves its own in the CMS. `ANTHROPIC_BASE_URL`, `GEOCODING_URL`, `FEED_STUB_URL` and `LOCAL_S3_ORIGIN` are for dev and tests only.

**API vars** (in `env.prod.vars`; four are rendered from [your values](#your-values)):

| Name | Value |
| --- | --- |
| `ENVIRONMENT` | `prod` (anything but `dev` requires the secrets above). |
| `BUILD_VERSION` | Set at deploy to the commit (`--var "BUILD_VERSION:$(git rev-parse --short HEAD)"`). |
| `EMAIL_FROM` | The variable `EMAIL_FROM`: your sender, `SignForge <no-reply@your-domain>`. |
| `CMS_ORIGIN` | `https://` and the variable `CMS_HOSTNAME`: trusted for sign-in, and where invitation links point. |
| `DEVICE_API` | `https://` and the variable `CMS_HOSTNAME`, then `/v1/device`: the device API base a handoff to the default pairing server names, where the screen collects its credential. |
| `SERVER_NAME` | Optional: what members of other servers see your server called on a screen's QR page when they pair with it, beside its host (`GET /v1/device/identity`). Up to 60 characters; unset, "SignForge". |
| `R2_S3_ENDPOINT` | `https://<CLOUDFLARE_ACCOUNT_ID>.r2.cloudflarestorage.com`. |
| `R2_BUCKET_NAME` | `signforge-prod`, the bucket bound as `BLOBS`. Bucket names are per account, so it stays. |
| `AGENT_CALLS_DATASET` | The Analytics Engine dataset's name. |
| `PLAYER_RELEASE_PUBLIC_KEY` | Your release key, base64 SPKI DER (the `.pub` PEM's body on one line). Empty in prod: no releases. |
| `FEED_PHOTOS_ORG_DAILY`, `FEED_PHOTOS_SOURCE_DAILY`, `FEED_PHOTOS_QUEUE_DAILY`, `IMAGES_MONTHLY_TRANSFORMS` | Optional budgets; the defaults are in `env.d.ts`. |
| `ANALYTICS_ACCOUNT_ID` | Your account id, with `ANALYTICS_TOKEN`. |
| `EMAIL_DAILY_LIMIT` | The variable `EMAIL_DAILY_LIMIT`, optional: messages the API sends a UTC day, all mail together (100 when empty; at least 4). **Set it to your account's Email Sending daily quota**, which Cloudflare raises over time: at 100 each org may send 5 invitations a day. It is split into pools counted apart: 40% for members' sign-in codes, 20% for codes to emails with no account or one made in the last day, 25% for invitations and 15% for alerts, and each org may have a fifth of the invitation and alert pools. A spent pool is logged and stops only its own mail. A whole number under 4 is raised to 4; any other value that is not a whole number is 100. Either is logged once as an error. |

**Template check:** the var `MAX_CONTAINERS` (10), how many orgs' containers run at once. No secrets.

**CMS:** the var `ENVIRONMENT` only. No secrets.

**GitHub Actions**, if you deploy from your fork with `.github/workflows/deploy-demo.yml` ([docs/ci.md](ci.md#deploying)): [your values](#your-values) as secrets (`CLOUDFLARE_API_TOKEN`, below; `CLOUDFLARE_ACCOUNT_ID`, `D1_DATABASE_ID`, `CMS_HOSTNAME`, `EMAIL_FROM`, `WORKERS_DEV_SUBDOMAIN`) of the `demo` environment, and optionally the API's `ADMIN_TOKEN` as the `demo` environment's secret `SF_DEMO_ADMIN_TOKEN` to seed templates. The workflow deploys the `demo` environment; allow it `master` only. Player releases need the `player-release` environment ([docs/ci.md](ci.md#player-releases)). Images use the repository secret `SIGNFORGE_KIOSK_URL`.

The deploy token needs only what the `deploy` job calls. Make an account API token (Manage account → API Tokens) with:

| Permission | Resources | For |
| --- | --- | --- |
| Workers: Editor | The three Workers: `signforge-template-check`, `signforge-api-demo`, `signforge-cms-demo` | Uploading each Worker, with its bindings, Durable Objects and crons. A per-Worker role applies only to a Worker that exists, so the first deploy of a new account needs Workers Admin, or deploy once from a laptop with `wrangler login`. |
| Zone → Workers Routes: Write | The zone of `CMS_HOSTNAME` only | The CMS's custom domain. |
| D1: Edit | This account | The migrations on the one database. |
| Containers: Edit | This account | Pushing template-check's image and updating its container. |
| Queues: Edit | This account | The API's two queue consumers. |

Nothing else: deploying a Worker with R2, D1 or other bindings takes no permission on those resources, so the token needs no R2 access, and no other account or zone. Give it an expiry, and if you can, restrict it to GitHub's runner addresses. Keep it in the `demo` environment's secrets, not the repository's ([docs/ci.md](ci.md#deploying)). This list follows Cloudflare's documentation and the workflow's steps; the demo's next deploy with it is what proves it.

## Your values

Wrangler reads no variables inside its config, so the tracked configs hold `"${NAME}"` placeholders where a deployment's own values go, in the API's and CMS's `demo` and `prod` environments. Before a deploy, `pnpm render:wrangler <config> <output>` (`scripts/render-wrangler.ts`) writes a copy with each placeholder replaced by that environment variable, and Wrangler is given the copy with `--config`. It refuses while any is unset, except an optional one, written `"${NAME?}"`, which is left empty. `dev` has none, so local work needs no setup.

`.env.example` lists the variables with what each is. Copy it to `.env` (git ignores it), fill it in, and export it in the shell you deploy from: `set -a; . ./.env; set +a`.

| Variable | Goes into |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | The account Wrangler deploys to, and the API's `R2_S3_ENDPOINT`. |
| `CLOUDFLARE_API_TOKEN` | Wrangler's credential; locally `wrangler login` does instead. |
| `D1_DATABASE_ID` | The API's `DB` binding. |
| `CMS_HOSTNAME` | The CMS's custom-domain route, and the API's `CMS_ORIGIN`. |
| `EMAIL_FROM` | The API's `EMAIL_FROM`. |
| `EMAIL_DAILY_LIMIT` | Optional. The API's `EMAIL_DAILY_LIMIT`, its mail a day (API vars below); empty, 100. |
| `PAIR_DIRECTORY` | Optional. The API's `PAIR_DIRECTORY`, the default pairing server's device API base ([Screens](#screens)). |
| `WORKERS_DEV_SUBDOMAIN` | The address templates are seeded through, `signforge-api-<env>.<it>.workers.dev`. |

The rendered API config is `apps/api/wrangler.deploy.jsonc`, written beside the tracked one so its paths resolve, and gitignored. The CMS's build writes its own config, `apps/cms/dist/server/wrangler.json`, from `apps/cms/wrangler.jsonc` with the placeholder still in it, so that file is rendered in place after the build.

## Order of setup

`deploy-demo.yml` is the reference: template check, migrations, API, player and CMS, then templates. Nothing below has been run against a fresh account; it is the workflow's order with the resources it assumes already exist. Run from the repository root after `pnpm install`.

1. **Set your values:** `cp .env.example .env`, fill in all but `D1_DATABASE_ID`, and `set -a; . ./.env; set +a` ([Your values](#your-values)).
2. **Create the resources**, from `apps/api`:

   ```sh
   pnpm exec wrangler d1 create signforge-prod          # its id is D1_DATABASE_ID: put it in .env and export again
   pnpm exec wrangler r2 bucket create signforge-prod
   pnpm exec wrangler r2 bucket create signforge-releases-prod
   pnpm exec wrangler queues create signforge-publish-notices-prod
   pnpm exec wrangler queues create signforge-feed-images-prod
   ```

   Then the bucket's CORS and lifecycle rules and the R2 API token ([R2 rules](#r2-rules)), and Email Sending for your domain.
3. **Render the API's config:** `pnpm render:wrangler apps/api/wrangler.jsonc apps/api/wrangler.deploy.jsonc`.
4. **Deploy the template check**, with Docker running (it builds and pushes the linux/amd64 image): `pnpm --filter @signforge/template-check exec wrangler deploy --env=""`.
5. **Apply the migrations:** `pnpm --filter @signforge/api exec wrangler d1 migrations apply DB --remote --config wrangler.deploy.jsonc --env prod`.
6. **Deploy the API:** `pnpm --filter @signforge/api exec wrangler deploy --config wrangler.deploy.jsonc --env prod --var "BUILD_VERSION:$(git rev-parse --short HEAD)"`. Then put its secrets ([Secrets](#secrets-and-variables)) before anyone uses it.
7. **Build the player and deploy the CMS** (the CMS serves the player build as its test screen):

   ```sh
   pnpm build:player
   CLOUDFLARE_ENV=prod pnpm --filter @signforge/cms build
   pnpm render:wrangler apps/cms/dist/server/wrangler.json apps/cms/dist/server/wrangler.json
   pnpm --filter @signforge/cms exec wrangler deploy --config dist/server/wrangler.json
   ```

8. **Seed the base templates and brand fonts** through the API's own `workers.dev` address (the CMS does not forward `/admin`): `SF_ADMIN_TOKEN=<ADMIN_TOKEN> pnpm seed:templates --api "https://signforge-api-prod.$WORKERS_DEV_SUBDOMAIN.workers.dev"`.
9. **Sign in** at your hostname with an emailed code, create an org, and open a test screen from the Screens page. Anyone who can reach the hostname can sign up: there is no invite-only switch.

Later deploys repeat steps 3 to 8; migrations are applied before the API that needs them.

## Screens

The aim is that SignForge's own published screen images and player releases work for anyone, with the server a screen talks to set per org. That is not built yet: today the server address is baked into the image at build time, so the published images are tied to the owner's server. Until a follow-up makes the server something you set at setup ([#762](https://github.com/alexrobinett/Signforge2/issues/762)), a self-hoster builds their own images, as below.

A screen opens its player at `http://127.0.0.1:8090/index.html?content=https://<host>/v1/device`, the kiosk URL. `<host>` is your CMS hostname, which forwards `/v1/device`, or the API's own address. The screen pairs with that API by code and sends its credential to that API only. Three things on a screen come from the build and are the owner's unless you replace them.

**Pairing through a default pairing server** ([docs/proposals/screen-server.md](proposals/screen-server.md), being built). A screen with no server of its own will start pairing on a default pairing server, the owner's, and any SignForge server can claim its code there. With `PAIR_DIRECTORY` set to that server's device API base, such as `https://pair.example.com/v1/device`, a code your server did not give out is passed to it (`POST /v1/device/pair/handoff`). It asks your server's `DEVICE_API` to vouch for the handoff (`POST /v1/device/pair/vouch`, answered with an HMAC under your `AUTH_SECRET`), hands the code over, and the screen collects its credential from your server with a signature the default server cannot make. The default server learns which server claimed a code, and the screen's address; nothing else. Left empty, codes pair only on your server. The default pairing server leaves it empty itself, and answers handoffs from any server that vouches for them: 10 a minute per server and, past 10 failed typed codes in an hour from a server, or past a budget for every server sized by the codes open at the time, only with the token in the screen's QR code link. Each org on your server may pass on 5 codes an hour that the default server did not have. A screen's QR code opens the default server's `/pair` page, signed out: a member picks "Another SignForge" and types your CMS's host, the page checks it answers `GET /v1/device/identity` as SignForge for that host, shows your `SERVER_NAME` and host to confirm, and then opens your `/screens` with the code and the token, so the claim carries the token and no typed-code budget applies. Set `SERVER_NAME` (up to 60 characters) to what your members know your server as; unset, it is "SignForge". The phone remembers your host for its next screen, and the default server's page, opened again with the token, says which host the code went to. Every server answers handoffs, so a fork that builds its own images can be the default pairing server for them. The API side is built, and so is the supervisor's `GET /server`; the player and images that use them are not yet.

When your `PLAYER_RELEASE_PUBLIC_KEY` is not the key in SignForge's images, your API names it to each screen it pairs (`releaseKey`), and the screen's updater trusts it beside the image's key while the screen stays paired with you: your releases install, each key with its own floor, and SignForge's still do too. Revoked, the screen drops your key and the builds it signed, and goes back to the newest SignForge build it kept ([device/pi/README.md](../device/pi/README.md)). The player does not pass the key to the supervisor yet (proposal step 5, not built), so until it does a screen pins nothing.

**The kiosk URL.**
- Pi image (`device/pi/image/build.sh`): `KIOSK_URL` at build time, or in CI the repository secret `SIGNFORGE_KIOSK_URL` (`.github/workflows/pi-image.yml`). Unset, it is the placeholder `https://api.example.com/v1/device`, which pairs with nothing. It is written to `~/signforge/kiosk.env` on the card.
- Signage OS (`device/bootc`): the build argument `KIOSK_URL` (`Containerfile`), from `SIGNFORGE_KIOSK_URL` in CI (`device-os.yml`), with the same placeholder. It lands in `/etc/signage/config.env`, which can also be edited on one device over SSH ([device/bootc/README.md](../device/bootc/README.md#the-url-and-the-pairing)).

**The OS update channel** (signage OS only). Devices update nightly from the image tag they were installed from (`bootc-fetch-apply-updates.timer`). `device/bootc/build-iso.sh` installs `IMAGE`, by default `ghcr.io/<owner>/signforge-os:stable` with `<owner>` the owner of the checkout's GitHub `origin`: a clone of the owner's repository installs the owner's channel. A device installed from the owner's tag runs the owner's builds from then on: the owner's OS and player build, the owner's release key, and the owner's kiosk URL unless you edited `/etc/signage/config.env` on it, an edit bootc keeps across updates. To have your own channel, run `device-os.yml` in your fork: it pushes to `ghcr.io/<your account>/signforge-os` (`:canary`, then `:stable` when promoted), which must be public or each device needs a pull secret. Then build the installer from your fork's checkout, or pass your image as `IMAGE`. A Pi has no OS channel: it stays on the image it was written with ([device/pi/README.md](../device/pi/README.md#the-pi-image)).

**The player release key.** Between OS images, the supervisor updates the player itself: it polls `/v1/device/player-release` on the API it is paired with, and installs a release only if its manifest verifies against the key the screen shipped with, `device/pi/player-release.pub` (both images copy it in), and its number is above `device/pi/player-release.floor` (now 3). The API takes a release only if it verifies against its `PLAYER_RELEASE_PUBLIC_KEY`. So:
- **Keep the owner's key** and your screens never take a player update: your API cannot hold releases signed by a key you do not have (leave `PLAYER_RELEASE_PUBLIC_KEY` empty and it serves none). The player is whatever the image carried, until you write a new image.
- **Use your own key**: make a pair and put the public key in `device/pi/player-release.pub` and in `PLAYER_RELEASE_PUBLIC_KEY`, set up the `player-release` environment and `PLAYER_RELEASE_API` in your fork ([docs/ci.md](ci.md#setting-it-up)), and build your images after that. `apps/api/test/releases.test.ts` compares the `.pub` with the `demo` environment's key, so keep those two equal too. Your releases are numbered by your workflow's runs from 1, and screens refuse any at or below the floor: lower `player-release.floor` to 0 before you build images, or expect releases 1 to 3 to be refused.

A Pi set up by hand with `scripts/deploy-pi.sh` takes the `.pub` and floor from the checkout, and the kiosk URL from its own `~/signforge/kiosk.env` ([device/pi/README.md](../device/pi/README.md#setting-up-a-pi-by-hand)).

## Not ready yet

What is still the owner's, or still needs a self-hoster's hand:

- **The deploy workflow deploys `demo`:** `.github/workflows/deploy-demo.yml` names the environment, so a fork's run makes `signforge-*-demo` Workers on its account, with demo's budgets and release key. Deploying `prod` from CI needs a copy of the workflow.
- **Resource and Worker names:** the D1, R2, Queues and Analytics Engine names with `-demo` and `-prod` suffixes, and `signforge-api-*`, `signforge-cms-*` and `signforge-template-check`, which the service bindings name. All are per account, so they can stay as they are on a new one.
- **Player release key:** `device/pi/player-release.pub` and the `demo` `PLAYER_RELEASE_PUBLIC_KEY` are the owner's; `player-release.floor` follows the owner's release numbers ([Screens](#screens)).
- **Kiosk URL:** the images are built with one server address; there is no setup step that asks for it, and no per-org server setting, so each self-hoster builds their own images (#762).
- **Images and Queues budgets:** demo's and prod's shares of one account's allowances, set for the owner's account.

## Not verified

- That these steps bring up a working deployment on a fresh account: they follow `deploy-demo.yml` and the configs, and nothing was deployed for this page. Rendering with the owner's values was checked to give the same `demo` configs as before the values moved out, and `wrangler deploy --dry-run` to take them.
- Whether `wrangler deploy` of the API fails when `signforge-template-check` does not exist yet; the workflow deploys it first.
- Which Cloudflare plan the owner's account is on: parts of [docs/backend-plan.md](backend-plan.md) say Free, while the Container needs Workers Paid.
- What Email Sending needs set up for a domain: that is Cloudflare's process, not in this repository.
- That bootc keeps an edited `/etc/signage/config.env` across an update to an image with another `KIOSK_URL`: [device/bootc/README.md](../device/bootc/README.md#the-url-and-the-pairing) says `/etc` is kept with local edits merged; not tried with a changed line.
- The Pi image has not yet booted on real hardware ([device/pi/README.md](../device/pi/README.md#the-pi-image)).
