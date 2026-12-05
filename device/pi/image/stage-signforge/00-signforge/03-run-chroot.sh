#!/bin/bash
# Runs in the image's root: pi-gen pipes it to bash there, so the line above is not what runs it.
set -eu
user=${FIRST_USER_NAME}
chown -R "${user}:${user}" "/home/${user}/signforge"
# build.sh set a password nobody keeps, only because pi-gen will not skip its first-boot rename without one. Locked,
# no password logs in, and out of sudo, the user that runs Chromium cannot become root; nor through a root unit, whose
# programs are root's, under /usr/lib/signforge.
passwd -l "${user}"
gpasswd -d "${user}" sudo
systemctl enable signforge-player-web signforge-kiosk signforge-supervisor signforge-wifi-setup signforge-first-boot
