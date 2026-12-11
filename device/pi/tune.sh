#!/bin/sh
# Linux-side tuning of a Pi 4 player. Run once on a provisioned Pi (Raspberry Pi OS Lite 64-bit,
# Trixie), as the kiosk user with sudo, after scripts/deploy-pi.sh has installed the units:
#
#   sh tune.sh              apply (idempotent), then reboot
#   sh tune.sh --overclock  the same, with the ARM at 2.0 GHz (setting 5)
#   sh tune.sh --undo       put every setting back to the Raspberry Pi OS default, then reboot
#
# Each change below was kept because it measured better beyond run-to-run noise on the Pi 400,
# 1080p 60 Hz; the numbers are in spike/pi-perf/RESULTS.md, "Linux tuning". Changes tried and
# rejected are listed there too, with why.
set -eu
undo=false; [ "${1:-}" = "--undo" ] && undo=true
overclock=false; [ "${1:-}" = "--overclock" ] && overclock=true
# A test points this at a directory of fixture copies (device/pi/test_tune.py); on a Pi it is empty.
root=${SIGNFORGE_TUNE_ROOT:-}

# 1. CPU governor: performance. Raspberry Pi OS sets ondemand from a udev rule in
#    raspberrypi-sys-mods (60-ondemand-governor.rules); a rule of the same name in /etc/udev/rules.d
#    replaces it (udev(7)). The kernel's cpufreq.default_governor= is overridden by that rule, so it
#    is not used. ondemand is at a low clock when a fade or a prepare starts after a quiet stretch of
#    play: performance halved the frames dropped during a 600 ms fade (2.4-3.0% to 1.2-1.3%) for
#    about 2 C more (max 57 C, never throttled).
rule=$root/etc/udev/rules.d/60-ondemand-governor.rules
if $undo; then
  sudo rm -f "$rule"
else
  printf '%s\n' "# SignForge (device/pi/tune.sh): performance, not ondemand. Replaces raspberrypi-sys-mods' rule of the same name." \
    'KERNEL=="cpu*", SUBSYSTEM=="cpu", ATTR{cpufreq/scaling_governor}="performance"' | sudo tee "$rule" > /dev/null
fi

# 2. Let the kiosk's login session start without waiting for the network. logind orders every
#    non-system user's session after systemd-user-sessions.service, which upstream orders after
#    network.target, and on Trixie NetworkManager takes 7 to 8 s to reach that (it rewrites its
#    netplan files and reloads systemd four times at boot). The player plays its cached manifest
#    offline, so nothing on the screen needs the network first. The kiosk and supervisor units
#    no longer wait for network-online.target either (see their files). Together: first spot
#    after boot at 23.2-24.1 s from kernel start instead of 37 to 46 s.
unit=$root/etc/systemd/system/systemd-user-sessions.service
if $undo; then
  sudo rm -f "$unit"
else
  sed 's/^After=\(.*\) network\.target\(.*\)$/# SignForge (device\/pi\/tune.sh): not after network.target; the kiosk session waits for this unit.\nAfter=\1\2/' \
    "$root"/usr/lib/systemd/system/systemd-user-sessions.service | sudo tee "$unit" > /dev/null
fi

# 3. cloud-init off after the first boot. Raspberry Pi OS runs it on every boot (it applies the
#    Imager settings in /boot/firmware/user-data and network-config once, on the first), and it sat
#    on the path to sysinit.target for about 2.5 s. Off by the documented kernel parameter rather
#    than /etc/cloud/cloud-init.disabled, so it can be undone by editing cmdline.txt on the boot
#    partition from any computer. Wi-Fi is NetworkManager's own profile by then (/etc/netplan/90-NM-*),
#    so it does not depend on cloud-init. First spot after boot 21.3-21.9 s instead of 23.2-24.1 s.
#    Edits to user-data or network-config on the boot partition no longer take effect while it is off.
boot=$root/boot/firmware
work=$(mktemp); trap 'rm -f "$work"' EXIT
# Replaces a boot file whole with what is on stdin: written beside it, synced, then renamed over it, so a
# power cut or an error leaves the old file or the new one, never part of one. An unchanged file is not written.
put() {
  sudo tee "$1.signforge-new" > /dev/null
  if cmp -s "$1.signforge-new" "$1"; then sudo rm "$1.signforge-new"; else sync; sudo mv "$1.signforge-new" "$1"; fi
}

