"""The gap check: a supervisor in the field today (device/pi/updater.py as it is, Ed25519 only) must still accept the
first dual-signed release. It reads the offer with the new field `mldsa65Signature` beside `signature`, and
`Updater.verified` passes it on the Ed25519 signature alone; the same offer with a bad Ed25519 signature is refused.

    python3 -I old_supervisor.py <dir> [updater.py]     <dir> as sign.sh leaves it
"""
import importlib.util, json, os, sys, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
d = sys.argv[1]
path = sys.argv[2] if len(sys.argv) > 2 else os.path.join(HERE, "..", "..", "device", "pi", "updater.py")
spec = importlib.util.spec_from_file_location("updater", path)
updater = importlib.util.module_from_spec(spec)
spec.loader.exec_module(updater)

manifest = open(os.path.join(d, "manifest.json"), encoding="utf-8").read()
signature = open(os.path.join(d, "signature")).read()
offer = {
    "manifestSchema": json.loads(manifest)["manifestSchemas"][0],
    "channel": "canary",
    "release": {"manifest": manifest, "signature": signature, "mldsa65Signature": open(os.path.join(d, "mldsa65-signature")).read()},
}
key = open(os.path.join(HERE, "..", "..", "packages", "contract", "test", "player-release", "test-only.pub.pem"), "rb").read()
never = lambda *a: (_ for _ in ()).throw(AssertionError("an install was attempted"))
with tempfile.TemporaryDirectory() as home:
    u = updater.Updater(home, key, fetch=never, download=never, restart=never, panel_on=lambda: False, clock=lambda: 0, mono=lambda: 0, rand=lambda: 0, log=lambda *a: None)
    m = u.verified(updater.read_offer(json.dumps(offer)))
    print(f"today's updater accepts dual-signed release {m['version']} on Ed25519 alone")
    forged = dict(offer, release=dict(offer["release"], signature=signature[:10] + ("A" if signature[10] != "A" else "B") + signature[11:]))
    try:
        u.verified(updater.read_offer(json.dumps(forged)))
        sys.exit("FAILED: a bad Ed25519 signature was accepted")
    except updater.Refused as e:
        print(f"and refuses it with a bad Ed25519 signature: {e}")
