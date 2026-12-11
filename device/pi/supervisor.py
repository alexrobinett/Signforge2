#!/usr/bin/env python3
"""Device supervisor: the part of the Pi the browser cannot reach. It powers the panel, holds
the screen's credential and restarts a hung kiosk.

The player decides *when* (it owns the schedule, display hours included, and works offline);
the supervisor only does *how*, over a local HTTP API:

  POST /display/on    signal on at MODE (see below), then wake the TV and select this input over CEC
  POST /display/off   put the TV in standby over CEC, then turn the video signal off
  GET  /display       last state, which methods worked, and the output's mode (see below)
  GET  /credential    the screen's API credential and the API it is for, for the player's own origin (see below)
  POST /credential    {"credential": "sfd_...", "api": "https://<api>/v1/device", "releaseKey"?: "MCow..."}: store what pairing gave the player
  DELETE /credential  forget it: the server revoked it
  GET  /server        the device API base this screen uses and where it came from, for the player's own origin (see below)
  POST /alive         the player's beat, every 5 s, with its version and release (see below); answers with a release rolled back (updater.py)

Two methods, because panels differ:
  CEC     TVs and commercial displays. Ignored by most monitors.
  signal  turning the HDMI output off. A monitor goes to standby on no signal, and so do many TVs.
Both run every time; whichever the panel honours does the work.
SF_SIGNAL=off leaves the signal alone (see USE_SIGNAL): CEC alone powers the panel.

Listens on 127.0.0.1 only, and acts only on requests that carry the device's secret token
(~/signforge/supervisor.token, created on first run). The player collects it from GET /token, which
answers only the player's own origin: browsers always send Origin on a cross-origin request and a
page cannot forge it, so a template (origin "null") or a web page cannot obtain it. Keeping it out
of the kiosk URL matters because a template frame can read its parent's URL.
The boundary, exactly: the token and the credential go to a document of a PLAYER_ORIGINS origin in
the kiosk's browser, and to a process on this machine, which can forge Origin. That is no more than
the files' mode gives: every process here runs as the one user that owns them. So nothing a player
origin serves may run unsandboxed (templates run in opaque-origin frames, URL spots on their own
origin), and this listener stays on loopback.
A plain POST from any page would otherwise reach it without a CORS preflight: the token header
forces one, the preflight is granted only to the player's origin, and a request whose Host is not
this address (DNS rebinding) is refused.

The screen's API credential (`sfd_<screen>.<secret>`) lives in ~/signforge/device.credential, mode
0600, with the device API base it was paired with on the second line. Pairing (M3-08) writes both:
the player pairs with the API and hands them here with POST /credential, and deletes them with
DELETE /credential when the server refuses the credential. Both need the token, like the display
routes. They can still be installed by hand. GET /credential hands them to the player under the
same rule as /token: the player's origin, this Host, never in a URL. The file is read on each
request, so a new credential needs no restart; 404 while there is none.

The API base is what keeps the credential at home: the kiosk URL names the API the player talks to,
so the player sends the credential only to the API it is bound to (`"api": null` for a file with no
second line, which the player does not use). It must be https, or http to this LAN or this machine
for a development API, with no user, query or fragment.

The release key: a server whose player release key is not the image's names it at pairing (`releaseKey`, an Ed25519 key
as base64 SPKI DER), and the player passes it on with the credential. It is kept on the credential file's third line, so
it goes with the credential: a new pairing replaces it, DELETE /credential forgets it. Only from an https API, as the
contract's SupervisorCredential says: over http anyone on the path could put their own there, so a key with an http API
is refused, credential and all (the player leaves out a key from an http API), and so is one that is not a point of
large order on Ed25519's curve, which verifies nothing or, of small order, forgeries (updater.release_key). A screen
that cannot check a key (no `cryptography`) keeps the credential without it and replies {"pinned": false}: it still
pairs, and installs no release, since the updater needs the same library. The updater verifies releases against it
as well as the image's key, and when it goes or is replaced, drops it and the builds it signed (updater.py, "Two
keys"): a change wakes the update thread to do that at once, not at its next poll.

Which server (docs/proposals/screen-server.md): GET /server answers {"api", "source"} under the rule GET /credential
follows, with the first of:
  credential  the API the credential is bound to: a paired screen's server is the one it paired with
  setup       the setup file written at install, one line, a device API base (SETUP_FILES), read on each request
  default     the image's default pairing server, SF_DEFAULT_SERVER in the supervisor's environment
and 404 when there is none of the three.

The player's own watchdog runs in the renderer it watches, so a wedged renderer would leave a
frozen panel. The player beats POST /alive with the token instead; with no beat for STALE_S the
supervisor restarts the kiosk unit (allowed by signforge-supervisor.rules, a polkit rule for that
one unit and verb). The check is armed at start and after each restart with START_GRACE_S for the first beat, so a
kiosk that hangs as it starts, before it ever beats, is restarted too. A player that never beats (an older build, a
kiosk URL without the player) is restarted QUIET_RESTARTS times in a row, then not until it beats: never in a loop. A
restart that fails is tried again RESTART_RETRY_S later, at most RESTART_TRIES times in all, then not until the next beat. An update's
kiosk restart gives its new player START_GRACE_S too, with a fresh count, and drops a pending retry or a watchdog that gave up (#668).

The output's mode (#511). kiosk.sh sets 1920x1080 at 60 Hz before the browser starts (a Pi 4 cannot
animate at 4K), but a panel can bring its own mode back during play: a hotplug, an input switch. So
every MODE_CHECK_S while the panel is on, the supervisor reads the mode (two wlr-randr calls, the
output's name and its modes, which wake nothing), and when it is not MODE sets it back as kiosk.sh
does and logs it. GET /display reports the last reading and how often a set took ("output": {"mode",
"resets"}); the player sends it in its heartbeat, so the screen's tools show it. A panel that refuses
MODE is set MODE_TRIES times in a row, then once every MODE_RETRY_S, its own mode reported meanwhile
(#558); a reading other than the one it is stuck at, or none (the panel unplugged), ends the wait, so a panel
plugged back in is set at its next check. No reading drops the last one (#692), and so does a check that fails unexpectedly,
which is logged (then once an hour while it goes on), so none looks current. Not read while the panel is off: the signal is off by design
then, and setting a mode would turn it on.
SF_MODE=preferred holds no mode: the signage OS image (device/bootc) meets panels of any size, so the signal comes on
at the panel's preferred mode, and the check reads and reports the mode but never sets one.
"""
from dataclasses import dataclass
import hmac, ipaddress, json, os, random, re, secrets, subprocess, threading, time
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = 8091
# The mode the output is held at: a Pi 4 at 1080p 60 Hz; the N100 rig sets its own (device/n100, SF_MODE). None for
# SF_MODE=preferred: the panel's own mode, whatever it is, stands.
MODE = None if (_mode := os.environ.get("SF_MODE", "1920x1080@60")) == "preferred" else _mode
# SF_SIGNAL=off leaves the video signal alone, so only CEC powers the panel: on the signage OS image, Chromium 158
# crashes when cage's one output is turned off, and the kiosk's restart turns it on again (device/bootc/README.md).
USE_SIGNAL = os.environ.get("SF_SIGNAL") != "off"
CEC_DEV = "/dev/cec0"  # HDMI 0, the port next to the power socket
PLAYER_ORIGINS = set(os.environ.get("SF_PLAYER_ORIGINS", "http://127.0.0.1:8090").split())
TOKEN_FILE = os.path.expanduser("~/signforge/supervisor.token")
KIOSK_UNIT = "signforge-kiosk.service"
# Six missed beats: a page reload, or a busy moment in a slow prepare, is not a hang.
STALE_S = 30
# The first beat after a start or a restart: a cold boot reaches its first spot about 22 s after the kernel starts.
START_GRACE_S = 120
# Restarts in a row with no beat between before the watchdog waits for one: a player that never beats is not looped.
QUIET_RESTARTS = 3
# A request that stalls this long is dropped, so a client that sends half of one cannot hold a handler thread.
REQUEST_TIMEOUT_S = 10
# cec-ctl answers in under a second; one stuck on the bus must not hold a display switch for long.
CEC_TIMEOUT_S = 5
CREDENTIAL_FILE = os.path.expanduser("~/signforge/device.credential")
# The setup server's file: the signage OS's, written by its installer; then the Pi card's FAT boot partition, which any
# computer can edit once the card is written.
SETUP_FILES = ("/etc/signage/server", "/boot/firmware/signforge-server.txt")
MODE_CHECK_S = 60
# Sets in a row that leave the panel off MODE before the supervisor stops setting it every check: a panel that
# refuses it would otherwise be set and logged every minute, 1,440 times a day (#558).
MODE_TRIES = 3
# Then it tries once this often: an input switched back may take MODE again.
MODE_RETRY_S = 3600
# A kiosk restart that fails is tried again this much later, this many times in all (review of #560).
RESTART_RETRY_S = 30
RESTART_TRIES = 3
# wlr-randr's line for the mode in use: "    1920x1080 px, 60.000000 Hz (preferred, current)".
MODE_LINE = re.compile(r"^\s+(\d+)x(\d+) px, ([\d.]+) Hz \([^)]*\bcurrent\b")


