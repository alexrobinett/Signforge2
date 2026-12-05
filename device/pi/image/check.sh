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
# Root's units (no User=) run and read nothing the kiosk user can rewrite: nothing under /home, and what they run from
# /usr/lib/signforge is root's alone.
mapfile -t root_units < <(grep -L '^User=' "${units[@]}")
echo "root's units: $(basename -a "${root_units[@]}" | tr '\n' ' ')"
home=$(grep -HE '^(Exec[A-Za-z]*|EnvironmentFile)=.*/home/' "${root_units[@]}" || true)
echo "root's units naming /home: ${home:-none}"
check "no root unit runs or reads a file under /home" test -z "$home"
lib=$root/usr/lib/signforge
check "wifi_setup.py and tune.sh are in /usr/lib/signforge" test -f "$lib/wifi_setup.py" -a -f "$lib/tune.sh"
writable=$(find "$lib" \( ! -uid 0 -o ! -gid 0 -o -perm /022 \) -print 2>&1 || true)
echo "in /usr/lib/signforge, not root's alone: ${writable:-none}"
check "only root can write /usr/lib/signforge" test -z "$writable"
# cage's -s allows VT switching: a keyboard at a public screen would reach a login console.
cages=$(grep -h '^ExecStart=[^ ]*/cage ' "${units[@]}" | sed 's/ -- .*//')
echo "cage: $(echo "$cages" | tr '\n' ' ')"
check "two units start cage" test "$(echo "$cages" | wc -l)" = 2
check "no cage allows VT switching (-s)" test -z "$(echo "$cages" | grep -E ' -[a-z]*s' || true)"
rule=$root/etc/polkit-1/rules.d/50-signforge-supervisor.rules
check "the polkit rule names kiosk" grep -q 'subject.user === "kiosk"' "$rule"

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
