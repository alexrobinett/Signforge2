# The Pi player

What runs on a Raspberry Pi 4 player, and how to set one up: from the Pi image, or by hand. The test rig is a Pi 400 (Pi 4 class, 4 GB) on Raspberry Pi OS Lite 64-bit (Trixie) with Chromium 156, at 1080p 60 Hz. Budgets and every measurement are in [`spike/pi-perf/RESULTS.md`](../../spike/pi-perf/RESULTS.md).

## Services

| Unit | What it does |
| --- | --- |
| `signforge-kiosk` | cage (Wayland kiosk compositor, without `-s`, so a keyboard cannot switch to a login console) running `kiosk.sh`: forces 1080p 60 Hz, then Chromium in kiosk mode on the URL in `~/signforge/kiosk.env` |
| `signforge-player-web` | `player_web.py`: serves `~/signforge/www` on 127.0.0.1:8090, standing in for the CDN: a link to the player build in use, `players/<version>/` (below), followed on each request, every reply `no-store` so Chromium keeps no build in its cache, and `frame-ancestors 'none'` so no page can frame the player |
| `signforge-supervisor` | `supervisor.py`: display power and the screen's credential, on 127.0.0.1:8091. It restarts `signforge-kiosk` when the player has not beaten `POST /alive` for 30 s, or within 120 s of the supervisor's start or a kiosk restart (a kiosk that hangs before its first beat), at most 3 times in a row with no beat between, allowed by the polkit rule `signforge-supervisor.rules` for that unit only. The player beats only after an animation frame while its panel is on and its page visible, so a renderer that runs its timers but draws nothing counts as hung. CEC runs outside the lock the mode check takes, each `cec-ctl` call at most 5 s, and a request that stalls for 10 s is dropped. While the panel is on it reads the output's mode once a minute and sets it back to 1080p 60 Hz when a hotplug or an input switch has brought the panel's own back, but not every minute for a panel that refuses it (see below) |
| `signforge-wifi-setup` | `wifi_setup.py`, once at boot, before the supervisor and the kiosk, on a screen that was never paired and has no network 20 s into its boot: the Wi-Fi setup from a phone, as on the signage OS image (`device/bootc/README.md`, "Setup from a phone"), with `signforge-wifi-setup-screen` showing its page. The Pi image enables it; a Pi set up by hand does not |
| `signforge-first-boot` | the Pi image only: `tune.sh` once, after cloud-init's first boot and any Wi-Fi setup, then a reboot ([The Pi image](#the-pi-image)) |
| `signforge-datad`, `signforge-soak` | development stand-ins: a feed writer and a soak logger (`~/signforge/soak.csv`) |
| `signforge-bootprobe` | measurement only, never enabled by a deploy: records kernel start to first spot (`bench.py boot`) |