def load_token():
    if not os.path.exists(TOKEN_FILE):
        fd = os.open(TOKEN_FILE, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w") as f:
            f.write(secrets.token_urlsafe(24))
    with open(TOKEN_FILE) as f:
        return f.read().strip()


TOKEN = load_token()


def load_credential():
    """The screen's credential, its API base (None without one) and its server's release key (None without one, or with an
    API that is not https), or None. Tightens the file to 0600 if it was left readable."""
    try:
        st = os.stat(CREDENTIAL_FILE)
        if st.st_mode & 0o077:
            os.chmod(CREDENTIAL_FILE, 0o600)
        with open(CREDENTIAL_FILE) as f:
            lines = f.read().split()
    except OSError:
        return None
    if not lines:
        return None
    api = device_api(lines[1]) if len(lines) > 1 else None
    key = lines[2] if len(lines) > 2 and api and api.startswith("https://") and RELEASE_KEY.match(lines[2]) else None
    return lines[0], api, key
CREDENTIAL = re.compile(r"^sfd_[A-Za-z0-9_-]{1,64}\.[A-Za-z0-9_-]{43}$")
API_BASE = re.compile(r"^https?://[A-Za-z0-9.-]+(:[0-9]{1,5})?(/[A-Za-z0-9._~-]+)*$")
# An Ed25519 public key as base64 SPKI DER: the contract's RELEASE_PUBLIC_KEY.
RELEASE_KEY = re.compile(r"^MCowBQYDK2VwAyEA[A-Za-z0-9+/]{43}=$")


def device_api(api):
    """`api` if it is a device API base the credential may be bound to, else None."""
    if not isinstance(api, str) or not API_BASE.match(api):
        return None
    host = urlsplit(api).hostname
    if api.startswith("http://"):
        try:
            if host != "localhost" and not ipaddress.ip_address(host).is_private:
                return None
        except ValueError:
            return None
    return api


def store_credential(cred, api, key):
    """Write the credential, its API base and its server's release key (None for none) atomically, 0600 from the start."""
    tmp = CREDENTIAL_FILE + ".tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write(f"{cred}\n{api}\n" + (f"{key}\n" if key else ""))
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, CREDENTIAL_FILE)


