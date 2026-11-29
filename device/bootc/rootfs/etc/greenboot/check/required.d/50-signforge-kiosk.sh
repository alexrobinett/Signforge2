#!/bin/bash
# Greenboot's required check: on a new deployment, the network is up, player-web serves the player, and the kiosk runs
# without crashing. Not the supervisor: playback never depends on it.
#
# Greenboot reboots on a failed check on any boot, not only the first after an update, and after
# GREENBOOT_MAX_BOOT_ATTEMPTS grub boots the other deployment (seen in a VM: a screen switched on with its network down
# rebooted every minute). So this judges a deployment once. One that has passed, or that has no other deployment to go
# back to, is not checked again: a reboot would not mend it, and a rollback would swap a working OS for an older one.
set -u

unit=signforge-kiosk.service
# Wi-Fi setup is waiting for a person at an unpaired screen: its hotspot is up, so there is no network and no kiosk by
# design, and the deployment is judged at a later boot, not rolled back. The hotspot, not the unit alone: setup that
# cannot raise one (a radio's driver broken by this deployment) is a failure to roll back from.
waiting_for_a_person() {
  [ "$(systemctl is-active signforge-wifi-setup.service)" = activating ] || return 1
  # 150 s: after a wrong password the hotspot is down while setup tries the network, scans and raises it again.
  for _ in $(seq 150); do
    # Up, not on its way up, and with its page on the panel: the person needs the code to use it.
    nmcli -t -f NAME,STATE connection show --active | grep -qx signforge-setup:activated &&
      systemctl is-active --quiet signforge-wifi-setup-screen.service && return 0
    sleep 1
  done
  return 1
}

proven=/var/lib/signforge/proven-deployments

if ! status=$(bootc status --format=json); then
  echo "50-signforge-kiosk: bootc status failed" >&2
  exit 1
fi
# With no digest, an empty line in the proven list would match every later deployment.
if ! digest=$(jq -er '.status.booted.image.imageDigest' <<<"$status") || [[ $digest != sha256:* ]]; then
  echo "50-signforge-kiosk: bootc status gives no image digest" >&2
  exit 1
fi

if grep -qxF "$digest" "$proven" 2>/dev/null; then
  exit 0
fi

if [ "$(jq -r '.status.rollback | type' <<<"$status")" != null ]; then
  # The player plays offline, but a deployment that cannot reach the network could never be updated off.
  if ! nm-online --quiet --timeout=60; then
    waiting_for_a_person && exit 0
    echo "50-signforge-kiosk: no network within 60 s" >&2
    exit 1
  fi

  # The healthcheck unit is not ordered after these, so wait for them.
  for _ in $(seq 60); do
    curl -fs -o /dev/null http://127.0.0.1:8090/index.html && break
    sleep 1
  done
  if ! curl -fsS -o /dev/null http://127.0.0.1:8090/index.html; then
    echo "50-signforge-kiosk: signforge-player-web.service does not serve the player within 60 s" >&2
    exit 1
  fi

  for _ in $(seq 120); do
    systemctl is-active --quiet "$unit" && break
    sleep 1
  done
  if ! systemctl is-active --quiet "$unit"; then
    waiting_for_a_person && exit 0
    echo "50-signforge-kiosk: $unit not active within 120 s" >&2
    exit 1
  fi

  # A crash loop reads as active between restarts, and Chromium exiting takes cage with it, so the restart count must
  # hold still too.
  restarts=$(systemctl show -P NRestarts "$unit")
  sleep 15
  if ! systemctl is-active --quiet "$unit" || [ "$(systemctl show -P NRestarts "$unit")" != "$restarts" ]; then
    echo "50-signforge-kiosk: $unit restarted or stopped within 15 s (restarts were $restarts)" >&2
    exit 1
  fi
fi

mkdir -p "${proven%/*}"
echo "$digest" >> "$proven"
