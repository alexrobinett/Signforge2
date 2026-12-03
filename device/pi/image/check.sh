#!/bin/bash
# Checks a built Pi image without booting it: mounts its partitions read only from a loop device and looks at what
# stage-signforge made. As root, on Linux:
#
#   sudo ./device/pi/image/check.sh device/pi/image/signforge-pi-<version>.img.xz
#
# Prints one line per check and exits 1 when any fails.
set -euo pipefail

img=${1:?usage: check.sh <signforge-pi-version.img.xz>}
work=$(mktemp -d)
raw=$work/image.img
root=$work/root
boot=$work/boot
dev=
cleanup() {
	umount "$boot" 2> /dev/null || true
	umount "$root" 2> /dev/null || true
	[ -z "$dev" ] || losetup -d "$dev"
	rm -rf "$work"
}
trap cleanup EXIT

xz -dc "$img" > "$raw"
dev=$(losetup --show -rPf "$raw")
mkdir "$root" "$boot"
mount -o ro "${dev}p2" "$root"
mount -o ro "${dev}p1" "$boot"

failed=0
check() {
	local what=$1
	shift
	if "$@"; then echo "ok:   $what"; else echo "FAIL: $what"; failed=1; fi
}

units=("$root"/etc/systemd/system/signforge-*.service)
users_of_units() { grep -h '^User=' "${units[@]}" | sort -u | tr '\n' ' '; }
echo "units: $(cd "$root/etc/systemd/system" && echo signforge-*.service)"
echo "their users: $(users_of_units)"
check "every unit with a User= runs as kiosk" test "$(users_of_units)" = "User=kiosk "
rule=$root/etc/polkit-1/rules.d/50-signforge-supervisor.rules
check "the polkit rule names kiosk" grep -q 'subject.user === "kiosk"' "$rule"

# Everywhere stage-signforge writes, and the account files. Not apt's lists: Debian's package descriptions name people.
alex=$(cd "$root" && grep -rlIw --exclude-dir=lists alex etc home boot usr/share/plymouth/themes/signforge usr/lib/systemd/system var/lib || true)
echo "files naming alex: ${alex:-none}"
check "no file names alex" test -z "$alex"
check "no /home/alex" test ! -e "$root/home/alex"

wants() { test -L "$root/etc/systemd/system/$1.wants/$2.service"; }
for unit in signforge-player-web signforge-kiosk signforge-supervisor signforge-wifi-setup; do
	check "$unit enabled (multi-user.target)" wants multi-user.target "$unit"
done
check "signforge-first-boot enabled (cloud-init.target)" wants cloud-init.target signforge-first-boot

hash=$(awk -F: '$1 == "kiosk" { print $2 }' "$root/etc/shadow")
check "kiosk's password is locked" test "${hash:0:1}" = "!"
groups=$(awk -F: '{ n = split($4, m, ","); for (i = 1; i <= n; i++) if (m[i] == "kiosk") print $1 }' "$root/etc/group" | tr '\n' ' ')
echo "kiosk's groups: $groups"
not_in_sudo() { [[ " $groups" != *" sudo "* ]]; }
check "kiosk is not in sudo" not_in_sudo
sudoers=$(grep -rlw kiosk "$root/etc/sudoers" "$root/etc/sudoers.d" || true)
check "no sudoers file names kiosk" test -z "$sudoers"

echo "cmdline.txt: $(cat "$boot/cmdline.txt")"
check "cmdline.txt has quiet splash plymouth.ignore-serial-consoles" \
	grep -q 'quiet splash plymouth.ignore-serial-consoles' "$boot/cmdline.txt"
check "config.txt has hdmi_enable_4kp60=1" grep -qx 'hdmi_enable_4kp60=1' "$boot/config.txt"
check "kiosk.env has the kiosk URL" grep -q '^KIOSK_URL=http' "$root/home/kiosk/signforge/kiosk.env"
check "the player build is players/0" test -f "$root/home/kiosk/signforge/players/0/index.html"
check "www links to players/0" test "$(readlink "$root/home/kiosk/signforge/www")" = players/0
echo "chromium: $(awk '/^Package: / { p = $2 } p == "chromium" && /^Version: / { print $2 }' "$root/var/lib/dpkg/status")"
echo "kernels: $(cd "$root/lib/modules" && echo *)"

exit "$failed"