DEFAULT_SERVER = device_api(os.environ.get("SF_DEFAULT_SERVER"))
if os.environ.get("SF_DEFAULT_SERVER") and not DEFAULT_SERVER:
    print(f"SF_DEFAULT_SERVER is not a device API base: {os.environ['SF_DEFAULT_SERVER'][:120]!r}", flush=True)


def server():
    """The device API base this screen uses and its source, or None: see "Which server" above."""
    held = load_credential()
    if held and held[1]:
        return {"api": held[1], "source": "credential"}
    for path in SETUP_FILES:
        # Bytes, bounded: any editor may write the FAT partition's file, a BOM or another encoding included.
        try:
            with open(path, "rb") as f:
                line = f.read(4096).decode("utf-8-sig").strip()
        except (OSError, UnicodeDecodeError):
            continue
        if api := device_api(line):
            return {"api": api, "source": "setup"}
        print(f"{path} is not a device API base: {line[:120]!r}", flush=True)
    return {"api": DEFAULT_SERVER, "source": "default"} if DEFAULT_SERVER else None


def pinnable(key):
    """`key`, which matched RELEASE_KEY, when this screen can check it is a key a release can be signed with; ValueError when
    it is not one. None when the screen cannot check it (no `cryptography`): the credential is kept without it, so the
    screen still pairs, and the updater, which needs the same library, installs nothing. Fails closed."""
    try:
        import updater as checks
    except ImportError as e:
        print(f"release key not pinned: this screen cannot check one: {e}", flush=True)
        return None
    checks.release_key(key)
    return key


def delete_credential():
    try:
        os.remove(CREDENTIAL_FILE)
    except FileNotFoundError:
        pass