# 4. A quiet kernel console, and none on the serial port. Every kernel line is otherwise written out
#    at 115200 baud and to the screen while the system starts. Kiosk unit 0.7 s sooner, first spot
#    after boot 22.4-22.8 s instead of 23.2-23.8 s. Errors still reach the screen and everything is
#    in the journal; a serial cable shows nothing until this is undone. Turning off unused services
#    as well (e2scrub_reap, rpi-eeprom-update, udisks2, bluetooth) added nothing.
#    Both are whole tokens anywhere on the line (cmdline.txt is one line). --undo puts back the
#    cmdline.txt saved before the first run, so the consoles come back as they were, in their order.
if $undo; then
  if [ -f "$boot/cmdline.txt.pre-tune" ]; then
    put "$boot/cmdline.txt" < "$boot/cmdline.txt.pre-tune"
    sudo rm "$boot/cmdline.txt.pre-tune"
  fi
else
  [ -f "$boot/cmdline.txt.pre-tune" ] || put "$boot/cmdline.txt.pre-tune" < "$boot/cmdline.txt"
  awk 'NR == 1 {
    for (i = 1; i <= NF; i++) {
      if ($i ~ /^console=serial0(,|$)/) continue
      if ($i == "cloud-init=disabled") nocloud = 1
      if ($i == "quiet") quiet = 1
      line = line (line == "" ? "" : " ") $i
    }
    print line (nocloud ? "" : " cloud-init=disabled") (quiet ? "" : " quiet")
  }' "$boot/cmdline.txt" > "$work"
  put "$boot/cmdline.txt" < "$work"
fi

# 5. ARM overclock, only when asked for: 2.0 GHz instead of 1.8, at over_voltage=6 (1.00 V instead
#    of 0.92 V). Prepares came 5 to 8% sooner (median 238-261 ms against 250-271), Chromium launched
#    0.1 s sooner and fewer prepares ran over 500 ms, for 3.4 C more (max 62.8 C, never throttled).
#    Frames dropped while the next spot loads, the first prepare after a start and boot time did not
#    move. Not the default: it was measured on one Pi 400, whose keyboard is its heat sink, and a
#    bare Pi 4 in an enclosure has to be checked for temperature and stability before it is left on.
#    The GPU is left alone: above 550 MHz v3d_freq hangs the firmware while hdmi_enable_4kp60=1
#    is set (no display), and with that off, 750 MHz made prepares 5 to 10% slower, as the core
#    clock falls to 375 MHz. A run without --overclock takes the block out.
#    Each block starts with [all]: config.txt may end in a conditional section such as [cm4], whose
#    settings a Pi 400 ignores.
#
# 6. 128 MB for the firmware (gpu_mem), not Raspberry Pi OS's 76. The hardware H.264 decoder takes
#    its working memory from there. At 76 MB a stream more than about 1200 lines tall (a 1080x1920
#    portrait clip, inside VIDEO_SPEC) cannot be decoded while another 1080p one is open, as the
#    player does whenever it prepares the next video or crossfades two: the second decoder never
#    gives a frame, and closing it wedges the decoder until a reboot (#763). 128 MB ran four
#    1080x1920 decoders at once. Linux has 52 MB less.
nl=1; [ -n "$(tail -c1 "$boot/config.txt")" ] && nl=0
awk -v overclock="$overclock" -v undo="$undo" -v nl="$nl" '
  # A block, or what an interrupted earlier version of this script left of one: the opening
  # marker, then the block lines up to the closing marker or the first line that is not one of them.
  /^# >>> signforge (overclock|decoder memory)/ { block = 1; next }
  block && /^# <<< signforge (overclock|decoder memory)/ { block = 0; next }
  block && ($0 == "[all]" || $0 == "arm_freq=2000" || $0 == "over_voltage=6" || $0 == "gpu_mem=128") { next }
  { block = 0; line[n++] = $0 }
  END {
    if (undo != "true") {
      line[n++] = "# >>> signforge decoder memory (device/pi/tune.sh, #763)"
      line[n++] = "[all]"; line[n++] = "gpu_mem=128"
      line[n++] = "# <<< signforge decoder memory"
    }
    if (overclock == "true") {
      line[n++] = "# >>> signforge overclock (device/pi/tune.sh --overclock)"
      line[n++] = "[all]"; line[n++] = "arm_freq=2000"; line[n++] = "over_voltage=6"
      line[n++] = "# <<< signforge overclock"
    }
    # The file keeps its ending, final newline or none, so taking the block out gives back what was there.
    for (i = 0; i < n; i++) printf "%s%s", line[i], (i < n - 1 || nl) ? "\n" : ""
  }' "$boot/config.txt" > "$work"
put "$boot/config.txt" < "$work"

sudo systemctl daemon-reload
echo "tuned$($undo && echo ' (undone)'); reboot to apply: sudo systemctl reboot"
