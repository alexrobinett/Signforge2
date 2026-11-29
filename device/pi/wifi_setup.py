#!/usr/bin/env python3
"""Wi-Fi setup for a screen that has no network and has never been paired.

Run once at boot, as root, before the supervisor and the kiosk (signforge-wifi-setup.service, which starts it only when
the screen holds no credential). A screen with no Wi-Fi radio, or one that gets a network within BOOT_WAIT_S (a cable,
or a Wi-Fi profile it already has), needs none of this and the program ends. Otherwise:

  1. it scans for networks, then turns the radio into a hotspot, "SignForge-XXXX", with a password made for this boot;
     every ROUND_S, once no phone has asked for the page for IDLE_S, the hotspot goes down for RETRY_WAIT_S, so that a network the screen already
     has a profile for (the installer's, with a router slower to start than the screen) is joined, and the list is new;
  2. the screen shows a QR code that joins a phone to the hotspot (SCREEN_UNIT, a kiosk on the page at SCREEN_PORT);
  3. the phone's captive-portal check lands on the page served at AP_ADDR, which lists the networks found;
  4. the person picks one and types its password; the hotspot goes down and the screen joins that network;
  5. joined, the setup screen stops, the program ends and the player starts. Not joined, the hotspot comes back with the reason on the screen.

One radio cannot scan or join while it is a hotspot, so the list is as old as the round, and the phone is dropped
before the screen knows whether the password was right.

The boundary: the hotspot's password is only on the panel, so the page is reachable by someone standing at the screen.
What that person sends is used in two places: the network's name must be one this program scanned, and the password
goes into a NetworkManager keyfile, escaped (keyfile()), never onto a command line. The page is served on the hotspot's
address only, and only while the hotspot is up.

What this does not keep out. The hotspot is WPA2 with a password shown on a panel, and the page is plain HTTP: someone
in radio range who reads the panel, or who records the phone joining and breaks the password offline, can read the
site's Wi-Fi password as the phone sends it, and a hotspot of the same name and password can ask for it. WPA3 (SAE)
would stop the first two (#655). And the hotspot is NetworkManager's shared mode, which forwards to an uplink when
there is one: a cable plugged in during setup ends the hotspot within about a second, and until then the phone on
it can reach the site's network.
"""
import hashlib
import hmac
import html
import json
import os
import re
import secrets
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs

# NetworkManager's address for a shared connection, set on the hotspot's profile so the page's address is known.
AP_ADDR = "10.42.0.1"
SCREEN_PORT = 8092
HOTSPOT = "signforge-setup"
# Not the installer's profile, signforge-wifi (device/bootc/build-iso.sh): a wrong password typed here must not cost a
# screen the network it was installed with.
PROFILE = "signforge-wifi-chosen"
PROFILE_FILE = f"/etc/NetworkManager/system-connections/{PROFILE}.nmconnection"
SCREEN_UNIT = "signforge-wifi-setup-screen.service"
BOOT_WAIT_S = 20
ROUND_S = 600
# A phone that asked for the page this recently is someone using it: the round does not end under them.
IDLE_S = 120
RETRY_WAIT_S = 60
# How much longer than BOOT_WAIT_S a profile that is still connecting gets before the radio is taken from it.
CONNECTING_WAIT_S = 60
JOIN_WAIT_S = 45
# Time for the "joining" page to reach the phone before the hotspot it came over goes down.
REPLY_GRACE_S = 3
MAX_NETWORKS = 30
MAX_BODY = 2048
# No 0/O, 1/I/L: the password is read off a screen when the QR code cannot be scanned.
ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"

state_lock = threading.Lock()
# `token` is in the form of the round it was made for, and `pending` is taken only while that round is `open`.
state = {
    "phase": "starting", "ssid": "", "password": "", "networks": [], "error": "", "joining": "", "pending": None,
    "token": "", "open": False, "seen": 0.0,
}  # fmt: skip


def nm(*args, timeout=30):
    try:
        # errors=replace: a network's name is any bytes, and one that is not UTF-8 must not end the program.
        p = subprocess.run(("nmcli", *args), capture_output=True, text=True, errors="replace", timeout=timeout)
        return p.returncode, p.stdout + p.stderr
    except (OSError, subprocess.TimeoutExpired) as e:
        return 1, repr(e)


def fields(line):
    """One line of `nmcli -t`: fields split at ':', where a ':' or '\\' inside a value is written with a backslash."""
    out, cur, chars = [], "", iter(line)
    for c in chars:
        if c == "\\":
            cur += next(chars, "")
        elif c == ":":
            out.append(cur)
            cur = ""
        else:
            cur += c
    return [*out, cur]


