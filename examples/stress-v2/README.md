# Stress v2: the torture playlist

`examples/stress` was made to find the Pi 4's limits; an N100 plays every spot of it at 4K with 0.00% dropped. This playlist is real signage at its heaviest, only what a customer can publish today, to tell x86 mini PCs apart (the Pi 4, a Celeron N5100 stick, an Intel N100) at 1080p and 4K, landscape and portrait. Where a box runs out is the job of the capacity ladder ([`spike/stress-v2`](../../spike/stress-v2/README.md)); how a box holds up over hours is `spike/stress-v2/soak.py`.

## What plays

20 spots, 5 s each (6 s for the two that require it), crossfading over 600 ms, so the next spot is always being prepared while the one on screen animates, and two spots are on screen in every fade. One brand kit (`brand.json`: night navy, teal and coral, Archivo and Inter) and the Night look wherever a template has looks.

- **Video into video:** three 1080p30 H.264 clips (aurora, ember, bloom), two of them back to back, so two decoders run through that fade. Portrait has its own 1080x1920 clips.
- **Stage motion:** four C-Store Promo 1.5.1 spots (Stage: the products rise as heroes, the price stamps down).
- **Photos:** photo promos, an announcement and an info frame on 4K photos, and two 4K stills.
- **Live data that changes while it plays:** headlines (news), the weather (its code cycles through clear, rain, snow and storm, which the template draws), an info frame with a news crawl, a menu board of market prices, a room status and an agenda on bookings around now. `live-data.py` writes new snapshots every 20 s; the player reads static content's data once a minute.
- **Clocks:** a countdown ticking minutes, the info frame's clock.

`portrait/` is the same playlist on a portrait screen: its own `screen.json` and `schedule.json`, the rest linked.

## What the server's rules keep out

Two of the brief's asks are not publishable, so they are in the ladder instead, which no server checks:

- **4K, 60 fps, HEVC and AV1 video.** The video spec (`VIDEO_SPEC` in `packages/contract`, checked by `@signforge/media-check` on upload and by `sf build`) takes H.264 only, at most 1920x1080, 30 fps and 10 Mbit/s, 8-bit 4:2:0. The playlist's clips are at that limit (8 Mbit/s). The ladder's video wall plays H.264, HEVC and AV1 at 4K30 and 4K60, and 10-bit HDR10.
- **4K stills.** Every image is shipped at the size that covers the screen box (`SCREEN_BOX`, `coverSize`): a 3840x2160 photo reaches a landscape screen as 1920x1080, whatever the panel. The ladder's photo cards decode the 4K files.

Changing either is a contract change, its own decision.

## Media

The media is not in git: the videos are large and the photos are third-party (picsum.photos, the Unsplash licence, the same photos as `examples/stress`). The videos and two of the stills are made here from ffmpeg's own sources (gradients, a Mandelbrot zoom, a cellular automaton): no third-party footage.

```sh
sh scripts/stress-v2-media.sh              # fetch the canonical set (release stress-v2-media-v1) into media/, checked against media.sha256
sh scripts/stress-v2-media.sh --generate   # make a new set (ffmpeg with libx264, libx265, libsvtav1, libvpx)
```

The release holds two tarballs: this playlist's media (about 51 MB) and the ladder's (about 280 MB). To make a new version: generate, `tar -czf stress-v2-content.tar.gz -C examples/stress-v2/media .` and the same for `spike/stress-v2/ladder/media` (`stress-v2-ladder.tar.gz`), write each `media.sha256` with `shasum -a 256 *` in its media directory, create a release with both tarballs, and set `release=` in the script.

## Build and play

```sh
sh scripts/stress-v2-media.sh
pnpm build:player
node_modules/.bin/tsx packages/cli/src/sf.ts build examples/stress-v2 --out dist/stress-v2
node_modules/.bin/tsx packages/cli/src/sf.ts build examples/stress-v2/portrait --out dist/stress-v2-portrait
python3 examples/stress-v2/live-data.py dist/stress-v2 &      # and dist/stress-v2-portrait
```

Locally, serve a directory holding the player build and the content beside it (`python3 -c "import sys; sys.path.insert(0, 'device/pi'); import player_web; player_web.server('<dir>').serve_forever()"`) and open `http://127.0.0.1:8090/index.html?debug=1&hud=0&content=./stress-v2`.

## How to run it on a device

The content goes in the device's content directory, beside what it was sent, and the player loads it from there: `http://127.0.0.1:8090/index.html?debug=1&hud=0&content=./content/stress-v2`. Take the device lock first (`device/pi/pi-lock.sh`), and hold `signforge-soak` (it zeroes the frame counters every minute) and `signforge-supervisor` (its mode watch sets the output back to its own mode, 4K60 on the N100 rig, and its watchdog restarts a kiosk whose page stops beating) off for the run: mask them, since a kiosk restart starts the supervisor again (`spike/stress-v2/README.md`, How to run). Undo it when done.

| | Copy the content to | Start the live data | Load it |
| --- | --- | --- | --- |
| **Pi** (`device/pi/README.md`) | `rsync -a --checksum dist/stress-v2/ <pi>:signforge/content/stress-v2/` | `python3 live-data.py ~/signforge/content/stress-v2 &` on the Pi | `soak.py --url …` or `isolate.py`, below |
| **N100 rig** (`device/n100/README.md`) | the same, to `signforge-n100`. `deploy-n100.sh` deletes what is not in `dist/content`: copy again after a deploy | the same | the same |
| **MeLE** (bootc OS, `device/bootc/README.md`) | as root: `rsync -a dist/stress-v2/ root@<mele>:/var/home/kiosk/signforge/content/stress-v2/`, then `chown -R kiosk:kiosk` it | `python3 live-data.py /var/home/kiosk/signforge/content/stress-v2 &` as root | from a Mac, below |

To measure: `spike/stress-v2/soak.py` (any box; from a Mac through a tunnel) plays it for hours and logs drops, temperatures and clocks. On a Pi or the N100, `device/pi/isolate.py` measures spots alone (it needs `python3-websocket`, which the MeLE lacks). On the MeLE, CDP is off: add `--remote-debugging-port=9222` to `CHROMIUM_EXTRA_FLAGS` in `/etc/signage/config.env`, restart the kiosk, and from a Mac run `ssh -L 9222:127.0.0.1:9222 root@<mele>` before the tools. Take the flag out afterwards. Portrait: rotate the output (`wlr-randr --transform 90`, `device/n100/README.md` step 4) and play `stress-v2-portrait`.
