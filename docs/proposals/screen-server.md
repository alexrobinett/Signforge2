# Proposal: one screen image for every SignForge server

Status: proposed 2026-12-02, for the owner to decide. Tracks [#762](https://github.com/alexrobinett/Signforge2/issues/762), part of [#758](https://github.com/alexrobinett/Signforge2/issues/758).

## Goal

SignForge's published screen images (the Pi image, `device/pi/image`; the signage OS, `device/bootc`) and its signed player releases work for any org on any SignForge server. The owner's requirement on #762: **setting the server needs no keyboard plugged into the screen.** A screen is set up with a phone, or with nothing at all. Raspberry Pi Imager and the USB installer are options, not the default.

## The code as it is

**The server is baked into the image.** The kiosk opens `http://127.0.0.1:8090/index.html?content=https://<api>/v1/device`, and `content=` is the server.
- Signage OS: the `KIOSK_URL` build argument (`device/bootc/Containerfile:15`) is appended to `/etc/signage/config.env` (`Containerfile:39`, `config.env:4-8`), which the kiosk unit reads (`rootfs/usr/lib/systemd/system/signforge-kiosk.service:25,28`).
- Pi image: `KIOSK_URL` at build (`device/pi/image/build.sh:14`) goes to `~/signforge/kiosk.env` (`build.sh:43`), read by `signforge-kiosk.service:24` and opened by `kiosk.sh:23`.
- The player takes its server from that address (`packages/player/src/main.ts:102,160`).

**The credential is bound to the server it was paired with.** The supervisor keeps `sfd_<screen>.<secret>` with the API base on the second line of `~/signforge/device.credential` (`device/pi/supervisor.py:36-47`, `155-163`). `POST /credential` stores whatever API the player sends, if it is https or a private-LAN http (`supervisor.py:137-152`, `673-682`). The player sends the credential only when the bound API equals its `content=`; otherwise it reports `elsewhere` and neither pairs nor syncs (`packages/player/src/credential.ts:8-11,57-76`; `main.ts:667,1031-1034`). The supervisor's own requests go only to the bound API and refuse redirects (`supervisor.py:497-514`).

**Pairing is per server.** `POST /v1/device/pair/start` returns a 6-character code and a poll token; `pair/poll` returns the credential once a member claims the code (`apps/api/src/device/pairing.ts:44-81`). The server stores only the poll token's hash (`pairing.ts:56-57`, `packages/db/src/pairing.ts:25-31`). A member claims with `claim_screen`, rate limited per member and address, with one answer for unknown, expired and claimed codes (`packages/tools/src/pairing.ts:9-30`). The player shows the code and polls every 5 s (`packages/player/src/pairing.ts:64-92`).

**Wi-Fi setup runs only offline and unpaired.** The unit is skipped while a credential exists (`device/pi/signforge-wifi-setup.service:4`, `device/bootc/rootfs/usr/lib/systemd/system/signforge-wifi-setup.service:4`), and the program ends if the screen is online within 20 s (`device/pi/wifi_setup.py:453-462`). It serves a portal over a WPA2 hotspot whose password is on the panel, over plain HTTP (`wifi_setup.py:19-29`). A screen on Ethernet never sees it.

**Player releases trust one key, from the image.** The supervisor loads `~/signforge/player-release.pub` (`supervisor.py:489`, `550-569`) and verifies every offered manifest against it (`device/pi/updater.py:171-173`, `308-323`). The floor is the highest of the running version, what passed here, and `player-release.floor` (`updater.py:233-240`). The API registers only releases that verify against its `PLAYER_RELEASE_PUBLIC_KEY` (`apps/api/src/releases/index.ts:124-126`), and offers a screen its own channel's newest (`apps/api/src/device/index.ts:50-59`). The channel is a screen column, `canary` or `stable` (`packages/db/src/schema.ts:433`), and is not signed (`packages/contract/src/shapes.ts:1151-1152`).

**The OS channel is the tag the device was installed from.** `build-iso.sh` installs `ghcr.io/alexrobinett/signforge-os:stable` unless given another image (`device/bootc/build-iso.sh:7`), and the nightly timer follows that tag (`device/bootc/README.md`, "Channels"). Only root can `bootc switch`. A Pi has no OS channel. The installer's kickstart already writes one optional file at install, the Wi-Fi profile (`build-iso.sh:25-53`, `device/bootc/config.toml:34`).

## Decisions

### The server is the screen's state, not the image's

The image stops carrying the server. The supervisor answers one question, "which server?", in this order:
1. **The API the credential is bound to.** A paired screen's server is the one it paired with, as the credential file already records it.
2. **The setup server**, if one was set at install: `/etc/signage/server` on the signage OS, `signforge-server.txt` on the Pi card's FAT boot partition. One line, a device API base, checked as `device_api` checks one today.
3. **The image's default pairing server**: the owner's API, from a CI variable that replaces `SIGNFORGE_KIOSK_URL`.

The supervisor serves the answer at `GET /server` under the rule `GET /credential` follows: the player's origin and a loopback Host, no token. The player opened without `content=` asks for it, and uses that base. `KIOSK_URL` keeps only player options, such as `rotate=90`. A kiosk URL that still names `content=` behaves as today, so an edited `/etc/signage/config.env` that bootc keeps across updates breaks nothing.

The `elsewhere` rule goes for a device player opened without `content=`: the URL no longer names the server, so it cannot disagree with the credential. The credential still goes only to the API it is bound to.

### How a screen learns its server: the pairing code resolves it

The default server pairs every new screen and hands it to whichever server claims its code. The claim travels server to server; the credential never passes through the default server.

1. A screen with no credential and no setup server calls `pair/start` on the default server, as it calls its one server today. It also sends `handoffKey`, the public half of a key pair it made and keeps.
2. The screen shows the code and a QR code. The QR code opens `pairUrl` from the start response: a page on the default server's CMS (`/pair`) that asks which SignForge the member's organisation is on. A member of an org on that server pairs there; anyone else types their server's address, confirms its host, and is sent there with the code and its token (step 8). A member can also type the code into their own SignForge.
3. The member types the code into their CMS's Screens page, as today. Their server does not find the code in its own table, so it calls `POST /v1/device/pair/handoff` on the default server with the code, its own device API base, and a proof only it can make for the code. The default server asks that base to vouch for the proof against a fresh nonce (`POST /v1/device/pair/vouch`), so the caller is the server it names. Then it marks the code handed off and answers with the screen's `kind` and `handoffKey`.
4. The claiming server makes the screen in the member's org and a claimed pairing row found by the code and `handoffKey` together, reusing `startPairing` and the claim (`packages/db/src/pairing.ts:25`, `packages/tools/src/pairing.ts:29-43`).
5. The screen's next poll on the default server returns `handed-off` with the claiming server's API. The screen polls that server's `pair/poll` with its code, its key, and a signature of that server's API and the code, and collects its credential. The default server knows only the public key, so a default server whose database or logs leak cannot collect the credential, and one that names the wrong API gets a signature for that API alone, which the real claimant refuses. A compromised default server still can: it can hand the claimant a key of its own in place of the screen's, and collect with that. The later fix is for the screen's QR code to carry a fingerprint of its key, which the claiming member's CMS shows the claimant to check against the key the default server hands over. Not built.
6. The player hands the supervisor the credential and its API, as `POST /credential` takes them now. That API is now the screen's server.

One code, one claim, and nothing new for the member to learn. The owner's server is the default and also a claimant: a code claimed there pairs locally, as today.

**Ethernet.** The screen boots online, shows a code and a QR code within seconds, and is paired from a phone or from any computer. Nothing is plugged into the screen.

**Wi-Fi only.** The screen runs today's setup from a phone (`wifi_setup.py:1-15`). Once it joins, it shows the code and QR code; the phone is already in hand. The portal's last page already says to watch for a pairing code (`wifi_setup.py:251`).

**Setup server, optional.** For a self-hoster who wants no part of the default server, or a network that cannot reach it:
- **USB installer:** `SIGNFORGE_SERVER` to `build-iso.sh` writes `/etc/signage/server` in a `%post`, as `WIFI_SSID` writes a profile (`build-iso.sh:47-52`).
- **Pi:** a line in `signforge-server.txt` on the boot partition, which any computer can edit after Imager writes the card. Imager's OS customisation has no field for it (see [Unknowns](#unknowns)).
- **Building their own image** with their own default stays possible.

**What was weighed and not chosen as the default.**
- **A server field on the Wi-Fi setup page.** It never runs on a screen with Ethernet (`wifi_setup.py:454-455`), so it cannot be the default for one. It means typing a URL on a phone. And it is reachable by anyone in radio range who can read the panel, over plain HTTP (`wifi_setup.py:24-29`), which would let them point the screen at a server of their choosing. Kept as a possible later addition for Wi-Fi-only sites that cannot reach the default server; not in this plan.
- **A QR code that opens the CMS, which pushes the server.** No CMS can reach a screen behind NAT, so the push needs a meeting point the screen already polls. That meeting point is the default server, which makes this the plan above, with the QR code as a shortcut to it.
- **Imager or kickstart settings.** These need a computer and a step before the screen boots, so they are the optional extras above, not the default.

### Trust

**Before pairing**, whoever holds the code chooses the server, as whoever holds the code chooses the org today. The code is shown only on the panel. Two new risks, and their limits:
- **A guessed code.** The handoff route is called by servers, not signed-in members, so `claim_screen`'s per-member limit does not cover it. The claimant proves it is the server it names before anything is counted, and its limits are keyed by that server, not by an address that every Cloudflare Worker shares: a rate limit, and a budget of failed typed codes per server. Behind them, a budget for every server together is sized by the codes open at the time, so the odds that a guess finds one stay fixed. Past a budget, handoff needs the QR code's token: `pairUrl` carries a 128-bit token, so a member who scanned it hands off with a secret that cannot be guessed. Each org on a claiming server may forward only a few codes an hour that miss, so one org on a shared server cannot spend that server's budget. Whether directory codes grow from 6 to 8 characters is an [open question](#open-questions-for-the-owner).
- **A guessed code that lands.** A screen handed to a server whose member typed the code, rather than scanning it, takes that server's content but never its release key: `handed-off` says whether the handoff showed the token, and the screen pins a key from a server it was handed to only when it did.
- **The default server sees each handoff:** which server claimed a code, and the screen's address. No credential, no content.

**After pairing**, the server is the one the credential is bound to, and only two things change it:
- **The server revokes the credential.** The player deletes it (`credential.ts:91-101`), and the screen falls back to its setup server or the default server, with a new code. So moving a screen between servers is "remove it from the old org, claim the code in the new one".
- **A person with root on the screen**, or a new card or install: a reset.

No server can send a screen to another server. There is no such command (the screen commands are `shapes.ts:1119-1125`), and this plan adds none.

**A screen paired with a hostile server** shows what that server publishes, as a screen belongs to its org today. The limits stay where they are: templates run sandboxed with no network, URL spots are https pages on another origin, and the supervisor listens on loopback and acts only for the player's origin with its token (`supervisor.py:22-34`). The hostile server cannot change the screen's OS, since nothing on the screen lets a server run `bootc switch`. It cannot ship player code unless the screen trusts its key, below.

### Update channels per org

**OS image: chosen at install, never by a server.** The signage OS follows the tag it was installed from, the published `ghcr.io/alexrobinett/signforge-os:stable` by default. An org with its own image passes it to `build-iso.sh` or runs `bootc switch` as root. Letting a server switch the OS would let it run code as root on every screen it holds, so no setting on the server does it. A Pi keeps no OS channel. Locking the published tag to signed images is a later hardening ([Unknowns](#unknowns)).

**Player channel: the image key, and at most one key pinned at pairing.**
- **Every screen trusts the key its image carries**, `player-release.pub`, SignForge's. A self-hosted server can serve SignForge's own releases: it registers them when its `PLAYER_RELEASE_PUBLIC_KEY` is SignForge's, since the signature is checked against that key (`releases/index.ts:124`). SignForge publishes each signed release (manifest, signature, tarball) as a GitHub Release asset, and a self-hoster's workflow mirrors them.
- **A server whose release key is not the image's** names it in the `paired` poll response. The supervisor keeps it beside the credential, and verifies a release against it as well as the image's key.
- **The pinned key goes with the credential.** On `DELETE /credential`, or a credential replaced by another pairing, the supervisor forgets the key, deletes the players signed with it, and switches back to the newest kept build signed by the image key, or to `players/0`.
- **Floors, `passed` and `bad` are per key.** Two signers number their releases separately, so `updater.py`'s state is keyed by the key that verified the release. `player-release.floor` applies to the image key only.

Why this keeps one org's code off another org's screens:
- A screen accepts a non-SignForge key only from the server it pairs with, at pairing, and drops it when unpaired. From a server it was handed to, only when the member scanned its QR code.
- A release under another key fails verification, whatever a server offers.
- The channel itself (`canary`, `stable`) stays unsigned server state, as the owner accepted in #628.

The residual risk is stated so the owner can accept it or not. A compromised server, while it is compromised, can pin its own key on screens that pair with it, and ship them code that runs in the player origin with the supervisor's token. Screens paired before the compromise keep the key they pinned. Today a compromised server can ship no code at all, since the owner's key is offline in CI.

**Org-level keys on a shared server**: on the owner's server, an org's own key and channel. That needs per-org release storage and registration. It comes after the rest, if the owner wants it. Until then the pinned key is the deployment's `PLAYER_RELEASE_PUBLIC_KEY`, which covers a self-hoster, whose org is their deployment.

## Contract changes

In `packages/contract`, in their own commit, before anything that uses them. Listed, not written:

1. **`PairStartRequest`**: optional `handoffKey`, the public half of a P-256 key pair the screen keeps.
2. **`PairStartResponse`**: optional `pairUrl`, the https page the screen's QR code opens, with the code and a handoff token.
3. **`PairPollResponse`**: a variant `{ status: 'handed-off'; api: string; withToken: boolean }`, the claiming server's device API base and whether the handoff showed the QR token. **`PairPollRequest`**: `{ pollToken }`, or `{ code, handoffKey, signature }` on the server the screen was handed to, signing that server's API and the code. **`PairVouchRequest`** names the asking default server.
4. **`PairPollResponse`'s `paired`**: optional `releaseKey`, an Ed25519 public key as base64 SPKI DER (the form of `PLAYER_RELEASE_PUBLIC_KEY`). Absent when it is the image's.
5. **`PairHandoffRequest`** `{ code, api, token?, proof }` and **`PairHandoffResponse`** `{ kind, handoffKey }`: `POST /v1/device/pair/handoff`, server to server. **`PairVouchRequest`** `{ code, proof, nonce }` and **`PairVouchResponse`** `{ answer }`: `POST /v1/device/pair/vouch`, the default server asking the claimant to confirm its proof.
6. **`ServerIdentity`** for `GET /v1/device/identity`, and **`PairStatusRequest`** `{ code, token }` / **`PairStatusResponse`** for `POST /v1/device/pair/status`: the QR code's page checking another server, and saying where its code went (step 8, #797).
7. **The supervisor's local API**, beside `SupervisorAliveRequest`: `SupervisorServer` for `GET /server` (`{ api, source: 'credential' | 'setup' | 'default' }`), and `POST /credential`'s body with optional `releaseKey`.

Not in this plan: an org setting for its own key and channel, which belongs to org-level keys above.

## Pull requests, in order

Each one leaves the screens working.

1. **This proposal** (`docs/proposals/screen-server.md`). Verified by `pnpm lint`.
2. **Contract**: the shapes above, with their validators and tests. Verified by `pnpm typecheck`, `pnpm lint` and the contract tests; `scripts/check-contract-commits.sh` in CI.
3. **API: handoff.**
   - `pair/start` takes `handoffKey` and returns `pairUrl`.
   - `POST /v1/device/pair/handoff`, with its limits and failure budget.
   - `pair/poll` answers `handed-off`.
   - `claim_screen` hands off to the default server when the code is not its own and `PAIR_DIRECTORY` is set.
   - `paired` carries `releaseKey` when the deployment's key is not the image's.

   Verified by API tests with two app instances, one the default server and one a claimant: a screen started on one is collected on the other. Plus tests for a guessed code, an expired code, and a handoff after a local claim. `pnpm test`, `lint`, `typecheck`.
4. **Supervisor: the server.** Resolves credential, then setup file, then image default. Adds `GET /server`, and takes `releaseKey` on `POST /credential`. Verified by `device/pi/test_supervisor.py`: each source, a setup file that is not a device API, a credential that outranks a setup file, and the origin and Host rules on `/server`.
5. **Player.**
   - On a device with no `content=`, the base comes from `/server`.
   - Pairing follows `handed-off` once, and only from the server it started on, signing each poll there with the screen's own key. It keeps polling through `expired` until the code's `expiresAt`, so a claim retried after a failed write still pairs it.
   - A `releaseKey` from a server the screen was handed to goes to the supervisor only when `handed-off` said `withToken`.
   - The code card shows `pairUrl` as a QR code.
   - `adopt` stores the new API.
   - The screen shows on its own display which server it is paired with, by host, so a pairing with the wrong server is visible from the room, not only in a CMS. A member who confirmed the wrong host on the QR code's page (step 8) sees it there.
   - A `releaseKey` from a paired poll goes to `POST /credential` only with an https API. The supervisor refuses a key with an http API, as the contract does, so the player drops it there (the dev stack serves over http with its own key).

   Verified by the player's unit tests and its Playwright tests against a stub supervisor and two stub APIs. The CMS's test screen keeps its `content=` and its `connect-src 'self'` (#645). Touches rendering only on the code card, so no Pi measurement unless the owner wants one.

   **Done** (#762, this step's PR):
   - `src/server.ts` asks `/server` when the kiosk URL has no `content=`; only such a screen sends a `handoffKey` and follows a handoff. Only a 404 means no server. A supervisor that does not answer (restarting as the kiosk loads), answers 5xx or answers what the player cannot read leaves `./content` playing only until it names a server: the player keeps asking, up to every 30 s, and reloads then. A kiosk URL that names `content=`, and the CMS's test screen, pair only where they started, as before.
   - `src/pairing.ts` makes a non-extractable P-256 key pair for each `pair/start`, follows `handed-off` once from the server it started on, signs its polls on the claimant, and polls through `expired` until `expiresAt` (15 minutes when the screen's clock cannot place that time), counted down on a monotonic clock from the handoff so NTP cannot move it. A `Retry-After` is waited out for at most 5 minutes and never past that time. It keeps a `releaseKey` only over https, and from a claimant only `withToken`.
   - The claimant's credential is never sent to the server the player was opened on: `DeviceCredential.handOver` gives it to the supervisor, and the player reloads onto the server `/server` then names. A 4xx from the supervisor is final: the screen pairs again with a new code where it started. The contract reads a credential with the supervisor's own pattern, so that refusal should not happen. That reload is how `adopt` "stores the new API".
   - The code card shows `pairUrl` as a QR code (`@signforge/template-sdk/qr`, built only on the card) and "Pairing with <host>" in a small dim line; it moves with the card every minute. The "waiting for content" status says "Paired with <host>". Neither covers content, so nothing static stays over play on an OLED panel.
6. **Updater: keys.** **Done** (#762, this step's PR):
   - **The pinned key** is the credential file's third line, as step 4 stores it. `POST /credential` now also refuses a key that is not an Ed25519 point of large order (`updater.release_key`): one off the curve verifies nothing, and one of small order, the identity among them, verifies forgeries.
   - **Verification** tries the image key, then the pinned key. A release under the pinned key installs as `players/pinned-<version>`; one under neither is refused before anything is written.
   - **State per key**: `state.json`'s `keys`, by key, each `{ passed, bad }`. A key's floor is the highest of the build served if it signed it, its `passed`, and for the image key `player-release.floor`. A state file from before keeps its top-level `passed` and `bad` as the image key's. A release numbered as the build served under the other key is refused, since the gate tells builds apart by their beat's number.
   - **Dropping the key**: on every poll, and at once when `POST`/`DELETE /credential` wakes the update thread, the updater compares the credential's key with the one it holds. On a change it switches to the newest image-key build, ends a pinned release's gate, deletes the pinned builds, and saves last, so a crash part way does it again at start. `keep` always leaves the newest image-key build for this. It also forgets what the pinned key's releases left: a release reported as rolled back, one waiting for the panel, a retry. A forgotten key keeps its floor and `bad` (the last 8 keys), so pinning it again cannot bring back an older release; the one that last passed under it installs again, since its build went with the key (revoked in the CMS, then paired again with the same server). `keep` and the fallback never pick a build the image key rolled back, and a rollback cut after its switch deletes the failed build at start. A key that changes during a download installs nothing. A screen without `cryptography` stores the credential without the key and says `pinned: false`, so it pairs and installs nothing. A rolled-back release is reported until one passes under the same key; the report carries no key, so a server whose screen took the other key's releases can't tell which key's number it is (a contract change, left for later).
   - **Not in this step: "only my key"** (owner's decision 4, a server setting that stops SignForge's releases). It needs a contract field first (on `paired` and `SupervisorCredential`), the API setting, and the player passing it on, so it is a step after 5 and 6; in the updater it is a refusal of the image key's slot in `Updater.verified`, while the image key's builds stay the way back when the screen is unpaired.

   Verified by `device/pi/test_updater.py` on fixed clocks: a release under the pinned key installs; one under neither key is refused; a tampered one under the pinned key is refused; unpairing, or pairing elsewhere, switches back to the image key's build and deletes the pinned key's; each key's floor is its own; plus a drop that stopped part way (before and after its switch), a gate open at unpairing, a key that changes during a download, a key revoked and pinned again, a rollback cut by power before its delete, and the last 8 forgotten keys. `device/pi/test_supervisor.py`: a key that is not a valid Ed25519 point is refused at storage, and storing or deleting a credential wakes the update thread, which then follows the key at once; storing or deleting takes the token and this Host; a screen without `cryptography` stores the credential without the key. The signage OS runs the same `updater.py` and `supervisor.py` (`device/bootc/Containerfile`), so the same tests cover it. On hardware (step 11): a Pi paired with a server with its own key takes its release, then is revoked and goes back to the image key's build.
7. **Images.**
   - `KIOSK_URL` loses `content=`, and the CI variable becomes the default pairing server.
   - `build-iso.sh` takes `SIGNFORGE_SERVER`.
   - The images set `SF_DEFAULT_SERVER` in the supervisor's environment. The supervisor reads `signforge-server.txt` on the Pi's boot partition (`/boot/firmware`) itself, so nothing copies it. The Pi's docs say what goes in it: plain text, one line, the device API base with no trailing slash, such as `https://api.example.com/v1/device`.

   Verified by `device/pi/image/check.sh` in CI with new assertions, the signage OS build, and a VM boot (`device/bootc/README.md`, "Testing in a VM") that pairs through a local default server and a local claimant.

   **No longer waits on step 8.** The QR code's page now passes the code and token to another server's CMS (#797), so a member of another server pairs with the token, and typed codes past their failure budget slow pairing down rather than stop it.
8. **CMS.** **Done** (#797):
   - **The token stays out of URLs** (finding 13). An inline script first in the document head takes `#token` out of the address before the router runs, on every page. The token waits in the tab's sessionStorage through sign-in, which carries only the code in its URL, and goes with the claim of that code (`apps/cms/src/lib/pair-link.ts`).
   - **The QR code's page.** `pairUrl` opens `/pair?code=X#token=Y` on the default server, signed out. "This SignForge" loads the Screens page there with the code, through sign-in, as a new document, so the rest of the CMS never runs under `/pair`'s policy. "Another SignForge" asks for the member's server address, which becomes an https origin: http, a name or password, a path, and hosts no certificate names are refused, and an international name shows as punycode. Before anything else goes there, the page asks `GET /v1/device/identity` (contract `ServerIdentity`), public and readable from any origin, with no code, token, cookie or Referer. A server that does not answer as SignForge for that host gets nothing. The member confirms "Pair this screen with this server?", the name quoted and the host whole on a line of its own, told to continue only if it is their organisation's SignForge, and a top-level navigation opens `https://<host>/screens?code=X#token=Y`. The token is in the fragment only, and the tab's copy on the default server is removed as it leaves (`apps/cms/src/lib/pair-server.ts`, `src/state/pair.ts`). `/pair` alone adds `https:` to its CSP's `connect-src`, for that check.
   - **The phone remembers the host** (localStorage, the host only, never a code or a token), so its next screen is one tap, "Pair with this server" under the host shown whole, with "Use a different server" beside it. A remembered server is checked again before it is sent a code.
   - **"Sent to another SignForge".** Opened again with its token, the page asks the default server where the code went (`POST /v1/device/pair/status`, contract `PairStatusRequest`/`PairStatusResponse`, 30 a minute per address): open, paired there, or the device API host it was handed to, where a member may still be finishing the claim. Without the code's own token the answer is the one "not open" a typed code gets, so a guess learns nothing.

   Verified by the CMS's e2e run locally (`e2e/pair-link.spec.ts`, `e2e/pair-qr.spec.ts`), since PR CI skips it, with the second server a stub.
9. **Release mirroring.**
   - `player-release.yml` attaches each signed release to a GitHub Release.
   - A workflow for a fork registers them on its own server.

   Verified by a dry run against `dev`.
10. **Docs.** `docs/self-hosting.md` ("Screens", "Not ready yet"), `device/pi/README.md` and `device/bootc/README.md`.
11. **On hardware, scheduled by the owner.**
    - **Pi:** a published image on Ethernet, paired from a phone through the default server to a second server. Then Wi-Fi only, from a phone. Then with `signforge-server.txt`. Then revoked, and paired again elsewhere.
    - **MeLE:** the published ISO on Ethernet through the default server. Then an ISO built with `SIGNFORGE_SERVER`. Then an OS update, after which the screen keeps its server and pinned key.

Later, if the owner wants it: org-level keys and channels on a shared server.

## Unknowns

Each with a short spike that would settle it.

- **Whether Imager can carry the server.** Imager's OS customisation on Trixie writes cloud-init files to the boot partition (`device/pi/image/stage-signforge/00-signforge/files/signforge-first-boot.service:3`). Whether it has any free field, or keeps a file someone added, is untested. *Spike:* write a card with Imager, add `signforge-server.txt`, boot it, and see that the file survives first boot and cloud-init. An hour, on the rig.
- **Whether a kickstart `%post` file in `/etc` survives bootc updates** with the merge bootc does. The Wi-Fi profile written the same way has not been tried on a device (`device/bootc/README.md`, "Wi-Fi"). *Spike:* a VM install with a `%post` file, then `bootc upgrade` to a build whose `/etc` differs.
- **Whether the published tag can be locked to signed images.** That would use `containers-policy.json` with sigstore on the device, honoured by `bootc upgrade`. *Spike:* sign a canary build with cosign in `device-os.yml`, set the policy in a VM, and try to switch to an unsigned tag.
- **Networks that block the default server.** A filtered site where the screen reaches its own server but not the owner's: the setup server covers it, but how often it happens is not known.
- **The handoff failure budget's numbers.** They need the owner's pairing volume, which is not measured.

## Decisions (owner, 2026-12-03)

1. **The default pairing server.** The owner's production API serves it, but under a hostname of its own, a `pair.` subdomain. That way it can move later without reflashing a screen, and it can be rate-limited on its own. The deployment sets it (`PAIR_DIRECTORY`), so a fork can point at its own server or none.
2. **Code length.** Directory codes stay 6 characters. The QR token and the failure budget are what keep a guess from working.
3. **Keys.** One extra key per server deployment for now. A key per org on a shared server waits, because it would let an org ship code to screens.
4. **SignForge's releases.** A screen with a server key still takes SignForge's releases by default. A server setting can turn that off, for self-hosters who want only their own.
5. **Reset with no keyboard.** First, revoking the screen from the CMS. After that, a reset file on the Pi's card, and a reinstall on x86. Power-cycle tricks are out, because a flaky outlet would wipe a screen.
6. **Release mirroring.** Each signed player release is published as a GitHub Release, for self-hosted servers to copy (PR 9).

## Open questions for the owner

1. **The default pairing server.** Is it the owner's production API, run as a public service for every SignForge server's screens? Under which hostname, and at whose cost when it is abused?
2. **Code length.** Do directory codes stay 6 characters, which is typeable, with the QR token and a failure budget behind them? Or 8?
3. **Org-level keys.** Is a pinned key per deployment enough for now, or does an org on the owner's server need its own key and channel?
4. **SignForge's key with an org's.** Does a screen with an org key pinned also keep taking SignForge's releases? This plan says yes, the image key is always trusted. The alternative is "only my key", which needs a way to stop SignForge's releases.
5. **Reset without a keyboard.** Is a new card or a reinstall the reset, or should the screen honour a reset file on the Pi's boot partition, or a long press of something?
6. **Public releases.** Is SignForge willing to publish each signed player release as a GitHub Release, so self-hosted servers can mirror them?