# The output and `state`: held while wlr-randr runs, never across CEC, so the mode watch waits for no panel's CEC.
lock = threading.Lock()
# One display switch at a time, its CEC included.
switch_lock = threading.Lock()
state = {"on": True, "cec": "unknown", "signal": "unknown"}

env = dict(os.environ)
env.setdefault("XDG_RUNTIME_DIR", f"/run/user/{os.getuid()}")


def run(*cmd, timeout=10, env=env):
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, env=env)
        return p.returncode, p.stdout + p.stderr
    except Exception as e:
        return 1, str(e)


def wayland():
    """The compositor's single output and the environment that reaches it, or None if the kiosk is not running."""
    rd = env["XDG_RUNTIME_DIR"]
    sockets = sorted(f for f in os.listdir(rd) if f.startswith("wayland-") and not f.endswith(".lock")) if os.path.isdir(rd) else []
    if not sockets:
        return None
    # A copy: another thread's run() may be reading the shared env.
    wenv = {**env, "WAYLAND_DISPLAY": sockets[0]}
    rc, out = run("wlr-randr", env=wenv)
    return (out.split()[0], wenv) if rc == 0 and out else None


def signal(on):
    if not USE_SIGNAL:
        return "not used"
    found = wayland()
    if not found:
        return "no compositor"
    out, wenv = found
    args = ("--on", *(("--mode", MODE) if MODE else ("--preferred",))) if on else ("--off",)
    rc, msg = run("wlr-randr", "--output", out, *args, env=wenv)
    return "ok" if rc == 0 else msg.strip()[:120]


def cec(*args):
    rc, out = run("cec-ctl", "-d", CEC_DEV, *args, timeout=CEC_TIMEOUT_S)
    return rc == 0 and "Not Acknowledged" not in out and "Error" not in out


def cec_power(on):
    if not os.path.exists(CEC_DEV):
        return "no cec device"
    cec("--playback", "--osd-name", "SignForge")
    if on:
        acked = cec("--to", "0", "--image-view-on")
        # Become the active source so the TV switches to this input.
        rc, out = run("cec-ctl", "-d", CEC_DEV, timeout=CEC_TIMEOUT_S)
        phys = next((l.split(":")[1].strip() for l in out.splitlines() if "Physical Address" in l), "")
        if phys and phys != "f.f.f.f":
            cec("--to", "15", "--active-source", f"phys-addr={phys}")
    else:
        acked = cec("--to", "0", "--standby")
    return "ok" if acked else "not acknowledged (the panel has no CEC, or it is turned off in its settings)"


def set_display(on):
    with switch_lock:
        if on:
            with lock:
                state["signal"] = signal(True)  # the TV needs a signal to switch to
                state["on"] = True
            got = cec_power(True)
        else:
            got = cec_power(False)
            with lock:
                state["signal"] = signal(False)
                state["on"] = False
        with lock:
            state["cec"] = got
            print(f"display {'on' if on else 'off'}: signal {state['signal']}, cec {state['cec']}", flush=True)
            return dict(state)


def output_mode(randr):
    """The current mode in wlr-randr's listing as `<w>x<h>@<Hz>` (Hz rounded, as `--mode` takes it), or None for an output that is off or has none."""
    if re.search(r"^\s+Enabled: no$", randr, re.M):
        return None
    m = next(filter(None, map(MODE_LINE.match, randr.splitlines())), None)
    return f"{m[1]}x{m[2]}@{round(float(m[3]))}" if m else None


def read_mode():
    """The output's name, current mode and the environment that reaches it, or None while there is no compositor or the
    output is off."""
    found = wayland()
    if not found:
        return None
    out, wenv = found
    rc, randr = run("wlr-randr", env=wenv)
    mode = output_mode(randr) if rc == 0 else None
    return (out, mode, wenv) if mode else None


@dataclass(frozen=True)
class Holding:
    """At MODE, or set back to it at every check."""


@dataclass(frozen=True)
class Refusing:
    """The panel refused `failed` sets in a row, fewer than MODE_TRIES: it is still set at every check."""

    failed: int


@dataclass(frozen=True)
class Stuck:
    """The panel refused MODE_TRIES sets in a row and is at `at`: not set again before `until`, on the monotonic clock,
    while it stays there (#558)."""

    at: str
    until: float


