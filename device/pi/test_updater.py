"""The player update channel on the device (#628), against a fake API, a test release key and injected clocks: no
network, no Pi, no wall clock.

Run from the repo root: python3 -m unittest discover -s device/pi -p 'test_*.py'
"""
import base64, hashlib, io, json, os, sys, tarfile, tempfile, unittest
from unittest import mock

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

sys.path.insert(0, os.path.dirname(__file__))
import updater

KEY = Ed25519PrivateKey.generate()
PUBLIC = KEY.public_key().public_bytes(Encoding.PEM, PublicFormat.SubjectPublicKeyInfo)
OTHER = Ed25519PrivateKey.generate()
# A server's own release key, which it names at pairing and the supervisor keeps with the credential (base64 SPKI DER).
SERVER = Ed25519PrivateKey.generate()
SERVER_SPKI = base64.b64encode(SERVER.public_key().public_bytes(Encoding.DER, PublicFormat.SubjectPublicKeyInfo)).decode()
# The wall clock, and the monotonic one, which starts from an arbitrary point as it does on a Pi.
T0 = 1_795_000_000
M0 = 5_000
FILES = {"index.html": b"<!doctype html><title>SignForge</title>", "assets/index-abc.js": b"console.log('player')", "sw.js": b"// sw"}
VECTOR = os.path.join(os.path.dirname(__file__), "..", "..", "packages", "contract", "test", "player-release", "vector.json")


def sha(b):
    return hashlib.sha256(b).hexdigest()


def file(name, data):
    return name, data


def member(name, kind, linkname=""):
    """A tar member that is not a regular file: `kind` a tarfile type (SYMTYPE, LNKTYPE, CHRTYPE, FIFOTYPE, DIRTYPE)."""
    info = tarfile.TarInfo(name)
    info.type = kind
    info.linkname = linkname
    return info


def tarball(entries):
    """A gzipped tar of `entries`: (name, bytes) for a regular file, or a TarInfo from `member` for anything else."""
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tar:
        for e in entries:
            if isinstance(e, tarfile.TarInfo):
                tar.addfile(e)
            else:
                info = tarfile.TarInfo(e[0])
                info.size = len(e[1])
                tar.addfile(info, io.BytesIO(e[1]))
    return buf.getvalue()


def release(version, files=FILES, tar=None, schemas=(8, 9), key=KEY, override=None):
    """A release as CI would make it: its tarball, and the offer's release (the signed manifest text and signature). `override`: manifest fields to set."""
    tar = tar if tar is not None else tarball(list(files.items()))
    manifest = json.dumps({
        "format": 1,
        "minSupervisor": 1,
        "version": version,
        "sha256": sha(tar),
        "size": len(tar),
        "files": [{"path": p, "sha256": sha(b)} for p, b in files.items()],
        "manifestSchemas": list(schemas),
        "protocols": [1, 2],
        "createdAt": "2026-11-26T12:00:00.000Z",
        **(override or {}),
    })
    return tar, {"manifest": manifest, "signature": base64.b64encode(key.sign(manifest.encode())).decode()}


