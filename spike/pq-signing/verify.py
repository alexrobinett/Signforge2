"""The hybrid check a supervisor would make (device/pi/updater.py, Updater.verified): the manifest's bytes must verify
under the Ed25519 key and under the ML-DSA-65 key, or nothing is installed.

Ed25519 is checked by Python `cryptography`, as the updater does today. ML-DSA-65 is checked two ways, each run where it
can be:
  - `cryptography`'s mldsa module, which 48.0.0 added for OpenSSL 3.5 or later;
  - the `openssl` command (OpenSSL 3.5 or later), over the same bytes, as `openssl pkeyutl -verify -rawin`.
A manifest with one byte added, and an ML-DSA signature with its first byte changed, must fail both.

    python3 -I verify.py <dir>      <dir> holds manifest.json, signature and mldsa65-signature (sign.sh)
"""
import base64, os, platform, subprocess, sys, tempfile, time

import cryptography
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.serialization import load_pem_public_key

HERE = os.path.dirname(os.path.abspath(__file__))
ED_PUB = os.path.join(HERE, "..", "..", "packages", "contract", "test", "player-release", "test-only.pub.pem")
PQ_PUB = os.path.join(HERE, "keys", "mldsa65.test-only.pub.pem")


def ed25519(data, sig):
    try:
        load_pem_public_key(open(ED_PUB, "rb").read()).verify(sig, data)
        return True
    except InvalidSignature:
        return False


def mldsa65_by_cryptography(data, sig):
    from cryptography.hazmat.primitives.asymmetric import mldsa

    key = load_pem_public_key(open(PQ_PUB, "rb").read())
    if not isinstance(key, mldsa.MLDSA65PublicKey):
        raise ValueError("the release key is not ML-DSA-65")
    try:
        key.verify(sig, data)
        return True
    except InvalidSignature:
        return False


def mldsa65_by_openssl(data, sig):
    with tempfile.TemporaryDirectory() as d:
        m, s = os.path.join(d, "m"), os.path.join(d, "s")
        open(m, "wb").write(data)
        open(s, "wb").write(sig)
        run = subprocess.run(["openssl", "pkeyutl", "-verify", "-pubin", "-inkey", PQ_PUB, "-rawin", "-in", m, "-sigfile", s], capture_output=True)
        return run.returncode == 0


def main(d):
    data = open(os.path.join(d, "manifest.json"), "rb").read()
    ed = base64.b64decode(open(os.path.join(d, "signature")).read(), validate=True)
    pq = base64.b64decode(open(os.path.join(d, "mldsa65-signature")).read(), validate=True)
    bad_pq = bytes([pq[0] ^ 1]) + pq[1:]
    openssl = subprocess.run(["openssl", "version"], capture_output=True, text=True).stdout.strip()
    print(f"{platform.machine()}, Python {platform.python_version()}, cryptography {cryptography.__version__}, {openssl}")
    failed = False
    for name, check in (("cryptography", mldsa65_by_cryptography), ("openssl command", mldsa65_by_openssl)):
        try:
            cases = {
                "both": ed25519(data, ed) and check(data, pq),
                "tampered": ed25519(data + b" ", ed) or check(data + b" ", pq),
                "ML-DSA signature corrupted": check(data, bad_pq),
            }
        except Exception as e:
            print(f"  ML-DSA-65 by {name}: cannot check here ({type(e).__name__}: {e})")
            continue
        start = time.perf_counter()
        for _ in range(20):
            check(data, pq)
        ms = (time.perf_counter() - start) * 1000 / 20
        print(f"  ML-DSA-65 by {name}: {cases}, {ms:.2f} ms a verify")
        failed |= not cases["both"] or cases["tampered"] or cases["ML-DSA signature corrupted"]
    start = time.perf_counter()
    for _ in range(20):
        ed25519(data, ed)
    print(f"  Ed25519 by cryptography: {(time.perf_counter() - start) * 1000 / 20:.2f} ms a verify")
    print("FAILED" if failed else "OK: whatever could check ML-DSA-65 verified both, and nothing else")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main(sys.argv[1])
