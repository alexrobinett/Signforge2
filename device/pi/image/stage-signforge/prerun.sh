#!/bin/bash -e
# As pi-gen's own stages: this stage starts from a copy of stage2's root, Raspberry Pi OS Lite.
if [ ! -d "${ROOTFS_DIR}" ]; then
	copy_previous
fi