class Screen:
    """A screen's ~/signforge, a fake API and the updater's other hands, on clocks the test moves."""

    def __init__(self, channel="canary", panel_on=True, served=0, public=PUBLIC, pin=None):
        self.home = tempfile.mkdtemp()
        os.makedirs(os.path.join(self.home, "players", str(served)))
        os.symlink(f"players/{served}", os.path.join(self.home, "www"))
        self.now, self.mono, self.channel, self.panel, self.offer, self.tarballs, self.restarts, self.downloads = T0, M0, channel, panel_on, None, {}, 0, 0
        self.free, self.public, self.logged, self.pin = 10**12, public, [], pin
        self.u = self.make()

    def make(self):
        return updater.Updater(
            self.home, self.public, self.fetch, self.download, self.restart, lambda: self.panel, lambda: self.now, lambda: self.mono, lambda: 0.5,
            log=self.logged.append, disk_free=lambda: self.free, pinned=lambda: self.pin,
        )

    def offering(self, rel, tar=None, manifest_schema=9):
        self.offer = {"manifestSchema": manifest_schema, "channel": self.channel, "release": rel}
        if tar is not None:
            self.tarballs[sha(tar)] = tar

    def fetch(self, path):
        assert path == "/player-release"
        return 200, json.dumps(self.offer or {"manifestSchema": 9, "channel": self.channel, "release": None}).encode()

    def download(self, path, dest, limit):
        self.downloads += 1
        body = self.tarballs[path.rsplit("/", 1)[1]]
        with open(dest, "wb") as f:
            f.write(body[: limit + 1])

    def restart(self):
        self.restarts += 1

    def served(self):
        return os.readlink(os.path.join(self.home, "www"))

    def players(self):
        return sorted(n for n in os.listdir(os.path.join(self.home, "players")) if n != "state.json")

    def tick(self, seconds):
        self.now += seconds
        self.mono += seconds

    def passes(self, version):
        """The installed `version` beats through its gate."""
        for _ in range((updater.GATE_HOLD_S + 10) // 5):
            self.tick(5)
            self.u.beat(version)
            if self.u.check_gate():
                break
        assert self.u.state["gate"] is None, "the gate did not close"

    def take(self, version, key=KEY):
        """Offer `version` signed with `key`, install it, and pass its gate."""
        tar, rel = release(version, key=key)
        self.offering(rel, tar)
        said = self.u.poll()
        assert said.startswith(f"installed {version}"), said
        self.passes(version)


class Installs(unittest.TestCase):
    def test_a_canary_installs_a_signed_release_at_once_and_opens_the_gate(self):
        s = Screen()
        tar, rel = release(42)
        s.offering(rel, tar)
        self.assertEqual(s.u.poll(), "installed 42")
        self.assertEqual(s.served(), "players/42")
        self.assertEqual(s.restarts, 1)
        for path, body in FILES.items():
            with open(os.path.join(s.home, "players", "42", path), "rb") as f:
                self.assertEqual(f.read(), body)
        # The content the player is sent is beside the releases, which never carry it.
        self.assertEqual(os.readlink(os.path.join(s.home, "players", "42", "content")), "../../content")
        self.assertTrue(os.path.isdir(os.path.join(s.home, "www", "content")))
        self.assertEqual(s.players(), ["0", "42"])
        # Nothing else is asked for while its gate is open.
        self.assertEqual(s.u.poll(), "gate open")

    def test_it_installs_the_contract_s_test_vector_the_tarball_its_signed_manifest_names(self):
        with open(VECTOR) as f:
            vector = json.load(f)
        pem = b"-----BEGIN PUBLIC KEY-----\n" + vector["publicKey"].encode() + b"\n-----END PUBLIC KEY-----\n"
        s = Screen(public=pem)
        tar = base64.b64decode(vector["tarball"])
        s.offering({"manifest": vector["manifest"], "signature": vector["signature"]}, tar)
        self.assertEqual(s.u.poll(), "installed 1")
        for f in json.loads(vector["manifest"])["files"]:
            with open(os.path.join(s.home, "players", "1", f["path"]), "rb") as got:
                self.assertEqual(sha(got.read()), f["sha256"])
        # Another byte after the text it signed: refused.
        s = Screen(public=pem)
        s.offering({"manifest": vector["manifest"] + " ", "signature": vector["signature"]}, tar)
        self.assertEqual(s.u.poll(), "refused: the signature does not verify")

    def test_nothing_is_written_for_a_release_that_does_not_verify_is_not_newer_or_does_not_play_the_schema(self):
        cases = {
            "a signature by another key": release(42, key=OTHER),
            "a version not above the one running": release(5),
            "a schema the server does not compile": release(42, schemas=(7, 8)),
        }
        for why, (tar, rel) in cases.items():
            with self.subTest(why):
                s = Screen(served=5)
                s.offering(rel, tar)
                self.assertTrue(s.u.poll().startswith("refused"), why)
                self.assertEqual((s.downloads, s.restarts, s.served(), s.players()), (0, 0, "players/5", ["5"]))

    def test_a_release_below_the_floor_it_was_deployed_with_or_one_that_passed_here_is_refused(self):
        s = Screen()
        with open(os.path.join(s.home, "player-release.floor"), "w") as f:
            f.write("40\n")
        for v in (39, 40):
            tar, rel = release(v)
            s.offering(rel, tar)
            self.assertEqual(s.u.poll(), "refused: version %d is not above this screen's floor (40)" % v)
        self.assertEqual((s.downloads, s.served()), (0, "players/0"))

    def test_a_manifest_the_contract_refuses_is_refused_before_anything_is_written(self):
        cases = {
            "another format": ({"format": 2}, "refused: the manifest is not in release format 1"),
            "a newer supervisor": ({"minSupervisor": 2}, "refused: version 42 needs supervisor 2; this is 1"),
            "more files than a release may hold": ({"files": [{"path": f"f{i}", "sha256": "a" * 64} for i in range(1001)]}, None),
            "a path outside the contract's segments": ({"files": [{"path": "a b.js", "sha256": "a" * 64}]}, None),
            "a path too long": ({"files": [{"path": "/".join(["a" * 200] * 6), "sha256": "a" * 64}]}, None),
            "a file that is also a directory": (
                {"files": [{"path": "a", "sha256": "a" * 64}, {"path": "a/b", "sha256": "a" * 64}]},
                "refused: the manifest lists a file that is also a directory of 'a/b'",
            ),
            "a file under the reserved content/": ({"files": [{"path": "content/x.json", "sha256": "a" * 64}]}, "refused: the manifest lists 'content/x.json', under the reserved content/"),
            "a sha256 with a newline after it": ({"sha256": "a" * 64 + "\n"}, None),
            "a tarball over 64 MiB": ({"size": 64 * 1_048_576 + 1}, None),
            "no createdAt": ({"createdAt": None}, None),
        }
        for why, (fields, said) in cases.items():
            with self.subTest(why):
                s = Screen()
                tar, rel = release(42, override=fields)
                s.offering(rel, tar)
                self.assertEqual(s.u.poll(), said or "refused: the manifest is not a release manifest")
                self.assertEqual(s.downloads, 0)

    def test_an_offer_with_a_malformed_signature_or_an_oversized_manifest_is_refused(self):
        tar, rel = release(42)
        for why, bad in {"a short signature": {**rel, "signature": rel["signature"][:-4]}, "a manifest over a MiB": {**rel, "manifest": " " * 1_048_577}}.items():
            with self.subTest(why):
                s = Screen()
                s.offering(bad, tar)
                self.assertTrue(s.u.poll().startswith("refused: the offer's release"))

    def test_a_manifest_text_changed_after_signing_does_not_verify(self):
        s = Screen()
        tar, rel = release(42)
        rel["manifest"] = rel["manifest"].replace('"version": 42', '"version": 43')
        s.offering(rel, tar)
        self.assertEqual(s.u.poll(), "refused: the signature does not verify")

    def test_a_tarball_that_is_not_the_one_signed_is_not_kept(self):
        s = Screen()
        tar, rel = release(42)
        s.offering(rel)
        s.tarballs[sha(tar)] = tar[:-1] + bytes([tar[-1] ^ 1])
        self.assertEqual(s.u.poll(), "refused: the tarball is not the one signed")
        self.assertEqual((s.restarts, s.served(), s.players()), (0, "players/0", ["0"]))

    def test_a_hostile_tarball_writes_nothing_outside_and_installs_nothing_and_says_why(self):
        rest = list(FILES.items())[1:]
        hostile = {
            "a path up and out": ([file("../outside.js", b"x")], "a path outside it: '../outside.js'"),
            "an absolute path": ([file("/tmp/outside.js", b"x")], "a path outside it: '/tmp/outside.js'"),
            "a symbolic link": ([member("index.html", tarfile.SYMTYPE, "/etc/passwd"), *rest], "something other than a file or a directory: 'index.html'"),
            "a hard link": ([member("index.html", tarfile.LNKTYPE, "sw.js"), *rest], "something other than a file or a directory: 'index.html'"),
            "a device": ([member("index.html", tarfile.CHRTYPE), *rest], "something other than a file or a directory: 'index.html'"),
            "a FIFO": ([member("index.html", tarfile.FIFOTYPE), *rest], "something other than a file or a directory: 'index.html'"),
            "a directory no listed file is in": ([member("extra", tarfile.DIRTYPE), *FILES.items()], "a directory no listed file is in: 'extra'"),
            "a directory under the reserved content/": ([member("content", tarfile.DIRTYPE), *FILES.items()], "a directory no listed file is in: 'content'"),
            "a file the manifest does not list": ([*FILES.items(), file("extra.js", b"x")], "a file the manifest does not list once: 'extra.js'"),
            "a listed file twice": ([*FILES.items(), file("sw.js", b"// sw")], "a file the manifest does not list once: 'sw.js'"),
            "a listed file with other bytes": ([file("index.html", b"<script>evil()</script>"), *rest], "index.html is not the file signed"),
            "a listed file missing": (rest, "lacks 1 file(s) the manifest lists, such as 'index.html'"),
            "a directory named twice": ([member("assets", tarfile.DIRTYPE), member("assets/", tarfile.DIRTYPE), *FILES.items()], "names a directory twice: 'assets'"),
            "./ twice": ([member("./", tarfile.DIRTYPE), member(".", tarfile.DIRTYPE), *FILES.items()], "names a directory twice: '.'"),
        }
        for why, (entries, said) in hostile.items():
            with self.subTest(why):
                s = Screen()
                tar = tarball(entries)
                _, rel = release(42, files=FILES, tar=tar)
                s.offering(rel, tar)
                self.assertIn(said, s.u.poll())
                self.assertEqual((s.restarts, s.served(), s.players()), (0, "players/0", ["0"]))
                self.assertFalse(os.path.exists(os.path.join(s.home, "outside.js")))
                self.assertFalse(os.path.exists("/tmp/outside.js"))

    def test_files_that_add_up_to_more_than_a_release_and_too_many_members_are_refused(self):
        s = Screen()
        tar, rel = release(42, files={"big.js": b"x" * 4096})
        s.offering(rel, tar)
        with mock.patch.object(updater, "MAX_RELEASE_BYTES", 4095):
            self.assertEqual(s.u.poll(), "refused: the tarball's files add up to more than a release may")
        self.assertEqual(s.players(), ["0"])
        # Three files, one directory they are in, and `./`: five members at most, as the manifest allows.
        s = Screen()
        tar = tarball([member("./", tarfile.DIRTYPE), member("assets", tarfile.DIRTYPE), *FILES.items(), file("x", b"")])
        _, rel = release(42, tar=tar)
        s.offering(rel, tar)
        self.assertEqual(s.u.poll(), "refused: the tarball holds more than 5 members")
        s = Screen()
        tar = tarball([member("./", tarfile.DIRTYPE), member("assets", tarfile.DIRTYPE), *FILES.items()])
        _, rel = release(42, tar=tar)
        s.offering(rel, tar)
        self.assertEqual(s.u.poll(), "installed 42")

    def test_a_signed_tarball_that_is_not_a_gzipped_tar_is_refused_and_waits_to_retry(self):
        for why, body in {"not gzip": b"plain bytes, not a tarball", "gzip, not a tar": __import__("gzip").compress(b"x" * 600)}.items():
            with self.subTest(why):
                s = Screen()
                _, rel = release(42, tar=body)
                s.offering(rel, body)
                self.assertTrue(s.u.poll().startswith("refused: the tarball is not a gzipped tar"))
                self.assertEqual((s.u.poll(), s.players()), ("release 42 waits to retry", ["0"]))

    def test_with_no_room_on_the_disk_nothing_is_downloaded(self):
        s = Screen()
        tar, rel = release(42)
        s.offering(rel, tar)
        s.free = updater.DISK_MARGIN_BYTES
        self.assertEqual(s.u.poll(), "refused: not enough room on the disk")
        self.assertEqual(s.downloads, 0)

    def test_a_failed_install_is_not_downloaded_again_until_its_wait_which_doubles(self):
        s = Screen()
        tar, rel = release(42)
        s.offering(rel)
        s.tarballs[sha(tar)] = b"not it"
        self.assertEqual(s.u.poll(), "refused: the tarball is not the one signed")
        self.assertEqual(s.u.poll(), "release 42 waits to retry")
        s.tick(updater.RETRY_S)
        self.assertEqual(s.u.poll(), "refused: the tarball is not the one signed")
        s.tick(updater.RETRY_S)
        # The wait held across a restart of the supervisor, and doubled.
        s.u = s.make()
        self.assertEqual(s.u.poll(), "release 42 waits to retry")
        s.tick(updater.RETRY_S)
        s.tarballs[sha(tar)] = tar
        self.assertEqual(s.u.poll(), "installed 42")
        self.assertEqual(s.downloads, 3)

    def test_a_release_that_keeps_failing_is_marked_bad_as_other_and_reported(self):
        s = Screen()
        tar, rel = release(42)
        s.offering(rel)
        s.tarballs[sha(tar)] = b"not it"
        waits = []
        for _ in range(updater.RETRY_TRIES):
            self.assertEqual(s.u.poll(), "refused: the tarball is not the one signed")
            retry = s.u.state["retry"]
            if retry:
                waits.append(next(iter(retry.values()))["at"] - s.now)
                s.now = next(iter(retry.values()))["at"]
        self.assertEqual([w // 60 for w in waits], [15, 30, 60, 120, 240])
        self.assertEqual(s.u.alive_reply(), {"failedRelease": {"version": 42, "reason": "other"}})
        self.assertEqual(s.u.poll(), "refused: version 42 was rolled back before")
        self.assertEqual(s.downloads, updater.RETRY_TRIES)

    def test_at_start_it_clears_what_an_install_left_and_reads_past_a_state_file_that_is_not_one(self):
        s = Screen()
        players = os.path.join(s.home, "players")
        os.makedirs(os.path.join(players, ".42.tmp", "assets"))
        open(os.path.join(players, ".42.tar.gz"), "w").close()
        with open(os.path.join(players, "state.json"), "w") as f:
            f.write("null")
        s.u = s.make()
        self.assertEqual(s.players(), ["0"])
        self.assertEqual(s.u.alive_reply(), {})


class Timing(unittest.TestCase):
    def test_a_stable_screen_installs_while_its_panel_is_off(self):
        s = Screen(channel="stable", panel_on=False)
        tar, rel = release(42)
        s.offering(rel, tar)
        self.assertEqual(s.u.poll(), "installed 42")

    def test_a_stable_screen_whose_panel_stays_on_installs_an_hour_after_the_offer_at_a_random_minute(self):
        s = Screen(channel="stable", panel_on=True)
        tar, rel = release(42)
        s.offering(rel, tar)
        # rand() is 0.5: the 30th minute of the hour after the first hour.
        at = T0 + updater.OFFERED_WAIT_S + 30 * 60
        self.assertEqual(s.u.poll(), "release 42 waits for the panel to be off")
        s.now = at - 1
        # The wait holds across a restart of the supervisor.
        s.u = s.make()
        self.assertEqual(s.u.poll(), "release 42 waits for the panel to be off")
        s.now = at
        self.assertEqual(s.u.poll(), "installed 42")


class HealthGate(unittest.TestCase):
    def installed(self, served=7):
        s = Screen(served=served)
        tar, rel = release(42)
        s.offering(rel, tar)
        self.assertEqual(s.u.poll(), "installed 42")
        return s

    def beat(self, s, seconds, every=5, release=42):
        for _ in range(seconds // every):
            s.tick(every)
            s.u.beat(release)
            outcome = s.u.check_gate()
            if outcome:
                return outcome
        return None

    def test_a_player_that_beats_with_its_release_for_ten_minutes_passes_and_the_oldest_version_goes(self):
        s = self.installed()
        os.makedirs(os.path.join(s.home, "players", "3"))
        s.tick(60)
        self.assertEqual(self.beat(s, updater.GATE_HOLD_S + 5), "passed")
        self.assertEqual(s.served(), "players/42")
        # The one in use and the way back.
        self.assertEqual(s.players(), ["42", "7"])
        self.assertEqual(s.u.alive_reply(), {})
        # What passed is a floor: a hand deploy of an older build (players/0) is not offered anything at or below it.
        os.replace(os.path.join(s.home, "www"), os.path.join(s.home, "www.old"))
        os.symlink("players/0", os.path.join(s.home, "www"))
        tar, rel = release(41)
        s.offering(rel, tar)
        self.assertEqual(s.u.poll(), "refused: version 41 is not above this screen's floor (42)")

    def test_a_player_that_never_beats_with_its_release_is_rolled_back_marked_bad_and_reported(self):
        s = self.installed()
        # The old build's beats while the kiosk restarts, and a build's with no release, are not the new one's.
        self.beat(s, 20, release=7)
        self.beat(s, 10, release=None)
        s.mono = M0 + updater.GATE_FIRST_S + 1
        self.assertEqual(s.u.check_gate(), "rolled back: not-alive")
        self.assertEqual((s.served(), s.restarts, s.players()), ("players/7", 2, ["7"]))
        self.assertEqual(s.u.alive_reply(), {"failedRelease": {"version": 42, "reason": "not-alive"}})
        # Never again: the same release offered after a restart of the supervisor is refused.
        s.u = s.make()
        self.assertEqual(s.u.poll(), "refused: version 42 was rolled back before")
        self.assertEqual(s.u.alive_reply(), {"failedRelease": {"version": 42, "reason": "not-alive"}})

    def test_an_old_build_beating_on_after_the_switch_goes_back_without_marking_the_release(self):
        s = self.installed()
        # A cached build still running: its beats come long after the switch.
        self.assertIsNone(self.beat(s, updater.GATE_FIRST_S - 5, release=7))
        s.tick(10)
        self.assertEqual(s.u.check_gate(), "rolled back: not switched")
        self.assertEqual(s.served(), "players/7")
        self.assertEqual(s.u.alive_reply(), {})
        # Offered again once its wait is over, not refused as bad.
        self.assertEqual(s.u.poll(), "release 42 waits to retry")
        s.tick(updater.RETRY_S)
        self.assertEqual(s.u.poll(), "installed 42")
        # A second round: the install keeps the count, so the wait doubles rather than starting again.
        self.assertIsNone(self.beat(s, updater.GATE_FIRST_S - 5, release=7))
        s.tick(10)
        self.assertEqual(s.u.check_gate(), "rolled back: not switched")
        s.tick(updater.RETRY_S)
        self.assertEqual(s.u.poll(), "release 42 waits to retry")
        s.tick(updater.RETRY_S)
        self.assertEqual(s.u.poll(), "installed 42")
        # And a pass clears it.
        self.assertEqual(self.beat(s, updater.GATE_HOLD_S + 5), "passed")
        self.assertEqual(s.u.state["retry"], {})

    def test_a_player_that_stops_beating_before_the_gate_closes_is_rolled_back(self):
        s = self.installed()
        self.assertIsNone(self.beat(s, 120))
        s.tick(updater.BEAT_GAP_S + 1)
        self.assertEqual(s.u.check_gate(), "rolled back: stopped")
        self.assertEqual(s.served(), "players/7")

    def test_the_gate_runs_on_the_monotonic_clock_not_the_wall_s_jumps(self):
        s = self.installed()
        # NTP's first sync moves the wall clock a day; the gate does not see it.
        s.now += 86_400
        self.assertIsNone(s.u.check_gate())
        s.now -= 2 * 86_400
        self.assertIsNone(self.beat(s, 60))

    def test_a_newer_release_that_passes_ends_the_report(self):
        s = self.installed()
        s.tick(updater.GATE_FIRST_S + 1)
        s.u.check_gate()
        tar, rel = release(43)
        s.offering(rel, tar)
        self.assertEqual(s.u.poll(), "installed 43")
        self.assertEqual(s.u.alive_reply(), {"failedRelease": {"version": 42, "reason": "not-alive"}})
        self.assertEqual(self.beat(s, updater.GATE_HOLD_S + 5, release=43), "passed")
        self.assertEqual(s.u.alive_reply(), {})

    def test_a_supervisor_that_starts_with_a_gate_open_starts_its_window_again(self):
        s = self.installed()
        # The process that opened it is gone, and its monotonic times with it: a reboot starts the clock afresh.
        s.mono = 10
        s.u = s.make()
        s.tick(updater.GATE_FIRST_S - 1)
        self.assertIsNone(s.u.check_gate())
        s.tick(2)
        self.assertEqual(s.u.check_gate(), "rolled back: not-alive")

    def test_a_crash_between_the_gate_and_the_switch_is_finished_at_start(self):
        s = self.installed()
        # As if the supervisor died after saving the gate, before the link moved.
        os.replace(os.path.join(s.home, "www"), os.path.join(s.home, "www.gone"))
        os.symlink("players/7", os.path.join(s.home, "www"))
        s.u = s.make()
        self.assertEqual((s.served(), s.restarts), ("players/42", 2))
        self.assertEqual(self.beat(s, updater.GATE_HOLD_S + 5), "passed")

    def test_a_gate_whose_release_is_gone_and_not_served_is_cleared_at_start(self):
        s = self.installed()
        os.replace(os.path.join(s.home, "www"), os.path.join(s.home, "www.gone"))
        os.symlink("players/7", os.path.join(s.home, "www"))
        import shutil

        shutil.rmtree(os.path.join(s.home, "players", "42"))
        s.u = s.make()
        self.assertEqual((s.served(), s.u.state["gate"], s.restarts), ("players/7", None, 1))

    def test_a_crash_inside_a_rollback_finishes_it_at_start(self):
        s = self.installed()
        s.tick(updater.GATE_FIRST_S + 1)
        # The record is saved; the supervisor dies before the link moves back.
        with mock.patch.object(s.u, "switch", side_effect=SystemExit):
            with self.assertRaises(SystemExit):
                s.u.check_gate()
        self.assertEqual(s.served(), "players/42")
        s.u = s.make()
        self.assertEqual((s.served(), s.u.state["gate"], s.players()), ("players/7", None, ["7"]))
        self.assertEqual(s.u.alive_reply(), {"failedRelease": {"version": 42, "reason": "not-alive"}})

    def test_a_hand_deploy_over_a_rolled_back_release_is_not_undone_at_start(self):
        s = self.installed()
        s.tick(updater.GATE_FIRST_S + 1)
        with mock.patch.object(s.u, "switch", side_effect=SystemExit):
            with self.assertRaises(SystemExit):
                s.u.check_gate()
        # deploy-pi.sh, before the supervisor starts again.
        os.makedirs(os.path.join(s.home, "players", "0"))
        os.replace(os.path.join(s.home, "www"), os.path.join(s.home, "www.gone"))
        os.symlink("players/0", os.path.join(s.home, "www"))
        s.u = s.make()
        self.assertEqual((s.served(), s.u.state["gate"]), ("players/0", None))

    def test_with_the_version_before_gone_a_failed_release_stays_served_and_is_marked(self):
        s = self.installed()
        import shutil

        shutil.rmtree(os.path.join(s.home, "players", "7"))
        s.tick(updater.GATE_FIRST_S + 1)
        self.assertEqual(s.u.check_gate(), "rolled back: not-alive")
        self.assertEqual((s.served(), s.restarts), ("players/42", 1))
        self.assertEqual(s.u.alive_reply(), {"failedRelease": {"version": 42, "reason": "not-alive"}})

    def test_a_full_disk_does_not_stop_a_rollback(self):
        s = self.installed()
        s.tick(updater.GATE_FIRST_S + 1)
        with mock.patch.object(s.u, "save", side_effect=OSError(28, "No space left on device")):
            self.assertEqual(s.u.check_gate(), "rolled back: not-alive")
        self.assertEqual(s.served(), "players/7")
        self.assertTrue(any("not saved" in line for line in s.logged))


class Keys(unittest.TestCase):
    """The image's key and the one a server pins at pairing (#762, docs/proposals/screen-server.md, step 6)."""

    def test_a_release_under_the_pinned_key_installs_beside_the_image_key_s(self):
        s = Screen(served=7, pin=SERVER_SPKI)
        tar, rel = release(3, key=SERVER)
        s.offering(rel, tar)
        self.assertEqual(s.u.poll(), "installed 3 under the pinned key")
        self.assertEqual(s.served(), "players/pinned-3")
        s.passes(3)
        self.assertEqual(s.players(), ["7", "pinned-3"])
        self.assertEqual(s.u.state["keys"], {"image": {"passed": 0, "bad": []}, SERVER_SPKI: {"passed": 3, "bad": []}})

    def test_a_release_under_neither_key_is_refused_and_nothing_is_written(self):
        for pin in (SERVER_SPKI, None):
            with self.subTest(pinned=bool(pin)):
                s = Screen(served=7, pin=pin)
                for key in (OTHER, SERVER) if pin is None else (OTHER,):
                    tar, rel = release(42, key=key)
                    s.offering(rel, tar)
                    self.assertEqual(s.u.poll(), "refused: the signature does not verify")
                self.assertEqual((s.downloads, s.restarts, s.served(), s.players()), (0, 0, "players/7", ["7"]))

    def test_a_tampered_release_under_the_pinned_key_is_refused(self):
        s = Screen(pin=SERVER_SPKI)
        tar, rel = release(3, key=SERVER)
        # The manifest's text changed after the server signed it.
        s.offering({**rel, "manifest": rel["manifest"].replace('"version": 3', '"version": 4')}, tar)
        self.assertEqual(s.u.poll(), "refused: the signature does not verify")
        # The signed manifest, with another tarball, or a tarball with another file in it.
        s.offering(rel)
        s.tarballs[sha(tar)] = tar[:-1] + bytes([tar[-1] ^ 1])
        self.assertEqual(s.u.poll(), "refused: the tarball is not the one signed")
        s = Screen(pin=SERVER_SPKI)
        evil = tarball([("index.html", b"<script>evil()</script>"), *list(FILES.items())[1:]])
        _, rel = release(3, tar=evil, key=SERVER)
        s.offering(rel, evil)
        self.assertEqual(s.u.poll(), "refused: index.html is not the file signed")
        self.assertEqual((s.restarts, s.served(), s.players()), (0, "players/0", ["0"]))

    def test_unpairing_switches_back_to_the_image_key_s_build_and_deletes_the_pinned_key_s(self):
        s = Screen(served=0)
        s.take(42)
        s.pin = SERVER_SPKI
        s.take(5, SERVER)
        s.take(6, SERVER)
        # The newest image-key build stays through the pinned key's releases: it is where the screen goes back to.
        self.assertEqual(s.players(), ["42", "pinned-5", "pinned-6"])
        restarts = s.restarts
        s.pin = None
        self.assertEqual(s.u.follow_credential(), "pinned release key dropped")
        self.assertEqual((s.served(), s.players(), s.restarts), ("players/42", ["42"], restarts + 1))
        self.assertIsNone(s.u.state["pinned"])
        # And nothing under it is taken now.
        tar, rel = release(7, key=SERVER)
        s.offering(rel, tar)
        self.assertEqual(s.u.poll(), "refused: the signature does not verify")
        # A poll does the same as the supervisor's wake does: here, nothing more.
        self.assertIsNone(s.u.follow_credential())

    def test_a_pairing_with_another_server_drops_the_old_key_and_its_builds_on_the_next_poll(self):
        s = Screen(served=7, pin=SERVER_SPKI)
        s.take(5, SERVER)
        s.pin = base64.b64encode(OTHER.public_key().public_bytes(Encoding.DER, PublicFormat.SubjectPublicKeyInfo)).decode()
        tar, rel = release(6, key=SERVER)
        s.offering(rel, tar)
        self.assertEqual(s.u.poll(), "refused: the signature does not verify")
        self.assertEqual((s.served(), s.players(), s.u.state["pinned"]), ("players/7", ["7"], s.pin))
        tar, rel = release(1, key=OTHER)
        s.offering(rel, tar)
        self.assertEqual(s.u.poll(), "installed 1 under the pinned key")

    def test_each_key_s_floor_is_its_own(self):
        s = Screen(served=0, pin=SERVER_SPKI)
        with open(os.path.join(s.home, "player-release.floor"), "w") as f:
            f.write("40\n")
        s.take(42)
        # The image key's 42, and the floor deployed with it, do not hold back the server's numbering, which starts low.
        s.take(2, SERVER)
        s.take(50, SERVER)
        # Nor does the server's 50 raise the image key's floor.
        s.take(43)
        self.assertEqual(s.served(), "players/43")
        # Each key's own floor holds.
        for v, key, said in (
            (42, KEY, "refused: version 42 is not above this screen's floor (43)"),
            (50, SERVER, "refused: version 50 is not above the pinned key's floor (50)"),
            (3, SERVER, "refused: version 3 is not above the pinned key's floor (50)"),
        ):
            tar, rel = release(v, key=key)
            s.offering(rel, tar)
            self.assertEqual(s.u.poll(), said)
        self.assertEqual(s.u.floor("image"), 43)
        self.assertEqual(s.u.floor("pinned"), 50)

    def test_a_key_pinned_again_keeps_its_floor_and_what_it_rolled_back(self):
        s = Screen(served=7, pin=SERVER_SPKI)
        s.take(5, SERVER)
        tar, rel = release(6, key=SERVER)
        s.offering(rel, tar)
        s.u.poll()
        s.tick(updater.GATE_FIRST_S + 1)
        self.assertEqual(s.u.check_gate(), "rolled back: not-alive")
        s.pin = None
        s.u.poll()
        s.pin = SERVER_SPKI
        for v, said in ((4, "refused: version 4 is not above the pinned key's floor (5)"), (6, "refused: version 6 was rolled back before")):
            tar, rel = release(v, key=SERVER)
            s.offering(rel, tar)
            self.assertEqual(s.u.poll(), said)

    def test_a_key_revoked_and_pinned_again_installs_the_release_that_last_passed_under_it_again(self):
        # Revoking from the CMS and pairing again with the same server: the build went with the key, and the release that
        # passed here comes back, nothing older.
        s = Screen(served=7, pin=SERVER_SPKI)
        s.take(4, SERVER)
        s.take(5, SERVER)
        s.pin = None
        s.u.poll()
        self.assertEqual((s.served(), s.players()), ("players/7", ["7"]))
        s.pin = SERVER_SPKI
        tar, rel = release(4, key=SERVER)
        s.offering(rel, tar)
        self.assertEqual(s.u.poll(), "refused: version 4 is not above the pinned key's floor (5)")
        s.take(5, SERVER)
        self.assertEqual((s.served(), s.players()), ("players/pinned-5", ["7", "pinned-5"]))
        # Served again, it is the floor as before.
        tar, rel = release(5, key=SERVER)
        s.offering(rel, tar)
        self.assertEqual(s.u.poll(), "refused: version 5 is not above the pinned key's floor (5)")

    def test_unpairing_while_a_pinned_release_is_on_trial_ends_its_gate(self):
        s = Screen(served=7, pin=SERVER_SPKI)
        tar, rel = release(5, key=SERVER)
        s.offering(rel, tar)
        self.assertEqual(s.u.poll(), "installed 5 under the pinned key")
        s.pin = None
        s.u.follow_credential()
        self.assertEqual((s.served(), s.players(), s.u.state["gate"]), ("players/7", ["7"], None))
        self.assertIsNone(s.u.check_gate())

    def test_unpairing_while_an_image_key_release_is_on_trial_from_a_pinned_build_keeps_a_way_back(self):
        s = Screen(served=7, pin=SERVER_SPKI)
        s.take(5, SERVER)
        tar, rel = release(42)
        s.offering(rel, tar)
        self.assertEqual(s.u.poll(), "installed 42")
        s.pin = None
        s.u.follow_credential()
        self.assertEqual((s.served(), s.players(), s.u.state["gate"]["previous"]), ("players/42", ["42", "7"], "players/7"))
        s.tick(updater.GATE_FIRST_S + 1)
        self.assertEqual(s.u.check_gate(), "rolled back: not-alive")
        self.assertEqual(s.served(), "players/7")

    def test_a_drop_that_stopped_part_way_is_finished_at_start(self):
        s = Screen(served=7, pin=SERVER_SPKI)
        s.take(5, SERVER)
        s.pin = None
        # The supervisor dies after the switch, before the key is forgotten.
        with mock.patch.object(s.u, "save", side_effect=SystemExit):
            with self.assertRaises(SystemExit):
                s.u.follow_credential()
        with open(os.path.join(s.home, "players", "state.json")) as f:
            self.assertEqual(json.load(f)["pinned"], SERVER_SPKI)
        s.u = s.make()
        self.assertEqual((s.served(), s.players(), s.u.state["pinned"]), ("players/7", ["7"], None))

    def test_a_drop_that_stopped_before_its_switch_is_finished_at_start(self):
        # The key is forgotten last: a supervisor that dies at the switch still has it at start, and drops it then.
        s = Screen(served=7, pin=SERVER_SPKI)
        s.take(5, SERVER)
        s.pin = None
        with mock.patch.object(s.u, "switch", side_effect=SystemExit):
            with self.assertRaises(SystemExit):
                s.u.follow_credential()
        self.assertEqual(s.served(), "players/pinned-5")
        s.u = s.make()
        self.assertEqual((s.served(), s.players(), s.u.state["pinned"]), ("players/7", ["7"], None))

    def test_unpairing_forgets_what_the_pinned_key_s_releases_left_waiting_or_reported(self):
        s = Screen(served=7, pin=SERVER_SPKI)
        tar, rel = release(5, key=SERVER)
        s.offering(rel, tar)
        s.u.poll()
        s.tick(updater.GATE_FIRST_S + 1)
        self.assertEqual(s.u.check_gate(), "rolled back: not-alive")
        tar, rel = release(6, key=SERVER)
        s.offering(rel)
        s.tarballs[sha(tar)] = tar[:-1] + bytes([tar[-1] ^ 1])
        self.assertEqual(s.u.poll(), "refused: the tarball is not the one signed")
        s.channel = "stable"
        tar, rel = release(8, key=SERVER)
        s.offering(rel, tar)
        self.assertEqual(s.u.poll(), "release 8 waits for the panel to be off")
        self.assertEqual(s.u.alive_reply(), {"failedRelease": {"version": 5, "reason": "not-alive"}})
        self.assertTrue(s.u.state["retry"])
        s.pin = None
        s.u.follow_credential()
        # Its numbers mean nothing without its key: no report, no wait, no retry held under it.
        self.assertEqual(s.u.alive_reply(), {})
        self.assertEqual((s.u.state["offered"], s.u.state["retry"]), (None, {}))

    def test_a_release_rolled_back_under_one_key_is_reported_until_one_passes_under_the_same_key(self):
        s = Screen(served=7)
        tar, rel = release(43)
        s.offering(rel, tar)
        s.u.poll()
        s.tick(updater.GATE_FIRST_S + 1)
        self.assertEqual(s.u.check_gate(), "rolled back: not-alive")
        s.pin = SERVER_SPKI
        s.take(5, SERVER)
        self.assertEqual(s.u.alive_reply(), {"failedRelease": {"version": 43, "reason": "not-alive"}})
        s.take(44)
        self.assertEqual(s.u.alive_reply(), {})

    def test_the_last_forgotten_keys_are_kept_and_the_one_forgotten_longest_goes(self):
        spki = [
            base64.b64encode(Ed25519PrivateKey.generate().public_key().public_bytes(Encoding.DER, PublicFormat.SubjectPublicKeyInfo)).decode()
            for _ in range(updater.FORGOTTEN_KEYS + 3)
        ]
        s = Screen(served=7)
        for k in spki[: updater.FORGOTTEN_KEYS + 2]:
            s.pin = k
            s.u.follow_credential()
        # Pinned now, and the 8 before it; the first is gone.
        self.assertEqual(list(s.u.state["keys"]), ["image", *spki[1 : updater.FORGOTTEN_KEYS + 2]])
        # A key pinned again is forgotten last.
        s.pin = spki[1]
        s.u.follow_credential()
        s.pin = spki[-1]
        s.u.follow_credential()
        self.assertEqual(set(s.u.state["keys"]), {"image", spki[1], *spki[3:]})

    def test_a_release_rolled_back_by_a_rollback_cut_before_its_delete_is_never_gone_back_to(self):
        s = Screen(served=7)
        tar, rel = release(43)
        s.offering(rel, tar)
        s.u.poll()
        s.tick(updater.GATE_FIRST_S + 1)
        # Power goes after the switch back, before the failed build is deleted.
        with mock.patch.object(updater.shutil, "rmtree", side_effect=SystemExit):
            with self.assertRaises(SystemExit):
                s.u.check_gate()
        self.assertEqual((s.served(), s.players()), ("players/7", ["43", "7"]))
        s.u = s.make()
        self.assertEqual((s.served(), s.players()), ("players/7", ["7"]))
        s.pin = SERVER_SPKI
        s.take(5, SERVER)
        s.pin = None
        s.u.follow_credential()
        self.assertEqual((s.served(), s.u.state["keys"]["image"]["bad"]), ("players/7", [43]))

    def test_a_rolled_back_build_left_on_the_disk_is_not_the_one_unpairing_goes_back_to(self):
        s = Screen(served=7)
        tar, rel = release(43)
        s.offering(rel, tar)
        s.u.poll()
        s.tick(updater.GATE_FIRST_S + 1)
        self.assertEqual(s.u.check_gate(), "rolled back: not-alive")
        # A delete that could not finish leaves its directory.
        os.makedirs(os.path.join(s.home, "players", "43"))
        s.pin = SERVER_SPKI
        s.take(5, SERVER)
        s.pin = None
        s.u.follow_credential()
        self.assertEqual(s.served(), "players/7")

    def test_a_key_that_changes_while_its_release_downloads_installs_nothing(self):
        s = Screen(served=7, pin=SERVER_SPKI)
        tar, rel = release(5, key=SERVER)
        s.offering(rel, tar)
        download = s.download

        def unpaired_meanwhile(path, dest, limit):
            download(path, dest, limit)
            s.pin = None

        s.download = unpaired_meanwhile
        s.u = s.make()
        self.assertEqual(s.u.poll(), "refused: the pinned release key changed during the install")
        self.assertEqual((s.served(), s.players(), s.restarts), ("players/7", ["7"], 0))

    def test_a_release_numbered_as_the_build_served_under_the_other_key_is_refused(self):
        s = Screen(served=0, pin=SERVER_SPKI)
        s.take(42)
        tar, rel = release(42, key=SERVER)
        s.offering(rel, tar)
        self.assertEqual(s.u.poll(), "refused: version 42 is the number of the build served under the other key, whose beat could not be told from its own")
        self.assertEqual(s.downloads, 1)

    def test_a_pinned_key_that_is_the_image_s_is_the_image_s(self):
        image_spki = base64.b64encode(KEY.public_key().public_bytes(Encoding.DER, PublicFormat.SubjectPublicKeyInfo)).decode()
        s = Screen(pin=image_spki)
        self.assertIsNone(s.u.state["pinned"])
        tar, rel = release(42)
        s.offering(rel, tar)
        self.assertEqual(s.u.poll(), "installed 42")

    def test_a_pinned_key_that_is_not_an_ed25519_key_is_trusted_with_nothing(self):
        # As a hand edit of the credential file could leave it: the supervisor refuses these at storage.
        for spki in ("MCowBQYDK2VwAyEAAgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=", "MCowBQYDK2VwAyEAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=", "not a key"):
            with self.subTest(spki):
                s = Screen(pin=spki)
                self.assertIsNone(s.u.state["pinned"])
                self.assertTrue(any("the credential's release key is not used" in line for line in s.logged))

    def test_release_key_takes_only_an_ed25519_point_of_large_order(self):
        self.assertIsInstance(updater.release_key(SERVER_SPKI), updater.Ed25519PublicKey)
        refused = {
            "the contract's shape, cut short": SERVER_SPKI[:-1],
            "another algorithm's prefix": "MCowBQYDK2VxAyEA" + SERVER_SPKI[16:],
            "not on the curve": "MCowBQYDK2VwAyEAAgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
            "the identity": "MCowBQYDK2VwAyEAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
            "order 8": "MCowBQYDK2VwAyEAJuiVj8KyJ7BFw/SJ8u+Y8NXfrAXTxjM5sTgCiG1T/AU=",
            "a y past the field": base64.b64encode(base64.b64decode(SERVER_SPKI)[:12] + b"\xff" * 31 + b"\x7f").decode(),
        }
        for why, spki in refused.items():
            with self.subTest(why), self.assertRaises(ValueError):
                updater.release_key(spki)

    def test_a_state_file_from_before_two_keys_keeps_the_image_key_s_floor_and_bad(self):
        s = Screen(served=7)
        with open(os.path.join(s.home, "players", "state.json"), "w") as f:
            json.dump({"bad": [41], "failed": None, "offered": None, "gate": None, "passed": 40, "retry": {}}, f)
        s.u = s.make()
        for v, said in ((40, "refused: version 40 is not above this screen's floor (40)"), (41, "refused: version 41 was rolled back before")):
            tar, rel = release(v)
            s.offering(rel, tar)
            self.assertEqual(s.u.poll(), said)


if __name__ == "__main__":
    unittest.main()
