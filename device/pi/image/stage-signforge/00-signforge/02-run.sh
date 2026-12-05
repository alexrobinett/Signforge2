#!/bin/bash -e
# A SignForge screen in the image's root, laid out as scripts/deploy-pi.sh lays it out on a Pi, for the image's user.
# build.sh put device/pi's files, the player build, the kiosk URL and the boot splash under files/.
user=${FIRST_USER_NAME}
sf="${ROOTFS_DIR}/home/${user}/signforge"

install -d "${sf}/players/0" "${sf}/content"
cp -a files/signforge/. "${sf}/"
cp -a files/player/. "${sf}/players/0/"
ln -sfn ../../content "${sf}/players/0/content"
ln -sfn players/0 "${sf}/www"
# What root runs, owned by root where the kiosk user cannot rewrite it, as on the signage OS image.
install -d -m 755 "${ROOTFS_DIR}/usr/lib/signforge"
install -m 644 files/lib/* "${ROOTFS_DIR}/usr/lib/signforge/"

# device/pi's units and polkit rule name the user kiosk, the image's (build.sh's FIRST_USER_NAME).
install -m 644 files/units/*.service "${ROOTFS_DIR}/etc/systemd/system/"
install -D -m 644 files/units/signforge-supervisor.rules "${ROOTFS_DIR}/etc/polkit-1/rules.d/50-signforge-supervisor.rules"
install -m 644 files/signforge-first-boot.service "${ROOTFS_DIR}/etc/systemd/system/"

# The signage OS image's splash and the Wi-Fi setup hotspot's DNS and DHCP, from device/bootc/rootfs as they are.
cp -a files/bootc/. "${ROOTFS_DIR}/"

# cmdline.txt is one line. `quiet splash` as on the signage OS image; Raspberry Pi OS's desktop adds
# plymouth.ignore-serial-consoles with them, since a serial console turns Plymouth's graphics off.
cmdline="${ROOTFS_DIR}/boot/firmware/cmdline.txt"
for arg in quiet splash plymouth.ignore-serial-consoles; do
	grep -qw -- "${arg}" "${cmdline}" || sed -i "1s/\$/ ${arg}/" "${cmdline}"
done

# The rig has it, and with it the firmware runs the core and V3D at 550 MHz, not 500, though the kiosk outputs 1080p
# (spike/pi-perf/RESULTS.md, "Linux tuning"). pi-gen's config.txt leaves it out, and ends in [all].
config="${ROOTFS_DIR}/boot/firmware/config.txt"
grep -qx 'hdmi_enable_4kp60=1' "${config}" || echo 'hdmi_enable_4kp60=1' >> "${config}"
