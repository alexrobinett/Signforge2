#!/bin/bash
# Builds the unattended USB installer for the signage OS: [IMAGE=<image>] ./build-iso.sh
# The ISO it makes erases every disk in the machine it boots on. With WIFI_SSID and WIFI_PSK it also carries that
# network's password, to the device and to anyone holding the stick.
set -euo pipefail

pubkey_file=${SSH_PUBKEY_FILE:-$HOME/.ssh/id_ed25519.pub}
timezone=${TIMEZONE:-UTC}
dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

# Unset, the stable channel device-os.yml publishes for this checkout's GitHub repository: ghcr.io/<its owner>/signforge-os.
image=${IMAGE:-}
if [ -z "$image" ]; then
  origin=$(git -C "$dir" remote get-url origin 2>/dev/null || true)
  if [[ ! $origin =~ github\.com[:/]([^/]+)/ ]]; then
    echo "build-iso.sh: origin is not a GitHub repository; set IMAGE to the signage OS image to install" >&2
    exit 1
  fi
  image="ghcr.io/${BASH_REMATCH[1],,}/signforge-os:stable"
fi

if [ ! -f "$pubkey_file" ]; then
  echo "build-iso.sh: no SSH public key at $pubkey_file; set SSH_PUBKEY_FILE" >&2
  exit 1
fi
pubkey=$(<"$pubkey_file")
# It goes into a TOML string as it is.
case "$pubkey" in
  *[\\\"$'\n']*)
    echo "build-iso.sh: the SSH public key cannot hold a backslash, a double quote or a newline" >&2
    exit 1
    ;;
esac

wifi_profile=
if [ -n "${WIFI_SSID:-}" ]; then
  if [ -z "${WIFI_PSK:-}" ]; then
    echo "build-iso.sh: WIFI_SSID is set, so WIFI_PSK must be too" >&2
    exit 1
  fi
  # The profile goes into a TOML string as it is, and these three characters would break it; so would the backslash a
  # keyfile needs before a password's leading space.
  case "$WIFI_SSID$WIFI_PSK" in
    *[\\\"$'\n']*)
      echo "build-iso.sh: WIFI_SSID and WIFI_PSK cannot hold a backslash, a double quote or a newline" >&2
      exit 1
      ;;
  esac
  case "$WIFI_PSK" in " "*) echo "build-iso.sh: WIFI_PSK cannot start with a space" >&2; exit 1 ;; esac
  # The keyfile is the one Wi-Fi setup writes (device/pi/wifi_setup.py), with its check of the password.
  # In the environment, not the arguments, which other users of this machine can read.
  if ! keyfile=$(PYTHONPATH="$dir/../pi" WIFI_SSID=$WIFI_SSID WIFI_PSK=$WIFI_PSK python3 -c 'import os, sys, wifi_setup as w
ssid, psk = os.environ["WIFI_SSID"], os.environ["WIFI_PSK"]
sys.exit("build-iso.sh: WIFI_PSK must be 8 to 63 printable ASCII characters") if not w.valid_psk(psk) else print(w.keyfile(ssid, psk, profile="signforge-wifi"), end="")'); then
    exit 1
  fi
  wifi_profile="%post --erroronfail
install -m 600 /dev/stdin /etc/NetworkManager/system-connections/signforge-wifi.nmconnection <<'NM'
$keyfile
NM
restorecon /etc/NetworkManager/system-connections/signforge-wifi.nmconnection
%end"
fi

config=$(mktemp)
trap 'rm -f "$config"' EXIT
template=$(<"$dir/config.toml")
# The replacements are quoted so that bash does not read an & in them as the matched text.
template=${template//@SSH_PUBKEY@/"$pubkey"}
template=${template//@TIMEZONE@/"$timezone"}
printf '%s\n' "${template//@WIFI_PROFILE@/"$wifi_profile"}" > "$config"

mkdir -p "$dir/output"
sudo podman pull "$image"
# The host's network: podman's own may have no way out, and the builder fetches packages.
sudo podman run --rm --privileged --pull=newer --network=host \
  --security-opt label=type:unconfined_t \
  -v "$config":/config.toml:ro \
  -v "$dir/output":/output \
  -v /var/lib/containers/storage:/var/lib/containers/storage \
  quay.io/centos-bootc/bootc-image-builder:latest \
  --type anaconda-iso --rootfs xfs "$image"

echo "$dir/output/bootiso/install.iso"
