# Stress v2: the capacity ladder, the HDR probe and the thermal soak

A spike, not a shipped template. Three tools that tell x86 mini PCs apart where `examples/stress` cannot, all run over CDP with the standard library alone (`cdp.py`), on the device or from a Mac through `ssh -L 9222:127.0.0.1:9222`.

| File | What it is |
| --- | --- |
| `ladder/index.html`, `ladder/ladder.js` | The ladder page: one track at a time adds load in steps, with a HUD whose step number reads across a room |
| `ladder.py` | Climbs every track on the kiosk's page and prints a score per track, for the output mode it runs in |
| `soak.py` | Plays the torture playlist (`examples/stress-v2`) for hours and logs drops, temperatures, clocks and Chromium's memory |
| `cdp.py` | A DevTools client with no `websocket` module, which the MeLE's OS and a stock Mac do not have |
| `test_soak.py` | `soak.py`'s sensor parsing and summary on recorded Pi and x86 output: `python3 -m unittest discover -s spike/stress-v2 -p 'test_*.py'` |

## The ladder

Each step builds its scene, lets it settle for 4 s (the new load's entrance plays then), and measures for 10 s. It counts frames as the player does (`packages/player/src/main.ts`, the frame monitor: the display's interval is the median of the first 120 frames, a frame `d` ms after the last misses `round(d / interval) - 1`). A step holds with at most 1% dropped and no frame over 50 ms. A step that misses is measured once more and fails only when both windows miss (a one-off hiccup does not set the score; both windows are kept). A track stops at its first failure, and **its score is the last step that held**. `ladder.py` parks the page on `about:blank` between tracks, so one track's GPU context is gone before the next measures, and reports each step's median frame time: a median far from the display's interval means the refresh rate changed (a Mac's ProMotion while video plays), not that frames were dropped. Each step reports the measured window and the settle window apart ("entering").

| Track | Load per step | Steps |
| --- | --- | --- |
| `photo` | Photo cards decoded from 4K JPEGs, layered with depth, each drifting and breathing on the compositor (transform and opacity only), flying in on a stagger | 1, 2, 4, 8, 16, 32, 64 cards |
| `video` | A video wall that adds tiles, per codec (`--codecs`): H.264 1080p30/60 and 2160p30/60, HEVC and AV1 2160p30/60, 8-bit, 15 to 40 Mbit/s, each tile from its own point in the reel, played from a blob as the player plays a video. Each step also reports the frames the decoders dropped, and the codec's `MediaCapabilities` answer (supported, smooth, power-efficient: hardware or not). A codec the box cannot decode is reported unsupported | 1, 2, 3, 4, 6, 9 tiles |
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
- per codec, `MediaCapabilities.decodingInfo` for 3840x2160 30 fps HDR10 (`hdrMetadataType: 'smpteSt2086'`, `colorGamut: 'rec2020'`, `transferFunction: 'pq'`): supported, smooth, powerEfficient;
- the dropped frames of 10-bit PQ video alone and in a crossfade. 10-bit decode is extra load even when the output is tone-mapped to SDR, so this is a stress number whatever the panel.

The scene is an HDR10 Mandelbrot zoom with highlights graded to 1500 nits (HDR reference white at 203), an HDR10 aurora crossfading over it, a 10-bit PQ AVIF still, and neon type in `color(rec2020 …)` under `dynamic-range-limit: no-limit`. On SDR the browser tone-maps it.