class ModeWatch:
    """The mode watch's state, one of the three above, and `resets`, the sets that took (#671). `step` does no I/O; the
    caller holds `lock` from a reading through its set's outcome."""

    def __init__(self):
        self.state = Holding()
        self.resets = 0

    def step(self, event, mode, now):
        """Move on `event` with the output at `mode`, at `now` on the monotonic clock: "set" when the output is to be set
        to MODE, else None. The events are "read" (`mode` None for no reading), "set_ok" and "set_failed"."""
        match event, self.state:
            case "read", _ if mode is None or MODE is None or mode == MODE:
                # Back at MODE; or no reading (unplugged, its input switched away), so whatever comes back is set at
                # once (review of #560); or no mode held (MODE None), so the one read stands: reported, never set.
                self.state = Holding()
            case "read", Stuck(at=at, until=until):
                if mode == at:
                    return "set" if now >= until else None
                # Now at another mode (a hotplug, an input switch): no wait.
                self.state = Holding()
                return "set"
            case "read", Holding() | Refusing():
                return "set"
            case "set_ok", _:
                self.state = Holding()
                self.resets += 1
            case "set_failed", Holding():
                self.state = Refusing(1)
            case "set_failed", Refusing(failed=failed) if failed + 1 < MODE_TRIES:
                self.state = Refusing(failed + 1)
            case "set_failed", Refusing() | Stuck():
                self.state = Stuck(mode, now + MODE_RETRY_S)
            case _:
                raise ValueError(f"no mode watch event {event!r}")
        return None


mode_watch = ModeWatch()
# Checks that failed in a row, and the monotonic time before which another failure is not logged (review of #560).
mode_errors = {"count": 0, "next_log": 0.0}


def check_mode(now):
    """One check of the output's mode, at `now` on the monotonic clock: set back to MODE, unless it is stuck (#558) or
    none is held."""
    with lock:
        if not state["on"]:
            return
        found = read_mode()
        if not found:
            mode_watch.step("read", None, now)
            # No mode, not the last one: a panel nobody can see is at none (#692).
            state.pop("output", None)
            return
        out, mode, wenv = found
        if mode_watch.step("read", mode, now) == "set":
            rc, msg = run("wlr-randr", "--output", out, "--mode", MODE, env=wenv)
            after = read_mode()
            was, mode = mode, after[1] if after else mode
            why = "" if rc == 0 else " (" + msg.strip()[:120] + ")"
            mode_watch.step("set_ok" if mode == MODE else "set_failed", mode, now)
            if mode == MODE:
                print(f"output at {was}, not {MODE}: set back{why}", flush=True)
            else:
                then = f"; stuck at {mode}, next try in {MODE_RETRY_S // 60} min" if isinstance(mode_watch.state, Stuck) else ""
                print(f"output at {was}, not {MODE}: set back, still {mode}{why}{then}", flush=True)
        state["output"] = {"mode": mode, "resets": mode_watch.resets}


def watch_mode():
    while True:
        time.sleep(MODE_CHECK_S)
        now = time.monotonic()
        try:
            check_mode(now)
        except Exception as e:
            # The reading dropped, so the screen shows none rather than one that looks current (#558). Logged at the
            # first failure, then once every MODE_RETRY_S while they go on, not every minute (review of #560).
            with lock:
                state.pop("output", None)
            mode_errors["count"] += 1
            if now >= mode_errors["next_log"]:
                mode_errors["next_log"] = now + MODE_RETRY_S
                print(f"mode check failed ({mode_errors['count']} in a row): {e!r}", flush=True)
            continue
        if mode_errors["count"]:
            print(f"mode check works again, after {mode_errors['count']} that failed", flush=True)
            mode_errors.update(count=0, next_log=0.0)


@dataclass(frozen=True)
class Waiting:
    """A beat is due by `due`, on the monotonic clock; `quiet`: restarts that took with no beat since."""

    due: float
    quiet: int


@dataclass(frozen=True)
class Retrying:
    """A restart failed `failed` times in a row; the next is tried at `at` (review of #560)."""

    at: float
    failed: int
    quiet: int


@dataclass(frozen=True)
class Idle:
    """Given up until the player beats or an update restarts the kiosk: QUIET_RESTARTS took with no beat, or RESTART_TRIES failed."""


