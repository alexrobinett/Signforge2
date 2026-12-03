# Proposal: post-quantum player release signing

Status: proposed 2026-12-03, for the owner's decisions at the end. Research and a prototype only: no production code
changes here. The prototype is `spike/pq-signing/`, and every measurement cited as "measured" is in its
[RESULTS.md](../../spike/pq-signing/RESULTS.md).

**The goal:** no screen runs a forged player release, even if Ed25519 falls.

## Why now

On 2 December 2026 Filippo Valsorda read the NSA's advisory of 1 December
([words.filippo.io/nsa-advisory](https://words.filippo.io/nsa-advisory/); the advisory is
[CSA_Immediate_Actions_Push_Toward_PQC.PDF](https://media.defense.gov/2026/Dec/01/2004039413/-1/-1/0/CSA_Immediate_Actions_Push_Toward_PQC.PDF),
which refused our fetch with a 403, so the advisory's words below are as Filippo quotes them):

- "256-bit elliptic curves (P-256 and Curve25519/X25519/Ed25519) are likely broken or significantly weaker than we
  thought". The advisory flags "elliptic curves other than P-384 or P-521 for ECDH or ECDSA, EdDSA".
- "RSA and P-384 _might_ be fine as an interim solution, but attacks only get better and quantum computers are still
  coming, so they can only be a stopgap". Also: "if you can go to ML-DSA you should go to ML-DSA, but if that's not an
  option, go to RSA 3072 or P-384".
- "ML-DSA and ML-KEM are doing fine and it's what we need to move to ASAP". CNSA 2.0 "specifically requires the
  largest parameters, ML-DSA-87 and ML-KEM-1024".
- For SSH: "update OpenSSH to 10.6 and rotate to ssh-mldsa44-ed25519 keys". For TLS: "get your TLS connections to
  X25519MLKEM768".

Player releases are signed with Ed25519, and a forged release runs the forger's code on every screen it reaches.

## 1. Where SignForge depends on elliptic curves

Ordered by what a break costs.

| # | Where | Curve today | If it is broken or forged |
| --- | --- | --- | --- |
| 1 | **The signage OS image** (`device/bootc`, `.github/workflows/device-os.yml`) | The image is not signed. Screens pull it by tag from GHCR every night (`bootc-fetch-apply-updates.timer`), so its integrity rests on TLS to `ghcr.io` and on the GitHub account. Measured: `ghcr.io` refuses a handshake that offers only X25519MLKEM768 (`alert handshake failure`) and completes with X25519; its certificate is RSA-4096. Blobs come from `pkg-containers.githubusercontent.com`, which negotiates X25519MLKEM768 with an RSA-2048 certificate. | The image carries the supervisor and the release keys (`Containerfile`: `COPY --from=pi supervisor.py updater.py … player-release.pub`). Whoever can change the image does not need to forge a release: they replace the key that checks one, and get root on every signage-OS screen. With X25519 broken in real time, an attacker on the path to `ghcr.io` can rewrite the image manifest a screen pulls. |
| 2 | **Player release signature** (`packages/cli/src/player-release.ts`, `apps/api/src/releases/index.ts`, `device/pi/updater.py`, `packages/contract/src/shapes.ts` `RELEASE_SIGNATURE`, `device/pi/player-release.pub`, `.github/workflows/player-release.yml`) | Ed25519. The `publish` job signs with `openssl pkeyutl -sign -rawin`. The API checks the signature at register (WebCrypto). Each supervisor checks it before writing anything (`Updater.verified`, Python `cryptography`) against the key it shipped with. | Anyone who can put an offer in front of a screen gets their player installed on every screen of the channel: through the API, D1 or the Cloudflare account, or through a TLS break (row 4). The forged player runs in the kiosk with the screen's credential. The screen-side check is the last line, and it exists for exactly this case. |
| 3 | **SSH to screens** (`device/bootc/config.toml` `sshkey --username=root`, `rootfs/etc/ssh/sshd_config.d/10-signforge.conf`; the Pi's login user) | User key: the owner's key, by default `~/.ssh/id_ed25519.pub` (`build-iso.sh`). Host keys: Ed25519 (measured on both test screens). Key exchange: **measured `ecdh-sha2-nistp256`** from the owner's Mac to both test screens. The screens offer `mlkem768x25519-sha256` first (`sshd -T`), but SSH takes the client's first choice, and macOS's `/etc/ssh/crypto.conf` has `KexAlgorithms ^ecdh-sha2-nistp256`. | A broken Ed25519 turns the root key's *public* half into root on every screen that can be reached. A broken P-256 key exchange decrypts recorded sessions. |
| 4 | **TLS, screens to Cloudflare** | Measured from the Pi: Python `urllib` (OpenSSL 3.5.7) to the API's host negotiates TLS 1.3 with `kex=X25519MLKEM768` (`/cdn-cgi/trace`). Chromium 156 was not measured on the demo screen; Chrome has used X25519MLKEM768 by default since 131. The API host's certificate is **ECDSA P-256** (`Signature type: ecdsa_secp256r1_sha256`). | The hybrid key exchange holds while ML-KEM does. A broken P-256 lets someone recover the certificate's key and impersonate the API: they could take screens' bearer credentials and serve content. They still could not install a player without row 2's key. The certificate is Cloudflare's to issue; see decision 8. |
| 5 | Bearer secrets and MACs | None. Device credentials are stored as SHA-256 hashes (`apps/api/src/device/credential.ts`). Agent OAuth tokens are opaque and stored hashed (`apps/api/src/auth/options.ts`: `disableJwtPlugin: true`, `storeTokens: 'hashed'`). Sign-in is by email code. Draft tokens, webhooks, connector webhooks and S3 requests use HMAC-SHA256. The supervisor token is compared with `hmac.compare_digest`. | Nothing directly. Each secret is only as private as the TLS it travels in (row 4). **Agent OAuth tokens are fine, as expected.** |
| 6 | The player and templates | None: no signature or key agreement in `packages/player` (grep for `subtle.` and `node:crypto`). | n/a |

This proposal covers rows 2 and 3, as asked. Row 1 is the larger hole. Signing the OS image is its own project
(decision 5).

## 2. Can each verifier check ML-DSA today?

Every runtime below was run, not read about. Linux distributions ran as Docker containers with their own packages, not
pip's. The two devices are the repository's test screens.

| Verifier | Library, version | ML-DSA-65 (FIPS 204) |
| --- | --- | --- |
| The signer in CI: `runs-on: ubuntu-24.04` today | OpenSSL 3.0.13 | **No.** `openssl pkeyutl` cannot read an ML-DSA key. |
| The signer on `ubuntu-26.04` (GitHub's `ubuntu-latest`; runner image 20261122.9.1 lists OpenSSL `3.5.5-1ubuntu3.7`) | OpenSSL 3.5.5 | **Yes**: signs with `openssl pkeyutl -sign -rawin`, unchanged. |
| The API: workerd 1.20261117.1 (wrangler 4.164.0, `compatibility_date` 2026-11-01, `nodejs_compat`), as `apps/api` runs it | WebCrypto | **No**: `NotSupportedError: Unrecognized key import algorithm "ML-DSA-65"`. |
| The same with the `webcrypto_modern_algorithms` compatibility flag ([Cloudflare docs](https://developers.cloudflare.com/workers/runtime-apis/web-crypto/): that flag "enables a subset of the evolving Modern Algorithms", ML-DSA-44/65/87 among them) | WebCrypto | **Yes.** The API's release and device tests (38) pass with the flag on. |
| workerd's `node:crypto` | `verify` | It verifies and refuses correctly, but reports the key type as `''`. That is undocumented: don't use it. |
| Node 26 (`node:26`: v26.14.0, OpenSSL 3.5.9; this Mac: v26.13.1, OpenSSL 4.1.0) | `node:crypto` `'ml-dsa-65'` and WebCrypto `'ML-DSA-65'` | **Yes**, both APIs, 0.09 ms a verify. Node's docs list ML-DSA in WebCrypto from v24.7.0. |
| Supervisor, Raspberry Pi OS Trixie (the Pi 400: `python3-cryptography` 43.0.0-3+deb13u1, `openssl` 3.5.7-1~deb13u3+rpt1; Debian 13 in Docker: 43.0.0 and 3.5.9) | Python `cryptography` | **No**: no `mldsa` module. pyca added ML-DSA in [47.0.0](https://cryptography.io/en/latest/changelog/) (2026-04-24, AWS-LC and BoringSSL only) and for OpenSSL 3.5+ in 48.0.0 (2026-05-04). Trixie ships 43, and `apt-cache policy` shows no newer one. |
| the same | `openssl pkeyutl -verify -rawin` | **Yes**: 17–21 ms on the Pi, mostly process start. |
| Supervisor, signage OS (the MeLE screen: Fedora 44, `python3-cryptography` 50.0.0-1.fc44, `openssl` 3.5.9-1.fc44) | Python `cryptography` `mldsa.MLDSA65PublicKey` | **Yes**, 0.53 ms. |
| the same | `openssl` command | **Yes**, 6.3 ms. |

**ML-DSA-65 verifies today in:** Node 26 (both APIs); workerd with `webcrypto_modern_algorithms`; Python
`cryptography` on Fedora 44; and the `openssl` command on Raspberry Pi OS Trixie, Fedora 44 and Ubuntu 26.04. **It does
not verify in:** workerd without the flag; Python `cryptography` on Trixie; or OpenSSL on the `ubuntu-24.04` runner.

## 3. The design

### Recommendation: hybrid, both required

Each release carries two signatures over the same manifest bytes: Ed25519, as today, and ML-DSA-65. A supervisor that
knows the ML-DSA key installs a release only when **both** verify. It never accepts Ed25519 alone, and an offer without
the ML-DSA signature is refused before anything is written.

- **Hybrid, not ML-DSA alone.** Supervisors in the field check only Ed25519, so CI must sign Ed25519 throughout the
  migration anyway. Keeping it after costs 64 bytes and half a millisecond. In exchange, a forgery needs both schemes
  broken, which hedges against a flaw in young ML-DSA code: pyca's is seven months old, and workerd's sits behind a
  flag. Filippo's SSH advice is hybrid for the same reason (`ssh-mldsa44-ed25519`).
- **Two signatures, not a composite.** Every tool in the path signs and verifies plain ML-DSA-65: the `openssl`
  command, WebCrypto, Node and pyca. None of them does a composite. Stripping one signature gains a forger nothing,
  because the verifier requires both and has no "either" fallback.
- **ML-DSA-65, as asked.** CNSA 2.0 asks for ML-DSA-87. FIPS 204 gives ML-DSA-87 a 2,592-byte public key and a
  4,627-byte signature, against 1,952 and 3,309 for ML-DSA-65; neither matters at one verify per 15-minute poll. 87 was
  not run here (decision 2).
- **Empty context string.** The key signs only releases, and every tool above defaults to an empty one.
- **The supervisor checks ML-DSA with the `openssl` command, on both OSes.** That is one code path, and it runs on
  Trixie, where pyca cannot. It took 6–21 ms on the real screens, once a poll. `openssl` is already on both images;
  the change names it in `Containerfile`'s `dnf install` and the Pi's package list, so nothing removes it.

### Keys and rotation

- **Make the key** offline: `openssl genpkey -algorithm ML-DSA-65` (OpenSSL 3.5 or later). The private PEM (5,604
  bytes) becomes the `player-release` environment secret `PLAYER_RELEASE_MLDSA65_SIGNING_KEY`, beside the Ed25519
  key, behind the same reviewer. The public key goes to `device/pi/player-release-mldsa65.pub` and to the API var
  `PLAYER_RELEASE_MLDSA65_PUBLIC_KEY` (base64 SPKI, 2,632 characters).
- **Trust anchors ride the supervisor**, as the Ed25519 key does today: the OS image on the signage OS, and
  `deploy-pi.sh` or the Pi image on a Pi. I add no rotation inside the channel. A new key signed by the old one fails
  exactly when the old one is broken.
- **A planned rotation** is three steps, each one checked before the next:
  1. A supervisor update trusts the next ML-DSA key beside the current one; a signature may verify under either.
  2. Once the fleet runs it, CI's secret switches to the next key.
  3. A later supervisor update drops the old key.

  Trusting two keys is built in the first rotation's PR, not now.
- **After a key compromise,** the same steps run at once. Until a screen gets the update that drops the key, it trusts
  the key. The floor (`player-release.floor`) does not help here, because a stolen key can sign any version number.

### Moving screens over without a gap

The order is the whole design. CI dual-signs before any supervisor demands it, and the API carries the new signature
to screens before any supervisor reads it.

- **Today's supervisors install the first dual-signed release on Ed25519 alone.** Measured with the updater each test
  screen actually runs (`~/signforge/updater.py` on the Pi, `/usr/lib/signforge/updater.py` on the signage OS) and with
  `device/pi/updater.py`. Each one accepts an offer that carries `mldsa65Signature` beside `signature`, and refuses
  the same offer with a bad Ed25519 signature. `read_offer` ignores keys it does not know.
- **A screen is protected once its supervisor is at level 2.** Until then it can still be forged under a broken
  Ed25519. Raising releases' `minSupervisor` would not change that: a forger writes `minSupervisor: 1`. Only updating
  the supervisor closes the gap.
- **Signage OS screens** get level 2 with the next image, the usual way: `:canary`, then `:stable`.
- **A Pi has no OS channel** (`docs/self-hosting.md`). Each Pi's supervisor is updated by `deploy-pi.sh` or a new Pi
  image, by hand (decision 4). Today that is the test screens; it is cheapest to do before the fleet grows.
- **Nothing reports supervisor levels to the server,** so nobody can see which screens are still at level 1 (decision
  7).

### The contract change: first, in its own commit

```ts
/** An ML-DSA-65 signature (FIPS 204), 3,309 bytes, in standard base64: 4,412 characters, never padded. */
export const RELEASE_MLDSA65_SIGNATURE = /^[A-Za-z0-9+/]{4412}$/;

export interface PlayerReleaseOffer {
  manifestSchema: number;
  channel: PlayerChannel;
  /**
   * `signature`: Ed25519 over the manifest's UTF-8 bytes (`RELEASE_SIGNATURE`). `mldsa65Signature`: ML-DSA-65, empty
   * context, over the same bytes. A supervisor from level 2 installs a release only when both verify. Absent only on a
   * release registered before CI signed with ML-DSA.
   */
  release: { manifest: string; signature: string; mldsa65Signature?: string } | null;
}
```

- The parser accepts `mldsa65Signature` only in `RELEASE_MLDSA65_SIGNATURE`'s form, and refuses one that is present but
  malformed.
- `PlayerReleaseManifest`, `PLAYER_RELEASE_FORMAT` (1) and `MAX_RELEASE_MANIFEST_BYTES` are unchanged: the signatures
  travel beside the manifest, not in it.
- The test vector gains a test-only ML-DSA-65 key and a `mldsa65Signature`. ML-DSA signing is hedged, so the vector's
  signature can be checked but not remade byte for byte. Ed25519's can.
- The field becomes required in a later contract change, once no registered release lacks it.

**Sizes against the limits.**

| What | Size | Limit |
| --- | --- | --- |
| The register request's new `x-release-mldsa65-signature` header | 4,412 characters | Workers' request headers: [128 KB in total](https://developers.cloudflare.com/workers/platform/limits/) |
| Each offer, the reply to every ~15-minute poll | +4.4 KB, about 0.4 MB a screen a day | none |
| Each `player_releases` row | +4.4 KB | none |
| The API var for the key | 2,632 characters | Workers' per-variable limit was not checked here: PR 2 deploys to demo and shows it. |

### Migration as ordered PRs

Each PR is verified before the next one starts. Contract-only commits merge with `--merge`, never squash.

1. **`feat(contract): player releases carry an ML-DSA-65 signature`.** The contract-only commit above, with the vector.
   *Verified by* the contract's tests: the vector's offer with `mldsa65Signature` parses; malformed or wrong-length
   ones are refused; and the vector's signature verifies under its key by WebCrypto on Node 26.
2. **`feat(api): register and offer the ML-DSA-65 signature`.**
   - D1 migration: a nullable `mldsa65Signature` column; `releaseRow` checks its form.
   - `/register` reads `x-release-mldsa65-signature`. When `PLAYER_RELEASE_MLDSA65_PUBLIC_KEY` is set, it refuses a
     release without a valid one.
   - `GET /v1/device/player-release` carries it.
   - `webcrypto_modern_algorithms` goes into `apps/api/wrangler.jsonc`; `docs/self-hosting.md` and `docs/ci.md` are
     updated.

   *Verified by* `apps/api` tests in workerd: register accepts the vector, refuses a missing or bad ML-DSA signature
   while the key is set, and accepts as today while it is not; the offer carries the field. The 38 release and device
   tests already pass with the flag (measured). It deploys with the key var unset, so nothing changes until PR 3.
3. **`ci(player-release): sign each release with ML-DSA-65 as well`.**
   - `publish` moves to `ubuntu-26.04` and signs the manifest a second time with `openssl pkeyutl -sign -rawin`. It
     still runs only openssl, curl and jq.
   - The second header goes with the register request, and `scripts/player-release-proof.sh` signs and checks both.
   - Then the demo key var is set.

   *Verified by* the proof script locally, and by one real release on demo's canary: it registers, so the API checked
   both, and the canary screens, still at level 1, install it. That is the gap test, in the field.
4. **`feat(device): supervisor level 2 requires both signatures`.**
   - `updater.py` loads `player-release-mldsa65.pub`, and refuses to start without it rather than falling back to
     Ed25519 alone.
   - It checks the ML-DSA signature with `openssl pkeyutl -verify -rawin`. `SUPERVISOR_LEVEL` becomes 2.
   - The key ships in the `Containerfile`, `deploy-pi.sh` and the Pi image's `build.sh`, and `openssl` is named in both
     package lists.

   *Verified by* `test_updater.py` under each distribution's own `python3-cryptography` (trixie and Fedora 44
   containers):
   - a dual-signed release is accepted;
   - one with only Ed25519 is refused;
   - one with a bad ML-DSA signature is refused, and so is one signed by the wrong key.

   Then on the Pi (`deploy-pi.sh`) and the MeLE (an OS image from `:canary`): each installs the next dual-signed
   canary release, and refuses an offer stripped of its ML-DSA signature, served by a local API.
5. **(Decision 7) `feat(device): screens report their supervisor level`.** A contract change first: the supervisor's
   `/alive` reply carries its level, the player sends it on sync, and the CMS lists screens still at level 1. *Verified
   by* the contract, supervisor and API tests, and the test screens showing their levels.
6. **`fix(device-os): post-quantum key exchange only, for SSH`** (section 4). *Verified by* `ssh -v` from a stock macOS
   client showing `kex: algorithm: mlkem768x25519-sha256` against a screen on the new image, where today it shows
   `ecdh-sha2-nistp256`.
7. **`feat(contract): every release carries an ML-DSA-65 signature`.** This makes `mldsa65Signature` required, once no
   registered release lacks one.

## 4. SSH to screens

**Key exchange, now.** OpenSSH has used `mlkem768x25519-sha256` by default since 10.0
([release notes](https://www.openssh.org/releasenotes.html)). Both test screens offer it first: the Pi runs 10.0p2
and Fedora 44 runs 10.2p1. Even so, the owner's Mac negotiates `ecdh-sha2-nistp256`, because SSH takes the client's
first choice, and macOS's crypto policy puts P-256 first. With `-o KexAlgorithms=mlkem768x25519-sha256` both screens
negotiate it (measured). Fix it on the screen, so no client's policy matters: `KexAlgorithms mlkem768x25519-sha256` in
`device/bootc/rootfs/etc/ssh/sshd_config.d/10-signforge.conf`, and the same on the Pi. The file sorts before Fedora's
`40-redhat-crypto-policies.conf`, and sshd keeps the first value it reads, so ours wins. Clients without ML-KEM are refused. macOS's ssh 10.5p1 has it. Also put the same
line under `Host *` in the owner's `~/.ssh/config`.

**Host and user keys.** OpenSSH 10.6 (2026-10-06) enabled the hybrid `ssh-mldsa44-ed25519` signature algorithm, and
10.6p2 allows it for CAs. The screens run 10.0p2 and 10.2p1, so neither can use it yet. The Mac's 10.5p1 already
lists the type and made a key with `ssh-keygen -t mldsa44-ed25519`. Until the distributions ship 10.6, use a stopgap.
Both candidates are offered by the screens' sshd (`server-sig-algs` on the signage OS lists `rsa-sha2-512` and
`ecdsa-sha2-nistp384`):

| | RSA-3072 or larger (`rsa-sha2-512`) | ECDSA P-384 |
| --- | --- | --- |
| The advisory | Not called out. Recommended as a root size ("RSA 3K"). | Allowed ("other than P-384 or P-521"). |
| Exposure to an attack on curves | A different problem (factoring) | A curve. If 256-bit curves fell to a curve-specific advance, P-384 has more margin but the same kind of exposure. |
| Cost | Bigger keys, slower signing: once a login, irrelevant here | Small and fast |
| Hardware keys (`sk-`) | n/a | Not available: `sk-` keys are P-256 or Ed25519 |

**Recommendation:**

1. Use **RSA-3072** (`rsa-sha2-512`) for both the root user key and the host keys, as the stopgap that does not share
   the family under suspicion.
2. Replace the owner's personal `id_ed25519` on root with a dedicated fleet key (`SSH_PUBKEY_FILE`). Add it to
   `authorized_keys` on installed screens before removing the old one.
3. Restrict the screens' sshd to RSA host keys with `HostKeyAlgorithms rsa-sha2-512,rsa-sha2-256`. Clients re-learn the
   host key once.
4. Move to `ssh-mldsa44-ed25519` keys when Fedora and Debian ship OpenSSH 10.6.

## Owner's decisions

1. **Hybrid (recommended) or ML-DSA alone.** Hybrid keeps the Ed25519 key in use, and in the secret store, for good.
2. **ML-DSA-65 (as asked) or ML-DSA-87** (CNSA 2.0). The cost difference does not matter here.
3. **How the supervisor checks ML-DSA: the `openssl` command on both OSes (recommended),** or pyca on Fedora and
   `openssl` on Trixie.
4. **Pi supervisors have no update channel.** Update each Pi by hand now, or build a supervisor channel before the Pi
   fleet grows.
5. **The OS image is unsigned, and GHCR has no PQ key exchange.** Signing it and having bootc verify it is a separate
   project. It is the bigger hole: whoever changes the image replaces the release keys.
6. **SSH:** a dedicated RSA-3072 fleet key in place of the personal Ed25519 key, RSA host keys, and PQ-only key
   exchange on screens.
7. **Whether screens should report their supervisor level** (PR 5), so the gap can be seen closing.
8. **The API's TLS certificate is ECDSA P-256**, issued by Cloudflare. Ask Cloudflare whether the zone can serve an RSA
   or ML-DSA certificate only; until ML-DSA WebPKI certificates exist, this stays a stopgap.