**Is the screen path HDR? On our kiosks, no.** Chromium binds the Wayland colour-management protocol (`wp_color_manager_v1`, feature `WaylandWpColorManagerV1`, enabled by default: [source](https://chromium.googlesource.com/chromium/src/+/main/ui/ozone/platform/wayland/host/wayland_wp_color_manager.cc)), but only when the compositor offers it, and cage does not: `cage.c` creates no colour manager and has no HDR option ([cage](https://github.com/cage-kiosk/cage/blob/master/cage.c), wlroots 0.20). So under cage Chromium sees an SDR output, `(dynamic-range: high)` is false, and HDR video is tone-mapped. The probe says so on each box; treat a `true` there as the thing to check, not the expected result.

**What true HDR on the MeLE would take** (its LG UltraGear+ 4K may accept HDR10): a compositor that offers `wp_color_management_v1` and drives the panel in HDR (setting the connector's `HDR_OUTPUT_METADATA` and BT.2020/PQ). That means patching cage to create wlroots' colour manager and enable HDR on its output, or a kiosk compositor that already does. Which wlroots release first offers HDR output we could not confirm from a primary source (freedesktop's GitLab refused the fetch), so check that first. The panel's HDR mode and the iGPU's HDR output over HDMI or DP also need confirming on the device. Nothing here changes a device.

**Is HDR publishable today? No.** The video spec takes 8-bit H.264 only, so 10-bit HEVC, AV1 and VP9 are refused on upload and by `sf build`. An HDR still does not survive either: the CMS's upload (`packages/media`, `renditions.ts`) ships only JPEG, PNG and WebP as they are and draws anything else through a canvas into an 8-bit WebP, and `sf build` re-encodes an AVIF larger than the screen box with sharp. To publish HDR the contract would need: HEVC Main 10 and AV1 10-bit (and their colour boxes: `colr` nclx with BT.2020/PQ or HLG, mastering metadata) in `VIDEO_SPEC` and `@signforge/media-check`, a size and frame-rate limit per device class rather than the Pi's, a screen capability (HDR output, decoders) reported on the heartbeat so a playlist can target screens that play it, and an image path that keeps HDR stills (AVIF PQ/HLG or gain maps) as they are.

**The Pi 4.** Its hardware HEVC decoder (`rpi-hevc-dec`, V4L2 stateless) handles Main 10. Whether Chromium 156 on Raspberry Pi OS Trixie uses it we could not confirm from a primary source; the probe answers it on the Pi (`hevc` supported and `powerEfficient` true means hardware). The Pi does not decode AV1 or VP9 in hardware, and its output is SDR.

## The thermal soak

`soak.py` loads the torture playlist (or leaves the kiosk on what it plays), and every 5 s (`--every`) reads and zeroes the player's frame counters and reads the sensors in one shell round trip, over `--ssh` from a Mac or locally on the device:
- x86: the package temperature (`x86_pkg_temp`, or the hottest thermal zone), each core's `scaling_cur_freq`, Intel's `package_throttle_count` and `core_throttle_count`, and the i915 GPU's `gt_cur_freq_mhz`;
- Pi: `vcgencmd` temperature, ARM and V3D clocks and `get_throttled`;
- Chromium's resident memory (every process whose name has "chrom") and `MemAvailable`.

It writes one JSON line per sample (`soak.jsonl`) and ends with a summary: the temperature range, the clocks in the first and last tenth, Chromium's memory, and whether it throttled (an Intel throttle counter rose, or a Pi's flags said throttled now), from when, and the dropped frames before and after.

## How to run

Fetch the media first (`sh scripts/stress-v2-media.sh`), copy the ladder to the device's content directory, and take the device lock (`device/pi/pi-lock.sh`).

```sh
rsync -a --checksum spike/stress-v2/ladder/ <device>:signforge/content/ladder/   # MeLE: root@<mele>:/var/home/kiosk/signforge/content/ladder/, then chown -R kiosk:kiosk
```

- **Pi** (1080p only; stop `signforge-soak` first): copy `spike/stress-v2/*.py` to the Pi and run `python3 ladder.py` there, or from a Mac through the tunnel. Then `python3 soak.py --hours 2 --url 'http://127.0.0.1:8090/index.html?debug=1&hud=0&content=./content/stress-v2'`.
- **N100 rig** (`device/n100/README.md`): the same inside the container. Run the ladder once at 4K60 (the default mode) and once at 1080p (step 4 of its README sets the mode), and portrait with `--transform 90`. For the `html` track add `--enable-features=CanvasDrawElement`. Restart the kiosk afterwards.
- **MeLE** (bootc OS): add `--remote-debugging-port=9222` to `CHROMIUM_EXTRA_FLAGS` in `/etc/signage/config.env` and restart the kiosk. From a Mac: `ssh -L 9222:127.0.0.1:9222 root@<mele>`, then `python3 spike/stress-v2/ladder.py` and `python3 spike/stress-v2/soak.py --ssh root@<mele> --url …`. Take the flag out afterwards.

`SF_CDP=host:port` points the tools at another DevTools address, for a local Chromium say. `ladder.py --tracks video --codecs hevc-2160p30` runs part of it, and `--all` measures every step past the first miss (the score is still the last step held before it). Each run appends to `ladder.jsonl`.