class Watchdog:
    """The kiosk watchdog's state, one of the three above, so a beat deadline and a pending retry cannot both be set
    (#668). `step` does no I/O; the caller holds `lock` from a tick through its restart's outcome, so a beat from the
    HTTP thread lands before the tick or after the outcome, never between them."""

    def __init__(self):
        self.lock = threading.Lock()
        self.state = Idle()

    def step(self, event, now):
        """Move on `event` at `now`, on the monotonic clock: "restart" when the kiosk is to be restarted, else None."""
        match event, self.state:
            case "started", _:
                self.state = Waiting(now + START_GRACE_S, 0)
            case "beat", _:
                self.state = Waiting(now + STALE_S, 0)
            case "update_restart", Waiting(quiet=quiet) | Retrying(quiet=quiet):
                # The update's new player has a start's grace, whatever was pending; its restarts still count as quiet.
                self.state = Waiting(now + START_GRACE_S, quiet)
            case "update_restart", Idle():
                # A new player after the watchdog gave up on the old one: watched as at the supervisor's start.
                self.state = Waiting(now + START_GRACE_S, 0)
            case "tick", Waiting(due=due):
                return "restart" if now > due else None
            case "tick", Retrying(at=at):
                return "restart" if now >= at else None
            case "tick" | "restart_ok" | "restart_failed", Idle():
                # Idle restarts nothing, so no restart's outcome reaches it.
                pass
            case "restart_ok", Waiting(quiet=quiet) | Retrying(quiet=quiet):
                self.state = Waiting(now + START_GRACE_S, quiet + 1) if quiet + 1 < QUIET_RESTARTS else Idle()
            case "restart_failed", Waiting(quiet=quiet):
                self.state = Retrying(now + RESTART_RETRY_S, 1, quiet)
            case "restart_failed", Retrying(failed=failed, quiet=quiet):
                self.state = Retrying(now + RESTART_RETRY_S, failed + 1, quiet) if failed + 1 < RESTART_TRIES else Idle()
            case _:
                raise ValueError(f"no watchdog event {event!r}")
        return None


watchdog = Watchdog()


def check_player(now):
    """One check of the player's beat, at `now` on the monotonic clock: restart the kiosk when it has gone quiet."""
    with watchdog.lock:
        if watchdog.step("tick", now) != "restart":
            return
        rc, out = run("systemctl", "restart", "--no-block", KIOSK_UNIT)
        watchdog.step("restart_ok" if rc == 0 else "restart_failed", now)
        after = watchdog.state
    if rc == 0:
        if isinstance(after, Waiting):
            then = f"a beat expected within {START_GRACE_S} s"
        else:
            then = f"{QUIET_RESTARTS} in a row with no beat: no more until the player beats"
        print(f"no beat from the player: kiosk restart queued; {then}", flush=True)
        return
    # A failed restart leaves it retrying, or idle after the last of RESTART_TRIES.
    failed, then = (after.failed, f"next try in {RESTART_RETRY_S} s") if isinstance(after, Retrying) else (RESTART_TRIES, "no more tries until the player beats")
    print(f"no beat from the player: kiosk restart failed ({failed} of {RESTART_TRIES}): {out.strip()[:120]}; {then}", flush=True)


def watch_player():
    while True:
        time.sleep(5)
        # A failure is logged and the watch goes on: a thread that ends leaves no watchdog (#558).
        try:
            check_player(time.monotonic())
            # A poll holding the lock may be downloading: the gate waits for the next check, the watchdog does not.
            if updates and update_lock.acquire(blocking=False):
                try:
                    updates.check_gate()
                finally:
                    update_lock.release()
        except Exception as e:
            print(f"player check failed: {e!r}", flush=True)


# --------------------------------------------------------------------------------------------- player updates (#628)

RELEASE_KEY_FILE = os.path.expanduser("~/signforge/player-release.pub")
# The most an offer's reply may be: a manifest of a MiB, every character of it escaped in JSON, and the rest.
OFFER_READ_BYTES = 6 * 1_048_576 + 4096
# The longest a tarball's download may take, past each read's own timeout: a trickle cannot hold the update lock for long.
DOWNLOAD_DEADLINE_S = 900


