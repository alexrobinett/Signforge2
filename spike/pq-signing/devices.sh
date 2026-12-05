#!/bin/sh
# The Python checks on real screens: verify.py, and old_supervisor.py against the updater the screen actually runs, in a
# temporary directory that is removed after. Nothing on the screen is changed. Set either or both:
#   PI=<user>@<pi host>        a Pi on Raspberry Pi OS Trixie, its updater at ~/signforge/updater.py
#   BOOTC=root@<screen host>   a screen on the signage OS (device/bootc), its updater at /usr/lib/signforge/updater.py
#
#   PI=... BOOTC=... sh spike/pq-signing/devices.sh
set -eu
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
out=$(mktemp -d)
jq -j .manifest "$repo/packages/contract/test/player-release/vector.json" > "$out/manifest.json"
sh "$here/sign.sh" "$out" > /dev/null
run() {
  host=$1
  updater=$2
  echo "### $(ssh -o BatchMode=yes "$host" 'grep PRETTY_NAME /etc/os-release | cut -d= -f2')"
  ssh -o BatchMode=yes "$host" "d=\$(mktemp -d) && trap 'rm -rf \$d' EXIT && tar -C \$d -xf - && cd \$d &&
    python3 -I spike/pq-signing/verify.py out && python3 -I spike/pq-signing/old_supervisor.py out $updater" < "$out/bundle.tar"
}
# One directory laid out as the repository is, so the scripts find the keys where they look, and the signed release.
mkdir "$out/bundle"
COPYFILE_DISABLE=1 tar --no-xattrs -C "$repo" -cf - spike/pq-signing/keys spike/pq-signing/verify.py spike/pq-signing/old_supervisor.py \
  packages/contract/test/player-release/test-only.pub.pem | tar -C "$out/bundle" -xf -
mkdir "$out/bundle/out"
cp "$out/manifest.json" "$out/signature" "$out/mldsa65-signature" "$out/bundle/out/"
COPYFILE_DISABLE=1 tar --no-xattrs -C "$out/bundle" -cf "$out/bundle.tar" .
if [ -n "${PI:-}" ]; then run "$PI" '~/signforge/updater.py'; fi
if [ -n "${BOOTC:-}" ]; then run "$BOOTC" /usr/lib/signforge/updater.py; fi
rm -rf "$out"