def wifi_device():
    rc, out = nm("-t", "-f", "DEVICE,TYPE", "device")
    for line in out.splitlines() if rc == 0 else ():
        f = fields(line)
        if len(f) >= 2 and f[1] == "wifi":
            return f[0]
    return None


def online():
    """Any connection up other than the hotspot and loopback: a cable, or Wi-Fi joined."""
    rc, out = nm("-t", "-f", "NAME,TYPE,STATE", "connection", "show", "--active")
    for line in out.splitlines() if rc == 0 else ():
        f = fields(line)
        if len(f) >= 3 and f[2] == "activated" and f[1] != "loopback" and f[0] != HOTSPOT:
            return True
    return False


def connecting():
    """A device is on its way to a network: a profile the screen holds is associating or waiting for its address."""
    rc, out = nm("-t", "-f", "DEVICE,STATE", "device")
    return rc == 0 and any(len(f := fields(line)) >= 2 and f[1].startswith("connecting") for line in out.splitlines())


def parse_scan(out):
    """`nmcli -t -f SSID,SIGNAL,SECURITY device wifi list` -> [{ssid, signal, key_mgmt}], strongest first: networks
    with a name and a WPA passphrase. Open networks are left out (theirs is usually a sign-in page, which a screen
    cannot pass), and so is 802.1X. A network that is WPA3 only is joined with SAE; any other with wpa-psk."""
    best = {}
    for line in out.splitlines():
        f = fields(line)
        if len(f) < 3 or not f[0] or "WPA" not in f[2] or "802.1X" in f[2] or not f[1].isdigit():
            continue
        if int(f[1]) >= best.get(f[0], (0, ""))[0]:
            best[f[0]] = (int(f[1]), "wpa-psk" if "WPA1" in f[2] or "WPA2" in f[2] else "sae")
    ranked = sorted(best.items(), key=lambda kv: -kv[1][0])[:MAX_NETWORKS]
    return [{"ssid": s, "signal": n, "key_mgmt": k} for s, (n, k) in ranked]


def scan(dev):
    listing = ("-t", "-f", "SSID,SIGNAL,SECURITY", "device", "wifi", "list", "ifname", dev)
    rc, out = nm(*listing, "--rescan", "yes", timeout=45)
    if rc != 0:
        # NetworkManager refuses a scan just after another (one at boot, or a join that failed): the list it has.
        rc, out = nm(*listing, "--rescan", "no")
    return parse_scan(out) if rc == 0 else []


def valid_psk(psk):
    """A WPA passphrase: 8 to 63 printable ASCII characters."""
    return 8 <= len(psk) <= 63 and all(" " <= c <= "~" for c in psk)


def keyfile(ssid, psk, key_mgmt="wpa-psk", profile=PROFILE):
    """The network's NetworkManager keyfile. The name is written as its bytes, which no character in it can break out
    of; the passphrase (valid_psk) with the two things a keyfile value reads specially, a backslash and a leading
    space, escaped."""
    name = "".join(f"{b};" for b in ssid.encode())
    secret = psk.replace("\\", "\\\\")
    if secret.startswith(" "):
        secret = "\\s" + secret[1:]
    return f"[connection]\nid={profile}\ntype=wifi\n\n[wifi]\nssid={name}\n\n[wifi-security]\nkey-mgmt={key_mgmt}\npsk={secret}\n"


def remove_profile():
    try:
        os.remove(PROFILE_FILE)
    except FileNotFoundError:
        pass