class NoRedirect(HTTPRedirectHandler):
    """Refuse every redirect: the credential goes to the API it is bound to and nowhere else."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


api_opener = build_opener(NoRedirect)
# Cloudflare refuses urllib's own user agent (`Python-urllib/3.x`) with 403, error 1010, before the Worker runs (#628).
USER_AGENT = "signforge-supervisor/1"


def api_request(path):
    """A GET under the API base the credential is bound to, with the credential, and nowhere else."""
    held = load_credential()
    if not held or not held[1]:
        raise OSError("no credential bound to an API")
    return Request(held[1] + path, headers={"authorization": f"Bearer {held[0]}", "user-agent": USER_AGENT})


def api_get(path):
    try:
        with api_opener.open(api_request(path), timeout=30) as r:
            return r.status, r.read(OFFER_READ_BYTES)
    except HTTPError as e:
        e.close()
        return e.code, b""


def api_download(path, dest, limit):
    """Write the GET's body to `dest`, refusing past `limit` bytes: no more than the signed size is written."""
    deadline = time.monotonic() + DOWNLOAD_DEADLINE_S
    with api_opener.open(api_request(path), timeout=60) as r, open(dest, "wb") as f:
        got = 0
        # read1: what has arrived, at most 64 KiB, so a trickle returns at once and meets the deadline.
        for chunk in iter(lambda: r.read1(1 << 16), b""):
            got += len(chunk)
            if got > limit:
                raise updater.Refused("the tarball is larger than the one signed")
            if time.monotonic() > deadline:
                raise updater.Refused(f"the download took more than {DOWNLOAD_DEADLINE_S} s")
            f.write(chunk)


def kiosk_restart():
    # Its start is not a hang: the restarted player has the grace a start has. The update's gate judges the release
    # meanwhile on its own clock, and is checked on every watch, a watchdog restart or not.
    with watchdog.lock:
        watchdog.step("update_restart", time.monotonic())
    rc, out = run("systemctl", "restart", "--no-block", KIOSK_UNIT)
    if rc != 0:
        print(f"kiosk restart for a player update failed: {out.strip()[:120]}", flush=True)


def load_updater():
    """The update channel, or None without the release key, the library that checks it, or anything else it needs: then
    the player is updated by hand, and display power and the watchdog run as before."""
    global updater
    try:
        with open(RELEASE_KEY_FILE, "rb") as f:
            key = f.read()
        import updater

        return updater.Updater(
            os.path.expanduser("~/signforge"),
            key,
            api_get,
            api_download,
            kiosk_restart,
            lambda: state["on"],
            time.time,
            time.monotonic,
            random.random,
            pinned=lambda: (load_credential() or (None, None, None))[2],
        )
    except FileNotFoundError as e:
        # The release key is deployed only once there is one (deploy-pi.sh): until then, this is the usual reason.
        print(f"player updates off: no {e.filename}", flush=True)
        return None
    except Exception as e:
        print(f"player updates off: {e!r}", flush=True)
        return None


updates = None
# Held through a poll, which may be a download: the display's lock stays free for /display, and a beat that finds it
# held skips the gate, which is never open while a release downloads.
update_lock = threading.Lock()
# Set when the credential is stored or deleted: the update thread follows its release key at once.
credential_changed = threading.Event()


def watch_updates():
    while True:
        # About every POLL_S, with jitter, so a fleet's screens do not ask at once; sooner for a new credential.
        woken = credential_changed.wait(updater.POLL_S * (0.8 + 0.4 * random.random()))
        credential_changed.clear()
        try:
            with update_lock:
                done = updates.follow_credential() if woken else updates.poll()
            if done:
                print(f"player update: {done}", flush=True)
        except Exception as e:
            print(f"player update failed: {e!r}", flush=True)


