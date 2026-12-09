#!/bin/bash
# Builds the Raspberry Pi 4 image: Raspberry Pi OS Lite 64-bit (Trixie) as Raspberry Pi's own pi-gen makes it, with
# stage-signforge on top. From the repository root, after `pnpm build:player`:
#
#   ./device/pi/image/build.sh <version>
#
# It needs Docker on an arm64 Linux host (pi-gen builds natively; Colima on an Apple silicon Mac works) and prints the
# path of signforge-pi-<version>.img.xz. KIOSK_URL is the page the kiosk opens, as for the signage OS image;
# WPA_COUNTRY the Wi-Fi regulatory domain, without which Raspberry Pi OS keeps the radio off.
set -euo pipefail

version=${1:?usage: build.sh <version>}
case "$version" in '' | *[!0-9a-z.-]*) echo "build.sh: the version is lower-case letters, digits, . and -" >&2; exit 1 ;; esac
kiosk_url=${KIOSK_URL:-http://127.0.0.1:8090/index.html?content=https://api.example.com/v1/device}
# One line, and the player on this machine: kiosk.env is read as settings, a line each.
kiosk_url_shape='^http://127\.0\.0\.1:8090/index\.html\?[A-Za-z0-9._~:/?&=%,-]+$'
[[ "$kiosk_url" =~ $kiosk_url_shape ]] || { echo "build.sh: KIOSK_URL is not the player on this machine" >&2; exit 1; }
wpa_country=${WPA_COUNTRY:-US}
# pi-gen's arm64 branch, pinned: a new commit is a new Raspberry Pi OS base, so it is a change made here, on purpose.
pi_gen_ref=c0d2c9f2cffc08bc56850b0a3eb23178f4226e8a

repo=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)
here=$repo/device/pi/image
work=$here/work
[ -f "$repo/dist/player/index.html" ] || { echo "build.sh: no player build in dist/player; run pnpm build:player" >&2; exit 1; }

rm -rf "$work" && mkdir -p "$work"
git -C "$work" init -q pi-gen
git -C "$work/pi-gen" fetch -q --depth 1 https://github.com/RPi-Distro/pi-gen.git "$pi_gen_ref"
git -C "$work/pi-gen" checkout -q FETCH_HEAD
pigen=$work/pi-gen

# Lite is stage2; no Lite image of its own, only this stage's.
touch "$pigen/stage2/SKIP_IMAGES"
cp -a "$here/stage-signforge" "$pigen/"
sub=$pigen/stage-signforge/00-signforge
cp "$repo/device/pi/packages" "$sub/00-packages"
files=$sub/files
mkdir -p "$files/signforge" "$files/lib" "$files/units" "$files/player" "$files/bootc"
# What scripts/deploy-pi.sh copies to ~/signforge, the tests left out, and the units and rule it installs. What root
# runs, tune.sh and wifi_setup.py, goes in lib, for /usr/lib/signforge: the kiosk user owns ~/signforge.
pi=$repo/device/pi
cp "$pi/kiosk.sh" "$pi/bench.sh" "$pi/player-release.pub" "$pi/player-release.floor" "$files/signforge/"
cp "$pi/tune.sh" "$pi/wifi_setup.py" "$files/lib/"
find "$pi" -maxdepth 1 -name '*.py' ! -name 'test_*' ! -name wifi_setup.py -exec cp {} "$files/signforge/" \;
cp "$pi"/*.service "$pi"/*.rules "$files/units/"
# printf, not sed: a SignForge URL carries ? and &. No secret in it: a template frame can read its parent's address.
printf 'KIOSK_URL=%s\n' "$kiosk_url" > "$files/signforge/kiosk.env"
cp -a "$repo/dist/player/." "$files/player/"
rm -rf "$files/player/content"
bootc=$repo/device/bootc/rootfs
for path in usr/share/plymouth/themes/signforge usr/lib/systemd/system/plymouth-quit.service.d etc/plymouth/plymouthd.conf \
  etc/NetworkManager/dnsmasq-shared.d/signforge-setup.conf; do
  mkdir -p "$files/bootc/$(dirname "$path")"
  cp -a "$bootc/$path" "$files/bootc/$path"
done

# The kiosk user is the first user, UID 1000, kept by that name: a screen boots unattended, and pi-gen's rename asks
# for a name on the first boot. pi-gen keeps it only with a password, so it gets one that is never written down, and
# stage-signforge locks it. Admin access is what Raspberry Pi Imager sets when the card is written (README).
cat > "$pigen/config" <<EOF
IMG_NAME=signforge-pi
IMG_FILENAME=signforge-pi-$version
ARCHIVE_FILENAME=signforge-pi-$version
PI_GEN_RELEASE='SignForge $version'
RELEASE=trixie
DEPLOY_COMPRESSION=xz
TARGET_HOSTNAME=signforge
LOCALE_DEFAULT=en_US.UTF-8
KEYBOARD_KEYMAP=us
KEYBOARD_LAYOUT='English (US)'
TIMEZONE_DEFAULT=Etc/UTC
WPA_COUNTRY=$wpa_country
FIRST_USER_NAME=kiosk
FIRST_USER_PASS=$(openssl rand -hex 24)
DISABLE_FIRST_BOOT_USER_RENAME=1
STAGE_LIST='stage0 stage1 stage2 stage-signforge'
EOF

# A container left by a build of this version that failed would stop this one.
container=signforge-pi-gen-$version
docker rm -v "$container" > /dev/null 2>&1 || true
(cd "$pigen" && CONTAINER_NAME=$container ./build-docker.sh)
img=$pigen/deploy/signforge-pi-$version.img.xz
[ -f "$img" ] || { echo "build.sh: pi-gen made no $img" >&2; exit 1; }
mv "$img" "$here/"
echo "$here/signforge-pi-$version.img.xz"