def join(ssid, psk, key_mgmt):
    # Removed first: an older file would keep its own mode.
    remove_profile()
    fd = os.open(PROFILE_FILE, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write(keyfile(ssid, psk, key_mgmt))
    subprocess.run(("restorecon", PROFILE_FILE), capture_output=True)
    rc, out = nm("connection", "load", PROFILE_FILE)
    if rc == 0:
        rc, out = nm("--wait", str(JOIN_WAIT_S), "connection", "up", PROFILE, timeout=JOIN_WAIT_S + 15)
    if rc != 0:
        print(f"could not join: {out.strip()[:200]}", flush=True)
        # A profile that failed is not left to be retried at each boot with a wrong password.
        nm("connection", "delete", PROFILE)
        remove_profile()
    return rc == 0


def hotspot_up(dev, ssid, password):
    nm("connection", "delete", HOTSPOT)
    rc, out = nm(
        "connection", "add", "type", "wifi", "ifname", dev, "con-name", HOTSPOT, "autoconnect", "no", "ssid", ssid,
        "802-11-wireless.mode", "ap", "802-11-wireless.band", "bg", "ipv4.method", "shared",
        "ipv4.addresses", f"{AP_ADDR}/24", "ipv6.method", "disabled", "wifi-sec.key-mgmt", "wpa-psk", "wifi-sec.psk", password,
        # WPA2 with CCMP only, as `nmcli device wifi hotspot` sets: some drivers refuse the default's TKIP as a hotspot.
        "wifi-sec.proto", "rsn", "wifi-sec.pairwise", "ccmp", "wifi-sec.group", "ccmp",
    )  # fmt: skip
    if rc == 0:
        rc, out = nm("--wait", "30", "connection", "up", HOTSPOT, timeout=45)
    if rc != 0:
        print(f"hotspot failed: {out.strip()[:200]}", flush=True)
    return rc == 0


def qr_svg(text):
    import qrcode  # python3-qrcode; imported here so the tests need only the standard library

    code = qrcode.QRCode(border=3, error_correction=qrcode.constants.ERROR_CORRECT_M)
    code.add_data(text)
    code.make()
    rows = code.get_matrix()
    cells = "".join(f'<rect x="{x}" y="{y}" width="1" height="1"/>' for y, row in enumerate(rows) for x, on in enumerate(row) if on)
    n = len(rows)
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {n} {n}" shape-rendering="crispEdges"><rect width="{n}" height="{n}" fill="#fff"/>{cells}</svg>'


def wifi_qr(ssid, password):
    """The text phones read as "join this network". Our own names and passwords hold none of its special characters."""
    return f"WIFI:T:WPA;S:{ssid};P:{password};;"


STYLE = "body{margin:0;background:#0b0b12;color:#fff;font:18px system-ui,sans-serif}"

PORTAL = """<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>SignForge screen setup</title><style>%s
main{max-width:28rem;margin:0 auto;padding:1.5rem}h1{font-size:1.4rem}label{display:block;padding:.7rem .2rem;border-bottom:1px solid #2a2a3a}
input[type=password],input[type=text]{width:100%%;box-sizing:border-box;font:inherit;padding:.7rem;margin:.5rem 0 1rem;border-radius:.5rem;border:1px solid #555;background:#161622;color:#fff}
button{width:100%%;font:inherit;font-weight:600;padding:.8rem;border:0;border-radius:.5rem;background:#818cf8;color:#0b0b12}
.err{color:#fca5a5}.dim{color:#a5a5b5;font-size:.9rem}</style><main>%s</main>"""


def portal_form(networks, token, error=""):
    if not networks:
        body = "<h1>No Wi-Fi networks found</h1><p>The screen found no network with a password. It looks again every few minutes; for a new list now, move it closer to the router and switch it off and on.</p>"
        return PORTAL % (STYLE, body)
    rows = "".join(
        f'<label><input type="radio" name="ssid" value="{html.escape(n["ssid"], quote=True)}" required> {html.escape(n["ssid"])} <span class="dim">{n["signal"]}%</span></label>'
        for n in networks
    )
    err = f'<p class="err">{html.escape(error)}</p>' if error else ""
    body = (
        f'<h1>Connect this screen to Wi-Fi</h1>{err}<form method="post" action="/join">'
        f'<input type="hidden" name="token" value="{html.escape(token, quote=True)}">{rows}'
        '<p><label style="border:0">Password<input type="password" name="psk" minlength="8" maxlength="63" required autocomplete="off"></label></p>'
        '<button>Connect</button></form><p class="dim">The list was made when this hotspot started. For a network that is missing, switch the screen off and on.</p>'
    )
    return PORTAL % (STYLE, body)


def portal_joining(ssid):
    body = f"<h1>Joining {html.escape(ssid)}</h1><p>This hotspot now closes, so your phone will leave it. Watch the screen: it shows a pairing code when it is connected, or this setup again if the password was wrong.</p>"
    return PORTAL % (STYLE, body)


def choice(body, networks, token):
    """A posted form -> (ssid, psk, key_mgmt), or an error to show. The name must be one that was scanned, and the
    form the one this round served: a page in another tab of the phone can post here, and cannot read the token."""
    try:
        form = parse_qs(body, keep_blank_values=True, max_num_fields=4)
    except ValueError:
        return None, "Pick a network from the list."
    if not token or not hmac.compare_digest(form.get("token", [""])[0].encode(), token.encode()):
        return None, "This page is out of date. Open it again."
    ssid, psk = form.get("ssid", [""])[0], form.get("psk", [""])[0]
    network = next((n for n in networks if n["ssid"] == ssid), None)
    if not network:
        return None, "Pick a network from the list."
    if not valid_psk(psk):
        return None, "A Wi-Fi password is 8 to 63 characters."
    return (ssid, psk, network["key_mgmt"]), ""


class Portal(BaseHTTPRequestHandler):
    """What a phone on the hotspot reaches. Every name resolves here (the hotspot's DNS), so a request for any other
    host is the phone's captive-portal check, and the redirect is what makes it open this page."""

    # A client that stops sending does not hold a thread of a root process.
    timeout = 10

    def page(self, code, text):
        data = text.encode()
        self.send_response(code)
        self.send_header("content-type", "text/html; charset=utf-8")
        self.send_header("content-length", str(len(data)))
        self.send_header("cache-control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.headers.get("Host", "").split(":")[0] != AP_ADDR:
            self.send_response(302)
            self.send_header("location", f"http://{AP_ADDR}/")
            self.send_header("content-length", "0")
            self.end_headers()
            return
        # Not the redirect above: a phone left on the hotspot repeats its captive-portal check, and that is nobody.
        with state_lock:
            networks, token, state["seen"] = list(state["networks"]), state["token"], time.monotonic()
        self.page(200, portal_form(networks, token))

    def do_POST(self):
        try:
            length = int(self.headers.get("content-length", ""))
        except ValueError:
            length = -1
        if self.path != "/join" or not 0 <= length <= MAX_BODY or self.headers.get("Host", "").split(":")[0] != AP_ADDR:
            return self.send_error(400)
        set_state(seen=time.monotonic())
        body = self.rfile.read(length).decode("utf-8", "replace")
        with state_lock:
            networks, token = list(state["networks"]), state["token"]
            picked, error = choice(body, networks, token)
            if picked and not state["open"]:
                picked, error = None, "This hotspot is closing. Join it again in a minute."
            if picked:
                # The first choice of a round is the one joined, and what a second phone is told.
                picked = state["pending"] = state["pending"] or picked
        if not picked:
            return self.page(400, portal_form(networks, token, error))
        self.page(200, portal_joining(picked[0]))

    def log_message(self, *args):
        pass


SCREEN = """<!doctype html><meta charset="utf-8"><title>SignForge setup</title><style>%s
body{height:100vh;display:flex;align-items:center;justify-content:center;font-size:2.2vh;cursor:none}
main{display:flex;gap:6vw;align-items:center;max-width:86vw}.qr{width:34vh;height:34vh;border-radius:1.5vh;overflow:hidden;flex:none}
h1{font-size:4.4vh;margin:0 0 2vh}ol{padding-left:1.2em;line-height:1.7;color:#d5d5e5}b{color:#fff;font-family:ui-monospace,monospace;letter-spacing:.06em}
.err{color:#fca5a5;margin-bottom:2vh}</style><main>%s</main>
<script>const v=%s;setInterval(async()=>{try{const s=await(await fetch('/state')).json();if(s.version!==v)location.reload()}catch{}},2000)</script>"""


def version(s):
    """What the panel's page reloads on. A hash, because a network's name is in it and the page puts this in a script."""
    return hashlib.sha256(f'{s["phase"]}|{s["ssid"]}|{s["error"]}|{s["joining"]}'.encode()).hexdigest()[:16]


def screen_page(s):
    err = f'<div class="err">{html.escape(s["error"])}</div>' if s["error"] else ""
    if s["phase"] == "joining":
        body = f'<div><h1>Joining {html.escape(s["joining"])}</h1><p>This takes up to a minute.</p></div>'
    elif s["phase"] == "starting":
        body = f"<div>{err}<h1>Getting Wi-Fi setup ready</h1><p>This takes a minute or two.</p></div>"
    elif s["phase"] == "failed":
        body = '<div><h1>Wi-Fi setup could not start</h1><p>This screen could not make its setup hotspot. It tries again every minute. Or connect a network cable.</p></div>'
    else:
        body = (
            f'<div class="qr">{qr_svg(wifi_qr(s["ssid"], s["password"]))}</div><div>{err}<h1>Connect this screen to Wi-Fi</h1><ol>'
            "<li>Scan the code with a phone's camera to join this screen's hotspot.</li>"
            f'<li>Or join it by hand: network <b>{html.escape(s["ssid"])}</b>, password <b>{html.escape(s["password"])}</b>.</li>'
            f"<li>A setup page opens on the phone. If it does not, open <b>http://{AP_ADDR}</b> in its browser.</li>"
            "<li>Pick this site's Wi-Fi network and type its password.</li></ol>"
            "<p>Or connect a network cable, and this screen goes on by itself.</p></div>"
        )
    return SCREEN % (STYLE, body, json.dumps(version(s)))


class Screen(BaseHTTPRequestHandler):
    """What the panel shows, on 127.0.0.1 only."""

    def do_GET(self):
        with state_lock:
            s = dict(state)
        if self.path == "/state":
            data, kind = json.dumps({"version": version(s)}).encode(), "application/json"
        else:
            data, kind = screen_page(s).encode(), "text/html; charset=utf-8"
        self.send_response(200)
        self.send_header("content-type", kind)
        self.send_header("content-length", str(len(data)))
        self.send_header("cache-control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *args):
        pass


def serve(addr, port, handler):
    server = ThreadingHTTPServer((addr, port), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def portal_up():
    """The portal on the hotspot's address, or None: the address can lag the hotspot, and a failure here must fail
    the round, not end the program and leave an unpaired screen with no setup."""
    try:
        return serve(AP_ADDR, 80, Portal)
    except OSError as e:
        print(f"portal failed: {e!r}", flush=True)
        return None


def wait_online(seconds):
    for _ in range(seconds):
        if online():
            return True
        time.sleep(1)
    return online()


def set_state(**changes):
    with state_lock:
        state.update(changes)


def setup_round(dev, name, password):
    """One hotspot, until someone picks a network, a cable brings the screen online, or ROUND_S passes. True when the
    screen is online."""
    set_state(phase="starting")
    # This round's list and token are in place, with the round closed, before the portal answers anything.
    set_state(networks=scan(dev), token=secrets.token_urlsafe(16), pending=None, joining="", open=False)
    portal = hotspot_up(dev, name, password) and portal_up()
    if not portal:
        nm("connection", "delete", HOTSPOT)
        set_state(phase="failed")
        return wait_online(RETRY_WAIT_S)
    set_state(phase="hotspot", ssid=name, password=password, open=True)
    print(f"hotspot {name} up, {len(state['networks'])} networks listed", flush=True)
    deadline = time.monotonic() + ROUND_S
    try:
        while True:
            up = online()
            # Decided and closed under the lock a choice and a page request are recorded under: a choice accepted a
            # moment ago is joined, a phone that just asked for the page keeps the round, and none is accepted after.
            with state_lock:
                pending, now = state["pending"], time.monotonic()
                if pending or up or (now > deadline and now - state["seen"] > IDLE_S):
                    state["open"] = False
                    break
            time.sleep(1)
        if pending:
            time.sleep(REPLY_GRACE_S)
    finally:
        portal.shutdown()
        portal.server_close()
        nm("connection", "delete", HOTSPOT)
    if not pending:
        # The radio is free: a network the screen has a profile for can be joined only now.
        set_state(phase="starting")
        return wait_online(RETRY_WAIT_S)
    ssid, psk, key_mgmt = pending
    set_state(phase="joining", joining=ssid, error="")
    if join(ssid, psk, key_mgmt):
        print(f"joined {ssid!r}", flush=True)
        return True
    set_state(error=f'Could not join "{ssid}". Check the password and try again.')
    return False


def main():
    if wait_online(BOOT_WAIT_S):
        return
    # A profile still associating or waiting for its address is not interrupted by the scan and the hotspot.
    for _ in range(CONNECTING_WAIT_S):
        if not connecting():
            break
        time.sleep(1)
    if online():
        return
    # After the wait: a radio can register seconds after NetworkManager starts.
    dev = wifi_device()
    if not dev:
        print("no Wi-Fi radio: nothing to set up", flush=True)
        return
    # One name and password for the boot, so a phone that joined once comes back by itself after a wrong password.
    name = "SignForge-" + "".join(secrets.choice(ALPHABET) for _ in range(4))
    password = "".join(secrets.choice(ALPHABET) for _ in range(12))
    serve("127.0.0.1", SCREEN_PORT, Screen)
    subprocess.run(("systemctl", "start", "--no-block", SCREEN_UNIT), capture_output=True)
    try:
        while not setup_round(dev, name, password):
            pass
    finally:
        # Before this program ends, since the kiosk starts when it does and needs the panel.
        subprocess.run(("systemctl", "stop", SCREEN_UNIT), capture_output=True)


if __name__ == "__main__":
    main()