class Handler(BaseHTTPRequestHandler):
    timeout = REQUEST_TIMEOUT_S

    def origin_ok(self):
        return self.headers.get("Origin") in PLAYER_ORIGINS

    def host_ok(self):
        return self.headers.get("Host") in (f"127.0.0.1:{PORT}", f"localhost:{PORT}")

    def authorised(self):
        # As bytes: compare_digest refuses a str with a character past ASCII, which a header may carry.
        return self.host_ok() and hmac.compare_digest(self.headers.get("x-sf-token", "").encode(), TOKEN.encode())

    def body(self, limit):
        """The request's JSON body, at most `limit` bytes; ValueError for a length that is not 0 to `limit`. A negative
        one would read until the client closes."""
        length = int(self.headers.get("content-length") or 0)
        if not 0 <= length <= limit:
            raise ValueError(f"content-length {length}")
        return json.loads(self.rfile.read(length) or b"{}")

    def reply(self, code, body):
        data = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("cache-control", "no-store")
        if self.origin_ok():
            self.send_header("access-control-allow-origin", self.headers["Origin"])
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_OPTIONS(self):
        # The preflight the token header triggers, including Chromium's private network check for
        # a player served from the internet. Granted to the player's origin only.
        if not (self.origin_ok() and self.host_ok()):
            self.send_response(403)
            self.end_headers()
            return
        self.send_response(204)
        self.send_header("access-control-allow-origin", self.headers["Origin"])
        self.send_header("access-control-allow-methods", "GET, POST, DELETE")
        self.send_header("access-control-allow-headers", "x-sf-token, content-type")
        self.send_header("access-control-allow-private-network", "true")
        self.end_headers()

    def do_GET(self):
        if self.path == "/token":
            if not (self.origin_ok() and self.host_ok()):
                return self.reply(403, {"error": "forbidden"})
            return self.reply(200, {"token": TOKEN})
        if self.path == "/credential":
            if not (self.origin_ok() and self.host_ok()):
                return self.reply(403, {"error": "forbidden"})
            held = load_credential()
            return self.reply(200, {"credential": held[0], "api": held[1]}) if held else self.reply(404, {"error": "no credential"})
        if self.path == "/server":
            if not (self.origin_ok() and self.host_ok()):
                return self.reply(403, {"error": "forbidden"})
            found = server()
            return self.reply(200, found) if found else self.reply(404, {"error": "no server"})
        if not self.authorised():
            return self.reply(403, {"error": "forbidden"})
        self.reply(200, state) if self.path == "/display" else self.reply(404, {"error": "not found"})

    def do_POST(self):
        if not self.authorised():
            return self.reply(403, {"error": "forbidden"})
        if self.path == "/alive":
            with watchdog.lock:
                watchdog.step("beat", time.monotonic())
            # A player before #628, or a build not made by the release workflow, sends no release: its beat still counts
            # for the watchdog, and for no release's gate.
            try:
                release = self.body(1024).get("release")
            except (ValueError, AttributeError):
                release = None
            if not updates:
                return self.reply(200, {})
            # The beat waits for no poll: one that finds the lock held is not counted, and the gate is never open
            # while a release downloads. The report is read without it.
            if update_lock.acquire(blocking=False):
                try:
                    updates.beat(release if isinstance(release, int) and not isinstance(release, bool) and release >= 1 else None)
                finally:
                    update_lock.release()
            self.reply(200, updates.alive_reply())
        elif self.path in ("/display/on", "/display/off"):
            self.reply(200, set_display(self.path.endswith("/on")))
        elif self.path == "/credential":
            try:
                body = self.body(4096)
                cred, api = body.get("credential"), device_api(body.get("api"))
                # As the contract's supervisorCredentialShape: absent is none; anything else, null included, must be a key.
                key, sent_key = body.get("releaseKey"), "releaseKey" in body
            except (ValueError, AttributeError):
                cred = api = key = None
                sent_key = False
            if not isinstance(cred, str) or not CREDENTIAL.match(cred) or not api:
                return self.reply(400, {"error": "send {\"credential\": \"sfd_<screen>.<secret>\", \"api\": \"https://<api>/v1/device\"}"})
            if sent_key and not (isinstance(key, str) and RELEASE_KEY.match(key)):
                return self.reply(400, {"error": "releaseKey must be an Ed25519 public key as base64 SPKI DER, 60 characters"})
            if sent_key and not api.startswith("https://"):
                return self.reply(400, {"error": "releaseKey needs an https api"})
            if sent_key:
                try:
                    key = pinnable(key)
                except ValueError as e:
                    return self.reply(400, {"error": f"releaseKey is not a key a release can be signed with: {e}"})
            store_credential(cred, api, key)
            credential_changed.set()
            print("credential stored" + (" with its server's release key" if key else ""), flush=True)
            self.reply(200, {"pinned": False} if sent_key and not key else {})
        else:
            self.reply(404, {"error": "not found"})

    def do_DELETE(self):
        if not self.authorised():
            return self.reply(403, {"error": "forbidden"})
        if self.path != "/credential":
            return self.reply(404, {"error": "not found"})
        delete_credential()
        credential_changed.set()
        print("credential deleted", flush=True)
        self.reply(200, {})

    def log_message(self, *a):
        pass


if __name__ == "__main__":
    updates = load_updater()
    watchdog.step("started", time.monotonic())
    threading.Thread(target=watch_player, daemon=True).start()
    threading.Thread(target=watch_mode, daemon=True).start()
    if updates:
        threading.Thread(target=watch_updates, daemon=True).start()
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
