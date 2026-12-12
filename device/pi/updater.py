"""The player update channel on the device (#628): the supervisor pulls a signed player build and switches to it.

About every POLL_S, with jitter, it asks the API its credential is bound to for its screen's channel's release
(`GET <api>/player-release`, the contract's `PlayerReleaseOffer`). Before it writes anything it checks that:
  - the manifest's text verifies against the release key it ships with (`player-release.pub`, Ed25519), or the key its
    server pinned at pairing (below);
  - the manifest is the contract's, in a format it knows, and asks for no newer supervisor than this (SUPERVISOR_LEVEL);
  - the version is above that key's floor, and not one it rolled back under that key (`bad`). The floor is the highest
    of the version it runs, if that key signed it, the highest that ever passed its gate here under that key, and, for
    the image's key, the one deployed with it (`player-release.floor`), so a freshly imaged screen is not offered a
    release older than the newest when it was set up. The one exception is the release that last passed under the
    pinned key when its build is gone, deleted when the key went: it passed here, so it installs again;
  - its number is not that of the build served under the other key, whose beat could not be told from its own;
  - the release plays the manifest schema the server compiles.
A canary installs at once; a stable screen while its panel is off, or else once the release has been offered for an
hour, at a random minute in the hour after, so a fleet does not restart at once. An install that fails waits before
the same release is downloaded again, doubling each time (RETRY_S, at most RETRY_MAX_S); after RETRY_TRIES it is
marked bad as `other` and reported, as a release rolled back is.

Installing: with room on the disk, it downloads the tarball (`GET <api>/player-release/<sha256>`) into players/, no
more than its size, and checks its sha256 and size. It extracts it into players/.<version>.tmp/ as the contract states
a tarball: only regular files and directories at release paths, each file listed in the manifest once and matching its
hash, every listed file present, each directory a parent of a listed one; anything else and nothing is kept. Every
file and directory is synced to disk before players/.<version>.tmp/ is renamed to players/<version>/, with a `content`
link to ~/signforge/content, the content the player is sent, which no release carries (`content` is reserved).

Switching: player-web serves ~/signforge/www, a link to players/<version>/, with no-store (player_web.py), and the
kiosk clears Chromium's HTTP cache as it starts (kiosk.sh), so a switch is never hidden by an old build kept in a cache.
The gate is written to state.json, synced, before the switch: a crash between the two is finished or undone at the
next start. A new link is made beside www and renamed over it, which is atomic, and the kiosk restarted. The new
player must beat `/alive` with its release number within GATE_FIRST_S, and go on beating, no gap over BEAT_GAP_S,
until GATE_HOLD_S after its first beat. The gate runs on the monotonic clock, since a Pi has no real-time clock and
its wall clock jumps when NTP first syncs; a supervisor that starts with a gate open starts its window again.

If the new player does not beat in time, the link goes back to the version before, if it is still there, and the
kiosk restarts. The version is marked bad, never installed again, and the `/alive` reply names it (`failedRelease`)
until a newer one passes under the same key, so the player reports it on its syncs. When an older build went on beating after the
switch, the new one never ran: that is not its fault, so it goes back without being marked, and waits to retry as a
failed install does, until RETRY_TRIES. A rollback records the release bad before it switches back, so a crash between
the two finishes the rollback at the next start rather than serving the failed release again. A version that passes leaves the one before it as the way back; older ones are deleted.

Two keys (docs/proposals/screen-server.md, "Player channel"). A server whose release key is not the image's names it
at pairing, and the supervisor keeps it with the credential (`pinned()`, base64 SPKI DER). Each key has its own state,
`keys[<image | the pinned key>]`: the highest release that passed under it and the ones rolled back, since two signers
number their releases apart. The image key's builds are players/<version>, the pinned key's players/pinned-<version>.
The pinned key goes with the credential: when it goes or another replaces it, the screen moves off the pinned key's
builds to the newest image-key build kept (one always is: `keep`), deletes them, and only then forgets the key, so a
crash part way does it again at start. A key that goes keeps its floor and `bad` here, so pinning it again cannot
bring back an older release, only the one that last passed under it; the last FORGOTTEN_KEYS of them are kept. A build
rolled back is never where the screen goes back to, even when a crash left its directory.

State that must outlive a restart is in players/state.json. Everything outside is injected, the clocks included, so
the tests run on fixed ones.
"""
import base64, hashlib, json, os, re, shutil, tarfile, zlib

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat, load_der_public_key, load_pem_public_key

