# Stress v2: the capacity ladder, the HDR probe and the thermal soak

A spike, not a shipped template. Three tools that tell x86 mini PCs apart where `examples/stress` cannot, all run over CDP with the standard library alone (`cdp.py`), on the device or from a Mac through `ssh -L 9222:127.0.0.1:9222`.

| File | What it is |
| --- | --- |
| `ladder/index.html`, `ladder/ladder.js` | The ladder page: one track at a time adds load in steps, with a HUD whose step number reads across a room |
| `ladder/verdict.js` | How frames are counted and when a step holds, as pure functions the page loads: `node --test spike/stress-v2/ladder/` (`reels.test.mjs` checks the HEVC probe against the reels, once the media is fetched) |
| `ladder.py` | Climbs every track on the kiosk's page and prints a score per track, for the output mode it runs in |
| `soak.py` | Plays the torture playlist (`examples/stress-v2`) for hours and logs drops, temperatures, clocks and Chromium's memory |
| `cdp.py` | A DevTools client with no `websocket` module, which the MeLE's OS and a stock Mac do not have |
| `host.py` | The device's shell, here or over one ssh connection kept open (ControlMaster), and its output mode (`wlr-randr`) |
| `test_soak.py`, `test_ladder.py`, `test_host.py` | `soak.py`'s sensors and verdicts on recorded Pi and x86 output, `ladder.py`'s scores and decoders, the check for services that spoil a run: `python3 -m unittest discover -s spike/stress-v2 -p 'test_*.py'` |

## The ladder

