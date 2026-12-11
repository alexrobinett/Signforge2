# The signage OS image

An immutable x86_64 OS for a mini PC that is a SignForge screen. It is a Fedora bootc 44 image: it boots into cage and Chromium in kiosk mode, updates A/B in a nightly window, rolls back by itself when a new deployment is unhealthy, and installs unattended from a USB stick.

It runs a SignForge screen as a Raspberry Pi does (`device/pi`), with the Pi's own programs, copied in unchanged: the player is served on the device and plays offline-first, and the device supervisor beside it holds the screen's credential, restarts a hung kiosk, powers the panel and installs signed player builds. What differs from a Pi is the OS around them, and the output's mode (see [The output's mode](#the-outputs-mode)).

Fedora 44 has no `mesa-va-drivers`: its VA drivers are in `mesa-dri-drivers`, and the image adds RPM Fusion's `mesa-va-drivers-freeworld` for the codecs Fedora leaves out, and `intel-media-driver` from RPM Fusion nonfree.

The first target is the MeLE PCG02 Pro stick (Celeron N5100, 8 GB, 128 GB eMMC). Its graphics decode H.264, HEVC and VP9 in hardware and not AV1, so give it no AV1 video. The image was first installed on one on 2026-12-01. Its performance on the template set is in [`spike/pi-perf/RESULTS.md`](../../spike/pi-perf/RESULTS.md#the-template-set-on-the-mele-stick-2026-12-02): at 1080p60 every template is within the Pi's budgets, and at 4K60 every one but Weather's rain in landscape, which drops about 1.4% because the GPU is at its limit.

## What runs

| Unit | What it is |
| --- | --- |
| `signforge-player-web` | `player_web.py`: serves `~/signforge/www`, the player build in use, on 127.0.0.1:8090, every reply `no-store` and `frame-ancestors 'none'` |
| `signforge-supervisor` | `supervisor.py`: the device supervisor on 127.0.0.1:8091 (device/pi/README.md): the credential, the watchdog that restarts the kiosk when the player stops beating (polkit lets it restart that unit and nothing else), display power (over CEC only, see [Display power](#display-power)), the output's mode, and player updates (`updater.py`) |
| `signforge-kiosk` | cage and Chromium on tty1, opening `KIOSK_URL`: the player on 127.0.0.1:8090. cage is built from its 0.3.1 release with `cage-hdr.patch`, for [HDR](#hdr) |
| `signforge-wifi-setup` | `wifi_setup.py`, once at boot, before the supervisor and the kiosk, only on a screen that was never paired: [Wi-Fi setup from a phone](#setup-from-a-phone) |

The first three run as the user `kiosk` (UID 1000); `signforge-wifi-setup` runs as root, for NetworkManager's profiles and port 80, and is the one root service that reads what another device sends. None of the three waits for the network: the player plays the content it has until the network comes back. Their logs: `journalctl -u signforge-supervisor` and so on.

## The boot screen

The image boots behind a splash: the SignForge logo on black, an eighth of the screen's height, drawn by Plymouth from the boot image's first second until cage takes the display. The kernel arguments `quiet splash` keep kernel and service text off the screen, and the kiosk's own messages go to the journal.

To change the logo, edit `rootfs/usr/share/plymouth/themes/signforge/logo.svg` and render it beside itself, `rsvg-convert -h 320 logo.svg -o logo.png`; Plymouth draws the PNG. The SVG holds no text, since the renderer has no fonts: its letters are paths. `signforge.script` there sets the size and the background. The build runs `dracut` after the copy, so the boot image holds the new file.

Three things stay as they are:

- **The firmware's logo**, before the OS starts, belongs to the machine's maker and cannot be set from the image.
- **GRUB** shows its menu for a second and a line of text, "Booting 'Fedora Linux 44'". bootc owns that file, and the menu is how a person picks the previous deployment by hand.
- **Between the logo and the player's first frame** the screen is black for a second or two, while Chromium starts.

The boot image leaves out the `nouveau`, `amdgpu` and `radeon` drivers (`usr/lib/dracut/dracut.conf.d/50-signforge.conf`): the splash would otherwise bring them and 150 MB of their firmware into it. A machine with one of those GPUs loads its driver from the root filesystem, later in the boot; none has been tried.

## The layout

The programs and the player build are in the image, under `/usr`, and change only with it:

```
/usr/lib/signforge/          supervisor.py, updater.py, player_web.py, wifi_setup.py, player-release.pub, player-release.floor
/usr/libexec/signforge/cage  the kiosk's compositor, cage with cage-hdr.patch
/usr/share/signforge/player/ the player build the image was made with; its content is a link to ~/signforge/content
```

The screen's state is in the kiosk user's home, `/var/home/kiosk`, which bootc never replaces, on an update or a rollback. `~/signforge` is laid out as on a Pi; tmpfiles (`usr/lib/tmpfiles.d/signforge-kiosk.conf`) makes it at boot:

```
~/signforge/
  device.credential      the screen's credential, the API it is bound to and that server's release key if it named one (mode 0600), written at pairing
  supervisor.token       the token the player must send the supervisor, made on its first start
  www -> players/<n>     the build player-web serves; made only when missing, then switched by the updater
  players/
    0 -> /usr/share/signforge/player   the image's build, made at each boot
    <n>/                 a signed release the updater installed, its content linked to ../../content
    state.json           the updater's state
  content/               the content the player is sent
  player-release.pub, player-release.floor -> /usr/lib/signforge/…, made at each boot
```

The fixed UID keeps all of it owned by the kiosk user across deployments. Chromium's profile, with the content the player caches, is also under `/var/home/kiosk`.

## The URL and the pairing

`KIOSK_URL`, in `/etc/signage/config.env`, is the player on this machine, with the device API it pairs with and syncs from:

```
http://127.0.0.1:8090/index.html?content=https://<api-host>/v1/device
```

Build the image with it (see [Building it](#building-it)). Without it the image opens a placeholder whose API is `https://api.example.com/v1/device`. Put no secret in the URL: a template frame can read its parent's address.

For a portrait screen, add `&rotate=90` to `KIOSK_URL` (`&rotate=270` for a panel turned clockwise) and leave the output untransformed: a turned output costs cage a redraw of every frame, and crossfades drop (#709).

On its first start the screen shows a pairing code. A member of the org types it into the CMS's Screens page, and the screen is paired: the player hands its credential to the supervisor, which keeps it in `~/signforge/device.credential`, so it stays paired across reboots, OS updates and rollbacks. A screen whose credential the server revokes wipes what it was sent and shows a new code.

To change the URL on one device, over SSH as root:

```sh
vi /etc/signage/config.env      # the KIOSK_URL line at the end
systemctl restart signforge-kiosk
```

`/etc` is kept across updates, with local edits merged.

## The output's mode

A Pi holds its output at 1920x1080 60 Hz. A mini PC meets panels of any size, so this image sets `SF_MODE=preferred` in `/etc/signage/config.env`: the signal comes on at the panel's preferred mode, and the supervisor reads and reports the mode once a minute (`"output"` in `GET /display`, the screen's heartbeat) but never sets one. To hold a mode instead, set `SF_MODE=3840x2160@60` (4K60, say) and `systemctl restart signforge-supervisor`: the supervisor then sets it whenever the panel brings its own back, as on a Pi. cage still starts at the panel's preferred mode, so the mode held is set at the supervisor's first check, within a minute.

## HDR

The kiosk can drive a panel in HDR10: set `CAGE_HDR=1` in `/etc/signage/config.env` and `systemctl restart signforge-kiosk`. Off by default.

Stock cage drives every output in SDR: it never turns on wlroots' colour management, so Chromium sees an SDR screen and tone-maps HDR video down. `cage-hdr.patch` adds what sway 1.12 does for HDR10:
- on wlroots' Vulkan renderer, it offers the Wayland colour-management protocol (`wp_color_manager_v1`), through which Chromium describes its surfaces' colour (the default renderer cannot convert colour, so cage offers it only with `CAGE_HDR=1`);
- with `CAGE_HDR=1`, on an output whose EDID takes BT.2020 and PQ, it renders 10-bit and sets the output's image description to HDR10, which sends the panel the HDR metadata and the BT.2020 colorimetry;
- HDR needs wlroots' Vulkan renderer, so `CAGE_HDR=1` selects it; a machine without Vulkan stays SDR on the default renderer, and a panel without HDR10 stays SDR.

With it on, Chromium reports `(dynamic-range: high)`, 30-bit colour and the P3 gamut; with it off it reports an SDR screen and sRGB. On the MeLE (N5100) with an LG UltraGear+ 4K, the connector runs `BT2020_RGB`. At 4K60 HDMI 2.0 has no room for 10 bits, so the link is 8-bit PQ; at 1080p it is 10-bit.

**It costs.** The Vulkan renderer composites in more work than the default one, and HDR adds the colour conversion. Capacity ladder (`spike/stress-v2`) on the MeLE, 2026-12-02:

| Output | Photo cards | H.264 1080p60 tiles |
| --- | --- | --- |
| 4K, SDR (default renderer) | 16 | 6 |
| 4K, Vulkan, SDR | 4 | 4 |
| 4K, HDR | 2 | 0 |
| 1080p, SDR (default renderer) | ≥64 | ≥9 |
| 1080p, HDR | 16 | 6 |

So on N100-class machines pair `CAGE_HDR=1` with `SF_MODE=1920x1080@60`: HDR at 1080p draws what SDR does at 4K. The mode the supervisor sets keeps the output in HDR.

`(video-dynamic-range: high)` stays false in Chromium 158 with it on; whether HDR video then plays as HDR or is tone-mapped onto the HDR page is not checked yet. HDR content cannot be published today either: the video spec takes 8-bit H.264 only (`spike/stress-v2/README.md`, HDR).

## Display power

Outside a screen's display hours the player stops drawing and asks the supervisor to power the panel down. On a Pi the supervisor does it two ways, over CEC and by turning the video signal off. This image sets `SF_SIGNAL=off` in `/etc/signage/config.env`, so it uses CEC alone: the panel goes to standby when it has CEC and the machine has a CEC device (`/dev/cec0`), and otherwise stays on, showing black.

The reason was seen in a VM with this image (cage 0.3.1, Chromium 158): turning cage's one output off (`wlr-randr --off`) crashes Chromium (SIGTRAP in `WaylandToplevelWindow::SetWindowGeometry`), twice out of two. The kiosk restarts, cage brings the output back on, and the player asks for it off again. cage 0.3.1 has no output power management (`wlopm` is refused), so there is no other way to drop the signal yet. Remove the line to use the signal again once that is fixed (#651).

## Player updates and OS updates

The two arrive separately.
- **Player updates** come through the supervisor, as on a Pi: about every 15 minutes it asks the API its credential is bound to for its channel's release, checks the build against the release key in the image, or the one its server pinned at pairing, installs it into `~/signforge/players/<n>` (`players/pinned-<n>` under the pinned key) and switches `www` to it, and goes back if the new player does not beat (device/pi/updater.py). A screen takes no release at or below that key's floor, the image's `player-release.floor` among the image key's. Unpaired, it goes back to the newest image-key build and deletes the pinned key's (device/pi/README.md, "Two keys"). The image's own build stays as `players/0`, the way back when no release is left.
- **OS updates** replace `/usr`, the programs and the image's player build included, in the nightly window (below). An update with a newer player build reaches the screen only when it serves `players/0`: one on a release keeps it.

## Files

Everything under `rootfs/` is copied into the image at the same path.

```
device/bootc/
  Containerfile          the image
  cage-hdr.patch         cage's HDR10 output and colour management, applied to its 0.3.1 release (see HDR)
  config.toml            the installer's kickstart (build-iso.sh fills in the SSH key, time zone and Wi-Fi)
  build-iso.sh           builds the USB installer
  rootfs/
    etc/signage/config.env                                       KIOSK_URL, SF_MODE, SF_SIGNAL, CAGE_HDR and CHROMIUM_EXTRA_FLAGS
    etc/pam.d/signforge-kiosk                                    the kiosk's session: a logind seat, no login stack
    etc/greenboot/check/required.d/50-signforge-kiosk.sh         the health check
    etc/ssh/sshd_config.d/10-signforge.conf                      keys only
    usr/lib/systemd/system/signforge-kiosk.service               cage + Chromium on tty1
    usr/lib/systemd/system/signforge-player-web.service          the player on 127.0.0.1:8090
    usr/lib/systemd/system/signforge-supervisor.service          the device supervisor on 127.0.0.1:8091
    usr/lib/systemd/system/signforge-wifi-setup.service          Wi-Fi setup from a phone, on an unpaired screen with no network
    usr/lib/systemd/system/signforge-wifi-setup-screen.service   its page on the panel
    etc/NetworkManager/dnsmasq-shared.d/signforge-setup.conf     the setup hotspot's DNS
    usr/lib/systemd/system/bootc-fetch-apply-updates.timer.d/    the update window
    usr/lib/sysusers.d/signforge-kiosk.conf                      the kiosk user, UID 1000
    usr/lib/tmpfiles.d/signforge-kiosk.conf                      its home, /var/home/kiosk, and ~/signforge
    usr/lib/bootc/kargs.d/10-signforge.toml                      consoleblank=0 quiet splash
    usr/lib/dracut/dracut.conf.d/50-signforge.conf               GPU drivers the boot image leaves out
    usr/lib/systemd/system/plymouth-quit.service.d/              the splash stays up until cage draws
    usr/share/plymouth/themes/signforge/                         the boot splash: the logo and its script
    etc/plymouth/plymouthd.conf                                  the splash's theme
    usr/share/polkit-1/rules.d/50-signforge-supervisor.rules     the supervisor may restart the kiosk, nothing else
```

The supervisor, the updater, the player server, the Wi-Fi setup, the release key and the floor are not under `rootfs/`: the build copies them from `device/pi`. The player build comes from `dist/player`. `.github/workflows/device-os.yml` builds and publishes the image (docs/ci.md, "Device OS image").

## Building it

From the repository root, the player first:

```sh
pnpm install && pnpm build:player
podman build --build-arg KIOSK_URL='http://127.0.0.1:8090/index.html?content=https://<api-host>/v1/device' \
  --build-context pi=device/pi --build-context player=dist/player \
  -t signforge-os:dev -f device/bootc/Containerfile device/bootc
```

The build ends with `bootc container lint`. On an arm64 Mac, where Docker runs x86_64 under emulation, that step fails with "Function not implemented": build on x86_64 Linux, as CI does. CI builds with the repository secret `SIGNFORGE_KIOSK_URL` when it is set.

## The update window

`bootc-fetch-apply-updates.timer` runs `bootc upgrade --apply`, which reboots into a new deployment when there is one. The image replaces the stock schedule (an hour after boot, then every 8 hours) with 03:00 local time, give or take 30 minutes. A screen that was off at 03:00 does not catch up when it is switched on: it waits for the next night.

To move the window on a device, add a higher-numbered drop-in, `/etc/systemd/system/bootc-fetch-apply-updates.timer.d/20-window.conf`:

```ini
[Timer]
OnCalendar=
OnCalendar=*-*-* 05:30:00
```

then `systemctl daemon-reload`. The window is local time, so set the zone too: `timedatectl set-timezone Europe/London`. The installer sets it from `TIMEZONE`.

## Health check and rollback

greenboot runs `50-signforge-kiosk.sh` on each boot. It judges a deployment once, on its first boots after an update. The supervisor is not part of it: playback never depends on it. It fails when:
- the network is not up within 60 s (`nm-online`, over Ethernet or Wi-Fi);
- `signforge-player-web.service` does not serve the player (`http://127.0.0.1:8090/index.html`) within 60 s;
- `signforge-kiosk.service` is not active within 120 s;
- the kiosk restarts or stops in the 15 s after that. Chromium exiting takes cage with it, and a crash loop reads as active between restarts.

One exception: while [Wi-Fi setup](#setup-from-a-phone) has its hotspot up, with its page on the panel, and waits for a person, there is no network and no kiosk by design. The check then passes without recording the deployment, which is judged at a later boot. It gives setup 150 s to get there, the time a wrong password keeps the hotspot down; setup that cannot raise its hotspot fails the check.

A failure reboots. After 3 more failed boots (`GREENBOOT_MAX_BOOT_ATTEMPTS` in `/etc/greenboot/greenboot.conf`) grub boots the previous deployment, and greenboot makes that the default. In a VM a broken kiosk was back on the previous deployment about two minutes after the update's reboot.

A deployment that passes is written to `/var/lib/signforge/proven-deployments` and is not checked again; nor is one with no other deployment to go back to, as on a new install. greenboot reboots on a failed check on any boot, update or not, so without this a screen switched on while its network is down would reboot every minute and then fall back to an older OS.

An update applied while the site's network is down fails the check and rolls back. The device stays on its tag, so the timer tries the same image again the next night, and a broken image on that tag costs those reboots every night until a good one is pushed.

- `bootc status` shows the booted, staged and rollback deployments.
- `bootc rollback`, then a reboot, goes back by hand.
- `journalctl -u greenboot-healthcheck` shows what the check said.

## Channels

CI pushes every build to `ghcr.io/<repository owner>/signforge-os:canary` and promotes a tested one to `:stable`. Each build is scanned for vulnerabilities, a promotion fails while the image has a critical with a fix in a Fedora package, and both tags are scanned weekly (docs/ci.md, "Image scan"). Move a device between them with:

```sh
sudo bootc switch ghcr.io/<repository owner>/signforge-os:canary   # or :stable
```

then reboot, or add `--apply` to reboot at once. The nightly timer follows whichever tag the device is on.

The GHCR package must be public, or each device needs a pull secret in `/etc/ostree/auth.json` (a `podman login` auth file).

## The USB installer

**The installer erases every disk in the machine it boots on, without asking.** Keep it away from any computer that is not about to become a screen.

On an x86_64 Linux machine with podman whose CPU has AVX2 (x86-64-v3): the builder is built for it, and dies with "CPU does not support x86-64-v3" on one without, the MeLE's N5100 among them, so a screen cannot build its own installer.

```sh
SSH_PUBKEY_FILE=~/.ssh/id_ed25519.pub TIMEZONE=America/New_York \
  WIFI_SSID='Shop Floor' WIFI_PSK='…' ./device/bootc/build-iso.sh
```

`IMAGE` defaults to `ghcr.io/<owner>/signforge-os:stable`, with `<owner>` the owner of the checkout's GitHub `origin`, where `device-os.yml` publishes; `SSH_PUBKEY_FILE` to `~/.ssh/id_ed25519.pub` and `TIMEZONE` to `UTC`. `WIFI_SSID` and `WIFI_PSK` are optional; see [Wi-Fi](#wi-fi). It prints the ISO's path, `device/bootc/output/bootiso/install.iso`. Write it to a stick:

```sh
sudo dd if=device/bootc/output/bootiso/install.iso of=/dev/sdX bs=4M status=progress oflag=sync
```

The machine boots it, partitions the disk (GPT, XFS, no swap, no separate `/home`), installs the image, names the machine, locks root's password, puts the key in root's `authorized_keys`, and reboots into the kiosk. **Pull the stick out when it reboots**: a USB stick is not ejected, and a machine that boots USB first would install again. SSH in as root with that key. The install itself needs no network: the image is on the stick.

The machine's name is `signforge-` and the last six hex digits of its first wired port's MAC address, or of a Wi-Fi card's when it has no wired port: `signforge-3a9f12`, say. It stays the same when the machine is installed again, and a router's lease list shows it beside that address. The installer writes it to `/etc/hostname`; `hostnamectl hostname <name>` changes it.

Getting a machine to boot the installer can take a detour. The MeLE ignored a `BootNext` set from Linux, and F7, its boot menu, did nothing with Fast Boot on; it booted the installer, written to an SD card, from the GRUB of the OS already on it, chainloading the card's `EFI/BOOT/BOOTX64.EFI`. A machine still on Windows boots it with Shift+Restart, then "Use a device". The installer does not erase the card or stick it booted from.

## Wi-Fi

The image has NetworkManager's Wi-Fi support and Intel's Wi-Fi firmware beside the Realtek, MediaTek, Atheros and Broadcom firmware of the base image. A wired port needs nothing: NetworkManager runs DHCP on it.

With `WIFI_SSID` and `WIFI_PSK` set, `build-iso.sh` has the installer write a WPA profile to `/etc/NetworkManager/system-connections/signforge-wifi.nmconnection` (root only), and the screen joins that network on its first boot. **That ISO holds the network's password in plain text**, as does the device: treat the stick as the password. The image on GHCR never holds it. Neither value can contain a backslash, a double quote or a newline, and the password is 8 to 63 printable ASCII characters that do not start with a space. The profile is WPA2's (`wpa-psk`): a network that is WPA3 only is not joined by it, and the screen falls to [setup from a phone](#setup-from-a-phone). The profile has not been tried on a device yet.

### Setup from a phone

A screen that has never been paired, and has no network 20 s into its boot, sets its Wi-Fi up with a phone and no app (`signforge-wifi-setup.service`, `device/pi/wifi_setup.py`):

1. The screen scans for networks, then turns its radio into a hotspot, `SignForge-XXXX`, and shows a QR code that joins a phone to it. The hotspot's password is made at each boot and shown on the panel.
2. The phone's "sign in to network" page opens on the screen's setup page (or the person opens `http://10.42.0.1`), which lists the networks the screen found.
3. The person picks one and types its password. The hotspot closes, and the screen joins that network.
4. Joined, the player starts and shows its pairing code. Not joined, the hotspot and the QR code come back with the reason.

A cable plugged in at any point ends the setup. Setup writes a profile of its own, `signforge-wifi-chosen.nmconnection`, and leaves the installer's alone: a wrong password typed at the screen does not cost it the network it was installed with.

- **A paired screen never shows it**, whatever its network does: it plays what it holds. To move a paired screen to another network, use `nmcli` over SSH.
- **The list is made when the hotspot starts**: one radio cannot scan while it is a hotspot. For a network that is missing, switch the screen off and on.
- **Only networks with a WPA password are listed.** Not open ones (theirs is usually a sign-in page, which a screen cannot pass), 802.1X, or hidden ones. A WPA3-only network is joined with SAE, which has not been tried.
- **A network the screen already has a profile for** (the installer's) is joined without a person when it appears late: every 10 minutes with nobody using it, the hotspot goes down for a minute so the radio can join, and comes back with a new list.
- **What it does not keep out.** The hotspot is WPA2 with its password on a panel, and the page is plain HTTP. Someone in radio range who reads the panel, or who records the phone joining and breaks the 12-character password offline, can read the site's Wi-Fi password as the phone sends it; a hotspot of the same name and password can ask for it. WPA3 on the hotspot would stop the first two (#655). Set a screen up where that matters with a cable, or with the installer's profile.
- **What the phone sends** is used in two places: the network must be one the screen scanned, and the password goes into NetworkManager's keyfile, escaped, never onto a command line. The form carries a token made for that hotspot, so a page in another tab of the phone cannot post a choice.

It has run in a VM with virtual radios (the kernel's `mac80211_hwsim`): a phone stand-in got an address, had its captive-portal check redirected, was refused a network that was not listed and a short password, saw the hotspot come back after a wrong password, and the screen joined with the right one. A deployment still being judged is not rolled back while the setup hotspot is up and waiting for a person: the health check leaves it for a later boot. Setup that cannot raise its hotspot is not waiting, and fails the check. It has not run on a real radio or with a real phone yet.

Or over SSH, on a screen that is on a cable: `nmcli device wifi connect '<ssid>' password '<password>'`.

## Testing in a VM

With QEMU/KVM and OVMF on Linux. Build a disk image with the same builder:

```sh
sudo podman run --rm --privileged --pull=newer --security-opt label=type:unconfined_t \
  -v ./vm.toml:/config.toml:ro -v ./output:/output -v /var/lib/containers/storage:/var/lib/containers/storage \
  quay.io/centos-bootc/bootc-image-builder:latest --type qcow2 --rootfs xfs <image>
```

`vm.toml` gives a login, for example a `[[customizations.user]]` with `name = "root"` and your `key`. Boot it:

```sh
qemu-system-x86_64 -enable-kvm -machine q35 -cpu host -m 4G -bios /usr/share/edk2/ovmf/OVMF_CODE.fd \
  -device virtio-vga-gl -display gtk,gl=on \
  -drive file=output/qcow2/disk.qcow2,if=virtio \
  -nic user,model=virtio-net-pci,hostfwd=tcp::2222-:22
```

To try the installer, make a blank disk (`qemu-img create -f qcow2 blank.qcow2 120G`, the size of a real screen's: autopart lays out a small disk differently) and boot the ISO with it (`-drive file=blank.qcow2,if=virtio -cdrom output/bootiso/install.iso`).

To prove rollback, build an image whose kiosk is broken (an `ExecStart` that exits, say), push it, and on the VM `bootc switch --apply` to it. Each boot fails the check and reboots; after the fourth, grub boots the previous deployment and `bootc status` shows it booted.

## Checking video decode

A VM has no Intel iGPU, so this needs real hardware. Over SSH as root:

```sh
vainfo --display drm --device /dev/dri/renderD128
```

It should list `VAEntrypointVLD` for H.264, HEVC and VP9 (and AV1 on newer Intel graphics than the N5100's). Then, in Chromium:
1. Add `--remote-debugging-port=9222` to `CHROMIUM_EXTRA_FLAGS` and restart the kiosk.
2. Forward the port: `ssh -L 9222:127.0.0.1:9222 root@<device>`, and open `http://localhost:9222` in a local Chromium.
3. `chrome://gpu` should say "Video Decode: Hardware accelerated".
4. Play a 4K60 clip; `chrome://media-internals` should show `VaapiVideoDecoder` for it.

Take the flag out again afterwards.
