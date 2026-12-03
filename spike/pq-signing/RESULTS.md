# PQ release signing spike: results (2026-12-03)

The proposal is [docs/proposals/pq-signing.md](../../docs/proposals/pq-signing.md). This spike signs the contract's test
release manifest (`packages/contract/test/player-release/vector.json`) with Ed25519 and ML-DSA-65 using only the
`openssl` command, as the release workflow's `publish` job would. It then verifies both signatures in every runtime
that checks a release today.

| File | What it is |
| --- | --- |
| `keys/mldsa65.test-only.{key,pub}.pem` | An ML-DSA-65 key pair for tests only, made with `openssl genpkey -algorithm ML-DSA-65`. No screen ships it. The Ed25519 key is the contract's test-only one. |
| `sign.sh <dir>` | The signer: `openssl pkeyutl -sign -rawin` with each key, writing base64 `signature` and `mldsa65-signature`. |
| `verify.mjs <dir>` | Node: node:crypto and WebCrypto. Both signatures must verify, and neither may verify a changed manifest. |
| `worker/`, `verify-workerd.sh <dir>` | workerd, through `apps/api`'s wrangler. It runs once with the API's flags as they are, and once with `webcrypto_modern_algorithms` added. |
| `verify.py <dir>` | The supervisor's side. Ed25519 by Python `cryptography`, and ML-DSA-65 by `cryptography`'s `mldsa` module and by the `openssl` command. |
| `old_supervisor.py <dir> [updater.py]` | The gap check: today's `Updater.verified` given a dual-signed offer. |
| `run.sh` | Everything except the devices: the signers, Node and the distributions in Docker, and workerd here. |
| `devices.sh` | `verify.py` and `old_supervisor.py` on real screens, against the updater each one runs (`PI=`, `BOOTC=`). |

Run `sh spike/pq-signing/run.sh`, then `PI=<user>@<pi> BOOTC=root@<screen> sh spike/pq-signing/devices.sh`.

## What ran

Linux distributions ran as Docker containers with their own packages (`apt-get`/`dnf install python3-cryptography
openssl`), on an arm64 Mac (Colima). The two devices are the repository's test screens.

### Signers

| Where | OpenSSL | Ed25519 | ML-DSA-65 |
| --- | --- | --- | --- |
| `ubuntu:24.04`, the distribution of `runs-on: ubuntu-24.04`, which the release workflow uses today | 3.0.13 | signs, matching the vector's signature byte for byte | **cannot**: `Could not read private key … unsupported` |
| `ubuntu:26.04` | 3.5.5 | signs, matching the vector | signs: 3,309 bytes, 4,412 base64 characters |
| this Mac (Homebrew) | 4.1.0 | signs | signs |

GitHub's runner images README lists `ubuntu-26.04`, also `ubuntu-latest`, with OpenSSL `3.5.5-1ubuntu3.7` (image
20261122.9.1). `ubuntu-24.04` has `3.0.13-0ubuntu3.16`.

### Verifiers

| Runtime | Library | Ed25519 | ML-DSA-65 |
| --- | --- | --- | --- |
| Node v26.13.1 (this Mac) | node:crypto and WebCrypto, OpenSSL 4.1.0 | ✓ | ✓ both APIs; 0.09 ms a verify |
| Node v26.14.0 (`node:26`, the official build) | node:crypto and WebCrypto, OpenSSL 3.5.9 | ✓ | ✓ both APIs; 0.09 ms a verify |
| workerd 1.20261117.1 (wrangler 4.164.0), the API's flags as they are (`nodejs_compat`) | WebCrypto | ✓ | ✗ `NotSupportedError: Unrecognized key import algorithm "ML-DSA-65"` |
| the same, plus `webcrypto_modern_algorithms` | WebCrypto | ✓ | ✓ |
| workerd, either way | node:crypto `verify` | ✓ | verifies and refuses correctly, but the key's `asymmetricKeyType` is `''`: undocumented, not to be relied on |
| Debian 13 trixie (Docker, aarch64) | `python3-cryptography` 43.0.0 | ✓ | ✗ no `mldsa` module |
| the same | `openssl` 3.5.9 | n/a | ✓ 2.6 ms (mostly the process start) |
| **Raspberry Pi 400, Raspberry Pi OS Trixie** (the test Pi) | `python3-cryptography` 43.0.0-3+deb13u1 | ✓ 0.43 ms | ✗ no `mldsa` module |
| the same | `openssl` 3.5.7-1~deb13u3+rpt1 | n/a | ✓ 16.7–21.2 ms over two runs |
| Fedora 44 (Docker, aarch64) | `python3-cryptography` 50.0.0 | ✓ | ✓ 0.23 ms |
| **MeLE N5100 on the signage OS** (Fedora 44, x86_64) | `python3-cryptography` 50.0.0-1.fc44 | ✓ 0.52 ms | ✓ 0.53 ms |
| the same | `openssl` 3.5.9-1.fc44 | n/a | ✓ 6.3 ms |

Every runtime that can check ML-DSA-65 accepted both signatures. Every one also refused the manifest with one byte
added, and an ML-DSA signature with its first byte changed. The API's release and device tests (`apps/api`,
`test/releases.test.ts` and `test/device.test.ts`, 38 tests) pass with `webcrypto_modern_algorithms` added to
`apps/api/wrangler.jsonc`. The flag was reverted after the run.

### The gap: supervisors in the field

`old_supervisor.py` ran against the updater each test screen runs, unchanged: `~/signforge/updater.py` on the Pi and
`/usr/lib/signforge/updater.py` on the signage OS, plus `device/pi/updater.py` on trixie in Docker. Each one accepted the
dual-signed offer, which carries `mldsa65Signature` beside `signature`, on the Ed25519 signature alone:

    today's updater accepts dual-signed release 1 on Ed25519 alone
    and refuses it with a bad Ed25519 signature: the signature does not verify

`read_offer` ignores keys it does not know, so the first PQ-capable release installs on every screen in the field.

### Sizes

| | Ed25519 | ML-DSA-65 |
| --- | --- | --- |
| public key | 32 bytes; SPKI 44 bytes | 1,952 bytes; SPKI 1,974 bytes, 2,632 base64 characters; PEM 2,726 bytes |
| signature | 64 bytes, 88 base64 characters (`RELEASE_SIGNATURE`) | 3,309 bytes, 4,412 base64 characters, no padding |
| private key PEM (seed and expanded key, OpenSSL's default) | 119 bytes | 5,604 bytes |