Each step builds its scene, lets it settle for 4 s (the new load's entrance plays then), and measures for 10 s. It counts frames as the player does (`packages/player/src/main.ts`, the frame monitor: the display's interval is the median of the first 120 frames, taken on the idle page before the track draws, so a track too heavy to draw at the display's rate cannot set a slower one; a frame `d` ms after the last misses `round(d / interval) - 1`). A step holds (`ladder/verdict.js`) when:
- the frames cover at least 95% of the window: a hidden page or a stalled renderer draws none, and none dropped is no pass;
- at most 1% are dropped and none is over 50 ms;
- on a video or HDR step, the decoders drop at most 1% (`getVideoPlaybackQuality`) and deliver at least 95% of the frames their streams hold (tiles × fps × seconds);
- the WebGL context or the WebGPU device was not lost, and WebGPU raised no error.

**Throttled is not dropped.** With two or more videos slower than the display (30 fps on 60 Hz), Chromium runs the whole page at the videos' rate, CSS animations too: on the MeLE, 1 video gave 60 rAF/s and 2 or 3 gave 30. Counted at the display's interval that reads as 50% dropped. A step with two or more videos is **throttled** when at most 1% of each window's frames come sooner than the content's interval and the decoders delivered every frame: none dropped, and at most one per video per window short of the streams' frames. Its frames are then counted at the content's interval, so a missed 30 fps frame still fails it, and `throttled` keeps the rate and the display's own count. A page that draws at the display's rate some of the time (36 fps on 60 Hz) is dropping, not throttled, and so is one video at half rate. `ladder.py` prints such a step as throttled, and every score says so: the step it started at, or on the HDR track each throttled step. 60 fps video drawn at 30 is a drop. The throttling matters beyond the ladder: a playlist with two 30 fps videos on screen animates at 30 fps.

A step that misses is measured once more (not on the HDR track, nor with `--all`, which measure each step once) and judged on both windows pooled, so a one-off hiccup is diluted but a second window never passes a step alone. A track stops at its first failure, and **its score is the last step that held**, "≥" when it held the top step. Each step records the screen as the page sees it and the output's mode from `wlr-randr`, read on the device or, from a Mac, over `--ssh`: a supervisor that sets the mode back (the N100 rig's holds 4K) turns a "1080p" run into 4K without a word otherwise. `ladder.jsonl` keeps each run's options (settle, measure, `--all`, `--size`). `ladder.py` parks the page on `about:blank` between tracks, so one track's GPU context is gone before the next measures, and prints each step's median frame time: a median far from the display's interval means the refresh rate changed (a Mac's ProMotion while video plays), not that frames were dropped. It prints every track's frame interval and flags one more than 10% from the others: those tracks are not comparable. Each step prints the measured window and the settle window apart ("entering").

| Track | Load per step | Steps |
| --- | --- | --- |
| `photo` | Photo cards decoded from 4K JPEGs, layered with depth, each drifting and breathing on the compositor (transform and opacity only), flying in on a stagger | 1, 2, 4, 8, 16, 32, 64 cards |
| `video` | A video wall that adds tiles, per codec (`--codecs`): H.264 1080p30/60 and 2160p30/60, HEVC and AV1 2160p30/60, 8-bit, 15 to 40 Mbit/s, each tile from its own point in the reel, played from a blob as the player plays a video. Each step also reports the frames the decoders dropped. `ladder.py` names the decoder each video played on, and its codec, from DevTools' Media domain, for the players the track created (`Media.playerCreated` on Chrome 158, `Media.playersCreated` before), so the last track's late events are not its (`kVideoDecoderName`, `kIsPlatformVideoDecoder`, `kVideoTracks`: `VaapiVideoDecoder`, platform, is hardware; `FFmpegVideoDecoder` or `Dav1dVideoDecoder` is software). The `MediaCapabilities` answer for the reel's own profile, level and bitrate is reported too, but `powerEfficient` is Chrome's expectation for the codec, not a report of the decoder a video used, so it does not show hardware decode: the PR's review saw it answer true with accelerated decode turned off (on a Mac it answered false), and the decoder name is what to read. A codec the box cannot decode is reported unsupported | 1, 2, 3, 4, 6, 9 tiles |
| `canvas2d` | A flow field of particles with light trails in Canvas 2D | 1k, 2k, 5k, 10k, 25k, 50k |
| `webgl` | The same idea in WebGL2: additive points whose paths are computed on the GPU. Reports the renderer string (ANGLE …) | 10k to 1M |
| `webgpu` | Particles moved by a compute pass and drawn as instanced quads, where `navigator.gpu` exists (not on the Pi: V3D 4.2 has no WebGPU in Chromium). Reports the adapter | 10k to 1M |
| `html` | HTML-in-canvas: real DOM cards (a photo, Archivo headline, Inter line, a price) laid out inside the canvas and drawn into it every frame with their own transform and alpha | 1 to 64 cards |
| `hdr` | The HDR probe, then 10-bit HDR10 video, alone and in a continuous crossfade, per codec. Runs every step | HEVC, AV1, VP9 × solo, crossfade |

The canvas tracks are a spike: the template spec's "transform and opacity only" does not bind them, and **a canvas `requestAnimationFrame` loop is not something a template may ship today**: `motionContract` does not detect one (an open owner decision).

**HTML-in-canvas.** Chromium 157 shipped it on by default: `content="drawable"` on the canvas, `drawable` on each element, `ctx.drawElementImage(element, x, y)`, redrawn on the canvas's `paint` event with `canvas.requestPaint()` ([Chrome's 2D docs](https://developer.chrome.com/docs/web-platform/html-in-canvas/2d)). Chromium 147 to 156 have it behind `--enable-features=CanvasDrawElement`, with the older attribute `layoutsubtree`; the page sets both and feature-detects `drawElementImage`, and reports the track unsupported, with the browser's version, where it is missing.
- The MeLE runs Chromium 158: on by default.
- The N100 rig runs 156: add `--enable-features=CanvasDrawElement` to the kiosk's flags. Its `kiosk.sh` is the rig's own, like the Pi's (which passes `$CHROMIUM_EXTRA_FLAGS` from `~/signforge/kiosk.env`). Where the kiosk already passes an `--enable-features` list (the bootc image's unit does), add `CanvasDrawElement` to that list rather than a second switch, which Chromium may not merge (unverified).
- The Pi runs 156, the same as the N100.
- A capture of a drawable holding an animated canvas leaked a frame per capture in 157 and 158 (WICG/html-in-canvas#189, fixed in Canary on 20 Nov 2026). This track draws DOM, not a canvas, but watch Chromium's memory (`heapMb` per step, `soak.py`).

## HDR

What the page reports (`hdr` track, and in `ladder.py`'s summary):
- `(dynamic-range: high)`, `(video-dynamic-range: high)`, `screen.colorDepth` and the gamut (`srgb`, `p3`, `rec2020`);
- per codec, `MediaCapabilities.decodingInfo` for 3840x2160 30 fps HDR10 (`hdrMetadataType: 'smpteSt2086'`, `colorGamut: 'rec2020'`, `transferFunction: 'pq'`): supported, smooth, powerEfficient (an expectation: the decoder used is in `ladder.py`'s `decoders` line);
- the dropped frames of 10-bit PQ video alone and in a crossfade. 10-bit decode is extra load even when the output is tone-mapped to SDR, so this is a stress number whatever the panel.

The scene is an HDR10 Mandelbrot zoom with highlights graded to 1500 nits (HDR reference white at 203), an HDR10 aurora crossfading over it, a 10-bit PQ AVIF still, and neon type in `color(rec2020 …)` under `dynamic-range-limit: no-limit`. On SDR the browser tone-maps it.

**Is the screen path HDR? On our kiosks, no.** Chromium binds the Wayland colour-management protocol (`wp_color_manager_v1`, feature `WaylandWpColorManagerV1`, enabled by default: [source](https://chromium.googlesource.com/chromium/src/+/main/ui/ozone/platform/wayland/host/wayland_wp_color_manager.cc)), but only when the compositor offers it, and cage does not: `cage.c` creates no colour manager and has no HDR option ([cage](https://github.com/cage-kiosk/cage/blob/master/cage.c), wlroots 0.20). So under cage Chromium sees an SDR output, `(dynamic-range: high)` is false, and HDR video is tone-mapped. The probe says so on each box; treat a `true` there as the thing to check, not the expected result.

**What true HDR on the MeLE would take** (its LG UltraGear+ 4K may accept HDR10): a compositor that offers `wp_color_management_v1` and drives the panel in HDR (setting the connector's `HDR_OUTPUT_METADATA` and BT.2020/PQ). That means patching cage to create wlroots' colour manager and enable HDR on its output, or a kiosk compositor that already does. Which wlroots release first offers HDR output we could not confirm from a primary source (freedesktop's GitLab refused the fetch), so check that first. The panel's HDR mode and the iGPU's HDR output over HDMI or DP also need confirming on the device. Nothing here changes a device.

**Is HDR publishable today? No.** The video spec takes 8-bit H.264 only, so 10-bit HEVC, AV1 and VP9 are refused on upload and by `sf build`. An HDR still does not survive either: the CMS's upload (`packages/media`, `renditions.ts`) ships only JPEG, PNG and WebP as they are and draws anything else through a canvas into an 8-bit WebP, and `sf build` re-encodes an AVIF larger than the screen box with sharp. To publish HDR the contract would need: HEVC Main 10 and AV1 10-bit (and their colour boxes: `colr` nclx with BT.2020/PQ or HLG, mastering metadata) in `VIDEO_SPEC` and `@signforge/media-check`, a size and frame-rate limit per device class rather than the Pi's, a screen capability (HDR output, decoders) reported on the heartbeat so a playlist can target screens that play it, and an image path that keeps HDR stills (AVIF PQ/HLG or gain maps) as they are.

**The Pi 4.** Its hardware HEVC decoder (`rpi-hevc-dec`, V4L2 stateless) handles Main 10. Whether Chromium 156 on Raspberry Pi OS Trixie uses it we could not confirm from a primary source; the `hdr` track answers it on the Pi: `ladder.py` names the decoder (a platform decoder, such as `V4L2VideoDecoder`, is the hardware one). The Pi does not decode AV1 or VP9 in hardware, and its output is SDR.

## The thermal soak

`soak.py` loads the torture playlist (or leaves the kiosk on what it plays), and every 5 s (`--every`) reads and zeroes the player's frame counters and reads the sensors in one shell round trip, over `--ssh` from a Mac or locally on the device:
- x86: the package temperature (`x86_pkg_temp`, or the hottest thermal zone), each core's clock (`scaling_cur_freq`) and load (`/proc/stat`), `cpuinfo_max_freq`, Intel's `package_throttle_count` and `core_throttle_count`, and the i915 GPU's clock, its maximum (`gt_RP0_freq_mhz`) and its RC6 residency, which gives how busy it was;
- Pi: `vcgencmd` temperature, ARM and V3D clocks and `get_throttled`, with each core's clock and load as above;
- Chromium's resident memory (every process whose name has "chrom"), `MemAvailable`, and the output's mode (`wlr-randr`) beside the screen the page sees.

**Clock-limited** is the verdict that matters on a 6 W N100 or N5100: their usual limit is power (PL1), which lowers the clocks without moving any thermal counter. A sample is clock-limited when the busy cores (over 50% load) run under 75% of `cpuinfo_max_freq`, when the GPU is over 50% busy under 75% of its maximum (an idle GPU's clock is not recorded: it idles low by design), or on a Pi when `get_throttled` says under-voltage, capped or throttled now (bits 0x1 to 0x8). 75%, not 100%, because the all-core turbo sits under the single-core maximum; each sample records the percentages, so a run can be judged again with another threshold. Intel's thermal throttle counters are reported apart, as thermal events. A run whose sensors read but where nothing was over 50% busy is "not judged", not "no"; so is a run whose GPU was busy but whose clock or maximum was never read, and the summary says which.

It writes one JSON line per sample (`soak.jsonl`). A kiosk restart, or a page it cannot reach, is an event in the log, not the end of the run: it reconnects, reloads `--url` and zeroes the counters, so the next sample counts the playlist alone; the uptime read with the reload is the baseline, so a second restart right after it is caught too. An ssh that fails, or a sensor that answers half a line, is written into the row or left out of it, and does not end the run; ssh keeps one connection open for the run. The output mode comes from `wlr-randr` whenever it was read, so a sample whose ssh failed is no mode change. The summary gives the output mode (and says if it changed), the temperature range, the busy cores' and the GPU's clocks in the first and last tenth, Chromium's memory, whether and from when the clocks were held back with the dropped frames before and after, thermal events, and the restarts.

## How to run

Fetch the media first (`sh scripts/stress-v2-media.sh`), copy the ladder to the device's content directory, and take the device lock (`device/pi/pi-lock.sh`). Then hold `signforge-supervisor` and `signforge-soak` off for the run, as root (`sudo` on the Pi):
- the supervisor restarts the kiosk 30 s after the player's last beat, and the ladder page never beats; its mode watch also sets the output back to its own mode (the N100 rig's is 4K60);
- the old soak logger zeroes the frame counters every minute.

Mask them, not only stop them: the kiosk unit `Wants=` the supervisor, so a kiosk restart (a flag change, a crash) starts it again mid-run. `--runtime` keeps the mask in `/run`, so a reboot clears it. `ladder.py` and `soak.py` refuse to start while either runs.

```sh
systemctl mask --runtime signforge-supervisor signforge-soak && systemctl stop signforge-supervisor signforge-soak
# after the run
systemctl unmask --runtime signforge-supervisor signforge-soak && systemctl start signforge-supervisor   # and signforge-soak where it ran (the Pi, the N100 rig; the MeLE has none)
```

```sh
rsync -a --checksum spike/stress-v2/ladder/ <device>:signforge/content/ladder/   # MeLE: root@<mele>:/var/home/kiosk/signforge/content/ladder/, then chown -R kiosk:kiosk
```

- **Pi** (1080p only): copy `spike/stress-v2/*.py` to the Pi and run `python3 ladder.py` there, or from a Mac through the tunnel. Then `python3 soak.py --hours 2 --url 'http://127.0.0.1:8090/index.html?debug=1&hud=0&content=./content/stress-v2'`.
- **N100 rig** (`device/n100/README.md`): the same inside the container. Run the ladder once at 4K60 (the default mode) and once at 1080p (step 4 of its README sets the mode), and portrait with `--transform 90`. For the `html` track add `--enable-features=CanvasDrawElement`. Restart the kiosk afterwards.
- **MeLE** (bootc OS): add `--remote-debugging-port=9222` to `CHROMIUM_EXTRA_FLAGS` in `/etc/signage/config.env` and restart the kiosk. From a Mac: `ssh -L 9222:127.0.0.1:9222 root@<mele>`, then `python3 spike/stress-v2/ladder.py --ssh root@<mele>` and `python3 spike/stress-v2/soak.py --ssh root@<mele> --url …`. Take the flag out afterwards.

`SF_CDP=host:port` points the tools at another DevTools address, for a local Chromium say. `ladder.py --tracks video --codecs hevc-2160p30` runs part of it, and `--all` measures every step past the first miss (the score is still the last step held before it). Each run appends to `ladder.jsonl`.
