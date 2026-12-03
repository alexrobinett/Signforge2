"""Shell on the device: here, or over ssh from a Mac, on one ssh connection kept open (ControlMaster) for the run."""
import subprocess

# The output's mode as the compositor has it, the way the supervisor reads it (device/pi/supervisor.py, wayland()):
# the kiosk's Wayland socket in its runtime directory (the N100 rig's is /tmp/signforge-runtime), then wlr-randr's
# current mode. Root reaches the kiosk user's socket too, as on the MeLE. A socket left by a compositor that has gone
# answers nothing, so the first socket that answers wins.
MODE_SH = r"""
for rd in /tmp/signforge-runtime /run/user/*; do
  for s in "$rd"/wayland-[0-9]; do
    [ -S "$s" ] || continue
    m=$(XDG_RUNTIME_DIR=$rd WAYLAND_DISPLAY=${s##*/} wlr-randr 2>/dev/null | awk '/current/ {print "mode", $1 "@" $3; exit}')
    [ -n "$m" ] && echo "$m" && exit 0
  done
done
"""

# The services that spoil a run: the supervisor restarts a kiosk whose page does not beat and sets the output's mode
# back, and the old soak logger zeroes the frame counters. The kiosk unit Wants= the supervisor, so a kiosk restart
# starts it again unless it is masked.
SPOILERS = ("signforge-supervisor", "signforge-soak")
HOLD_OFF = f"systemctl mask --runtime {' '.join(SPOILERS)} && systemctl stop {' '.join(SPOILERS)}"


def spoilers_running(ssh=None):
    """The SPOILERS active on the device; none where there is no systemd (a desktop reference run)."""
    out, _ = run_sh(f"systemctl is-active {' '.join(SPOILERS)} 2>/dev/null", ssh)
    return [s for s, state in zip(SPOILERS, out.split()) if state == "active"]


def parse_mode(text):
    """`1920x1080@60.000000` from the mode script's line, or None."""
    for line in text.splitlines():
        if line.startswith("mode "):
            return line.split()[1]
    return None


def run_sh(script, ssh=None, timeout=30):
    """(stdout, error): the script's output, and why it failed, if it did. Never raises."""
    if ssh:
        # Not the temp dir: macOS's is so long that the socket path passes the 104-byte limit and ssh refuses it.
        ctl = "~/.ssh/sf-stress-%C"
        cmd = ["ssh", "-o", "BatchMode=yes", "-o", "ControlMaster=auto", "-o", f"ControlPath={ctl}", "-o", "ControlPersist=120", ssh, "sh", "-s"]
    else:
        cmd = ["sh", "-s"]
    try:
        r = subprocess.run(cmd, input=script, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        return "", f"{'ssh ' + ssh if ssh else 'sh'} timed out after {timeout} s"
    except OSError as e:
        return "", str(e)
    # ssh exits 255 for its own failures; a script's last command may exit non-zero with the output still good.
    return r.stdout, (f"ssh {ssh}: {r.stderr.strip()[:200]}" if ssh and r.returncode == 255 else None)