**The output's mode during play (#511).** `kiosk.sh` sets 1920x1080 at 60 Hz before Chromium starts, retrying until `wlr-randr` reads it back (#509), since a Pi 4 at 4K drops 14 to 23% of frames. During play the supervisor reads the mode every 60 s with two `wlr-randr` calls (the output's name, then its modes), only while the panel is on (it is off by design otherwise, and setting a mode would turn it back on), and sets it back the same way when it is not `1920x1080@60` (Hz rounded, so 59.94 counts as 60). Each reset is a journal line, `output at 3840x2160@60, not 1920x1080@60: set back`. A panel that refuses it is set 3 times in a row (`MODE_TRIES`), each a line `… set back, still 3840x2160@60`, the third ending `stuck at 3840x2160@60, next try in 60 min`, and from then on once an hour (`MODE_RETRY_S`): 24 lines a day, not 1,440 (#558). `GET /display` reports the last reading, the stuck mode included, and how often a set took since the supervisor started (`"output": {"mode", "resets"}`); the player sends it in its heartbeat, and `get_screen` and `list_screens` show it as `heartbeat.displayOutput`. A Pi that keeps going back to 4K shows a count that keeps rising; one stuck shows its own mode, its count still. No reading (the panel unplugged, or its input switched away) drops the last one, so the heartbeat sends no `output` and `displayOutput` is null until a reading comes back (#692). A check that fails unexpectedly is a journal line `mode check failed (1 in a row): …`, and the reading is dropped until the next good one, so none looks current; one that goes on failing is logged once an hour, not every minute, and `mode check works again, after N that failed` when it does (review of #560); the player watch logs and goes on the same way. `SF_MODE` in the supervisor's environment holds another mode (the N100 rig's `3840x2160@60`). `SF_SIGNAL=off` leaves the video signal alone, so only CEC powers the panel: the signage OS image sets it, since turning the output off crashes its Chromium (`device/bootc/README.md`, "Display power"). `SF_MODE=preferred` holds none, for a device that meets panels of any size, as the signage OS image (`device/bootc`) does: the signal comes on at the panel's preferred mode (`wlr-randr --preferred`), and the check reads and reports the mode but never sets one. The watch's tests run on a development machine against a faked `wlr-randr`: `python3 -m unittest discover -s device/pi -p 'test_*.py'`, which CI runs on every change (`deploy-pi.sh` leaves them out).

**Player updates (#628).** The supervisor pulls player builds itself (`updater.py`), so a player that breaks cannot stop its own fix from arriving.
- **Layout:** `~/signforge/www` is a link to `players/<version>/`. The content the player is sent is `~/signforge/content`, which each version links to as its `content/`, so a release never carries or replaces it. A build `deploy-pi.sh` copies is `players/0`; its first run moves the content out of the old `www/`.
- **Polling:** about every 15 minutes, with jitter, the supervisor asks the API its credential is bound to (`GET <api>/player-release`) for its screen's channel's release.
- **Checks before writing anything:**
  - the manifest's text verifies against `~/signforge/player-release.pub`, the Ed25519 key CI signs with (the contract's test vector, `packages/contract/test/player-release/`, is checked the same way);
  - it is the contract's manifest, within its bounds (64 MiB, 1000 files), in format 1, and asks for no newer supervisor than this one (`SUPERVISOR_LEVEL`);
  - the version is above the floor, and not one rolled back before. The floor is the highest of the version served, the highest that passed its gate here, and `player-release.floor`, which `deploy-pi.sh` copies from `device/pi/` and only ever raises, so a freshly imaged Pi is not offered a release older than the newest when it was set up;
  - the release plays the manifest schema the server compiles.
- **When it installs:** a canary at once; a stable screen while its panel is off, or an hour after the release was first offered, at a random minute of the hour after.
- **Installing:** with room on the disk, it downloads the tarball, no more than its signed size and within 15 minutes, from the bound API only (no redirect is followed), and checks its sha256. It extracts it as the contract states a release tarball: only regular files and directories at release paths, each listed file once with its hash, every one present, each directory a parent of one, nothing under the reserved `content/`; anything else and nothing is kept. Files and directories are synced to disk before the version's directory is renamed into place. An install that fails waits 15 minutes before that release is downloaded again, doubling each time, at most a day; after 6 tries, about 8 hours, it is marked bad as `other` and reported, as a rollback is.
- **Switching:** the gate is saved, synced, before the switch; a supervisor that died between the two finishes the switch at start, or clears the gate if the version is gone. It renames a new `www` link over the old one, which is atomic, and restarts the kiosk. The hung-kiosk watchdog gives the new player the 120 s a start has for its first beat, even while it was retrying a failed restart (#668), and restarts it if it hangs; the gate below judges the release on its own clock all the while, and is checked on every watch. `kiosk.sh` clears Chromium's HTTP cache before it starts it, so no cached build hides the switch.
- **Health gate:** the new player must beat `/alive` with its release number (`SF_PLAYER_RELEASE` at build) within 5 minutes, and with no gap over 30 s for 10 minutes after its first beat. The gate runs on the monotonic clock, as the Pi has no real-time clock, and starts its window again when the supervisor restarts with it open. Otherwise the link goes back, if the version before is still there, and the kiosk restarts; the version is never installed again, and the `/alive` reply names it, so the player reports it on its syncs (`failedRelease`). When an older build went on beating after the switch, the new one never ran: it goes back unmarked and is retried later, counted as a failed install. A rollback records the release bad before it switches back, so a supervisor that dies part way finishes the rollback at start, and never switches to that release again, even over a hand deploy. A reason the player does not know is reported as `other`.
- **Housekeeping:** the version in use and the one before stay; older ones go.
- **Without the key**, `python3-cryptography`, or with anything else the update channel needs failing at start, the supervisor runs as before and the player is updated only by a deploy.
- **Tests:** `test_updater.py`, against a fake API, a test key and fixed clocks, with the contract's test vector; `test_player_web.py` for the headers. `test_tune.py` for `tune.sh`'s edits to `cmdline.txt` and `config.txt`, on fixture copies. `test_wifi_setup.py` for `wifi_setup.py`, Wi-Fi setup from a phone, which only the signage OS image for mini PCs runs so far ([device/bootc](../bootc/README.md#setup-from-a-phone)): `deploy-pi.sh` copies it to a Pi with the other programs, and no unit there starts it.

None of them waits for the network. The player is offline-first and plays its cached manifest without one, and the supervisor listens only on 127.0.0.1.

## The Pi image

A screen can be set up by writing the Pi image to a card: `signforge-pi-<version>.img.xz`. It is Raspberry Pi OS Lite 64-bit (Trixie) as Raspberry Pi builds it, so Raspberry Pi's kernel, firmware, GPU stack and Chromium, with one stage on top, `image/stage-signforge`, that does what the steps by hand below do:
- installs `packages`, and the image's own: Plymouth, and the Wi-Fi setup's `python3-qrcode` and `dnsmasq-base`;
- lays out `~/signforge` as `scripts/deploy-pi.sh` does, for the user `kiosk` (UID 1000): the same programs, units and polkit rule, the player build as `players/0`, the release key and floor, and `kiosk.env` with the kiosk URL;
- installs what root runs, `wifi_setup.py` and `tune.sh`, in `/usr/lib/signforge`, owned by root: `kiosk` owns `~/signforge`, and must not be able to rewrite a program root runs;
- enables the three services, the Wi-Fi setup and `signforge-first-boot`;
- adds the signage OS image's boot splash, the same files from `device/bootc/rootfs`, with `quiet splash plymouth.ignore-serial-consoles` in `cmdline.txt`.

`kiosk` has a locked password and is not in `sudo`. pi-gen's first-boot rename, which asks for a user name on the screen, is off: a screen boots unattended.

**Getting it.** The `Pi image` workflow (`.github/workflows/pi-image.yml`, docs/ci.md, "Pi image") builds it on every pull request that changes `device/pi/`, and by hand from Actions, "Pi image", "Run workflow" (or `gh workflow run pi-image.yml --ref <branch>`). Each run keeps the image as its artifact `signforge-pi-ci-<run number>` for 3 days: download it from the run's page, or with `gh run download <run id>`. It is not released anywhere. Its kiosk URL is the repository variable `SIGNFORGE_KIOSK_URL`, or else the placeholder, whose API is `api.example.com` and pairs with none.

**Writing a card.** In Raspberry Pi Imager, choose "Use custom" and the `.img.xz`. Its OS customisation is the site's own: a user with an SSH key for access, the Wi-Fi network and country, the host name (`signforge` otherwise) and the time zone (UTC otherwise). The image holds none of them, nor any secret, so one file serves every site. With no customisation the screen still pairs and plays, and sets its Wi-Fi up from a phone, but nobody can log in to it.

**The first boot.** cloud-init applies Imager's settings; an unpaired screen with no network offers the Wi-Fi setup; then `signforge-first-boot` runs `tune.sh` and reboots, once. The first boot is untuned, as a Pi set up by hand is before its reboot; every later boot is tuned, with cloud-init off.

**OS updates.** A Pi stays on the image it was written with: the supervisor updates its player, and nothing updates the OS. A newer image means writing the card again, which loses its pairing.

**Building it** needs Docker on arm64 Linux, since pi-gen builds natively only. Colima on an Apple silicon Mac works. From the repository root:

```sh
pnpm install && pnpm build:player
KIOSK_URL='http://127.0.0.1:8090/index.html?content=https://<api-host>/v1/device' ./device/pi/image/build.sh dev
```

It fetches pi-gen at the commit pinned in `image/build.sh` and prints the image's path. A new pi-gen commit is a new Raspberry Pi OS base, so it changes only there. The packages come from Raspberry Pi's and Debian's archives as they are on the day, so two builds of one commit can differ. `sudo ./device/pi/image/check.sh <image>` then checks it loop-mounted on Linux, without booting it: the units run as `kiosk`, the root units run and read nothing under `/home` and only root can write `/usr/lib/signforge`, cage allows no VT switching, the polkit rule names `kiosk`, nothing names `alex`, the services are enabled, `kiosk`'s password is locked and it has no sudo, and the boot settings and player build are in place. CI runs the same check.

**Not yet tested on a Pi.** No image has booted on real hardware yet: it is checked only loop-mounted (above). Before it is called ready it must be booted and measured on the rig, since it is not the Pi everything here was measured on. What differs from the rig, set up by hand:
- **Chromium and the kernel** are the archive's on the day of the build: in a build on 2026-11-28, Chromium 156.0.8078.114 and kernel 6.18.60. The rig runs Chromium 156 too, its exact version and kernel not recorded here. Run the stress playlist (`bench.sh`) and the transitions (`isolate.py`) on it.
- **The boot**: Plymouth in the initramfs, `quiet splash plymouth.ignore-serial-consoles`, and the kiosk ordered after `plymouth-quit.service`. Measure kernel start to first spot (`bench.py boot`) against the rig's 21 to 22 s, and see that the splash hands over to cage with no text and no hang.
- **The Wi-Fi setup** is enabled. On a paired screen its unit is skipped; on an unpaired one with no network it holds the kiosk for 20 s first. Not yet run on a Pi's radio or with a phone.
- **The first boot** reboots once, after `tune.sh`. Not yet tried with and without Imager's customisation.
- **The user** is `kiosk`, with no sudo.
- **The defaults** are pi-gen's with SignForge's config: `en_US.UTF-8`, a US keyboard, UTC, Wi-Fi country `US` (`WPA_COUNTRY` to `build.sh`), until Imager sets them.
- **`hdmi_enable_4kp60=1`** is added to `config.txt`, as on the rig; Raspberry Pi OS's own leaves it out. Check `vcgencmd measure_clock v3d` reads 550 MHz.
- **Not in it**: the soak logger and the boot probe are installed, as by `deploy-pi.sh`, but not enabled; the opt-in ARM overclock is not applied.

## Setting up a Pi by hand

The test rig was set up this way, before the image. A Pi set up by hand runs what the image runs, less the boot splash, the Wi-Fi setup and the first-boot unit, as the user in `PI`: `device/pi`'s units and polkit rule name `kiosk`, and `deploy-pi.sh` installs them for `PI`'s user.

1. Flash Raspberry Pi OS Lite 64-bit with Raspberry Pi Imager (user, Wi-Fi and ssh set there) and boot it once.
2. Install the packages in `packages`: from a checkout, `ssh <user>@<host> sudo apt install -y $(sed 's/#.*//' device/pi/packages)`.
3. From a checkout: `pnpm build && PI=<user>@<host> sh scripts/deploy-pi.sh`. It copies the player, these scripts and the units (and `wifi_setup.py` to `/usr/lib/signforge`, owned by root, for the Wi-Fi setup's unit, which it does not enable), and enables and starts the services. Put the kiosk URL in `~/signforge/kiosk.env` (the cloud demo's is `kiosk.env.cloud`).
4. On the Pi: `sh ~/signforge/tune.sh`, then `sudo systemctl reboot`. It is idempotent, and `sh tune.sh --undo` reverts it. Each setting has a comment saying what it does and what it measured:
   - CPU governor `performance` instead of `ondemand`, through a udev rule. Frames dropped during a 600 ms fade halved, for about 2 C.
   - `systemd-user-sessions.service` no longer waits for `network.target`. logind holds every login session, the kiosk's included, until that unit has run.
   - cloud-init off after the first boot (`cloud-init=disabled` in `cmdline.txt`).
   - A quiet kernel console, and none on the serial port (`quiet`, no `console=serial0`). The first spot after boot comes 0.8 to 0.9 s sooner. A serial cable shows nothing until it is undone.
   - 128 MB for the firmware (`gpu_mem=128` in `config.txt`), not 76. The hardware H.264 decoder works in it, and at 76 MB a 1080x1920 portrait clip can't be decoded beside another 1080p video: the player holds two whenever it prepares the next video or crossfades, and the second one wedges the decoder until a reboot (#763). Not a speed-up: undoing it brings that back.

   Together with the unit ordering, the first spot after boot comes 22 to 23 s after the kernel starts, against 37 to 46 s before.

   `sh tune.sh --overclock` also runs the ARM at 2.0 GHz instead of 1.8 (`arm_freq=2000`, `over_voltage=6`). Prepares come 5 to 8% sooner for 3.4 C more; frames dropped while the next spot loads and boot time do not change. It is not the default: it was measured on one Pi 400, so check temperature (`vcgencmd measure_temp`, `get_throttled`) on a bare Pi 4 in its enclosure before leaving it on. Do not overclock the GPU: with `hdmi_enable_4kp60=1`, any `v3d_freq` above 550 leaves the screen dark, and with it off, 750 MHz measured slower.
5. A portrait screen: add `rotate=90` to the kiosk URL for a panel turned anticlockwise, or `rotate=270` for one turned clockwise (`rotate=90` turns the picture clockwise, putting its top on the output's right edge, as `wlr-randr --transform 90` does) and leave the output untransformed. Don't turn it with `wlr-randr --transform`: then cage draws every changed frame again instead of scanning Chromium's out, and a crossfade drops about a fifth of its frames (RESULTS.md, A portrait crossfade, #709). Video plays as well turned by `rotate=` as in landscape (#725). A 1080x1920 portrait clip needs `tune.sh`'s 128 MB `gpu_mem` (step 4): without it, it wedges the hardware decoder until a reboot (#763).

Kept, each for a measured reason given in RESULTS.md: `hdmi_enable_4kp60=1` (it also runs the GPU at 550 MHz rather than 500; the rig has it, Raspberry Pi OS's own `config.txt` has not, and the image adds it), and as Raspberry Pi OS ships them, the 512 MB CMA pool, zram swap, the persistent journal and the apt and man-db timers.

## Measuring

- `isolate.py <secs> <transition> <spots>`: one spot or a few, frames split by phase. The transition is `cut`, `crossfade` or `fade` (500 ms), `fade<ms>`, or `<ms>` for a crossfade that long; anything else is refused with the usage text. A spot asked for that never played (an id the manifest lacks) is listed as NOT PLAYED. Each spot starts cold (HTTP cache and the player origin's storage cleared), and its prepares while measured are printed after its numbers. `SF_PLAYER=<page url>` measures another build served beside the deployed one, for comparing builds on one Pi (the feed-image bench, `packages/cli/bench/feed-images/`, serves its own).
- `bench.sh <label> [runs] [restarts]` drives `bench.py`. It runs the whole stress playlist (alternating cut and fade 600, 290 s each, on a freshly started Chromium) and then kiosk restarts (launch, first prepare, first spot). Results go to `bench-<label>.txt`.
- `bench.py boot`, run by `signforge-bootprobe.service` from early boot, stamps `/proc/uptime`. The wall clock can't be used: the Pi has no real-time clock, so it jumps when NTP first syncs, often after Chromium has started.
- Pitfalls:
  - Copy the player with `rsync --checksum`.
  - A build measured beside the deployed one goes under the version served, `~/signforge/players/<version>/<dir>/` (reached at `/<dir>/`), and goes with it at the next deploy or update.
  - Clear the HTTP cache and bypass the service worker before measuring a new build (`bench.py` does both).
  - Stop `signforge-soak` while measuring, because it zeroes the frame counters every minute.
  - Measure portrait as a portrait screen runs: the output untransformed and `&rotate=90` on the spot spec. Portrait rows in RESULTS.md before #709 turned the output, so they include cage's pass.
- One user at a time: `sh pi-lock.sh take|status|release`. It locks the rig named in `SF_PI` (`user@host`); the N100 test rig takes the same lock with its own `SF_PI`. How to use it is in [`device/n100/README.md`](../n100/README.md).