POLL_S = 900
GATE_FIRST_S = 300
GATE_HOLD_S = 600
# The longest gap between the new player's beats while the gate is open: the supervisor's own STALE_S. An older
# build's beat later than this after the switch means the switch did not take.
BEAT_GAP_S = 30
# A stable screen whose panel is never off installs this long after a release was first offered, plus a random minute
# of the hour after.
OFFERED_WAIT_S = 3600
# A release whose install failed waits this long before it is downloaded again, doubling each time, at most a day.
RETRY_S = POLL_S
RETRY_MAX_S = 86_400
# Tries before a release that keeps failing is marked bad (`other`) and reported: waits of 15, 30, 60, 120 and 240
# minutes, about 8 hours, outlast a night's network or storage fault, and bound a canary's downloads and kiosk restarts
# for one release to 6, where trying for good cost 144 downloads in 3 days with nothing reported.
RETRY_TRIES = 6
# The contract's bounds (packages/contract, player releases): past any, nothing is written.
RELEASE_FORMAT = 1
MAX_RELEASE_MANIFEST_BYTES = 1_048_576
MAX_RELEASE_FILES = 1000
MAX_RELEASE_BYTES = 64 * 1_048_576
MAX_RELEASE_PATH_LENGTH = 1024
RELEASE_PATH_SEGMENT = re.compile(r"^[A-Za-z0-9._-]{1,255}\Z")
RELEASE_SIGNATURE = re.compile(r"^[A-Za-z0-9+/]{86}==\Z")
RESERVED_RELEASE_PATH = "content"
# This supervisor's level: a release whose `minSupervisor` is higher needs a supervisor deployed by hand first.
SUPERVISOR_LEVEL = 1
# Room left on the disk after an install's tarball and files.
DISK_MARGIN_BYTES = 100 * 1024 * 1024
CHANNELS = ("canary", "stable")
SHA256 = re.compile(r"^[0-9a-f]{64}\Z")
# The contract's RELEASE_PUBLIC_KEY: an Ed25519 public key as base64 SPKI DER.
RELEASE_KEY = re.compile(r"^MCowBQYDK2VwAyEA[A-Za-z0-9+/]{43}=\Z")
# The image key's builds are players/<version> (players/0 a hand deploy, or the image's own build); the pinned key's,
# players/pinned-<version>.
IMAGE, PINNED = "image", "pinned"
BUILD = re.compile(r"^(pinned-)?([0-9]+)\Z")
LEFTOVER = re.compile(r"^\.(pinned-)?[0-9]+\.(tar\.gz|tmp)\Z")
# Keys pinned before and gone, whose floors and `bad` are kept.
FORGOTTEN_KEYS = 8
# Ed25519 (RFC 8032): the field, the curve's d, and the square root of -1, to check a pinned key is a point of large order.
P = 2**255 - 19
D = -121665 * pow(121666, P - 2, P) % P
SQRT_M1 = pow(2, (P - 1) // 4, P)


class Refused(Exception):
    """A release the screen will not install, with why; nothing is written for it."""


def is_count(v, least=0):
    return isinstance(v, int) and not isinstance(v, bool) and v >= least


def is_release_path(p):
    """A path inside the tarball as the contract allows it: relative, `/`-separated RELEASE_PATH_SEGMENTs, never `.` or `..`."""
    return isinstance(p, str) and len(p) <= MAX_RELEASE_PATH_LENGTH and all(RELEASE_PATH_SEGMENT.match(s) and s not in (".", "..") for s in p.split("/"))


def read_offer(raw):
    """The API's reply as the contract's `PlayerReleaseOffer`, or Refused."""
    try:
        o = json.loads(raw)
    except ValueError:
        raise Refused("the offer is not JSON")
    if not isinstance(o, dict) or not is_count(o.get("manifestSchema"), 1) or o.get("channel") not in CHANNELS:
        raise Refused("the offer needs a manifestSchema and a channel")
    r = o.get("release")
    if r is not None and not (
        isinstance(r, dict)
        and isinstance(r.get("manifest"), str)
        and len(r["manifest"].encode("utf-8")) <= MAX_RELEASE_MANIFEST_BYTES
        and isinstance(r.get("signature"), str)
        and RELEASE_SIGNATURE.match(r["signature"])
    ):
        raise Refused("the offer's release needs its manifest text, at most a MiB, and an Ed25519 signature")
    return o


def read_manifest(text):
    """A signed manifest's text as the contract's `PlayerReleaseManifest`, or Refused."""
    try:
        m = json.loads(text)
    except ValueError:
        raise Refused("the manifest is not JSON")
    if not isinstance(m, dict) or m.get("format") != RELEASE_FORMAT:
        raise Refused(f"the manifest is not in release format {RELEASE_FORMAT}")
    ok = (
        is_count(m.get("minSupervisor"), 1)
        and is_count(m.get("version"), 1)
        and isinstance(m.get("sha256"), str)
        and SHA256.match(m["sha256"])
        and is_count(m.get("size"), 1)
        and m["size"] <= MAX_RELEASE_BYTES
        and isinstance(m.get("files"), list)
        and len(m["files"]) <= MAX_RELEASE_FILES
        and all(isinstance(f, dict) and is_release_path(f.get("path")) and isinstance(f.get("sha256"), str) and SHA256.match(f["sha256"]) for f in m["files"])
        and all(isinstance(m.get(k), list) and all(is_count(v, 1) for v in m[k]) for k in ("manifestSchemas", "protocols"))
        and isinstance(m.get("createdAt"), str)
    )
    if not ok:
        raise Refused("the manifest is not a release manifest")
    paths = {f["path"] for f in m["files"]}
    if len(paths) != len(m["files"]):
        raise Refused("the manifest lists a path twice")
    for p in paths:
        parts = p.split("/")
        if parts[0] == RESERVED_RELEASE_PATH:
            raise Refused(f"the manifest lists {p!r}, under the reserved {RESERVED_RELEASE_PATH}/")
        if any("/".join(parts[:i]) in paths for i in range(1, len(parts))):
            raise Refused(f"the manifest lists a file that is also a directory of {p!r}")
    if m["minSupervisor"] > SUPERVISOR_LEVEL:
        raise Refused(f"version {m['version']} needs supervisor {m['minSupervisor']}; this is {SUPERVISOR_LEVEL}")
    return m


def build_name(slot, version):
    return f"pinned-{version}" if slot == PINNED else str(version)


def parse_build(name):
    """`(slot, version)` for a build's directory name, or None."""
    m = BUILD.match(name or "")
    return (PINNED if m[1] else IMAGE, int(m[2])) if m else None


def edwards_point(raw):
    """The point a 32-byte Ed25519 public key encodes (RFC 8032, 5.1.3), or None when it encodes none."""
    y = int.from_bytes(raw, "little") & ((1 << 255) - 1)
    sign = raw[31] >> 7
    if y >= P:
        return None
    u, v = (y * y - 1) % P, (D * y * y + 1) % P
    x = u * pow(v, 3, P) * pow(u * pow(v, 7, P), (P - 5) // 8, P) % P
    if v * x * x % P == (-u) % P:
        x = x * SQRT_M1 % P
    if v * x * x % P != u or (x == 0 and sign):
        return None
    return (P - x if x & 1 != sign else x), y


def edwards_add(a, b):
    """a + b on the curve: the formula is complete for Ed25519, doubling included."""
    (x1, y1), (x2, y2) = a, b
    t = D * x1 * x2 * y1 * y2 % P
    return (x1 * y2 + x2 * y1) * pow(1 + t, P - 2, P) % P, (y1 * y2 + x1 * x2) * pow(1 - t, P - 2, P) % P


def release_key(spki):
    """A pinned release key, base64 SPKI DER as the contract's RELEASE_PUBLIC_KEY, as an Ed25519 key; ValueError unless it is
    exactly that, in canonical base64, and a point on the curve of large order. A point of small order, the identity
    among them, verifies forged signatures, so it is no key at all."""
    if not isinstance(spki, str) or not RELEASE_KEY.match(spki):
        raise ValueError("not an Ed25519 public key as base64 SPKI DER")
    der = base64.b64decode(spki, validate=True)
    if base64.b64encode(der).decode() != spki:
        raise ValueError("not canonical base64")
    key = load_der_public_key(der)
    if not isinstance(key, Ed25519PublicKey):
        raise ValueError("not an Ed25519 key")
    point = edwards_point(der[-32:])
    if point is None:
        raise ValueError("not a point on the curve")
    for _ in range(3):
        point = edwards_add(point, point)
    if point == (0, 1):
        raise ValueError("a point of small order")
    return key


def raw(key):
    return key.public_bytes(Encoding.Raw, PublicFormat.Raw)


def fsync_dir(path):
    fd = os.open(path, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


class Updater:
    """
    `home`: ~/signforge. `public_key`: the image's release key's PEM. `fetch(path)`: the API's reply to a GET under the bound
    base, as (status, bytes). `download(path, dest, limit)`: write that GET's body to `dest`, at most `limit` bytes, raising
    past it. `restart()`: restart the kiosk. `panel_on()`: whether the panel is on. `clock()`: wall time in seconds, for
    waits that outlive a restart. `mono()`: the monotonic clock in seconds, for the gate. `rand()`: in [0, 1). `pinned()`:
    the release key the credential pins now, base64 SPKI DER, or None; read on every poll.
    """

    def __init__(self, home, public_key, fetch, download, restart, panel_on, clock, mono, rand, log=print, disk_free=None, pinned=lambda: None):
        self.home, self.fetch, self.download, self.restart, self.panel_on, self.clock, self.mono, self.rand, self.log, self.pinned = (
            home, fetch, download, restart, panel_on, clock, mono, rand, log, pinned
        )
        self.key = load_pem_public_key(public_key)
        if not isinstance(self.key, Ed25519PublicKey):
            raise ValueError("the release key is not Ed25519")
        self.players = os.path.join(home, "players")
        os.makedirs(self.players, exist_ok=True)
        os.makedirs(os.path.join(home, "content"), exist_ok=True)
        self.disk_free = disk_free or (lambda: shutil.disk_usage(self.players).free)
        self.state_file = os.path.join(self.players, "state.json")
        self.state = {"keys": {IMAGE: {"passed": 0, "bad": []}}, "pinned": None, "failed": None, "offered": None, "gate": None, "retry": {}}
        try:
            with open(self.state_file) as f:
                saved = json.load(f)
            if isinstance(saved, dict):
                if "keys" not in saved:
                    # A screen before #762 kept the image key's state at the top.
                    saved["keys"] = {IMAGE: {"passed": saved.pop("passed", 0), "bad": saved.pop("bad", [])}}
                self.state.update(saved)
        except (OSError, ValueError):
            pass
        # An install that stopped part way leaves these; none is in use.
        for name in os.listdir(self.players):
            if LEFTOVER.match(name):
                path = os.path.join(self.players, name)
                shutil.rmtree(path, ignore_errors=True) if os.path.isdir(path) else os.remove(path)
        # Before the gate: a gate under a key that went goes with it.
        self.follow_credential()
        self.resume_gate()

    def signer(self, slot):
        """The state of the key in `slot`: the highest release that passed under it, and the ones rolled back."""
        return self.state["keys"][IMAGE if slot == IMAGE else self.state["pinned"]]

    def resume_gate(self):
        """A gate open at start: its monotonic times are another process's, so its window starts again. A crash between
        writing the gate and switching left the version before served: the switch is finished, or the gate cleared when
        the new version's files are gone."""
        gate = self.state["gate"]
        if not gate:
            return
        slot = gate.get("slot", IMAGE)
        target = f"players/{build_name(slot, gate['version'])}"
        if gate["version"] in self.signer(slot)["bad"]:
            # A rollback that stopped part way: finished, and never switched to the release again.
            previous = gate["previous"]
            if self.served() == target and previous and os.path.isdir(os.path.join(self.home, previous)):
                self.switch(previous)
            # Also when the crash came after the switch: a build rolled back is never kept to go back to.
            if self.served() != target:
                shutil.rmtree(os.path.join(self.home, target), ignore_errors=True)
            self.state["gate"] = None
            self.try_save()
            return
        if self.served() != target:
            if self.served() != gate["previous"] or not os.path.isdir(os.path.join(self.home, target)):
                self.state["gate"] = None
                self.save()
                return
            self.switch(target)
        gate.update(started=self.mono(), first=None, last=None, old=None)

    # -------------------------------------------------------------------------------------------------- the keys

    def pinned_now(self):
        """The key the credential pins now, or None: for none, for the image's own key, and for one that is not a key,
        which is logged. Fails closed: a key the screen cannot read is trusted with nothing."""
        spki = self.pinned()
        if not spki:
            return None
        try:
            key = release_key(spki)
        except ValueError as e:
            self.log(f"the credential's release key is not used: {e}")
            return None
        return None if raw(key) == raw(self.key) else spki

    def follow_credential(self):
        """Trust the key the credential pins now, and no other. When the pinned key goes, or another replaces it, the
        screen goes to the newest image-key build kept, the pinned key's builds are deleted, and only then is the key
        forgotten: a crash part way does it again at the next start. Returns what it did, or None."""
        now, held = self.pinned_now(), self.state["pinned"]
        if now == held:
            return None
        fallback = self.newest_image_build()
        served = parse_build(os.path.basename(self.served() or ""))
        gate = self.state["gate"]
        if gate and gate.get("slot", IMAGE) == PINNED:
            self.state["gate"] = None
        elif gate and (parse_build(os.path.basename(gate["previous"] or "")) or (IMAGE,))[0] == PINNED:
            # An image-key release on trial whose way back is a pinned build: back to the newest image-key build instead.
            others = [v for v in self.image_builds() if v != gate["version"]]
            gate["previous"] = f"players/{max(others)}" if others else None
        if served and served[0] == PINNED:
            if fallback is None:
                # Only a hand edit leaves no image-key build. The pinned build stays served rather than none, which could not
                # pair again; nothing more is installed under its key.
                self.log("the pinned release key went, and there is no image-key build to go back to: the screen stays on its build")
            else:
                self.switch(f"players/{fallback}")
        for name in os.listdir(self.players):
            b = parse_build(name)
            if b and b[0] == PINNED and f"players/{name}" != self.served():
                shutil.rmtree(os.path.join(self.players, name), ignore_errors=True)
        if now is not None:
            keys = self.state["keys"]
            # Moved last, so the key forgotten longest is the first to go.
            keys[now] = keys.pop(now, {"passed": 0, "bad": []})
            for old in [k for k in keys if k not in (IMAGE, now)][:-FORGOTTEN_KEYS or None]:
                del keys[old]
        if (self.state["failed"] or {}).get("slot") == PINNED:
            self.state["failed"] = None
        if (self.state["offered"] or {}).get("slot") == PINNED:
            self.state["offered"] = None
        self.state["retry"] = {k: r for k, r in self.state["retry"].items() if not k.startswith(f"{PINNED}:")}
        self.state["pinned"] = now
        self.save()
        done = f"release key pinned: {now}" if now else "pinned release key dropped"
        self.log(done)
        return done

    def signed_by(self, offer):
        """The slot of the key that signed the offered manifest, image's first; else Refused."""
        try:
            signature = base64.b64decode(offer["release"]["signature"], validate=True)
        except ValueError:
            raise Refused("the signature does not verify")
        text = offer["release"]["manifest"].encode("utf-8")
        keys = [(IMAGE, self.key)] + ([(PINNED, release_key(self.state["pinned"]))] if self.state["pinned"] else [])
        for slot, key in keys:
            try:
                key.verify(signature, text)
                return slot
            except InvalidSignature:
                pass
        raise Refused("the signature does not verify")

    # -------------------------------------------------------------------------------------------- what runs now

    def served(self):
        """Where player-web's link points, `players/<build>`, or None before there is one."""
        try:
            return os.readlink(os.path.join(self.home, "www"))
        except OSError:
            return None

    def installed(self):
        """The build player-web serves, `(slot, version)`: version 0 for none, or a build deployed by hand (`players/0`)."""
        return parse_build(os.path.basename(self.served() or "")) or (IMAGE, 0)

    def image_builds(self):
        """The image key's builds on the disk that it never rolled back, by version: where the screen may go back to."""
        bad = self.state["keys"][IMAGE]["bad"]
        return sorted(
            b[1]
            for name in os.listdir(self.players)
            if (b := parse_build(name)) and b[0] == IMAGE and b[1] not in bad and os.path.isdir(os.path.join(self.players, name))
        )

    def newest_image_build(self):
        builds = self.image_builds()
        return str(builds[-1]) if builds else None

    def floor(self, slot=IMAGE):
        """The highest version this screen will not install at or below under the key in `slot`: what it runs, if that key
        signed it, what passed here under that key, and for the image's key what it was deployed with."""
        deployed = 0
        if slot == IMAGE:
            try:
                with open(os.path.join(self.home, "player-release.floor")) as f:
                    deployed = int(f.read().strip() or 0)
            except (OSError, ValueError):
                pass
        served = self.installed()
        return max(served[1] if served[0] == slot else 0, self.signer(slot)["passed"], deployed)

    def save(self):
        """Write state.json and sync it, the file and its directory, so it outlives a power cut."""
        tmp = self.state_file + ".tmp"
        with open(tmp, "w") as f:
            json.dump(self.state, f)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, self.state_file)
        fsync_dir(self.players)

    def try_save(self):
        """save(), when what it records matters less than going on: a full disk still rolls back."""
        try:
            self.save()
        except OSError as e:
            self.log(f"player update state not saved: {e}")

    # ----------------------------------------------------------------------------------------------------- poll

    def poll(self):
        """One poll: the keys the credential trusts now, then the offer, checked, and installed when it is due. Returns
        what it did, for the log and the tests."""
        self.follow_credential()
        if self.state["gate"]:
            return "gate open"
        status, raw_offer = self.fetch("/player-release")
        if status != 200:
            return f"offer: HTTP {status}"
        try:
            offer = read_offer(raw_offer)
            if offer["release"] is None:
                return "no release"
            slot, m = self.verified(offer)
        except Refused as e:
            self.log(f"player release refused: {e}")
            return f"refused: {e}"
        v = m["version"]
        now = self.clock()
        retry = self.state["retry"].get(f"{slot}:{v}:{m['sha256']}")
        if retry and now < retry["at"]:
            return f"release {v} waits to retry"
        if offer["channel"] == "stable" and self.panel_on():
            offered = self.state["offered"]
            if not offered or offered["version"] != v or offered.get("slot", IMAGE) != slot:
                offered = self.state["offered"] = {"slot": slot, "version": v, "at": now + OFFERED_WAIT_S + int(self.rand() * 60) * 60}
                self.save()
            if now < offered["at"]:
                return f"release {v} waits for the panel to be off"
        try:
            self.install(slot, m)
        except (Refused, OSError) as e:
            self.retry_later(slot, v, m["sha256"])
            self.log(f"player release {v} not installed: {e}")
            return f"refused: {e}"
        return f"installed {v}" + (" under the pinned key" if slot == PINNED else "")

    def retry_later(self, slot, version, sha256):
        """Hold this release back before it is downloaded again, for longer each time it fails; other releases' holds go.
        At RETRY_TRIES it is marked bad under its key, as `other`, and the `/alive` reply reports it."""
        key = f"{slot}:{version}:{sha256}"
        tries = self.state["retry"].get(key, {}).get("tries", 0) + 1
        if tries >= RETRY_TRIES:
            signer = self.signer(slot)
            signer["bad"] = sorted(set(signer["bad"]) | {version})
            self.state.update(failed={"version": version, "reason": "other", "slot": slot}, retry={})
            self.log(f"player release {version} failed {tries} times: marked bad")
        else:
            self.state["retry"] = {key: {"tries": tries, "at": self.clock() + min(RETRY_S * 2 ** (tries - 1), RETRY_MAX_S)}}
        self.try_save()

    def verified(self, offer):
        """The key that signed the offered manifest and the manifest, once its signature, version and schema are right;
        else Refused. Writes nothing."""
        slot = self.signed_by(offer)
        m = read_manifest(offer["release"]["manifest"])
        v = m["version"]
        floor = self.floor(slot)
        # The release that last passed under the pinned key, its build deleted when the key went and the key since pinned
        # again (revoked in the CMS and paired again): it passed here, so it installs again.
        again = slot == PINNED and v == floor == self.signer(slot)["passed"] and not os.path.isdir(os.path.join(self.players, build_name(slot, v)))
        if v <= floor and not again:
            whose = "this screen's" if slot == IMAGE else "the pinned key's"
            raise Refused(f"version {v} is not above {whose} floor ({floor})")
        if v in self.signer(slot)["bad"]:
            raise Refused(f"version {v} was rolled back before")
        if self.installed()[1] == v:
            raise Refused(f"version {v} is the number of the build served under the other key, whose beat could not be told from its own")
        if offer["manifestSchema"] not in m["manifestSchemas"]:
            raise Refused(f"version {v} does not play manifest schema {offer['manifestSchema']}")
        return slot, m

    # -------------------------------------------------------------------------------------------------- install

    def install(self, slot, m):
        v, size = m["version"], m["size"]
        if self.disk_free() < 2 * size + DISK_MARGIN_BYTES:
            raise Refused("not enough room on the disk")
        name = build_name(slot, v)
        tarball = os.path.join(self.players, f".{name}.tar.gz")
        work = os.path.join(self.players, f".{name}.tmp")
        final = os.path.join(self.players, name)
        try:
            self.download(f"/player-release/{m['sha256']}", tarball, size)
            with open(tarball, "rb") as f:
                digest, got = hashlib.sha256(), 0
                for chunk in iter(lambda: f.read(1 << 16), b""):
                    digest.update(chunk)
                    got += len(chunk)
            if got != size or digest.hexdigest() != m["sha256"]:
                raise Refused("the tarball is not the one signed")
            shutil.rmtree(work, ignore_errors=True)
            extract(tarball, work, {f["path"]: f["sha256"] for f in m["files"]})
            os.symlink("../../content", os.path.join(work, RESERVED_RELEASE_PATH))
            fsync_dir(work)
            # The download took a while: a pinned key the credential no longer names signs nothing now.
            if slot == PINNED and self.pinned_now() != self.state["pinned"]:
                raise Refused("the pinned release key changed during the install")
            shutil.rmtree(final, ignore_errors=True)
            os.rename(work, final)
            fsync_dir(self.players)
        except BaseException:
            shutil.rmtree(work, ignore_errors=True)
            raise
        finally:
            if os.path.exists(tarball):
                os.remove(tarball)
        # The gate before the switch: a crash between them is finished or undone at the next start (resume_gate).
        self.state.update(
            gate={"slot": slot, "version": v, "sha256": m["sha256"], "previous": self.served(), "started": self.mono(), "first": None, "last": None, "old": None},
            offered=None,
        )
        self.save()
        self.switch(f"players/{name}")
        self.log(f"player {v} installed: waiting for its beat")

    def switch(self, target):
        """Point player-web's link at `target` (`players/<build>`), atomically, and restart the kiosk."""
        link = os.path.join(self.home, "www")
        tmp = link + ".new"
        if os.path.lexists(tmp):
            os.remove(tmp)
        os.symlink(target, tmp)
        os.replace(tmp, link)
        fsync_dir(self.home)
        self.restart()

    # ---------------------------------------------------------------------------------------------- health gate

    def beat(self, release):
        """The player's `/alive`, with the release it says it is (None for a build with none): the gate counts the new
        one's, and notes an older build still beating once the switch had time to take."""
        gate = self.state["gate"]
        if not gate:
            return
        now = self.mono()
        if release == gate["version"]:
            if gate["first"] is None:
                gate["first"] = now
            gate["last"] = now
        elif now - gate["started"] > BEAT_GAP_S:
            gate["old"] = now

    def check_gate(self):
        """Close the gate: passed once the new player has beaten for GATE_HOLD_S; rolled back once it has not beaten in time."""
        gate = self.state["gate"]
        if not gate:
            return None
        now = self.mono()
        if gate["first"] is None:
            if now - gate["started"] <= GATE_FIRST_S:
                return None
            # An older build beat on after the switch: the new one never ran, so it is not marked bad.
            return self.roll_back(None if gate["old"] is not None else "not-alive")
        if now - gate["last"] > BEAT_GAP_S:
            return self.roll_back("stopped")
        if now - gate["first"] >= GATE_HOLD_S:
            slot, v = gate.get("slot", IMAGE), gate["version"]
            signer = self.signer(slot)
            signer["passed"] = max(signer["passed"], v)
            # A release that passes ends the report of one rolled back under the same key only: the other's numbers are its own.
            failed = self.state["failed"]
            self.state.update(gate=None, failed=None if (failed or {}).get("slot", IMAGE) == slot else failed, retry={})
            self.save()
            self.keep(f"players/{build_name(slot, v)}", gate["previous"])
            self.log(f"player {v} passed its health gate")
            return "passed"
        return None

    def roll_back(self, reason):
        """Back to what served before, when it is still there. A failed release is recorded bad first, the gate still
        open, so a crash before the switch finishes the rollback at start (resume_gate); a save that fails, on a full disk,
        does not stop it. `reason` None: the new version never ran, so it waits to retry, unmarked."""
        gate = self.state["gate"]
        slot, v, previous = gate.get("slot", IMAGE), gate["version"], gate["previous"]
        if reason:
            signer = self.signer(slot)
            signer["bad"] = sorted(set(signer["bad"]) | {v})
            self.state["failed"] = {"version": v, "reason": reason, "slot": slot}
            self.try_save()
        if previous and os.path.isdir(os.path.join(self.home, previous)):
            self.switch(previous)
            shutil.rmtree(os.path.join(self.players, build_name(slot, v)), ignore_errors=True)
            self.log(f"player {v} rolled back to {previous}: {reason or 'not switched'}")
        else:
            # Nothing else to serve: the new version stays.
            self.log(f"player {v} failed its gate ({reason or 'not switched'}), and there is no version before it to go back to")
        self.state["gate"] = None
        if reason:
            self.try_save()
        else:
            self.retry_later(slot, v, gate["sha256"])
        return f"rolled back: {reason or 'not switched'}"

    def keep(self, *targets):
        """Delete every installed build but these (`players/<build>`), the one in use and the way back, and the newest
        image-key build, where the screen goes when its pinned key does."""
        names = {os.path.basename(t) for t in targets if t} | {self.newest_image_build()}
        for name in os.listdir(self.players):
            if parse_build(name) and name not in names:
                shutil.rmtree(os.path.join(self.players, name), ignore_errors=True)

    def alive_reply(self):
        """The `/alive` reply: the release last rolled back, until a newer one passes under the same key."""
        failed = self.state["failed"]
        return {"failedRelease": {"version": failed["version"], "reason": failed["reason"]}} if failed else {}


def extract(tarball, dest, files):
    """Extract `tarball` into `dest` as the contract states a release tarball, each file and directory synced to disk."""
    parents = {"/".join(p.split("/")[:i]) for p in files for i in range(1, p.count("/") + 1)}
    # Every member is a listed file, a directory one is in, or `./`, each once.
    most = len(files) + len(parents) + 1
    os.makedirs(dest)
    seen, dirs, total, members = set(), set(), 0, 0
    try:
        with tarfile.open(tarball, "r:gz") as tar:
            for member in tar:
                members += 1
                if members > most:
                    raise Refused(f"the tarball holds more than {most} members")
                name = member.name[2:] if member.name.startswith("./") else member.name
                name = name.rstrip("/") if member.isdir() else name
                if member.isdir() and name in ("", "."):
                    name = ""
                elif not is_release_path(name):
                    raise Refused(f"the tarball holds a path outside it: {member.name!r}")
                if member.isdir():
                    if name and name not in parents:
                        raise Refused(f"the tarball holds a directory no listed file is in: {name!r}")
                    if name in dirs:
                        raise Refused(f"the tarball names a directory twice: {member.name!r}")
                    dirs.add(name)
                    os.makedirs(os.path.join(dest, name), exist_ok=True)
                    continue
                if not member.isreg():
                    raise Refused(f"the tarball holds something other than a file or a directory: {member.name!r}")
                if name not in files or name in seen:
                    raise Refused(f"the tarball holds a file the manifest does not list once: {name!r}")
                seen.add(name)
                path = os.path.join(dest, name)
                os.makedirs(os.path.dirname(path), exist_ok=True)
                src = tar.extractfile(member)
                digest = hashlib.sha256()
                fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
                with os.fdopen(fd, "wb") as out:
                    # Counted as written, not as the header says: a header cannot make a file larger than a release.
                    for chunk in iter(lambda: src.read(1 << 16), b""):
                        total += len(chunk)
                        if total > MAX_RELEASE_BYTES:
                            raise Refused("the tarball's files add up to more than a release may")
                        digest.update(chunk)
                        out.write(chunk)
                    out.flush()
                    os.fsync(out.fileno())
                if digest.hexdigest() != files[name]:
                    raise Refused(f"{name} is not the file signed")
    except (tarfile.TarError, EOFError, zlib.error) as e:
        raise Refused(f"the tarball is not a gzipped tar: {e}")
    missing = set(files) - seen
    if missing:
        raise Refused(f"the tarball lacks {len(missing)} file(s) the manifest lists, such as {sorted(missing)[0]!r}")
    for root, subdirs, _ in os.walk(dest):
        for d in subdirs:
            fsync_dir(os.path.join(root, d))
