# Pi spike results (Milestone 1)

Measured 2026-11-16 on a Raspberry Pi 400 (Pi 4 class, 4 GB, 1.8 GHz, not overclocked) driving a 4K LG monitor.

- OS: Raspberry Pi OS Lite 64-bit, 2026-10-06 (Trixie), kernel 6.18
- Browser: Chromium 156 in kiosk mode under cage 0.3.1 (Wayland), default flags
- GPU compositing and GPU rasterization both reported enabled
- Content: the C-Store promo rebuilt under the template contract, in a sandboxed frame, looping an 8 s cycle
- Each run: 20 s of frame timing taken with `requestAnimationFrame` inside the template frame

Raw data is in `results/`.

## Frame pacing inside the template

| Mode | Variant | fps | Dropped frames | CPU busy (4 cores) |
| --- | --- | --- | --- | --- |
| 1080p 60 Hz | compositor (transform and opacity only) | 59.7 | 0.5% | 25% |
| 1080p 60 Hz | compositor, no sandbox | 59.9 | 0.2% | 27% |
| 1080p 60 Hz | filter (blur, drop-shadow, backdrop-filter) | 37.4 | runs at half rate | 27% |
| 1080p 60 Hz | layout (animating position and font size) | 57.6 | 4.0% | 49% |
| 4K 30 Hz | compositor | 23.5 to 25.2 | 16 to 22% | 19 to 23% |
| 4K 30 Hz | compositor, no sandbox | 21.0 | 30% | 19% |
| 4K 30 Hz | filter | 9.0 | runs at a third of rate | 12% |
| 4K 60 Hz | compositor | 12.6 | 33%, stalls up to 4.5 s | 52% |
| 4K 60 Hz | filter | 2.0 | 81%, stalls up to 7.7 s | 38% |

Time from load to the template reporting ready was 100 to 230 ms in every run. Peak temperature was 57.9 C with no throttling at any point.

## Second round: which effects cost what (1080p 60 Hz)

The first round bundled three effects into one "filter" variant. Measured separately:

| What was added to the base animation | fps | Dropped frames |
| --- | --- | --- |
| Nothing (transform and opacity only) | 59.7 | 0.5% |
| Drop shadow on a moving element | 59.8 | 0.4% |
| Blur on a moving element | 59.8 | 0.4% |
| Frosted glass (`backdrop-filter`) over moving content | 48.6 | 19% |
| All three together | 43.7 | 27% |
| "Rich" look: shadows, blurred glow, translucent gradient panel, box shadow, text shadow, gradient text, `will-change` | 59.5 | 0.8% |

How many things can move at once, on top of the rich version:

| Extra moving items | Method | fps |
| --- | --- | --- |
| 50 | one DOM element each | 59.2 |
| 150 | one DOM element each | 37.3 |
| 300 | one DOM element each | 15.1 |
| 600 | one DOM element each | 7.1 |
| 2,000 | one 2D canvas | 59.5 |
| 20,000 | one WebGL canvas | 59.4 |

Things that made no difference: Chromium GPU flags (`--ignore-gpu-blocklist`, `--enable-gpu-rasterization`, `--enable-zero-copy`, Vulkan features; the GPU is already fully used by default and Vulkan stays off), and an overclock (`arm_freq=2000`, `gpu_freq=750`, `over_voltage=6`), which changed nothing at 1080p, did not rescue 4K and ran 8 C hotter. Both were reverted.

## Rive compared like for like (1080p 60 Hz)

The promo was rebuilt as a real Rive file (`spike/rive-promo/`, written in Rive Markup Language and compiled with the Rive CLI 1.9.2), with the same layout, text, gradients, shadows and three animation loops as the HTML "rich" variant. Screenshots of both running on the Pi are in `results/shots/`. Rive web runtime 2.51.0.

| Version | fps | Time to ready |
| --- | --- | --- |
| HTML, rich variant | 59.4 | about 0.15 s |
| Rive, WebGL2 runtime (Rive Renderer) | 21.5 | 0.3 to 0.5 s |
| Rive, canvas runtime | 16.5 | 0.4 s |
| Rive, WebGL2, without the blurred shadows | 22.6 | 0.4 s |
| Rive, canvas, without the blurred shadows | 24.3 | 0.2 s |
| Rive, WebGL2, drawing at half resolution (960x540, upscaled) | 56.0 | 0.4 s |

Rive's own sample file `vehicles.riv` ran at 12 to 13 fps (WebGL2) and 23 fps (canvas).

Why: Chromium draws each HTML layer once and then only moves the finished textures, which the Pi's GPU handles easily. Rive redraws every vector shape in the scene on every frame, and the Pi's GPU cannot fill a 1080p frame that way 60 times a second. Removing the blurred shadows barely helped, so it is the redraw itself, not one effect. The WebGL2 build also showed visible noise in the shadows on this GPU.

Each Rive runtime is about 0.7 MB of JS plus 2.3 to 2.5 MB of WASM, and the compiled promo is 0.9 MB (almost all of it the embedded font).

Authoring notes: the Rive scene took one pass to compile and render correctly from the CLI's built-in docs, so agent authoring in RML is workable. Writing a `.riv` to disk needs `rive --publish`, which needs a Rive account; the free plan allows 50 publishes a month and adds a splash-screen watermark flag.

## Third round: the real player (2026-11-17)

Measured in the Milestone 2 player rather than the spike harness: real templates, the content cache, the two-slot swap. Seven templates, 16 spots: price promos, photo promos with 4K and 1080p photos, still images, 1080p30 video, live weather (clear, rain, snow), clock, a Google Calendar agenda, a meeting-room agenda, an RSS news crawl and a menu board. Dropped frames are split by what the player was doing: playing, loading the next spot underneath, or transitioning.

### The full 16-spot playlist, 150 s each

| Transition | Overall | Playing | Loading next | During transition | Worst frame |
| --- | --- | --- | --- | --- | --- |
| Cut | 0.16% | 0.00% | 4.6% | - | 17 ms |
| Fade through black, 600 ms | 0.20% | 0.01% | 2.6% | 1.5% | 50 ms |
| Crossfade, 600 ms | 0.94% | 0.10% | 4.5% | 10.0% | 50 ms |

### What it took to get there

| Problem | Cause | Fix | Before | After |
| --- | --- | --- | --- | --- |
| 1 s stall when a template appeared | First draw of the incoming spot happened at the moment of the swap | Load the next spot fully drawn underneath the current one | 3 to 4% dropped | 0.5% |
| Stalls around 4K photos | Decoding and uploading 8 MP images | Scale photos at publish time to cover the screen (1920x1080) | 1.4 s stalls | none |
| Rain and snow, 8 to 37% dropped | Canvas redrawn every frame, then one giant canvas | Small seamless tile, repeating background, slid by CSS | 8.8% | 0.4% |
| Two templates on screen at once | CSS `filter` blur and drop-shadow reapplied every frame | Gradients and box-shadow, which are drawn once | | |
| Crossfade cost | Two full templates composited | `fade` transition: one spot on screen at a time | 10% during | 1.5% during |
| Measurement itself | A 4 px always-rotating debug element over the templates cost 7% of frames | Debug speck off by default | | |

Other findings:

- **Video is decoded in hardware.** Chromium uses the Pi's V4L2 H.264 decoder. 1080p30 at 8 Mbit/s drops about 1% of video frames; 1080p60 at 12 Mbit/s drops about 18% and makes loading the next spot drop 18% too. The video spec is 1080p30, and the build rejects anything else.
- **A template cannot load invisibly.** At opacity 0, Chromium stops rendering the frame, so the template never reports ready and is skipped. Loading underneath at full opacity is required.
- **The skip path works.** A template that threw an error during the rain rewrite was skipped every time with the error recorded, and playback carried on.
- **An element the player draws on top of templates is costly.** The always-moving debug speck cost 7% of frames. A player-level overlay such as a ticker bar over spots would cost the same; overlays belong inside templates.
- **The page's frame counter is a valid measure.** With every frame forced to draw, frames presented by the compositor and the page's counter agreed within a few percent.

## The template wrapper frame (M3-27, 2026-11-17)

Each template now runs inside a same-origin wrapper frame (see Template containment in `docs/architecture.md`). Same Pi, content and measurement as the third round: the full 16-spot playlist, 150 s per run, `device/pi/isolate.py`. The baseline is the `m3-foundations` build without the wrapper, measured in the same session, alternating builds.

| Build | Transition | Overall | Playing | Loading next | During transition | Worst frame |
| --- | --- | --- | --- | --- | --- | --- |
| Without wrapper | Cut | 0.12% | 0.01% | 3.6% | - | 67 ms |
| With wrapper | Cut | 0.12% | 0.00% | 3.3% | - | 67 ms |
| Without wrapper (3 runs) | Fade, 600 ms | 0.28, 0.74, 0.33% | 0.01, 0.18, 0.02% | 3.8, 10.9, 1.9% | 2.6, 2.8, 4.5% | 17, 467, 17 ms |
| With wrapper (3 runs) | Fade, 600 ms | 0.46, 0.33, 0.34% | 0.02, 0.02, 0.02% | 3.3, 1.7, 2.6% | 5.6, 4.4, 4.0% | 67, 17, 50 ms |

No spot was skipped in any run. Overall and while playing, the wrapper makes no difference beyond run-to-run noise, and every run is inside the 1% budget. During the 600 ms fade the wrapper runs drop slightly more frames (4.0 to 5.6% against 2.6 to 4.5%); the ranges overlap, so three runs cannot tell whether that is real.

## Brand fonts (M3-39, 2026-11-17)

The full 16-spot stress playlist (fade 600 ms), 290 s per run, two runs per variant, alternating, with the M3-39 player (prepare time is `__sf.prepares`: start of loading to ready). Variants: **plain**, `examples/stress` as is; **kit only**, the same with a brand kit (Montserrat display, Inter body, 6 WOFF2 files, 128 kB, and a logo) that the templates do not use; **fonts used**, the kit plus the templates' styles switched to `var(--sf-font-body)` for text and `var(--sf-font-display)` for `h1`-`h3` (a scratch edit, not committed).

| Variant | Overall dropped | While loading next | Prepares over 500 ms | Prepare median | Slowest prepare |
| --- | --- | --- | --- | --- | --- |
| Plain | 0.34, 0.54% | 2.6, 4.8% | 4/33, 2/33 | 260, 247 ms | 1225 ms |
| Kit only | 0.35, 0.46% | 2.9, 3.7% | 4/33, 2/33 | 256, 259 ms | 900 ms |
| Fonts used | 0.32, 0.32% | 1.7, 2.3% | 10/33, 9/33 | 362, 384 ms | 1618 ms |

Nothing was skipped, and no frame took 150 ms or more. Frames do not regress. Prepare time, median per spot, plain against fonts used: clock 203 to 252, menu 201 to 246, weather-live 204 to 255, sport-drinks 288 to 386 ms: a brand font adds 30 to 100 ms on most templates. Over the budget: energy (cstore-promo) 235 to 1138 ms, news 467 to 1076 ms, photo-promo over a 4K photo 260-323 to 515-690 ms. Why is in the next section.

Decoding is not the cost: the 6 files decode in 14 ms (`new FontFace(...).load()` in the player page, median of 5). Two things were measured and fixed on the way:

- Faces built from bytes in the frame (`new FontFace(name, buffer)`) are a new typeface in every document, and about one prepare in three of photo-river (photo-promo, 4K photo) then took about 1.1 s to paint, whether or not text used the face. As `@font-face` with `data:` URLs (how templates already ship their own fonts), one in fifteen did. The SDK uses `data:` URLs.
- A family the template's styles never reference is not loaded at all, so a kit costs today's templates nothing (the kit-only row).

## Slow prepares: the cause and the fix (M3-39, 2026-11-17)

Traced on the Pi (Chromium tracing over CDP, the prepare split into phases inside the SDK). Two mechanisms, neither specific to fonts; brand fonts made both more frequent because they make a prepare take more frames.

1. **Tiles sized for a 0x0 frame.** A new template frame starts at 0x0 and gets its size a moment later, when the compositor tree that carries the size activates. When that tree already held the template's own markup, cc tiled its layers with the smallest tile (32x256 px), and the layers kept those tiles: a full-screen photo then rasterized as about 700 tiles, a second of GPU time (in the trace, `SharedImageStub::OnCreateSharedImage` 32x256 x680 against 15 to 30 tiles of 992x288 normally). Plain templates hit it too, but only on a cheap layer (the shade); with brand fonts the photo was bound later, inside the window. **Fix (SDK):** the document is hidden from load until the first `init` and until the frame has its size (two frames after `innerWidth` is set), so the first trees have nothing to tile. Afterwards no 32x256 tile was seen in any run.
2. **Undrawn frames are throttled to 1 Hz.** viz sends one BeginFrame a second to a client that has submitted more than `kUndrawnFrameLimit` (3) frames without being drawn (`components/viz/service/frame_sinks/compositor_frame_sink_support.cc`). The next spot loads underneath the one on screen, whose black background covered it completely, so cc culled it and it was never drawn: any template that needed more than three frames to reach ready waited about a second for each of its last ones (the trace shows nothing busy for that second). **Fix (player):** the black behind a spot is two layers with a 1 px gap at the centre, which the spot itself covers; the slot underneath is drawn through that column, out of sight, and is never throttled. Tried first and dropped: the spot on screen at opacity 0.999 (a full-screen render pass, 27% of frames dropped while loading), a 99% black background (11%), and transparent slots (10%, and news still stalled).

The full 16-spot stress playlist, as above (290 s, fade 600 ms), this fix against the M3-39 build, alternating:

| Variant | Build | Overall dropped | Dropped while loading | Prepares over 500 ms | Prepare median | Slowest | Skipped |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Fonts used | M3-39 | 0.52, 0.42% | 42, 37 frames (3.7, 3.3%) | 7/34, 10/34 | 326, 312 ms | 1463, 1513 ms | 2, 2 |
| Fonts used | fix | 0.82, 0.64% | 73, 74 frames (10.7, 11.0%) | 2/35, 3/35 | 329, 314 ms | 896, 908 ms | 0, 0 |
| Plain | M3-39 | 0.29% | 26 frames (3.8%) | 3/35 | 273 ms | 1243 ms | 0 |
| Plain | fix | 0.40% | 55 frames (9.1%) | 3/35 | 260 ms | 943 ms | 0 |

- With the fix and brand fonts, prepares per spot: energy (cstore-promo) 253 to 268 ms, news 455 to 517, photo-river (photo-promo, 4K) 316 to 352, photo-kitchen 319 to 362, weather-rain 384 to 455, sport-drinks 352 to 497. Over 500 ms: video-pan (870 to 940 ms in every build, fonts or not; a video spot, not a font cost) and one news at 517 ms.
- No frame of 150 ms or more in any run; the worst frame is 67 ms in both builds (83 ms once in the old one), always while the next spot loads.
- **The cost:** a load now runs at full rate instead of being throttled, so the spot on screen drops about 2 frames per load instead of about 1 (73/35 against 42/34 with fonts). Overall drops stay under the 1% budget, transitions drop fewer frames than before (15 to 19 against 20 to 33), and nothing is skipped (the throttled build skipped spots whose throttled frames ran past the 2 s ready timeout).

## Final Pi pass of `m3-foundations` (2026-11-17)

The integration branch at 7ee8188 (M3-07 sync loop and clock, M3-27 wrapper frame, M3-29 streamed downloads, M3-36 content source, M3-39 brand and slow-prepare fix) on the Pi 400, 1080p 60 Hz. The player was copied with `rsync --checksum`; every run cleared the HTTP cache and bypassed the service worker, and the loaded script was checked to be this build's (`index-DyY_o52e.js`).

### The full 16-spot stress playlist

`examples/stress` as is (no brand kit), served beside the player, 290 s per run after 10 s to settle, measured as `device/pi/isolate.py` does (frames split by phase), plus `__sf.prepares`. Runs alternated cut and fade.

| Transition | Run | Overall | Playing | Loading next | During transition | Worst frame | Prepares over 500 ms | Prepare median | Skipped |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Cut | 1 | 0.37% | 0.08% | 8.5% (51/598) | - | 50 ms | 2/33 | 256 ms | 0 |
| Cut | 2 | 0.36% | 0.08% | 8.4% (49/580) | - | 50 ms | 2/33 | 262 ms | 0 |
| Cut | 3 | 0.41% | 0.10% | 9.7% (56/577) | - | 17 ms | 2/33 | 262 ms | 0 |
| Fade, 600 ms | 1 | 0.50% | 0.12% | 7.6% (43/567) | 2.0% (25/1225) | 50 ms | 2/34 | 246 ms | 0 |
| Fade, 600 ms | 2 | 0.50% | 0.06% | 8.6% (51/592) | 2.1% (26/1228) | 17 ms | 2/34 | 260 ms | 0 |
| Fade, 600 ms | 3 | 0.49% | 0.13% | 7.6% (43/569) | 1.8% (22/1228) | 17 ms | 2/34 | 244 ms | 0 |

- **Within budget.** Every run is under 1% overall, no frame was longer than 50 ms, nothing was skipped.
- The only prepares over 500 ms are video-pan's, 856 to 931 ms in every run (two per run), as in every earlier build. Every other spot's prepares are 77 to 452 ms; news 356 to 447 ms, weather-rain 319 to 452 ms.
- **Against earlier rounds.** Overall and loading-next match the slow-prepare fix's "Plain, fix" row (0.40%, 9.1% while loading): the cost accepted in M3-39b, a load at full rate takes about twice the frames from the spot on screen that a throttled one did. Against the third round (cut 0.16%, 4.6% while loading) and the M3-27 rows (cut 0.12%, 3.3 to 3.6%), cut runs drop about twice as many frames overall, all of it while loading. The fade window is better than before: 1.8 to 2.1% against 4.0 to 5.6% with the wrapper in the M3-27 runs and 1.5% in the third round. So the M3-27 fade question (wrapper 4.0 to 5.6% against 2.6 to 4.5% without) does not show on this build.

### Frame rate during a large download (M3-29)

The Pi on a local API (`wrangler dev --env dev` on a laptop on the same Wi-Fi), playing the demo content plus a live weather spot (4 to 6 spots, demo brand kit, fade 600 and cut). A new manifest adding a 146 MB 1080p30 video (9 Mbit/s, synthetic) was published while it played; a 1 Hz sampler read the player's cumulative frame counts, wlan0 bytes and CPU. The download is the 35 s in which wlan0 received over 1 MB/s (4.3 MB/s, Wi-Fi bound); the idle window is the 35 s just before it, same playlist. Two trials, the second adding another 146 MB file to the content of the first.

| Trial | Window | Dropped | Playing | Loading next | Transition | CPU (all cores) | Frames over 50 ms |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Idle | 0.57% (12/2109) | 1/1913 | 8/49 | 3/147 | 20% | 1 (67 ms, loading) |
| 1 | Downloading | 0.76% (16/2111) | 1/1898 | 10/61 | 5/152 | 49% | 3 (67, 83, 67 ms, all while loading) |
| 2 | Idle | 1.66% (35/2108) | 8/1867 | 14/95 | 13/146 | 22% | 3 (67 ms; one while playing) |
| 2 | Downloading | 2.61% (55/2111) | 5/1844 | 26/122 | 24/145 | 54% | 6 (67 to 83 ms; one while playing) |

- A download costs CPU (about 1.2 of the 4 cores: the fetch plus hashing in the worker at 4 MB/s) and a few frames in loads and transitions: +4 and +20 frames over 35 s, and a few more frames of 67 to 83 ms; none longer than the content's own idle worst. Frames while a spot just plays are unchanged (1 and 5 against 1 and 8). Heap stayed at 3 to 4 MB. No spot was skipped, and each manifest was adopted 2 s after its download ended.
- **Over budget, not caused by the download:** trial 2's playlist already drops 1.40% idle over 192 s (1.66% in the window), and the demo content drops frames of 67 to 133 ms with nothing downloading (trial 1's baseline had a 133 ms frame while sport-drinks played and many 50 to 84 ms frames while loading). By spot on screen (trial 2): coffee 3.6% while it loads the next spot, weather-atlanta 2.4% (by then on its rain snapshot, which draws rain, while loading the 9 Mbit noise video), the noise video 2.0%. The stress playlist does not do this. The cause was not traced; it is in the content (the demo templates with the brand kit, the rain snapshot, the 9 Mbit noise video), not in the download, and is for M3-25 to look at.
- With one Wi-Fi link the download rate, not the hash, set the pace. On a wired link at 32 MB/s the CPU cost would be higher for a shorter time; not measured.

### M3-07 on the Pi

Same local API. Evidence in `docs/tickets/M3-07-*.md`:

- Play counts: 52 minutes (01:07:32 to 02:00 UTC); after the hour closed and one sync, the server's counts for the hour equal the play log for every spot (360 plays, and play ms).
- A changed snapshot was on screen after the next sync (65 s later), with no request to `data/`.
- Clock an hour fast: after the first sync (3 s after the kiosk restart) the offset was -3599947 ms and the screen followed server time for display hours and schedule. One thing to look at: the player switched the panel off once, 2 s after that sync (the Pi read 22:01, outside display hours), and on again 14 s later; it then stayed on and playing.

### Kiosk restarts: "not ready within 2000 ms"

The old build logged `energy: not ready within 2000 ms` once after a restart on the cloud demo. This build, on the local API with the demo content: 10 restarts of `signforge-kiosk` (which also restarts Chromium's content server), each watched for 90 s over CDP for console warnings and errors, skips and `__sf.prepares`. Five on the `evening` playlist (weather-atlanta, coffee), five on `all-day` (sport-drinks, energy, coffee, weather-atlanta).

- **No "not ready", no warning or error, nothing skipped** in any of the 10.
- energy, the spot that failed on the old build, prepared in 220 to 286 ms every time, including as the second spot after each restart.
- **Over the 500 ms budget: the first prepare after a restart.** weather-atlanta first 711 to 948 ms (later ones 323 to 454 ms); sport-drinks first 516 to 894 ms (later ones 256 to 369 ms). That is under half the 2000 ms timeout at worst; a slower cold start (a busier Pi, a first boot) is untested. When the Pi was put back on its old player and cloud config afterwards, that old build skipped `weather-atlanta: not ready within 2000 ms` repeatedly (offline, on the cached test content), so the old build still fails this way. Later prepares are within budget except weather-atlanta once at 521 ms on its rain snapshot.

## Brand tokens and template polish (M3-25, 2026-11-17)

Same Pi and stress playlist, fade 600 ms (`transition=fade600`; note that `transition=fade` is a 500 ms fade, so the M3-39 tables above, taken with `fade`, were 500 ms fades), soak logger stopped, cache cleared and the service worker bypassed before every run, builds alternated.

### The transition drift is run-to-run spread, not a regression

Transitions dropped 2 to 4.4% since M3-05 against 1.5% in the third round. The third round's own build (commit 301eee9, its player and its content) was rebuilt and run against today's, interleaved, 150 s each:

| Build | Transition dropped (3 runs) | Overall |
| --- | --- | --- |
| Third round (301eee9) | 1.85, 3.86, 3.24% (12, 25, 21 of about 650 frames) | 0.31, 0.54, 0.41% |
| Today's player and content | 1.63, 3.06, 1.93% (10, 19, 12 of about 620) | 0.58, 0.58, 0.51% |

The old build reproduces the "drift" today, so the code did not regress. The transition phase is only about 650 frames a run, and one build spreads from 1.6 to 3.9% between runs; the third round's 1.5% was a single run. Compare transitions over three or more interleaved runs, and judge builds on the overall and playing figures.

### video-pan: 900 ms prepares

Traced with timing in the player: a video prepare was about 350 ms to `canplaythrough`, then 600 ms waiting for a `requestVideoFrameCallback` that never fires on a paused video that has never played, so every video prepare waited out its 600 ms timer. The player now treats a video spot as ready at `canplaythrough`. video-pan, mini playlist with clock and photo-river, 3 runs each:

| Build | video-pan prepare | Overall | Play + prepare dropped |
| --- | --- | --- | --- |
| With the wait | 913 to 1034 ms | 0.60 to 0.71% | 53 to 63 frames |
| Ready at canplaythrough | 305 to 399 ms | 0.60 to 0.66% | 52 to 56 frames |

The decoder's warm-up frames now count while the spot before plays rather than inside a longer prepare; their sum is unchanged. Transitions in this mini playlist dropped 2 to 6 frames a run against 1.

### The full stress playlist (290 s per run)

A: the `m3-foundations` player and templates, no kit. B: this branch (player and templates), no kit. C: this branch with a brand kit whose fonts the templates now use (Montserrat display, Inter body).

| Variant | Overall dropped | Playing | Prepares over 500 ms | Prepare median | news | video-pan | Skipped |
| --- | --- | --- | --- | --- | --- | --- | --- |
| A | 0.58, 0.70% | 0.12, 0.21% | 3/36, 3/36 | 248 ms | 332-500 ms | 861-937 ms | 0 |
| B | 0.75*, 0.60, 0.62% | 0.29*, 0.11, 0.15% | 0, 0, 1/36 | 254-265 ms | 379-472 ms | 254-323 ms | 0 |
| C | 0.73, 0.79, 0.78% | 0.12, 0.16, 0.15% | 4, 2, 2/36 | 328-342 ms | 1421-1622 ms, then 549-550 | 226-355 ms | 0 |

\* B's first run overlapped another agent briefly taking the Pi (a 333 ms frame); every other run's worst frame is 83 to 167 ms.

Without a kit (B) nothing regresses and the prepare budget is met everywhere. With brand fonts (C) frames stay under 1%, but **news over 500 ms is still open**:

- **news loads under video-pan**, and under a playing video its work in the frame is 2 to 3 times slower (theme and fonts 94 to 168 ms against 34 to 54 under clock; prepare 175 to 250 against 53 to 81).
- **The opaque video layer covers the 1 px gap** that keeps the slot underneath drawn (Slow prepares, above). Chromium knows a video layer is opaque, unlike a template frame, so the news frame underneath is culled and throttled to one frame a second: in about half the prepares under video, waiting for two animation frames (`settle`) took 1.0 to 1.1 s (news 1465 to 1607 ms). Under clock, news prepares in 229 to 278 ms.
- **Not adopted, a next step:** the video at `opacity: 0.999` (one layer blended, not a render surface) removed the stall in one probe (news under video 466 to 586 ms against 471 to 1607, 12 prepares each), but its frame cost while video plays was not measured. Even without the stall, news under video is 470 to 590 ms with brand fonts, so news needs less work as well (its crawl is measured over about 14,600 px of text).

## The demo deploy on the Pi (2026-11-18)

`m3-foundations` deployed to the demo API and CMS; the Pi runs the player built from `m3-foundations` at 0d4b75a with `kiosk.env` = `kiosk.env.cloud` (content is the demo API). Checked at 23:51 local on 2026-11-17, after M3-25 released the rig:

- **Online and playing the desired manifest.** `__sf`: online, socket open, manifest `e131056e…` (`examples/live`, which the owner published to `stress-screen` with `sf push`), last good the same, clock trusted (offset 0.5 s), nothing skipped, no error. M3-25's test content (`32e3dfd8…` earlier) was no longer on the screen.
- **A push reaches the Pi in under a second.** `sf push` of a one-word variant of `examples/live` (`abe51d22…`) from a laptop on the same Wi-Fi: the player had adopted it 742 ms after `sf push` returned. Pushing `examples/live` back: 202 ms. Times from a watcher in the page polling `__sf.manifestId` every 20 ms, against the laptop's clock corrected by the measured Pi-laptop offset (about 0.1 s).
- **It plays at a spot boundary.** First push: adopted during holidays-us; the next spot, holidays-uk, was the first from the new manifest. Second push: adopted about 2 s before the end of news-npr, inside the 3 s in which the next spot (news-bbc) was already loading, so news-bbc played from the old manifest and news-nyt, one boundary later, from the new one. That is the player's design (a spot that is loading is not thrown away), not a delay in the push.
- Left on `examples/live` (`e131056e…`), as found.

## Linux tuning (2026-11-18)

The Pi 400 tuned on the Linux side, one change at a time, with the `m3-foundations` player (0d4b75a) and the 16-spot stress playlist. Kept changes are in `device/pi/tune.sh` and the unit files; how to set up a Pi is in `device/pi/README.md`.

**Method.**
- *Playback.* `device/pi/bench.sh`, which drives `bench.py`: the whole stress playlist, alternating cut and fade 600 ms, 290 s per run after 10 s to settle, frames split by phase. Every run clears the HTTP cache and bypasses the service worker, and the soak logger is stopped. Prepares are every `__sf.prepares` entry since the page loaded. Temperature, ARM clock and throttling were sampled every 5 s.
- *Restarts.* 5 kiosk restarts on the stress content, timed from just before `systemctl restart signforge-kiosk`: Chromium's navigation start, the first spot, the first and second prepares.
- *Boot.* `/proc/uptime` (kernel start) at navigation and at the first spot, recorded by `signforge-bootprobe.service` from early boot, 3 reboots per variant, on the cloud config.
- *Screening.* Chromium flags were screened with 2 runs and 5 restarts against the 6- to 9-run noise band of the same governor.

**Two measurement traps found on the way.**
- *Chromium uptime.* Prepares get slower the longer Chromium has run: the same settings gave a 247–265 ms median after about two hours and 230–240 ms on a fresh start. The first baseline was taken on a long-running Chromium and made the governor look like a 12% prepare win. Every variant below starts on a freshly restarted kiosk.
- *The wall clock at boot.* The Pi has no real-time clock, so its time jumps when NTP first syncs (37.8 s after kernel start in one boot, after Chromium had started), and wall-clock boot timings were wrong by up to 17 s. Boot is timed from `/proc/uptime` instead.

### Playback

| Variant | Runs | Overall cut | Overall fade | Fade window | Loading next | Prepare median | Worst frame | Temp max |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Baseline (ondemand), Chromium up about 2 h | 3 + 3 | 0.40, 0.41, 0.40% | 0.51, 0.45, 0.52% | 1.79, 1.55, 1.71% | 7.5–9.4% | 247–265 ms | 100 ms | 56.9 C |
| ondemand, fresh Chromium | 4 + 3 | 0.36, 0.41, 0.39, 0.49% | 0.62, 0.55, 0.60% | 2.89, 2.43, 3.00% | 7.3–12.8% | 225–240 ms | 300 ms ¹ | 54.5 C |
| **performance** governor, fresh Chromium | 5 + 4 | 0.50, 0.30, 0.37, 0.44, 0.32% | 0.44, 0.44, 0.43, 0.42% | **1.29, 1.22, 1.30, 1.20%** | 7.4–13.0% | 219–231 ms | 317 ms ¹ | 56.9 C |
| **Final: everything kept** (performance, unit ordering, sessions, cloud-init off) | 3 + 3 | 0.43, 0.37, 0.35% | 0.43, 0.44, 0.46% | 1.14, 1.14, 1.14% | 8.1–11.5% | 220–233 ms | 300 ms ¹ | 56.4 C |
| performance + `--num-raster-threads=4` | 1 + 1 | 0.29% | 0.43% | 1.14% | 7.7, 9.7% | 223, 228 ms | 83 ms | 56.4 C |
| performance, templates in the player's process ² | 1 + 1 | 1.13% | 0.95% | 1.69% | 10.0, 14.5% | 194, 199 ms | 417 ms | 56.4 C |
| performance, `apt-daily` started during the run | 1 + 0 | 0.36% | - | - | 8.8% | 214 ms | 67 ms | 55.5 C |

¹ One frame of 300–383 ms on the first weather-rain prepare after Chromium starts, while photo-berries is on screen. It happened in 5 of the 8 first runs after a fresh start, under either governor, and in no later run. Every other frame with the templates out of process was 133 ms or less.
² `--disable-features=IsolateSandboxedIframes`: measured to find out what the template process costs, not as a candidate. It removes a process boundary that templates are meant to have.

Kiosk restarts (5 each), with first spot and first prepare timed from `systemctl restart`:

| Variant | Navigation | First spot | First prepare (sport-drinks) | Second prepare |
| --- | --- | --- | --- | --- |
| Baseline (ondemand) | 2.00–2.08 s | 3.43–3.82 s | 586, 629, 629, 865, 994 ms (median 629) | 210–282 ms |
| performance | 2.00–2.18 s | 3.41–4.01 s | 547, 563, 642, 811, 998 ms (median 642) | 225–231 ms |
| Final: everything kept | 2.05–2.09 s | 3.48–3.78 s | 596, 620, 622, 631, 850 ms (median 622) | 219–243 ms |
| performance + `--num-raster-threads=4` | 2.03–2.10 s | 3.41–3.60 s | 593, 603, 614, 614, 799 ms (median 614) | 219–228 ms |
| performance, templates in the player's process ² | 2.00–2.06 s | 3.34–3.44 s | 504, 504, 506, 513, 522 ms (median 506) | 185–222 ms |

### Boot

Kernel start to Chromium's navigation and to the first spot (cloud config, first spot news-npr), 3 reboots each. Each row adds to the one above.

| Change | Kiosk unit starts | Navigation | First spot | Kept |
| --- | --- | --- | --- | --- |
| Baseline (2 valid reboots) | 23.6, 30.5 s | 33.5, 40.4 s | 36.9, 46.2 s | |
| Kiosk and supervisor not after `network-online.target` | 17.7 s | 27.6–27.7 s | 30.8–31.1 s | yes |
| Kiosk not after `systemd-user-sessions` (after logind and seatd) | 10.0 s | 27.5–27.6 s | 30.8–31.0 s | yes ³ |
| `user@1000` without its login barrier | 9.9 s | 27.1–27.2 s | 30.3–32.8 s | no: reverted |
| `systemd-user-sessions` not after `network.target` | 9.9 s | 20.5 s | 23.8–24.0 s | **yes** |
| Governor on the kernel command line | 9.9 s | 20.5–20.6 s | 23.8–24.1 s | no: a udev rule overrides it |
| Governor by udev rule | 9.9 s | 20.5 s | 23.2–23.9 s | yes, for playback |
| Preload Chromium's files from early boot | 16.5–16.8 s | 23.8–23.9 s | 25.9–26.0 s | no: slower |
| cloud-init off (`cloud-init=disabled`) | 7.7–7.9 s ⁴ | 18.5–18.7 s | 21.3–21.9 s | **yes** |
| Final, applied by `tune.sh` (1 reboot) | | 18.6 s | 22.0 s | |

³ Needed for the next row to help, so kept although it changes nothing alone.
The kiosk column is when its main process started (`ExecMainStartTimestampMonotonic`).
⁴ The unit itself is activated at 5.4 s (`critical-chain`); its PAM session takes the rest.

**What held the kiosk back.**
- The kiosk unit was ordered after `network-online.target`, which waits for Wi-Fi.
- Without that, its PAM login session still waited. logind orders every non-system user's session scope after `systemd-user-sessions.service`, which upstream orders after `network.target`. A probe of the kiosk's processes at 13 and 15 s showed cage not yet exec'd, still inside PAM, waiting for the `session-1.scope` start job.
- `network.target` comes late because NetworkManager takes 7.7 s to start on this image. It rewrites its netplan files (`/etc/netplan/90-NM-*.yaml`) at every boot, and each rewrite runs `netplan generate` and a full systemd reload (1.2 s each, four of them).
- After that, Chromium's first start (6.7 s, against 2 s on a warm restart and 3.7 s on a restart with the page cache dropped) is mostly waiting on SD reads while `netplan` takes a whole core. Chromium was in D state on `folio_wait_bit`, and 339 MB of its files are resident after a cold start.
- Preloading those files competed with the same boot I/O and made boot 2 s slower.

Against the baseline, the kept changes:
- Halved the frames dropped during a fade (1.14–1.30% against 1.55–3.00%).
- Brought fade runs to 0.42–0.46% overall from 0.45–0.62%, and cut runs stay where they were.
- Brought the first spot after boot to 21.3–22.0 s from 36.9–46.2 s.
- Cost about 2 C (max 56.9 C, never throttled).

Video-pan's prepare, loading-next drops and the first prepare after a restart did not move.

### Not changed, and why

- **`hdmi_enable_4kp60=1` stays.** With it the firmware runs the core and V3D (the 3D GPU) at 550 MHz instead of 500 (`vcgencmd measure_clock`, `get_config`). The kiosk outputs 1080p, but removing it would cut the GPU clock.
- **gpu_mem and CMA.** 457 of the 512 MB CMA pool is free while playing. KMS and V3D do not use gpu_mem.
- **Zero-copy raster.** It applies to software raster buffers (`docs/how_cc_works.md`, raster buffer providers). This Chromium already rasterizes on the GPU (Debian's `--enable-gpu-rasterization`, ANGLE on GLES). Not tested.
- **More raster threads.** No change beyond noise (table above). cc runs GPU raster on one worker at a time.
- **SD writes, journald and cache on tmpfs.** The SD card takes about 4.3 MB of writes in 2 minutes of playback, about 3 GB a day. Of that, Chromium wrote 1.2 MB in 90 s (session-restore files, `shared_proto_db`, GPU caches, the player's localStorage) and journald 0.2 MB. That is well within an SD card's wear leveling. A volatile journal would lose the logs that explain a reboot in the field. Chromium's HTTP disk cache is 128 kB, since the player keeps content in Cache Storage, which must persist. Not changed.
- **Timers and services.** `apt-daily` ran in 3.8 s with no effect on frames (table above). man-db already runs at idle I/O priority and nice 19. Not changed.
- **zram.** 30 MB of the 2 GB swap is in use, so it is not changed.
- **I/O scheduler** (mq-deadline) and **ozone/Wayland against cage**: not tried. Nothing measured pointed at them.
- **Overclock**: not tried here. Measured on 2026-11-22: the ARM at 2.0 GHz is a small gain and an option of `tune.sh`, and the GPU at 750 MHz hung the display driver ("Overclock and a quiet console", below).
- **NetworkManager's netplan rewrites** cost about 5 s of boot and are the biggest remaining delay. They were not touched: the network configuration is how the rig is reached, and a mistake there leaves a Pi off the network.

### Still over budget

- **First prepare after a kiosk restart: 547–998 ms, median 642 (budget 500).** No Linux setting changed it.
  - Most of the excess is starting the template renderer process. With templates in the player's process it is 504–522 ms. The template frames are out-of-process (`IsolateSandboxedIframes`, two `about:srcdoc` iframe targets), the first prepare after a start launches that process, and later prepares reuse it.
  - A player-side warm-up would recover most of it while keeping the boundary: a blank sandboxed `srcdoc` frame made at boot, before the first prepare. That is player code, and even in-process the first prepare is just over 500 ms.
- **video-pan's prepare: 843–963 ms in every run of every variant here.** That is player code, not the Pi: the slot waited for a `requestVideoFrameCallback` that never fires on a paused video (confirmed again here in the player page, on top and covered, 4 times), then its 600 ms timer. M3-25 fixed it on master after these runs (ready at `canplaythrough`, 254–399 ms; section above). These runs used 0d4b75a, from before that fix.
- **A 300–383 ms frame on the first weather-rain prepare after Chromium starts** (footnote ¹). It was not traced; the template's rain-tile setup is the first suspect.
- **Boot to first spot is 21.3–22.0 s** (from kernel start; the firmware's time before that was not measured). NetworkManager's netplan rewrites are the next 5 s.

## The supervisor restarts a hung player (issue #36, 2026-11-18)

The player beats the supervisor (`POST /alive`) every 5 s; with no beat for 30 s the supervisor restarts `signforge-kiosk`. Branch `gh-36-supervisor-liveness` against master (`f50e79f` player and supervisor; the first master run was the `84d704a` build then on the rig), each run on a freshly restarted kiosk with the HTTP cache cleared, the soak logger stopped. Frames: the full 16-spot `examples/stress` playlist, fade 600 ms, 150 s per run, `device/pi/isolate.py`, alternating master, branch, branch, master.

| Build | Overall | Playing | Loading next | During transition | Worst frame |
| --- | --- | --- | --- | --- | --- |
| Master (2 runs) | 0.66, 0.72% | 0.28, 0.16% | 10.5, 16.5% | 1.5, 1.2% | 217, 317 ms |
| With the beat (2 runs) | 0.74, 0.53% | 0.17, 0.16% | 17.1, 9.7% | 2.6, 1.7% | 333, 100 ms |

No spot was skipped. The beat costs nothing beyond run-to-run noise. The 317 and 333 ms frames are single prepares, in both builds.

Hang: `kill -STOP` of every Chromium renderer (the player's and the templates') while the cloud config played. Twice, the supervisor restarted the kiosk 27.5 s and 31.7 s after the stop (30 s after the last beat, checked every 5 s); the first spot played again 36.1 s after the stop. systemd's stop took 0.3 s, as it sends SIGCONT with SIGTERM. With the signal turned off (`/display/off`) for 75 s the page stayed `visible`, the beat went on and nothing was restarted. The polkit rule lets the supervisor's user restart `signforge-kiosk` and nothing else (stopping `signforge-player-web` was refused).

## Badge text chosen for its fill (issue #57, 2026-11-18)

news 1.3.1 and cstore-promo 1.2.1 choose their badge text in `prepare` with the SDK's `readableOn` (two custom property reads, one `getComputedStyle` in news). This branch's player at a subdirectory of the rig, with content built from master's templates (before) and this branch's (after) beside it; cut, 60 s per run after 10 s to settle, HTTP cache cleared and the service worker bypassed before each run, the soak logger stopped, `device/pi/isolate.py`'s measurement plus `__sf.prepares`. Order alternated (before, after, then after, before).

| Content | Build | Overall | Playing | Loading next | Worst frame | Prepares (ms) |
| --- | --- | --- | --- | --- | --- | --- |
| `examples/stress`, no kit: energy, sport-drinks, news | before | 0.28, 0.94% | 0.00, 0.71% | 12.5, 13.6% | 50, 433 ms | energy 202-231, sport-drinks 221-245, news 185-253 |
| | after | 0.17, 0.22% | 0.00, 0.00% | 8.6, 11.6% | 33, 50 ms | energy 204-223, sport-drinks 215-277, news 207-289 |
| `examples/demo`, demo kit: energy, sport-drinks | before | 0.56, 0.50% | 0.06, 0.09% | 16.2, 14.0% | 67, 67 ms | energy 278-316, sport-drinks 282-327 |
| | after | 0.39, 0.47% | 0.06, 0.03% | 10.9, 14.3% | 50, 50 ms | energy 304-326, sport-drinks 295-361 |

No cost in frames. The one 433 ms frame was while a spot played, in master's last run. With the kit, energy's prepares were 10 to 26 ms slower (medians 315 against 295 ms) over six each, about the run-to-run spread, and all well within 500 ms. Nothing was skipped.

## Accent text and tag text chosen for what they sit on (issue #69, 2026-11-18)

news 1.3.3, agenda 1.2.2, clock 1.2.2, cstore-promo 1.2.3, photo-promo 1.2.2 and menu-board 1.2.2 choose accent-coloured text (and photo-promo's and menu-board's tag text) in `prepare` with the SDK's `readableOn`: one or two `getComputedStyle` reads, and in agenda a 1x1 canvas paint and read per row to resolve its `color-mix` card. This branch's player at a subdirectory of the rig, with `examples/stress` built from master's templates (before) and this branch's (after) beside it, with no kit and with a light kit (a scratch copy of the project with a `brand.json`: white background, amber accent). Cut, 60 s per run after 10 s to settle, HTTP cache cleared and the service worker bypassed before each run, the soak logger stopped, `device/pi/isolate.py`'s measurement plus `__sf.prepares`. Two playlists per run: sport-drinks, clock, holidays, news; and menu, photo-river, meeting-room, photo-berries. Order alternated. Set 1 was measured before #73 (#71) landed, on its bundles; set 2 again after merging it, on the bundles that ship.

| Content | Build | Runs | Overall | Playing | Loading next | Worst frame |
| --- | --- | --- | --- | --- | --- | --- |
| stress, no kit | before | 6 | 0.06-0.19% | 0.00-0.03% | 2.6-11.7% | 50 ms |
| | after | 6 | 0.06-0.25% | 0.00-0.11% | 2.4-8.2% | 83 ms |
| stress, light kit | before | 6 | 0.00-0.17% | 0.00% | 0.0-10.2% | 50 ms |
| | after | 6 | 0.00-0.17% | 0.00-0.03% | 0.0-7.6% | 33 ms |

Prepares over both sets and kits (ms, before / after): meeting-room (agenda) median 194 / 214, 151-220 / 175-287; holidays (agenda) 166 / 163; clock 176 / 177; news 158 / 161; sport-drinks (cstore-promo) 192 / 195; menu 167 / 167; photo-berries 200 / 201; photo-river 213 / 214.

No cost in frames: the ranges overlap run for run, and the one 83 ms frame was in set 1's second after run with no kit. Agenda's meeting room, the spot with the most rows, prepares about 20 ms slower, the canvas read per row; well within 500 ms. The other templates are within run-to-run noise. Nothing was skipped.

## No WebRTC in template frames (issue #91, 2026-11-19)

The template's policy runs only the bundle's classic scripts, by hash, each rewritten to start (after its directive prologue) with a guard that deletes `RTCPeerConnection` and `webkitRTCPeerConnection` from `this`; a second policy allows no script URL. The player builds both policies and the rewritten bundle at every template load (`containedFrames` in `packages/player-core`; see Template containment in `docs/architecture.md`). Master's player (`96cd45b`), this branch's (`504ad0c`) and, for the two cases found in the re-check, the PR's previous head (`cd3b308`), at subdirectories of the rig, served on `http://localhost:8090` so the kiosk's own origin and caches were not touched.

WebRTC, in a new tab of the kiosk's Chromium 156: the browser tests' fixture modes (a peer connection to a STUN server on UDP 34780 and a TURN server on TCP 34781, both on the Pi's loopback; `external-script` asks for `http://127.0.0.1:34781/x.js` with the template's own hash as `integrity`), 14 s, so the spot came up three times. Datagrams, then TCP connections:

| Mode | Master | Previous head | This branch |
| --- | --- | --- | --- |
| `webrtc` (the template's own window) | 9, 3 | | 0, 0 |
| `webrtc-srcdoc` (a frame it adds runs its own script) | 9, 3 | | 0, 0 |
| `webrtc-javascript-url` | 9, 3 | | 0, 0 |
| `webrtc-markup` (the frame is in the bundle's markup, so every spot of it has one) | 24, 8 | | 0, 0 |
| module copy (one of its classic scripts, declaring `function window`, run as a module in a frame it adds) | 24, 8 | 23, 8 | 0, 0 |
| `external-script` | 0, 0 (no hashes in its policy) | 0, 3 (requested) | 0, 0 |

Frames: the full 16-spot `examples/stress` playlist, cut, 120 s per run after 10 s to settle, HTTP cache cleared, the service worker bypassed and the origin's storage cleared before each run, the soak logger and the supervisor stopped (the kiosk page left the player's origin, so it did not beat), `device/pi/isolate.py`'s measurement plus `__sf.prepares`. Order: master, branch, branch, master.

| Build | Overall | Playing | Loading next | Worst frame | Prepares, median and max (13 each) |
| --- | --- | --- | --- | --- | --- |
| Master | 0.35, 0.33% | 0.11, 0.13% | 9.1, 7.8% | 117, 117 ms | 243 / 371, 233 / 512 ms |
| This branch | 0.43, 0.43% | 0.14, 0.13% | 10.3, 10.3% | 100, 117 ms | 243 / 529, 267 / 446 ms |

`containedFrames` itself, timed in a tab of the same Chromium on a 79 kB stress bundle, 30 times: 0.9 ms median, 0.4 ms at best, 11.6 ms on the first (cold) call. That is well inside the spread between runs: the previous session of this issue had master higher (0.60, 0.37% against 0.39, 0.39%), and both builds here have one prepare over 500 ms. Nothing was skipped.

After the second re-check the guard goes right after the exact `"use strict";` every bundle script starts with, with no prologue matching (`cea6a31`). One more round, same method, master `50c0dfe` against the branch, master/branch/branch/master; `webrtc` sent 9 datagrams and 3 TURN connections on master and nothing on the branch:

| Build | Overall | Playing | Loading next | Worst frame | Prepares, median and max (13 each) |
| --- | --- | --- | --- | --- | --- |
| Master | 0.62, 0.36% | 0.14, 0.10% | 17.6, 10.2% | 300, 100 ms | 235 / 660, 249 / 345 ms |
| This branch | 0.39, 0.37% | 0.14, 0.13% | 9.1, 9.2% | 100, 117 ms | 236 / 534, 242 / 380 ms |

No cost; the 300 ms frame was again in master's first run after the cache was cleared. Nothing was skipped.

After the third re-check the player finds a bundle's scripts with an HTML parser (parse5, `bundleScripts` in the contract) and arms them at their offsets. That parse costs, in a tab of the kiosk's Chromium on a 79 kB stress bundle, 12.4 ms median and 91 ms on the first, cold call (the text matcher it replaced took 0.9 ms), and the player's main script grows from 68 to 221 kB (24 to 66 kB gzipped). Master `7f03512` against the branch; `webrtc` sent 9 datagrams and 3 TURN connections on master and nothing on the branch.

| Build | Overall | Playing | Loading next | Worst frame | Prepares, median and max (13 each) |
| --- | --- | --- | --- | --- | --- |
| Master | 0.69, 0.42% | 0.19, 0.13% | 17.3, 10.8% | 300, 100 ms | 247 / 626, 228 / 460 ms |
| Branch, parsing at every prepare | 0.61, 0.61% | 0.16, 0.17% | 14.6, 14.0% | 117, 150 ms | 299 / 464, 266 / 694 ms |
| Master | 0.40, 0.40% | 0.10, 0.16% | 11.6, 8.5% | 100, 150 ms | 256 / 358, 228 / 545 ms |
| Branch, parsed once per bundle (`47b4492`) | 0.49, 0.56% | 0.10, 0.19% | 13.3, 12.3% | 100, 150 ms | 272 / 469, 259 / 456 ms |

Parsing at every prepare made prepares 30 to 50 ms slower, so the player now keeps the result per bundle hash for the manifest playing. Each run above reloads the page, so about half its prepares still parse a bundle for the first time. A longer pair (240 s each, 27 prepares) split them: a spot's first prepare took 246 ms median on master and 261 ms on the branch; repeats took 213 and 231 ms. Overall dropped frames were 0.37 and 0.49%. Master alone has measured 0.29 to 0.69% across this issue's sessions, so the difference is within the spread, but the branch now tends to the higher side, by about 0.1 point overall and 15 to 20 ms per prepare. All runs are within the 1% budget. Prepares over 500 ms happened in both builds (master 545, 626 ms; branch 694, 713 ms). Nothing was skipped.

### After the merge: master before and after #100 (2026-11-19)

The check after #100 merged (`f78da0d`): master just before it (`19ebbac`) against the merge, both built with `pnpm build:player` (main script 72 and 225 kB). Same method as above: `examples/stress` built once from `f78da0d` (no brand kit) and served to both players, each build at `http://localhost:8090/c100/<build>/`, the full 16-spot playlist, cut, 120 s per run after 10 s to settle, HTTP cache cleared, the service worker bypassed and the origin's storage cleared before each run, the soak logger and the supervisor stopped, `device/pi/isolate.py`'s measurement plus `__sf.prepares`. Six runs per build, starting 23:29 at night: before, after three times, then after, before three times. Every run drew 7202 frames, and nothing was skipped.

| Build | Overall (`all%`) | Playing (`play%`) | Loading next | Worst frame | Prepare median per run (13 each) | Prepare max per run |
| --- | --- | --- | --- | --- | --- | --- |
| Before (`19ebbac`) | 0.67, 0.42, 0.36, 0.37, 0.35, 0.44% | 0.17, 0.14, 0.10, 0.11, 0.13, 0.14% | 15.3, 9.6, 9.1, 9.6, 7.9, 10.7% | 317, 117, 117, 117, 117, 117 ms | 262, 238, 277, 257, 242, 242 ms | 723, 590, 434, 390, 526, 567 ms |
| After (`f78da0d`) | 0.49, 0.50, 0.86, 0.47, 0.54, 0.61% | 0.10, 0.13, 0.47, 0.11, 0.13, 0.17% | 13.6, 12.7, 13.4, 13.3, 14.2, 14.5% | 100, 133, 367, 117, 117, 117 ms | 264, 291, 263, 252, 245, 262 ms | 464, 454, 460, 416, 477, 718 ms |

Medians of the six runs, before against after: overall 0.40 and 0.52%, playing 0.135 and 0.13%, loading next 9.6 and 13.5%. All 78 prepares of each build: median 247 and 263 ms, 90th percentile 390 and 406 ms, over 500 ms 4 and 1 times.

- **Playing: no change.** Five of six runs per build are 0.10 to 0.17%. The outliers are single long frames, one in each build: before's 317 ms frame (with a 150 ms one) was in its first run, the first after the cache was cleared, as in the sections above; after's 367 ms frame was in its third run, while a spot played. That run did not record which spot, and no other run of either build had a frame over 133 ms. Every run is within the 1% budget per play.
- **Loading next and overall: a small cost, beyond the noise.** Every after run lost more frames while the next spot loaded (12.7 to 14.5%) than every before run except the first one after the cache was cleared (7.9 to 10.7%). That puts overall about 0.1 point higher (0.47 to 0.61% against 0.35 to 0.44%, without those two outliers). This is the cost found before the merge (above): parsing a bundle the first time it plays, about 12 ms on the main thread (91 ms cold). Each run reloads the page, so most of its 13 prepares parse a bundle for the first time. A screen that plays one manifest for longer parses each bundle once, so these runs overstate it.
- **Prepares: about 15 ms slower** (pooled medians 247 and 263 ms), as before the merge. Per spot (6 each) the medians move both ways, from news +76 ms to weather-snow -36 ms, within the run-to-run spread.

So #100 costs what it was measured to cost before it merged, and no more. It is not a regression against the budget: frames while a spot plays did not change.

Afterwards the rig went back to master's player (`4196dd3`, which has #100). A kiosk restart came back on the old player's script from Chromium's HTTP cache. The player web server sends no cache headers, so the page needed a reload that ignored the cache (`Page.reload` with `ignoreCache`).

### The playback module (second architecture review, item 2, 2026-11-20)

The playback loop moved out of `src/main.ts` into `src/playback.ts`, with the same order of calls. Master (`acaf49e`) against the branch (`6563e82`), both built with Vite (main script 227 and 229 kB). #144's method: `examples/stress` built once from the branch (no brand kit) and served to both players, each at `http://localhost:8090/cpb/<build>/`, the full 16-spot playlist, cut, 120 s per run after 10 s to settle, HTTP cache cleared, the service worker bypassed and the origin's storage cleared before each run, the supervisor stopped (the soak logger was already stopped), `device/pi/isolate.py`'s measurement plus `__sf.prepares` (15 per run, from page load). Six runs per build, from 14:37 to 15:03: before, after three times, then after, before three times. Every run drew 7135 to 7170 frames, and nothing was skipped.

| Build | Overall (`all%`) | Playing (`play%`) | Loading next | Worst frame | Prepare median per run (15 each) | Prepare max per run |
| --- | --- | --- | --- | --- | --- | --- |
| Before (`acaf49e`) | 0.92, 0.56, 0.53, 0.43, 0.53, 0.47% | 0.19, 0.13, 0.13, 0.13, 0.13, 0.13% | 22.6, 14.6, 14.4, 12.0, 13.7, 11.9% | 300, 133, 100, 117, 133, 117 ms | 297, 286, 254, 248, 296, 234 ms | 658, 462, 457, 369, 438, 691 ms |
| After (`6563e82`) | 0.51, 0.50, 0.51, 0.57, 0.57, 0.58% | 0.13, 0.14, 0.13, 0.16, 0.11, 0.11% | 14.1, 12.8, 13.7, 14.1, 15.8, 16.4% | 100, 150, 100, 117, 117, 167 ms | 263, 261, 241, 273, 282, 231 ms | 381, 440, 601, 458, 444, 718 ms |

Medians of the six runs, before against after: overall 0.53 and 0.54%, playing 0.13 and 0.13%, loading next 14.0 and 14.1%. All 90 prepares of each build: median 260 and 265 ms, 90th percentile 397 and 381 ms, over 500 ms 3 and 3 times. No change: every figure is within the run-to-run spread. Before's first run, the first after the cache was cleared, has the 300 ms frame (while loading) and the highest loss, as in the sections above; the worst frames otherwise are 100 to 167 ms in both builds.

Afterwards the rig went back to the player it had (`index-Dwf3l023.js`, checked in the page after the kiosk restart), on `kiosk.env.cloud`, with the supervisor running.

### Bound fields in player-core (second architecture review, item 4, #155, 2026-11-20)

A snapshot the player is offered is now checked by `packages/player-core/src/bound.ts`, the rule the sync and the poller use too, which also refuses a table that lacks a mapped column; the spot's locale comes from `screenLocale`. Nothing that draws changed. Master (`3cecf24`) against the branch (`fd682f7`), both built with Vite (main script 229.20 and 229.63 kB). #144's method, as for the playback module above: `examples/stress` built once from the branch and served to both players at `http://localhost:8090/cpb155/<build>/`, the full 16-spot playlist, cut, 120 s per run after 10 s to settle, HTTP cache cleared, the service worker bypassed and the origin's storage cleared before each run, the supervisor stopped (the soak logger was already stopped). Six runs per build, from 20:47 to 21:13, in the order before, after, after, before, before, after, after, before, before, after, after, before. Every run drew 7201 or 7202 frames, and nothing was skipped.

| Build | Overall (`all%`) | Playing (`play%`) | Loading next | Worst frame | Prepare median per run (15 each) | Prepare max per run |
| --- | --- | --- | --- | --- | --- | --- |
| Before (`3cecf24`) | 0.87, 0.57, 0.58, 0.81, 0.67, 0.68% | 0.20, 0.13, 0.14, 0.11, 0.13, 0.13% | 20.8, 15.2, 15.8, 21.4, 17.8, 19.2% | 300, 117, 134, 367, 250, 117 ms | 281, 285, 257, 296, 267, 246 ms | 747, 470, 653, 804, 517, 634 ms |
| After (`fd682f7`) | 0.47, 0.49, 0.53, 0.49, 0.72, 0.46% | 0.10, 0.07, 0.11, 0.10, 0.39, 0.14% | 12.7, 13.8, 14.5, 13.5, 12.4, 11.4% | 133, 83, 100, 117, 283, 117 ms | 249, 263, 275, 261, 252, 260 ms | 712, 527, 456, 507, 420, 459 ms |

Medians of the six runs, before against after: overall 0.68 and 0.49%, playing 0.13 and 0.11%, loading next 18.5 and 13.1%. All 90 prepares of each build: median 267 and 262 ms, 90th percentile 440 and 413 ms, over 500 ms 7 and 3 times. No cost. The branch's losses while loading are lower in this session; nothing in the change runs while a spot loads (a snapshot is checked when it is offered, once a minute here), so that is the session's spread, not a gain.

Afterwards the rig went back to the player it had (`index-Bx5JgWcb.js`, checked in the page after the kiosk restart), on `kiosk.env.cloud`, with the supervisor running.

After the review, the player also offers a snapshot it refused for the manifest playing to the next manifest it adopts, when the sync had named that one. The same method, master (`3cecf24`'s player, which master has not changed since) against `6155e28` (main script 229.97 kB), three runs each from 22:01 to 22:14 in the order before, after, after, before, before, after, every run 7201 to 7203 frames with nothing skipped: overall 0.72, 0.44, 0.60% against 0.53, 0.49, 0.54%; playing 0.13, 0.10, 0.20% against 0.13, 0.10, 0.13%; loading next 19.4, 12.1, 13.8% against 14.2, 13.3, 14.0%; all 45 prepares median 257 and 269 ms, 90th percentile 448 and 358 ms, over 500 ms 2 and 0 times. No cost. The rig went back to the same player on `kiosk.env.cloud`, with the supervisor running.

## The sun and moon cross the sky (issue #70, 2026-11-18)

weather 1.3.0 places the sun or moon on an arc from sunrise, sunset and `now()`, mixes the day and night skies, and adds a dawn or dusk glow, the moon's phase (a `clip-path`) and stars. Four spots with fixed data, with sunrise and sunset set around the time of the run: clear midday, partly cloudy 5 min after sunset (glow, clouds, faint stars), clear night (moon, stars), rain 5 min after sunset (glow muted, rain tiles). Before: master's weather 1.2.1 with `isDay` instead. This branch's player at a subdirectory of the rig, cut, 45 s per spot after 10 s to settle, HTTP cache cleared and the service worker bypassed before each run, the soak logger stopped, `device/pi/isolate.py`'s measurement plus `__sf.prepares`. Order before, after, after, before. Portrait by rotating the output (`wlr-randr --transform 90`; cage resizes Chromium to 1080×1920), restored afterwards.

| Orientation | Spot | Overall (before; after) | Playing (before; after) | Worst frame | Prepares, ms (before; after) |
| --- | --- | --- | --- | --- | --- |
| Landscape | midday | 0.11, 0.22%; 0.15, 0.22% | 0.00; 0.00% | 33-50; 33-50 ms | 164-182; 166-185 |
| | dusk | 0.19, 0.19%; 0.15, 0.15% | 0.00; 0.00% | 33; 33 ms | 168-206; 167-183 |
| | night | 0.00, 0.07%; 0.04, 0.00% | 0.00; 0.00% | 17-33; 17-33 ms | 147-151; 151-154 |
| | rain at dusk | 1.96, 1.67%; 1.67, 1.63% | 1.23, 1.00; 0.88, 0.96% | 133; 117 ms | 372-500; 385-473 |
| Portrait | midday | 0.67, 0.59%; 0.70, 0.67% | 0.27, 0.23; 0.30, 0.30% | 67; 67 ms | 238-285; 239-286 |
| | dusk | 0.59, 0.67%; 0.67, 0.67% | 0.26, 0.34; 0.30, 0.38% | 67; 67 ms | 211-254; 241-275 |
| | night | 0.19, 0.22%; 0.19, 0.15% | 0.15, 0.19; 0.15, 0.11% | 33; 33 ms | 151-183; 164-535¹ |
| | rain at dusk | 5.74, 5.33%; 5.77, 5.29% | 4.72, 4.46; 4.55, 4.50% | 100; 83-117 ms | 458-893; 459-904 |

No extra dropped frames and no longer frames. Nothing was skipped. ¹ One of 8 prepares; 12 more, alternating (30 s each), were 164-181 ms after and 150-166 ms before. Rain in portrait drops 4.5-5.7% before and after alike; it is over the 1% budget already in 1.2.1 and is not changed here.

The first version drew the stars as twelve full-screen repeating `radial-gradient` layers, and the stars and glow through `opacity`. In portrait it played dusk and night with a 167-200 ms frame at every play (1.4-1.9% dropped, against 0.3-0.6%), and landscape dusk dropped 0.94% while playing (0.00%). Those layers are rastered as the frame comes on screen. Stars as 60 small dots, and the glow's strength in its gradient stops' alpha, removed it (the table).

## Accent text measured on its real backdrop, 3:1 for large text (issue #92, 2026-11-19)

agenda 1.2.3 (shipped as 1.3.1 after #98, the same bundle), menu-board 1.2.3 and cstore-promo 1.2.4 measure accent-coloured text against what it sits on, resolved with the SDK's `painted` on a 1x1 canvas: menu-board reads its card's style once after the rows are in, agenda paints each kind of card (ordinary, happening now) over both ends of its gradient, four reads at most instead of one per row, and cstore-promo paints the kit's surface over both ends of its stage. Every template with accent text passes `{ large: true }` to `readableOn` (news 1.3.4, shipped as 1.4.1 with the same bundle, clock 1.2.3 and photo-promo 1.2.3 change only that). Same method as #69: this branch's player at a subdirectory of the rig on its own origin (`http://localhost:8090`, so the kiosk's caches are untouched), `examples/stress` built from master's templates (before) and this branch's (after), with no kit and with the demo kit's colours (a scratch copy with a `brand.json`). Cut, 60 s per run after 10 s to settle, HTTP cache cleared and the service worker bypassed before each run, `device/pi/isolate.py`'s measurement plus `__sf.prepares`. Two playlists: sport-drinks, energy, menu, clock; and meeting-room, holidays, news, photo-berries. Order alternated (before, after, after, before), then menu's playlist again for the variants below. The supervisor was stopped during the runs: its liveness check restarts the kiosk 30 s after the kiosk's player stops beating, which it does as soon as the page is navigated away.

| Content | Build | Runs | Overall | Playing | Loading next | Worst frame |
| --- | --- | --- | --- | --- | --- | --- |
| stress, no kit | before | 6 | 0.06-0.22% | 0.00-0.03% | 1.6-11.1% | 50 ms |
| | after | 7 | 0.06-0.33% | 0.00-0.09% | 0.0-17.1% | 67 ms |
| stress, demo kit | before | 5 | 0.06-0.22% | 0.00-0.06% | 1.6-11.4% | 50 ms |
| | after | 4 | 0.06-0.25% | 0.00% | 3.1-12.2% | 67 ms |

Prepares (ms, median before / after, over both kits): meeting-room (agenda) 185 / 178, holidays (agenda) 150 / 146, menu (menu-board) 192 / 203, sport-drinks (cstore-promo) 220 / 211, energy (cstore-promo) 225 / 234, clock 167 / 167, news 151 / 149, photo-berries 199 / 198.

No cost in frames: the ranges overlap and nothing was skipped. Agenda's meeting room is about 7 ms faster than master and gives back about a third of #69's 20 ms, now that a card is read once per kind and not per row. Menu-board prepares about 11 ms slower (before 167-201, after 197-229, 14 prepares each), well within 500 ms. Four variants did not move it, so it is not the canvas: `willReadFrequently: true` (200 ms), compositing the colours arithmetically with no canvas (204), reading the first card before the other rows are in (202, 234), and a registered `@property --card` read from the stage's style with no row's style read at all (193-221). cstore-promo's two prepares move in opposite directions, run-to-run noise.

Review fixes (PR #104): clock 1.2.3 now measures its greeting over its accent glow, one more 1x1 canvas read in `prepare` (`painted(bg, [accent, 0.12])`), and photo-promo's eyebrow keeps 4.5:1 (no canvas). Same method, 2026-11-19 07:49, master's templates (clock 1.2.2) against this branch's, no kit and the demo kit, before, after, after, before; playlists sport-drinks, energy, menu, clock and clock, photo-berries, photo-river; 60 s each.

| Content | Build | Runs | Overall | Playing | Loading next | Worst frame |
| --- | --- | --- | --- | --- | --- | --- |
| stress, no kit | before | 4 | 0.11-0.39% | 0.00-0.03% | 5.2-13.7% | 67 ms |
| | after | 4 | 0.28-0.36% | 0.00-0.03% | 10.7-12.5% | 83 ms |
| stress, demo kit | before | 4 | 0.17-0.25% | 0.00% | 8.1-9.4% | 67 ms |
| | after | 4 | 0.08-0.33% | 0.00-0.03% | 2.7-12.9% | 83 ms |

Clock prepares 182 / 180.5 ms (median before / after, 20 each, 144-268 / 146-266): the canvas read costs nothing measurable. photo-berries 215.5 / 216.5, photo-river 233 / 231.5. menu (menu-board) 200 / 217, the same gap as above. The rig was slower than in the night's runs for every spot (energy 298 ms against 225), so compare within this table only. Frames while playing are unchanged; the 83 ms frames are within what earlier sections record from run to run.

## Table bindings: menu-board fed by a CSV (issue #84, 2026-11-19)

menu-board's items from a table binding (1.3.0 here; measured on 1.2.2's bundle, before #104's contrast change, which the mapping does not touch: it runs in the player) (the contract's `tableItems`: column mapping, a filter, cut to `maxItems`, run by the player as the spot prepares) against the same template with its items typed. A scratch copy of `examples/stress` with two spots: `menu-typed`, 12 typed items, and `menu-table`, bound to a `TableFeed` snapshot of 24 rows (2x `maxItems`; every third price a JSON number, written in the screen's locale), filtered to one section that every row is in, so 12 are drawn. This branch's player at a subdirectory of the rig, the content beside it with the snapshot at `data/menu-table.json`; HTTP cache cleared and the service worker bypassed before each run, the soak logger stopped, `device/pi/isolate.py`'s measurement plus `__sf.prepares`, 60 s per run after 10 s to settle. A screenshot confirmed 12 rows from the table on screen, and `__sf.dataRejected` stayed empty.

| Spots | Transition | Runs | Overall | Playing | Loading next | Worst frame | Prepares (ms) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| menu-typed | cut | 3 | 0.03-0.06% | 0.00-0.03% | 1.5-1.6% | 33 ms | 153-345, median 165 |
| menu-table | cut | 3 | 0.03% | 0.00-0.03% | 0.0-1.6% | 33 ms | 151-235, median 164 |
| menu-typed, photo-river | fade 600 | 2 | 0.14, 0.19% | 0.09, 0.06% | 2.9, 6.7% | 50, 67 ms | menu 165-375 |
| menu-table, photo-river | fade 600 | 2 | 0.28, 0.11% | 0.12, 0.06% | 7.6, 2.8% | 50, 50 ms | menu 168-254 |

Order alternated (cut: typed, table, table, typed, typed, table; fade: table first, then typed first). No cost: the ranges overlap run for run, and mapping 24 rows adds nothing visible to a prepare (medians 164 and 165 ms). Only `maxItems` rows reach the template, so a longer file costs the player one pass over its rows (the snapshot limit, 64 kB, bounds it). The one 67 ms frame was in a typed run. Nothing was skipped.

## Takeovers cut in and end offline (M3-19, 2026-11-19)

This branch's player (`m3-19-playlist-assignment`) on the rig, synced from a local API on the Mac over the LAN (`wrangler dev`, the screen's own credential, `?poll=10`), content pushed with `sf push`, which notifies the screen's socket as a publish does. Two playlists of one 60 s image spot each: `main`, the default, and `flash`. A takeover is a schedule entry for `flash` with `startsAt`/`endsAt`, priority 100. Times are the player's own `__sf.log` (`startedAt` of each spot) against the Mac's clock when `sf push` returned; the two clocks agreed to within the ssh round trip (about 0.2 s).

| Trial | Takeover pushed, on screen after | Cut, s into the 60 s spot | Takeover removed by a publish, `main` on screen after | Cut, s into the spot |
| --- | --- | --- | --- | --- |
| 1 | 0.42 s | 3.6 | 0.28 s | 27.0 |
| 2 | 0.41 s | 30.4 | 0.28 s | 38.1 |
| 3 | 0.18 s | 37.3 | 0.34 s | 24.2 |
| 4 | 0.10 s | 19.2 | 0.26 s | 35.1 |
| 5 | 0.20 s | 26.3 | 0.28 s | 21.1 |

Every change of takeover cut the spot on screen within half a second of the push, wherever the spot was; a publish that changes no takeover still waits for the spot's end (the CMS e2e checks that).

Ending offline: a takeover ending 100 s after it was pushed; once it played, the local API was stopped (04:21:56 UTC; the Pi then got no answer from it, and no sync succeeded after 04:21:45). `endsAt` was 04:23:24.000; `main` started at 04:23:24.016, 39 s into the flash spot. The player's `online` flag turned false only at its next sync, 04:26:17: it reports the last sync, not the socket, as before this change.

### Steady playback with no takeover (M3-19 review, 2026-11-20)

The change adds work at every spot boundary (`activeTakeover` twice more, a timer reset) and none per frame. #91's method, as in "After the merge" above: `examples/stress` built once from master and served to both players, each at `http://localhost:8090/m319/<build>/`, the full 16-spot playlist, cut, 120 s per run after 10 s to settle, HTTP cache cleared, the service worker bypassed and the origin's storage cleared before each run, the soak logger and the supervisor stopped, `device/pi/isolate.py`'s measurement plus `__sf.prepares`. Master `fcee189` against the branch `eec8e29`, master/branch/branch/master, starting 01:00 at night. Every run drew about 7160 frames, and nothing was skipped.

| Build | Overall (`all%`) | Playing (`play%`) | Loading next | Worst frame | Prepares, median and max (13 each) |
| --- | --- | --- | --- | --- | --- |
| Master (`fcee189`) | 0.74, 0.44% | 0.17, 0.10% | 18.6, 12.4% | 300, 100 ms | 271 / 726, 230 / 528 ms |
| This branch (`eec8e29`) | 0.54, 0.50% | 0.14, 0.11% | 14.6, 13.3% | 100, 100 ms | 259 / 396, 256 / 465 ms |

No cost: playing is 0.10 to 0.17% in both, within the spread the sections above found for master alone; master's 300 ms frame was again in its first run after the cache was cleared.

## The eyebrow measured over the photo (issue #124, 2026-11-20)

photo-promo 1.3.0 measures its eyebrow over the photo under it: in `prepare` it draws the part of the photo under the text (wherever the push-in takes it) into a small canvas, one pixel per 4 px in the runs below (one per pixel as painted since the review: next section), paints the shade over it at the text's top and bottom, and reads it once (`readableOver`). Master's player at `http://localhost:8090/cpb124/` (its own origin, so the kiosk's caches are untouched), `examples/stress` built from master's templates (before, photo-promo 1.2.3) and this branch's (after), with no kit and with the demo kit's colours (a scratch copy with a `brand.json`). Playlist photo-berries (1080p photo), photo-river and photo-kitchen (4K photos); cut, HTTP cache and the origin's storage cleared before each run, 10 s to settle, the supervisor stopped, `device/pi/isolate.py`'s measurement plus `__sf.prepares`. Order alternated (before, after, after, before).

The first version awaited `img.decode()` before drawing (round 1, 90 s runs, 22 prepares per build and kit):

| Content | Build | Overall | Playing | Loading next | Worst frame | Prepare median | Range | Over 500 ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| no kit | before | 0.20, 0.26% | 0.00, 0.04% | 7.1, 7.6% | 50 ms | 225 ms | 194-343 | 0 |
| | after | 0.28, 0.31% | 0.04, 0.04% | 5.0, 5.9% | 50 ms | 372 ms | 324-461 | 0 |
| demo kit | before | 0.15, 0.19% | 0.00, 0.06% | 4.6, 4.9% | 33 ms | 213 ms | 195-345 | 0 |
| | after | 0.35, 0.44% | 0.02, 0.06% | 5.7, 8.2% | 67 ms | 409 ms | 346-576 | 1 |

Variants, no kit, 45 s runs, 12 prepares each (master 224 ms in the same set): awaiting the decode and reading the layout with no draw, 284 ms; `createImageBitmap(img, crop, { resizeWidth, resizeHeight })` in place of `drawImage`, 384 ms; a 256x256 canvas (large enough for Chromium to accelerate) with only the corner read back, 392 ms; drawing without awaiting `img.decode()` first, 302 ms. `drawImage` decodes the photo for the canvas itself, so a decode awaited first was a second one.

What ships draws without awaiting the decode (round 2, 60 s runs, 14 prepares per build and kit):

| Content | Build | Overall | Playing | Loading next | Worst frame | Prepare median | Range | Over 500 ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| no kit | before | 0.22, 0.25% | 0.03, 0.03% | 6.9, 8.0% | 50 ms | 230 ms | 211-276 | 0 |
| | after | 0.19, 0.67% | 0.03, 0.44% | 4.2, 5.7% | 267 ms | 304 ms | 279-622 | 2 |
| demo kit | before | 0.19, 0.28% | 0.03, 0.06% | 5.7, 7.2% | 50 ms | 241 ms | 194-332 | 0 |
| | after | 0.25, 0.31% | 0.00, 0.03% | 5.2, 7.1% | 50 ms | 343 ms | 296-477 | 0 |

A cost: the canvas decode adds about 75 to 100 ms to each photo-promo prepare (river, a 4K photo, most: 235 to 434 ms median with no kit), and two of 28 prepares went over 500 ms (449 and 622 ms, berries and river). One run had a 267 ms frame while playing; the other three after-runs were as before. Nothing was skipped. The decode is of the whole photo however small the part read; the template frame cannot fetch its own blob (`connect-src` is `'none'`) to decode a smaller copy off the main thread.

### Review fix: one sample per pixel as painted (2026-11-20)

One sample per 4 px averaged a photo's darkest and lightest detail away: in portrait, where a 4K photo is painted close to 1:1, the demo kit's orange was kept at 2.88:1 over kitchen-4k (PR #168's review). The canvas now has one pixel per pixel of the photo as painted at the push-in's start, over the region the push-in covers, with `willReadFrequently`. Same method with the demo kit's colours, landscape and portrait (portrait by `wlr-randr --transform 90`, restored afterwards), master's player at e55876e.

The first run of it cost far more than the PR's version (prepare median, 14 each: landscape 394 ms against 311, 5 over 500 ms; portrait 656 against 492, 11 over 500 ms), and sampling only the text's box helped little (326 and 533). The cost grew with the number of pixels read: `readableOver` linearised each channel with `**`, three times per pixel. A 256-entry table makes it about 20 times faster (120,000 pixels in 0.3 ms on a Mac, from 6.5). With the table, 50 s runs alternated with master (before) and the PR's previous version:

| Orientation | Build | Runs | Overall | Playing | Worst frame | Prepare median | Range | Over 500 ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| landscape | master | 3 | 0.20-0.30% | 0.00-0.07% | 67 ms | 220 ms | 196-375 | 0 of 18 |
| | one per 4 px | 2 | 0.17-0.30% | 0.00-0.07% | 33 ms | 337 ms | 280-406 | 0 of 12 |
| | **one per pixel (ships)** | 2 | 0.10-0.27% | 0.00% | 50 ms | 322 ms | 294-399 | 0 of 12 |
| | text box only, both push-in ends | 2 | 0.73-0.87% | 0.03-0.52% | 333 ms | 337 ms | 280-694 | 1 of 12 |
| | text box only, push-in start | 2 | 0.20-0.27% | 0.00-0.03% | 50 ms | 330 ms | 286-432 | 0 of 12 |
| portrait | master | 3 | 0.47-0.80% | 0.03-0.14% | 67 ms | 362 ms | 298-565 | 3 of 18 |
| | one per 4 px | 2 | 0.70-1.10% | 0.00-0.14% | 83 ms | 596 ms | 442-691 | 8 of 12 |
| | **one per pixel (ships)** | 2 | 0.60-0.80% | 0.07% | 83 ms | 522 ms | 357-696 | 6 of 12 |
| | text box only, both push-in ends | 2 | 0.57% | 0.00-0.07% | 67 ms | 446 ms | 375-664 | 4 of 12 |
| | text box only, push-in start | 2 | 0.40-0.97% | 0.00-0.53% | 250 ms | 425 ms | 382-625 | 2 of 12 |

What ships costs no more than the version before the review: about 100 ms per prepare in landscape and 160 ms in portrait over master, the canvas decode of the photo. Portrait is slower for every build, master included (3 of its 18 prepares over 500 ms). Sampling only the text's box is not clearly cheaper, and with one end of the push-in it would not measure what the screen shows at the other. Nothing was skipped; the 333, 267 and 250 ms frames were single runs of the box variants.

## Photo samples: what #168's prepare cost was (issue #169, 2026-11-20/21)

#168's eyebrow measurement added about 90 ms to photo-promo's prepare in landscape and 160 ms in portrait. #169 gives each photo a sample, its darkest and lightest pixel per 16 px cell as a small PNG (`ManifestFile.sample`), for photo-promo to read instead of the photo. Same method as above: each build on its own player at `http://localhost:8090/cpb169/<build>/` with its own `examples/stress` content (the demo kit's colours, built for the screen's orientation, so portrait content has the 3413x1920 renditions), photo-berries, photo-river and photo-kitchen, cut, HTTP cache, service worker and origin storage cleared before each run, 10 s to settle, 45-50 s measured, supervisor stopped, `isolate.py`'s measurement plus `__sf.prepares`.

**Reading the sample alone did not help** (landscape, prepare medians pooled over runs of 6): master before #168 (`e55876e`) 226 ms, #168 (`75cb16a`) 310, the sample read after the photo loads 326. Variants on the branch's player: no eyebrow measurement 240; only the box read and `fonts.ready` 244; waiting for the photo's load, no canvas, 320; `await img.decode()` in prepare, no canvas, 284; the sample read without waiting for the photo 326.

**A trace** (CDP `Tracing.start` on the browser target, every process; marks at the start and end of the template's `prepare`):

- In every build the photo is decoded twice off the main thread before `ready`: once for the SDK's `img.decode()` in `settle`, once by the first raster (`ImageDecodeTask`, about 45-75 ms each for a 1080p photo). They take one lock and run one after the other.
- With no measurement, the SDK's decode is requested before the photo has loaded and runs first; `ready` follows it, and the raster's decode runs beside the first frames: init to ready 120-200 ms.
- #168's `prepare` takes 107-195 ms: 70 ms of it is the photo decoded on the main thread for the canvas (`OffscreenCanvasRenderingContext2D::FinalizeFrame`, `DecodingImageGenerator::getPixels`). The two decodes off the main thread come after.
- When `prepare` waits (for the photo's load, or a sample's decode), a frame commits with the loaded photo meanwhile, the raster's decode is scheduled first, and the SDK's `img.decode()` waits behind it: `ready` then waits for both decodes, about 80 ms more. Calling `img.decode()` at the start of prepare makes it worse (365 ms): each call decodes again.

**The fix** (photo-promo 1.4.0): the photo is `visibility: hidden` until `prepare` returns, so no frame paints it first, and with a sample its size is taken from the sample, to the cell, so prepare does not wait for it to load. Hiding the photo alone, in #168's version, does not help (329 ms): its main-thread decode stays.

| Orientation | Build | Runs | Prepare median | Run medians | Range | Over 500 ms | Playing | Worst frame |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| landscape | before #168 (`e55876e`) | 6 | 230 ms | 218-261 | 194-344 | 0 of 36 | 0.00-2.95% | 1300 ms |
| | master (`f9ddeba`, #168) | 6 | 318 ms | 300-327 | 264-613 | 1 of 36 | 0.00-0.23% | 383 ms |
| | **#169** | 6 | 259 ms | 243-277 | 227-679 | 1 of 36 | 0.00-0.04% | 333 ms |
| portrait | before #168 | 6 | 415 ms | 396-595 | 294-853 | 10 of 35 | 0.04-0.97% | 333 ms |
| | master | 6 | 683 ms | 586-1014 | 382-1668 | 20 of 31 | 0.00-1.00% | 417 ms |
| | **#169** | 6 | 427 ms | 415-487 | 329-905 | 10 of 33 | 0.04-0.32% | 350 ms |

Runs alternated (before, master, fix, fix, master, before, three times) on 2026-11-21 00:08-00:37; nothing was skipped. Against before #168: portrait +12 ms (95% bootstrap interval -68 to +49 ms, Mann-Whitney p 0.42), within noise; landscape +29 ms (1.5 to 47.5 ms, p 0.004), not. The landscape rest is the measuring's own main-thread work (a forced style and layout of about 12 ms, the sample's decode and canvas) not yet traced. The before runs' 1300 ms and 467-533 ms frames while playing were in three of its six landscape runs and none of the others'.

## The look kit (issue #190, 2026-11-21)

The kit's test template (`packages/template-looks/looks-test`) under each look. The layout: a headline, body, figure and meta beside a 1080p photo (berries-1080) that drifts, a crawl, a pulsing dot and a wobbling eyebrow, all switched on. The branch's player was at `http://localhost:8090/cpb190/` (its own origin) with content built per orientation, each look a spot of 10 s played on its own. Method: `device/pi/isolate.py`'s measurement pointed at that player, 10 s to settle and 30 s measured. The HTTP cache and the origin's storage were cleared and the service worker bypassed before each spec, the supervisor stopped, and `__sf.prepares` read after each spec. The five prepares of a spec include its first, which follows a cold load: 520 to 661 ms in every spec. Portrait was set with `wlr-randr --transform 90` and restored afterwards.

| Orientation | Transition | Look | Overall | Playing | Loading next | Worst frame | Prepares (ms) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| landscape | cut | Pop | 0.28% | 0.00% | 8.6% | 50 ms | 562, 312, 311, 326, 308 |
| | | Poster | 0.50% | 0.00% | 10.3% | 67 ms | 637, 331, 343, 627, 456 |
| | | Night | 0.33% | 0.00% | 10.9% | 50 ms | 520, 280, 295, 293, 305 |
| | | Corporate | 0.39% | 0.00% | 12.1% | 67 ms | 629, 439, 319, 323, 286 |
| | fade | Pop | 0.78, 0.61, 0.67% | 0.12, 0.06, 0.00% | 13 to 19% | 117, 67, 67 ms | 533, 329, 414, 310, 326 |
| | | Poster | 0.33% | 0.00% | 9.5% | 50 ms | 661, 330, 328, 364, 344 |
| | | Night | 0.44% | 0.00% | 14.0% | 67 ms | 618, 308, 311, 294, 325 |
| | | Corporate | 0.39% | 0.00% | 13.7% | 50 ms | 551, 279, 278, 276, 275 |
| portrait | cut | Pop | 1.28% | 0.41% | 19.8% | 83 ms | 561, 626, 478, 446, 461 |
| | | Poster | 0.89% | 0.06% | 15.5% | 67 ms | 605, 507, 759, 441, 419 |
| | | Night | 1.06% | 0.06% | 19.0% | 67 ms | 588, 483, 665, 462, 453 |
| | | Corporate | 1.33% | 0.29% | 20.2% | 83 ms | 577, 466, 445, 655, 438 |
| | fade | Pop | 2.33% | 0.43% | 21.8% | 83 ms | 543, 728, 466, 445, 543 |
| | | Poster | 1.39% | 0.06% | 16.5% | 67 ms | 609, 649, 483, 498, 721 |
| | | Night | 1.39% | 0.12% | 15.9% | 83 ms | 542, 516, 486, 464, 506 |
| | | Corporate | 1.89% | 0.25% | 21.5% | 83 ms | 564, 474, 582, 446, 513 |

Prepare medians over cut and fade (10 each): landscape Pop 326, Poster 354, Night 307, Corporate 303 ms; portrait Pop 511, Poster 556, Night 496, Corporate 494 ms. While fading, landscape dropped 0 to 2.2% of frames and portrait 7.5 to 17.4%. The 117 ms frame came in one of three landscape Pop fade runs only. Nothing was skipped.

- **Decoding a look's fonts is not the cost.** In the player page, `new FontFace(name, url(<the bundle's data: URL>)).load()` takes 2 to 3 ms per family, median of 5, two rounds: Inter 2.4 to 3.3, Bricolage Grotesque 2.0 to 2.4, Instrument Serif's two faces 2.2 to 2.9, Unbounded 2.4 to 2.8, Space Mono's two faces 1.7 to 2.3, Inter Tight 2.2 to 2.3 ms. So a look's own faces cost under 10 ms: Night, with three families, the most.
- **A bundle with only Pop's faces, first A/B** (re-measured below, which corrects it). The same template with only Pop's faces in its bundle (139,470 bytes, against 369,674) was played alternately with the full one, Pop, cut, three runs each. Landscape: prepare median 323 against 475 ms (15 each), overall 0.28, 0.50, 0.72% against 0.61, 0.89, 0.83%. Portrait: 426 against 517 ms, overall 1.83 (one 300 ms frame while playing), 1.28, 1.11% against 1.55, 1.72, 1.78%. Part of it is the player's own reading of every bundle before it frames it (`containedFrames`, parse5 and a SHA-256 of the script), measured in the kiosk page: 43 to 47 ms for the full bundle, 13 to 16 ms for Pop's. The rest was put down to Chromium parsing the larger document; the trace below does not bear that out. Its landscape median (475 ms) also disagreed with the per-look table above, which measured the same full bundle and look at 326 ms.
- In portrait the test template is over 1% overall even with Pop's faces alone, and its prepares are near or over 500 ms. Its frames are dropped while the next spot loads (16 to 24%); while it only plays it stays at 0.06 to 0.43%. Each template built on the kit (#197 to #202) measures its own layout.

### Re-measured for the review (2026-11-21, 03:20 to 04:10)

The same player and method, the bundles rebuilt with the fonts' licence notice (375,031 and 144,827 bytes), Pop, cut, 10 s spots, 30 s measured after 10 s to settle. Medians leave out each run's first prepare, which follows a cold load; those are given apart.

**The A/B, alternated ABBA twice per orientation (four runs, 16 prepares each):**

| Orientation | Bundle | Prepare median | Per run, after the first | First prepare | Overall | Playing | Worst frame |
| --- | --- | --- | --- | --- | --- | --- | --- |
| landscape | Pop's faces | 294 ms | 275-312 in every run | 417-425 ms | 0.28-0.33% | 0.00% | 33-67 ms |
| | all four looks | 415 ms | 309-388 (one 690), 421-468, 409-475, 326-344 | 544-646 ms | 0.50-1.44% | 0.00-0.06% | 67-300 ms |
| portrait | Pop's faces | 427 ms | 425-516, 406-648 (two runs) | 431-477 ms | 0.89, 1.28% | 0.35, 0.41% | 50-67 ms |
| | all four looks | 485 ms | 432-655, 443-555 (two runs) | 536-727 ms | 1.67, 1.94% | 0.35, 0.41% | 83-100 ms |

- **The full bundle's prepares are bimodal.** Its landscape runs sit either at the Pop-only bundle's level (326-344 ms) or about 130 ms higher (409-475 ms), a whole run at a time. The first per-look table caught the fast mode, the first A/B the slow one. With Pop's faces only, all four landscape runs were fast here.
- **The first prepare after a page loads** is about 180 ms slower with the full bundle in landscape (544-646 against 417-425 ms), every run.
- **The trace finds no thread doing more work for the full bundle.** This was a browser-wide trace (CDP `Tracing.start` on the browser target) over 22 s after 12 s to settle, two traces per bundle in landscape. Summed per prepare, task time per thread was the same within about 20 ms for both bundles: GPU main about 1,500 ms, viz compositor about 700, renderer main threads about 680-700, compositor about 490, browser main about 160, thread pool 78-104. On the renderers' main threads, style, layout and paint took the same time; HTML parsing took about 20 ms a prepare for the full bundle and under 17 ms for Pop's (out of its top 28 events). Under tracing both bundles fell into the slow mode at times: Pop's prepares reached 446 to 591 ms in two of its three traces. So beyond the player's parse and hash (43-47 against 13-16 ms) the gap is waiting, not work, and its cause is not found.
- **300 ms frames.** One came in the first landscape run of the full bundle, while the next spot was preparing (the 690 ms prepare). The other was in the first session's first Pop-only portrait run, while playing. Neither came again in 30 later runs.

**What takes portrait over 1%:** the same full bundle, Pop, with one part switched off at a time, two runs each, alternated (prepares after the first):

| Variant | Overall | Playing | Loading next | Prepares |
| --- | --- | --- | --- | --- |
| everything on | 1.94, 1.67% | 0.35, 0.41% | 25-30% | 432-655 ms |
| no photo drift (`.lk-drift`) | 0.67, 0.72% | 0.12, 0.17% | 12.4% | 430-650 ms |
| no ambient motion (drift, wobble, pulse, ping) | 0.94, 0.44% | 0.06% | 8-18% | 381-554 ms |
| no `will-change` on the kit's classes | 1.50, 1.28% | 0.35, 0.41% | 18-20% | 449-768 ms |
| no crawl (`showCrawl` off) | 1.22, 1.39% | 0.24, 0.41% | 16-18% | 478-841 ms |
| no photo (`showPhoto` off) | 0.89, 0.61% | 0.06% | 17-21% | 313-333 ms (531 once) |
| Pop's faces only | 1.28, 0.89% | 0.35, 0.41% | 12-20% | 406-648 ms |

- The ablation ran on Pop only; every look drifts its photo (22 to 32 s a cycle). Its "everything on" and "Pop's faces only" rows are the same runs as the portrait A/B above.
- The photo's drift is the largest part of what takes portrait over 1%: a photo the screen's width, rescaled every frame while the next spot loads. With the drift off the template stays under 1% with everything else on (0.67, 0.72%). It is not the only part: the four-look bundle drops more than one with Pop's faces only (1.67, 1.94% against 0.89, 1.28%), most of it while the next spot loads (25 to 30% against 12 to 20%), where its slower prepare falls. Two runs per variant, and earlier Pop-only portrait runs ranged from 0.89 to 1.83%.
- Since then the kit holds `.lk-drift` still in portrait (docs/template-spec.md, Looks).
- The photo is also most of the prepare: with it off, prepares fall from about 480 to about 330 ms, as photo-promo's decode cost (Photo samples, above).
- Dropping `will-change` does not help.

## The Announcement (issue #197, 2026-11-21)

`templates/announcement` in each look, everything on: eyebrow, headline, body, three facts, the meta line and a QR code (`https://example.com/pier-9`) beside a 4K photo (river-4k, scaled by `sf build` to the screen's rendition). Same method as The look kit above: the branch's player at `http://localhost:8090/cp197/`, content built per orientation, each look a spot of 10 s played on its own, 10 s to settle and 30 s measured, the HTTP cache and the origin's storage cleared and the service worker bypassed, the supervisor stopped, `__sf.prepares` read after each spec, portrait set with `wlr-randr --transform 90`. Bundle 397,258 bytes with all four looks (349,236 of it the looks' fonts). Measured at 059d2d8; the one later change to the bundle drops a check for a photo that every spot has.

| Orientation | Transition | Look | Overall | Playing | Loading next | Worst frame | Prepares after the first (ms) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| landscape | cut | Pop | 0.39% | 0.00% | 9.6% | 67 ms | 476, 397, 410, 392 |
| | | Poster | 0.28% | 0.00% | 5.2% | 50 ms | 432, 464, 530, 590 |
| | | Night | 0.39% | 0.00% | 11.3% | 67 ms | 330, 329, 344, 343 |
| | | Corporate | 0.28% | 0.00% | 7.6% | 50 ms | 493, 406, 340, 322 |
| | fade | Pop | 0.33% | 0.00% | 8.1% | 50 ms | 396, 394, 412, 409 |
| | | Poster | 0.33% | 0.00% | 7.6% | 50 ms | 478, 433, 428, 445 |
| | | Night | 0.56% | 0.12% | 11.6% | 67 ms | 313, 378, 364, 394 |
| | | Corporate | 0.33% | 0.00% | 10.2% | 50 ms | 330, 311, 311, 343 |
| portrait | cut | Pop | 0.61% | 0.12% | 5.9% | 67 ms | 798, 847, 868, 827 |
| | | Poster | 0.56% | 0.30% | 4.2% | 50 ms | 595, 609, 641, 691 |
| | | Night | 0.39% | 0.12% | 6.5% | 50 ms | 428, 428, 423, 422 |
| | | Corporate | 0.56% | 0.35% | 5.1% | 50 ms | 449, 427, 427, 424 |
| | fade | Pop | 1.22% | 0.13% | 6.4% | 67 ms | 819, 880, 920, 1049 |
| | | Poster | 0.56% | 0.19% | 5.4% | 50 ms | 596, 612, 611, 610 |
| | | Night | 0.89% | 0.18% | 5.1% | 67 ms | 434, 428, 445, 427 |
| | | Corporate | 0.61% | 0.24% | 5.4% | 50 ms | 502, 421, 402, 419 |

Prepare medians over cut and fade (8 each, the first left out): landscape Pop 403, Poster 455, Night 344, Corporate 335 ms; portrait Pop 858, Poster 611, Night 428, Corporate 426 ms. Each spec's first prepare follows a cold load: 612 to 857 ms in landscape, 929 to 1,095 ms in portrait. While fading, landscape dropped 0% and portrait 1 to 10% of the transition's frames. Nothing was skipped.

- **Within budget in landscape**, every look under 1% overall and none dropped while playing (Night 0.12% in one run), prepares under 500 ms at the median.
- **Portrait: frames within budget except Pop with a fade (1.22%), prepares not for Pop and Poster.** Night and Corporate prepare in about 425 ms, Poster in about 610 and Pop in about 860.
- **What the portrait prepares are made of** (portrait, cut, one run each, prepares after the first): Pop with the photo off 293 to 307 ms, Pop with the facts off 528 to 548, Poster with the photo off 228 to 262. So the photo is most of it, as in The look kit and Photo samples above, and in Pop the facts on top (with them its long-copy fitting takes a step, below). Not the cause: `text-wrap: balance` and `pretty` (Pop 810 to 846, Poster 611 to 670 with plain wrapping), Pop's tilted card and Poster's ink block (Pop 815 to 988, Poster 595 to 665 without them), Bricolage Grotesque's optical sizes (landscape, Pop 396 to 413 with `font-optical-sizing: none`). Night and Corporate carry the same photo at about 425 ms, so why it costs Pop and Poster more is not found yet.
- **Fitting long copy costs a layout per step.** The first build stepped the headline down one size at a time, with the sizes set on the root: Pop, which needs three steps for the default copy in landscape, prepared in 553 to 624 ms (cut). With the sizes set on the copy and the steps searched by halves, and the photo upright (below), it prepares in about 400 ms; with the facts off, which needs no step, 346 to 376 ms.
- **Pop's photo stands straight.** The canvas tilts it 2°; tilted, a drifting photo in a rounded frame dropped 0.77% of frames while playing in landscape (cut, 1.22% overall). Upright, 0.00%.
- Two single long frames came in variants that do not ship (300 ms in the optical-size variant, 333 ms in the plain-wrapping one), both while playing; neither came in the 16 runs of the table.
- **The QR code**, then 18 to 20vmin (version 2, 25 modules and the quiet zone), read back with jsQR from the player's own screenshot (CDP `Page.captureScreenshot`) of Night and Pop in landscape, and still at 30% of the screenshot's size (25% for Night). The review asked for 30vmin: see below.

### Re-measured after the review (2026-11-21, 09:57 to 10:16)

The review of #222 asked for three changes, measured here with the same method and content (the defaults, a QR code and the 4K photo):

- the QR tile at 30vmin in every look;
- facts defaulting to none, so the defaults play at the looks' own sizes with no fit step;
- Poster's photo fading in under its ink block, so that it starts unpainted.

Measured at 9672eac.

| Orientation | Transition | Look | Overall | Playing | Loading next | Worst frame | Prepares after the first (ms) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| landscape | cut | Pop | 0.50% | 0.00% | 13.4% | 67 ms | 363, 362, 378, 359 |
| | | Poster | 0.44% | 0.00% | 13.1% | 67 ms | 313, 328, 328, 343 |
| | | Night | 0.28% | 0.00% | 8.1% | 50 ms | 393, 326, 343, 342 |
| | | Corporate | 0.50% | 0.00% | 12.9% | 67 ms | 312, 372, 456, 324 |
| | fade | Pop | 0.61% | 0.12% | 12.5% | 67 ms | 350, 360, 344, 342 |
| | | Poster | 0.39% | 0.00% | 11.5% | 67 ms | 329, 329, 328, 344 |
| | | Night | 0.50% | 0.00% | 11.5% | 67 ms | 429, 424, 440, 404 |
| | | Corporate | 0.44% | 0.00% | 14.0% | 67 ms | 313, 312, 312, 309 |
| portrait | cut | Pop | 0.78% | 0.41% | 6.9% | 67 ms | 808, 547, 547, 574 |
| | | Poster | 0.50% | 0.23% | 6.1% | 50 ms | 411, 410, 425, 506 |
| | | Night | 0.39% | 0.12% | 6.5% | 50 ms | 413, 427, 407, 421 |
| | | Corporate | 0.33% | 0.12% | 5.3% | 50 ms | 626, 405, 404, 418 |
| | fade | Pop | 1.33% | 0.25% | 7.1% | 67 ms | 899, 749, 557, 800 |
| | | Poster | 1.39% | 0.43% | 7.2% | 67 ms | 468, 448, 466, 465 |
| | | Night | 0.89% | 0.12% | 5.2% | 50 ms | 428, 411, 427, 426 |
| | | Corporate | 0.44% | 0.12% | 6.5% | 50 ms | 426, 406, 405, 439 |

**Prepare medians** over cut and fade (8 each):

| | Pop | Poster | Night | Corporate |
| --- | --- | --- | --- | --- |
| landscape | 360 ms | 329 ms | 399 ms | 313 ms |
| portrait | 662 ms (858 before) | 457 ms (611 before) | 424 ms | 412 ms |

**Poster's photo fading in under the ink block is the reviewer's #168 effect.** (That fade sat on the frame that holds the ink block, so it also hid the wipe; replaced below.)

- Without the fade (the same build otherwise), Poster prepares in 591 to 611 ms in portrait: cut 600, 594, 591, 596; fade 583, 599, 595, 611.
- With it, Poster prepares in 410 to 506 ms.
- One trace of each (browser-wide, 22 s after 12 s to settle) puts the difference in the GPU image decode:
  - without the fade: 141 ms a prepare in `GpuImageDecodeTaskImpl`, in 0.6 decodes a prepare;
  - with it: 46 ms in 0.3 decodes a prepare.
- The photo painted at the intro's first frame was decoded for the screen while the SDK's own decode waited.

**Pop in portrait is still over 500 ms** at a median of 662 ms, though it now takes no fit step. Its prepares spread from 547 to 899 ms.

- A trace of Pop against Night (portrait, cut) finds the same decode work: 44 and 55 ms a prepare.
- The renderer's main thread is the same too: 566 and 620 ms a prepare.
- Pop's compositor, GPU and viz threads do more: 505 against 316 ms, 403 against 343, and 319 against 221 ms a prepare. That is raster and compositing, not script or layout.
- Taking its tilted card away did not help in the first round (above). What else Pop composites that Night does not is the cobalt QR card, which pops in from 0.3 scale, and the wobbling eyebrow. Not found yet.

**Fading.** Portrait Pop and Poster are over 1% with a fade (1.33 and 1.39%), almost all of it in the transition (12 to 13% of its frames).

- One run each. Poster's photo without its fade-in faded at 0.39%, and Poster faded at 0.56% in the first round, so fade runs vary run to run.
- Everything else is under 1%.

**Worst frames.** Pop, Poster and Corporate in landscape, and Pop and Poster fading in portrait, have 67 ms worst frames. That is over the 50 ms rule (`TEMPLATE_BUDGET.maxFrameMs`), and all come while the next spot loads.

**The QR code at 30vmin** reads back from the player's screenshot in every look in landscape, including a 100-character address (version 6, 41 modules):

| Address | Reads down to (share of the screenshot's size) |
| --- | --- |
| short (26 characters), Pop and Corporate | 15%, the smallest tried |
| short, Poster | 20% |
| 100 characters, Pop and Night | 25% |

- The test monitor is 700 mm wide (`wlr-randr`: 700x390 mm, a 32-inch panel), so the tile is about 12 cm on it. On a 55-inch panel it is about 20 cm.
- No phone has scanned it yet.

### Second re-check: the ink wipe kept (2026-11-21, 11:11 to 11:26)

The re-check of #222 found the fade above had taken Poster's ink wipe away: the fade sat on `.photo`, which holds the ink block, so the block faded in with the photo and no frame showed ink. Two ways to keep the photo unpainted with the block opaque over it, Poster in portrait, the defaults with a QR code:

| Poster, portrait | Overall | Playing | Worst frame | Prepares after the first (ms) |
| --- | --- | --- | --- | --- |
| the image's own wrapper at opacity 0 until 50 ms into play, cut, 3 runs | 0.28, 0.44, 0.39% | 0.06, 0.12, 0.12% | 50 ms | 592–657 |
| the same, fade, 3 runs | 0.22, 0.33, 0.39% | 0.00, 0.06, 0.00% | 50 ms | 591–620 |
| the image `visibility: hidden` until the `play` hook, cut, 3 runs | 0.33, 0.33, 0.28% | 0.00, 0.00, 0.06% | 50 ms | 412–532 |
| the same, fade, 3 runs | 0.33, 0.33, 0.33% | 0.00% | 50 ms | 410–432 |

- **At opacity 0 it still costs the decode.** A wrapper at opacity 0 inside the frame (the image a layer of its own, the drift's `will-change`) is back at about 600 ms, as with the photo painted. So the fade on `.photo` saved the decode because it hid the whole layer, ink block and all.
- **Hidden until play keeps both.** The template keeps the image `visibility: hidden` until `play`, the block opaque over it, and Poster prepares at a median of 429 ms (24 prepares) with no frame dropped while playing. The ink block covers the frame whole as play starts, and a browser test reads the frame's centre: ink at the start of play, the photo once the wipe is done.
- **Pop's portrait fade, 3 runs:** 1.50, 1.44 and 1.61% overall (0.43 to 0.51% while playing, 11 to 13% of the transition's frames). Worst frames 83, 67 and 83 ms. Prepares 533 to 1,028 ms, median 564. Over 1% every time, so not noise. Its cut stays under 1% (0.78%, above).
- **Pop with three facts and a QR code** (the issue's "date, time, place"), portrait, cut, one run: 0.78% overall, 0.36% playing, a 67 ms worst frame. Prepares 802–854 ms: the fit takes a step, about 280 ms more than the defaults.
- So Pop in portrait misses the budget on prepare (median 564 to 662 ms) and on the fade (about 1.5%). That is left for the owner to waive, with a follow-up for its three ablations.

## Countdown (issue #198, 2026-11-21)

`templates/countdown` at `6524776`, each look a 10 s spot played on its own, in the screen's zone (New York): a countdown 12 days, 3 hours and minutes away, in days, hours and minutes (its minutes tick), with two facts and every toggle on, and a count-up 210 days since its target with a record of 301 (Poster's record panel, Night's record cards, Corporate's scale). The branch's player was at `http://localhost:8090/cp198/<orientation>/` with content built per orientation; portrait was set with `wlr-randr --transform 90` and restored afterwards. Method as for Room status: `device/pi/isolate.py`'s measurement pointed at that player, 10 s to settle and 30 s measured, the HTTP cache and the origin's storage cleared and the service worker bypassed before each spec, the supervisor and the soak logger stopped, `__sf.prepares` read after each spec. The first of a spec's five prepares follows a cold load.

| Orientation | Transition | Spot | Overall | Playing | Loading next | Worst frame | Prepares (ms) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| landscape | cut | Pop, down | 0.50% | 0.00% | 17.3% | 67 ms | 623, 365, 326, 261, 259 |
| | | Poster, down | 0.39% | 0.00% | 13.7% | 67 ms | 564, 232, 250, 331, 257 |
| | | Night, down | 0.33% | 0.00% | 14.0% | 50 ms | 573, 245, 229, 232, 243 |
| | | Corporate, down | 0.44% | 0.00% | 20.0% | 50 ms | 668, 243, 213, 211, 226 |
| | | Pop, up | 0.50% | 0.11% | 12.7% | 67 ms | 584, 282, 378, 258, 259 |
| | | Poster, up | 0.39% | 0.00% | 14.6% | 67 ms | 579, 228, 228, 281, 276 |
| | | Night, up | 0.28% | 0.00% | 11.9% | 50 ms | 589, 248, 218, 230, 243 |
| | | Corporate, up | 0.28% | 0.00% | 11.6% | 50 ms | 659, 277, 212, 244, 242 |
| | fade | Pop, down | 0.39% | 0.06% | 12.5% | 50 ms | 656, 311, 262, 245, 276 |
| | | Poster, down | 0.39% | 0.00% | 12.5% | 67 ms | 604, 300, 301, 329, 296 |
| | | Night, down | 0.44% | 0.00% | 17.8% | 50 ms | 566, 230, 229, 280, 230 |
| | | Corporate, down | 0.28% | 0.00% | 11.6% | 50 ms | 559, 247, 247, 229, 229 |
| portrait | cut | Pop, down | 0.33% | 0.11% | 8.5% | 50 ms | 616, 225, 222, 302, 218 |
| | | Poster, down | 0.39% | 0.00% | 13.2% | 67 ms | 593, 287, 282, 296, 298 |
| | | Night, down | 0.22% | 0.00% | 9.5% | 50 ms | 585, 209, 210, 209, 260 |
| | | Corporate, down | 0.17% | 0.00% | 7.7% | 33 ms | 679, 208, 206, 206, 207 |
| | | Pop, up | 0.17% | 0.00% | 7.1% | 33 ms | 723, 244, 225, 222, 220 |
| | | Poster, up | 0.44% | 0.00% | 14.8% | 67 ms | 596, 298, 295, 295, 294 |
| | | Night, up | 0.17% | 0.00% | 7.7% | 33 ms | 716, 212, 211, 210, 209 |
| | | Corporate, up | 0.28% | 0.06% | 9.5% | 50 ms | 573, 231, 261, 208, 207 |
| | fade | Pop, down | 0.17% | 0.00% | 7.1% | 33 ms | 727, 272, 221, 224, 220 |
| | | Poster, down | 0.61% | 0.06% | 17.0% | 67 ms | 583, 287, 297, 277, 297 |
| | | Night, down | 0.72% | 0.06% | 9.1% | 50 ms | 587, 214, 215, 296, 207 |
| | | Corporate, down | 0.39% | 0.18% | 10.3% | 50 ms | 558, 209, 209, 208, 206 |

- Dropped frames: 0.17 to 0.72% overall, at most 0.18% while playing, nothing skipped.
- **The worst frame is over the 50 ms rule in 8 of 24 specs**: 67 ms in all six Poster specs and in Pop's two landscape cuts. In 6 of the 8 nothing was dropped while playing, and each long frame came while the next spot loaded, as with the kit's test template (67 to 117 ms) and Room status (67 ms in 17 of 24). Not accepted here: for the owner to accept, or to look at in the batch run (#203), Poster first, which has it in every spec and the slowest prepares.
- Prepares after the first (12 per look and orientation): landscape medians Pop 269, Poster 279, Night 231, Corporate 236 ms (211 to 378); portrait Pop 223, Poster 295, Night 211, Corporate 208 ms (206 to 302). None over 500 ms.
- First prepares, after a cold load of the page, were 558 to 727 ms: over the 500 ms budget, as for every template carrying the four looks (The look kit; Room status).
- **Portrait holds the ambient motion still.** An earlier build kept Pop's tile and stickers wobbling, its last dot and Night's live dot pulsing and pinging, and Night's ring sweeping in, in portrait too. Portrait cuts were under 1% (0.39 to 0.89%), but fades into a portrait countdown were not: Pop 1.11, 1.28, 1.78 and 1.61, 1.11% (the third with a 250 ms stall while playing), Night 0.94, 1.28 and 1.17, 1.33%, dropping 4 to 11% of frames while fading. The same build with the ambient motion held still in portrait: Pop 0.39, 0.22%; Night 0.67, 0.94%, and with the ring's sweep held too 0.61, 0.22%. Prepares fell with it, about 350 to about 230 ms in portrait (two runs each, interleaved, one session). The template now holds both still in portrait, as the kit holds `.lk-drift` (The look kit). Landscape keeps them: 0.28 to 0.56% in both builds.
- **Night's ring** is two half-discs, each rotated inside its own clipping half, with the end cap on a rotating arm: transforms only, no `stroke-dashoffset`. On the Pi the halves' meeting edge at 6 o'clock showed the track through as a 1 px hairline once the ring was past half: the ring is 70.4vmin, 760.32 px, so the centre line falls on a fraction of a pixel and both edges are smoothed there. A 0.4vmin strip of the fill over the join, shown as the left half starts, removes it; 12 o'clock is under the start cap. Screenshots on the Pi of a full ring and one at 52% after the fix show no seam at either.
## The Alert template (issue #200, 2026-11-21)

`templates/alert` at `99832a4`, each severity a 10 s spot with its defaults and a QR code, played on its own. The branch's player was at `http://localhost:8090/cp200/<orientation>/` with content built per orientation; portrait was set with `wlr-randr --transform 90` and restored afterwards. Method as for the look kit: `device/pi/isolate.py`'s measurement pointed at that player, 10 s to settle and 30 s measured, the HTTP cache and the origin's storage cleared and the service worker bypassed before each spec, the supervisor stopped (the soak logger was already off), `__sf.prepares` read after each spec. The first of a spec's five prepares follows a cold load.

| Orientation | Transition | Severity | Overall | Playing | Loading next | Worst frame | Prepares (ms) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| landscape | cut | emergency | 0.11% | 0.00% | 6.1% | 33 ms | 476, 317, 171, 168, 170 |
| | | warning | 0.00% | 0.00% | 0.0% | 17 ms | 336, 163, 162, 149, 146 |
| | | advisory | 0.06% | 0.00% | 3.2% | 33 ms | 428, 204, 156, 173, 169 |
| | | notice | 0.00% | 0.00% | 0.0% | 17 ms | 322, 180, 161, 161, 224 |
| | fade | emergency | 0.17% | 0.00% | 8.8% | 33 ms | 323, 180, 179, 195, 177 |
| | | warning | 0.00% | 0.00% | 0.0% | 17 ms | 326, 163, 163, 147, 159 |
| | | advisory | 0.11% | 0.00% | 3.0% | 33 ms | 316, 180, 162, 161, 209 |
| | | notice | 0.00% | 0.00% | 0.0% | 17 ms | 326, 163, 161, 162, 145 |
| portrait | cut | emergency | 0.17% | 0.00% | 7.0% | 33 ms | 354, 229, 229, 244, 228 |
| | | warning | 0.06% | 0.00% | 3.1% | 33 ms | 364, 197, 158, 173, 173 |
| | | advisory | 0.11% | 0.00% | 5.4% | 33 ms | 328, 177, 250, 174, 172 |
| | | notice | 0.11% | 0.06% | 2.8% | 33 ms | 324, 178, 178, 222, 172 |
| | fade | emergency | 0.22% | 0.00% | 9.5% | 50 ms | 337, 214, 231, 231, 230 |
| | | warning | 0.00% | 0.00% | 0.0% | 17 ms | 399, 246, 206, 163, 159 |
| | | advisory | 0.17% | 0.00% | 0.0% | 33 ms | 363, 215, 228, 175, 172 |
| | | notice | 0.06% | 0.00% | 2.8% | 33 ms | 315, 163, 177, 228, 173 |

- Every case is far inside the budget: at most 0.22% of frames dropped overall, 0.06% while playing, no frame over 50 ms, nothing skipped.
- Prepares after the first: medians about 165 ms in landscape and 175 to 230 ms in portrait. First prepares were 315 to 476 ms. The 120 kB bundle carries two faces (Space Grotesk and Inter) and not the look kit, which is about half the time of the kit's test template (300 to 500 ms). An alert starts quickly.
- Emergency's pulse (the band's glow and its icon, every 2 s) costs nothing measurable while playing (0.00%). It drops a little more than the others while the next spot loads (6 to 10%), as its two layers keep animating under the load.

## The Alert's 40vmin QR code (issue #230, 2026-11-25)

`templates/alert` 1.1.0 at `05ca4db`: the QR tile grown from 23vmin to 40vmin so a 200-character link scans from 2 m. Each severity was a 10 s spot with its defaults and the longest link allowed (200 characters, version 10), played on its own, 3 runs each. This branch's player and content were in `~/signforge/www` (the original restored afterwards), content built per orientation; portrait was set with `wlr-randr --transform 90` and restored afterwards. Method as for the Alert above: `device/pi/isolate.py`, 10 s to settle and 30 s measured, the HTTP cache and the origin's storage cleared before each spec, the supervisor and the soak logger stopped, `__sf.prepares` read after each spec. The first prepare follows a cold load.

| Orientation | Transition | Severity | Overall (3 runs) | Playing | Loading next | Worst frame | First prepares (ms) | Later prepares, median |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| landscape | cut | emergency | 0.22, 0.11, 0.17% | 0.00% | 5.3 to 10.8% | 33 ms | 343, 350, 342 | 198 ms |
| | | warning | 0.00% | 0.00% | 0.0% | 17 ms | 356, 355, 364 | 180 ms |
| | | advisory | 0.00% | 0.00% | 0.0% | 17 ms | 364, 359, 372 | 179 ms |
| | | notice | 0.00% | 0.00% | 0.0% | 17 ms | 365, 353, 358 | 180 ms |
| | fade | emergency | 0.17, 0.17, 0.11% | 0.00% | 5.4 to 8.3% | 33 ms | 339, 359, 356 | 196 ms |
| | | warning | 0.00% | 0.00% | 0.0% | 17 ms | 366, 369, 356 | 177 ms |
| | | advisory | 0.00% | 0.00% | 0.0% | 17 ms | 346, 358, 359 | 180 ms |
| | | notice | 0.00% | 0.00% | 0.0% | 17 ms | 357, 358, 342 | 179 ms |
| portrait | cut | emergency | 0.22, 0.22, 0.78% | 0.00, 0.00, 0.63% | 6.2 to 8.5% | 200 ms (one, in run 3) | 333, 357, 364 | 261 ms |
| | | warning | 0.00, 0.11, 0.00% | 0.00% | 0.0 to 5.6% | 33 ms | 370, 380, 367 | 194 ms |
| | | advisory | 0.00, 0.06, 0.17% | 0.00% | 0.0 to 7.9% | 33 ms | 374, 372, 368 | 192 ms |
| | | notice | 0.06, 0.00, 0.00% | 0.00% | 0.0 to 2.9% | 33 ms | 377, 367, 379 | 184 ms |
| | fade | emergency | 0.22, 0.33, 0.17% | 0.00% | 6.7 to 10.6% | 50 ms | 349, 362, 361 | 251 ms |
| | | warning | 0.17, 0.00, 0.00% | 0.00% | 0.0 to 2.9% | 33 ms | 355, 365, 363 | 180 ms |
| | | advisory | 0.00% | 0.00% | 0.0% | 17 ms | 368, 360, 372 | 194 ms |
| | | notice | 0.06, 0.89, 0.00% | 0.00% | 0.0 to 5.7% | 250 ms (one, in run 2, in the transition) | 355, 351, 354 | 194 ms |

- Every run is under the 1% budget: at most 0.89% overall and 0.63% while playing. Nothing was skipped.
- Two single stalls broke the 50 ms frame rule once each: 200 ms while portrait emergency played (cut, run 3) and 250 ms in portrait notice's fade (run 2). Neither came back in 5 more runs of each spec straight after: portrait cut emergency 0.17 to 0.28% overall, 0.00% playing, worst 33 to 50 ms; portrait fade notice 0.00%, worst 17 ms. They are read as the Pi's own noise, not the larger tile.
- Against the 23vmin code (the Alert above) nothing moved beyond run-to-run noise: emergency still drops a little while the next spot loads, as its pulse keeps two layers animating, and prepares are close: first 333 to 380 ms (315 to 476 before), later medians 177 to 198 ms in landscape (about 165 before) and 180 to 261 ms in portrait (175 to 230 before), portrait emergency the highest in both. All are well inside the 500 ms budget.

### The stalls, A/B: 23vmin against 40vmin (review of #448, 2026-11-25)

The same build and session, at `67e74d6`, differing only in the tile: A with `--qr` at 23vmin, B at 40vmin, each at its own content path (`?content=/ab/A`, `/ab/B`), with a 213-byte link and default copy. Portrait, run in turn A then B, 5 runs each of the two specs that stalled once: emergency on a cut and notice on a fade. Method as above.

| Spec | Tile | Overall (5 runs) | Playing | Worst frame | Later prepares, median |
| --- | --- | --- | --- | --- | --- |
| emergency, cut | A 23vmin | 0.17, 0.17, 0.28, 0.44, 0.22% | 0.00, 0.00, 0.00, 0.17, 0.00% | 33, 33, 50, 67, 50 ms | 266 ms |
| | B 40vmin | 0.22, 0.22, 0.28, **1.22**, 0.17% | 0.00, 0.00, 0.00, **0.97**, 0.00% | 50, 50, 50, **300**, 50 ms | 270 ms |
| notice, fade | A 23vmin | 0.00% | 0.00% | 17 ms | 179 ms |
| | B 40vmin | 0.00, 0.06, 0.11, 0.00, 0.06% | 0.00% | 17 to 33 ms | 196 ms |

- **B had one more stall.** Its run 4 of emergency on a cut held a 300 ms frame while playing, 1.22% overall, over the 1% budget. A's worst was a 67 ms frame in the same run (run 4), over the 50 ms rule too, but nothing like it.
- **Not settled by this many runs.** Counting every portrait run of these two specs, stalls of 200 ms or more came 3 times in 26 runs with the 40vmin tile (above and here) and never in 10 with the 23vmin one. With so few, that difference could be chance (Fisher's exact test, p ≈ 0.5). Every stall came in a spec where emergency's pulse or a fade was moving. The code itself is still once drawn, but a 40vmin tile has more than three times the area of a 23vmin one, so a link to the bigger tile cannot be ruled out. Telling the two apart would take about 30 runs of each.
- Notice's fade and the prepares barely move. Notice is 0.00 to 0.11% against 0.00%. Later prepares are 266 against 270 ms for emergency, and 179 against 196 ms for notice.

### Regions and scaled text (review of #448, 2026-11-25)

`templates/alert` at `da00cc7`. The body is three regions, text scales to fit its region, and each text box clips its ink (Alert above, and `docs/template-spec.md`, Alert). Measured with `device/pi/isolate.py` (`SF_PLAYER`; each spec starts cold, the HTTP cache and the origin's storage cleared first), the player and content served from one origin by `packages/cli/bench/feed-images/serve.py`, the supervisor and the soak logger stopped. Each severity was a 10 s spot with default copy and a 213-byte link, 3 runs.

| Orientation | Transition | Severity | Overall | Playing | Worst frame | Prepares, median (range) |
| --- | --- | --- | --- | --- | --- | --- |
| landscape | cut | emergency | 0.11, 0.22, 0.17% | 0.00% | 33 ms | 231 ms (199-248) |
| | | warning | 0.06, 0.00, 0.00% | 0.00% | 33 ms | 195 ms (180-212) |
| | | advisory | 0.00, 0.06, 0.11% | 0.00% | 33 ms | 204 ms (189-212) |
| | | notice | 0.06, 0.06, 0.00% | 0.00% | 33 ms | 198 ms (178-208) |
| | fade | emergency | 0.22, 0.17, 0.06% | 0.00% | 33 ms | 211 ms (194-245) |
| | | warning | 0.00% | 0.00% | 17 ms | 189 ms (175-214) |
| | | advisory | 0.00% | 0.00% | 17 ms | 195 ms (181-228) |
| | | notice | 0.00% | 0.00% | 17 ms | 195 ms (177-227) |
| portrait | cut | emergency | 0.28, **1.00**, 0.28% | 0.00, **0.80**, 0.00% | **250 ms** (one, run 2, playing) | 282 ms (268-314) |
| | | warning | 0.17, 0.06, 0.11% | 0.00% | 33 ms | 209 ms (199-230) |
| | | advisory | 0.06, 0.11, 0.00% | 0.00% | 33 ms | 212 ms (205-226) |
| | | notice | 0.06, 0.11, 0.06% | 0.00% | 33 ms | 210 ms (208-227) |
| | fade | emergency | 0.28, 0.22, 0.22% | 0.00% | 50 ms | 288 ms (261-300) |
| | | warning | 0.06, 0.06, 0.00% | 0.00% | 33 ms | 196 ms (192-245) |
| | | advisory | 0.00, 0.06, 0.00% | 0.00% | 33 ms | 201 ms (194-214) |
| | | notice | 0.06% | 0.00% | 33 ms | 211 ms (192-221) |

- **The two specs that stalled before, 5 more runs each, in the same session.** Portrait emergency on a cut: 0.17 to 0.28% overall, 0.00% playing, worst 33 to 50 ms. Portrait notice on a fade: 0.00 to 0.06%, worst 17 to 33 ms. Neither stalled. With the 250 ms frame above, portrait emergency on a cut has now stalled (200 ms or more) in 3 of its 21 runs with the 40vmin tile, always while playing, against none in 5 with 23vmin (A/B above): it is the spec to watch.
- **Realistic copy prepares as before.** It fits at full size in one measuring layout. Medians are 189 to 231 ms in landscape and 196 to 288 ms in portrait; portrait emergency is the highest, as before (about 265 ms then).
- **Worst-case copy over budget cold.** Every field at its limit in `﷽`, so both fit searches run in full (eight halvings each), timed from load to `ready` from a cold start (cache and storage cleared, 25 s, every prepare):

  | Orientation | Cold (first prepare) | Warm (later prepares) |
  | --- | --- | --- |
  | landscape | 590, 544, 541 ms | 347, 331, 328, 362, 360, 345 ms |
  | portrait | 566, 533, 564 ms | 462, 449, 468, 432, 475, 437 ms |

  The cold prepare is 533 to 590 ms, over the 500 ms budget by up to 90 ms, and inside the 2 s ready timeout. Warm prepares are within it: 328 to 362 ms landscape, 432 to 475 ms portrait. Such copy cannot be realistic: 40 of `﷽` in the headline. Fewer halvings would bring it in, at a coarser fit.

  **Brought under the budget** (the same session's tools, later that day, the Pi otherwise as above). Without any search (the scale left at 1), the cold prepare of that copy is 373 to 394 ms, about default copy's (323 to 397 ms): the search was what took it over, 14 layouts of reshaped text. Step by step, 3 runs each orientation:

  | Search | Layouts | Cold, landscape | Cold, portrait | Warm |
  | --- | --- | --- | --- | --- |
  | 8 halvings, each scale in turn | 18 | 541-590 ms | 533-566 ms | 328-475 ms |
  | 6 halvings, each scale in turn | 14 | 458-579 ms | 471-541 ms | 296-417 ms |
  | 6 halvings, both scales sharing each layout | 7 | 441-491 ms | 492-510 ms | 278-412 ms |
  | Estimate, a stride, then halves to 1/64, sharing layouts (shipped) | 5 | 407-466 ms | 452-487 ms | 244-380 ms |

  The last was run twice, 6 runs each orientation: every cold prepare under 500 ms (407 to 487 ms), every warm one 244 to 380 ms. The estimate is taken in the layout at full size, from what the text needs: height about as the square of the scale, the regions that share a column together. In the cases tried (W, W words, Japanese, `﷽`, `⸻` and `ﷺ` at every limit, with and without the code, both orientations) it came within 0.07 of the answer in all but one (0.14, portrait without the code, W words), and four probes found the scale in all but that one (six).

### The headline's room and a search that always reaches 1/64 (review of #448, round 5, 2026-11-25)

`b400dee`: the headline keeps room below its line for real scripts' marks (`padding-bottom: 0.25em`, measured by the fit), and the search may take eight probes (it stops at 1/64, four as a rule). Worst-case prepares, cold (first) and warm, with the tools above:

| Copy | Orientation | Cold | Warm |
| --- | --- | --- | --- |
| `﷽` in every field (4 probes) | landscape | 517, 408, 475, 439, 433, 438 ms | 255-287 ms |
| | portrait | 498, 450, 455, 444, 483, 426 ms | 314-371 ms |
| W words in every field, no code (6 probes, the most seen) | landscape | 332, 343, 320 ms | 178-197 ms |
| | portrait | 354, 342, 338 ms | 247-281 ms |

- **One cold prepare over 500 ms in 12:** 517 ms, the session's first run (landscape, `﷽`). The other eleven were 408 to 498 ms; the same search at `5ec7a79` gave 407 to 487 ms in 12. The probe cap is not what it costs: `﷽` takes four probes, as before.
- The case that takes the most probes (six) has light text, and its cold prepare is 320 to 354 ms.

### A close first step, and the first prepare after a kiosk restart (review of #448, 2026-11-25)

`98cb08b`: after probing the estimated scale, the search steps 1/64 from it when that probe's own layout puts the answer that close, so two probes bracket it (`﷽` in every field, with the code, takes two in landscape and four in portrait). Worst-case cold prepares, 6 per orientation, the first straight after `systemctl restart signforge-kiosk` (the supervisor, which the kiosk's unit wants and so starts again, stopped at once; in portrait the panel is turned right after the restart, which the kiosk's start resets):

| Orientation | First after restart | Cold, runs 2 to 6 | Warm |
| --- | --- | --- | --- |
| landscape | **543 ms** | 446, 450, 450, 471, 434 ms | 263-299 ms |
| portrait | **516 ms** | 441, 436, 447, 433, 427 ms | 314-363 ms |

- **Every cold prepare is under 500 ms but the first after a kiosk restart, which is 516 to 543 ms.**
- **A stated exception, accepted for #448:** worst-case input (`﷽` in every field at its limit), and only the first prepare after a kiosk restart, may take up to about 545 ms, well inside the 2 s ready timeout. Realistic copy fits at full size and runs no search, and the 1/64 fit is kept, which needs the two probes.
- That first prepare without any search (the scale left at 1) is 419 and 423 ms for the same copy, and 410 ms for default copy. So in a freshly started Chromium the search's two probes, each a layout of the reshaped `﷽` text, cost about 100 to 120 ms. The 1/64 guarantee needs at least two probes.
- An earlier attempt at this measurement is discarded: restarting the kiosk had started the supervisor again, which restarted the kiosk every 50 s for want of the bench page's heartbeat. That cut some runs short and put the panel back to landscape.

### The headline's line height at 1.3 (review of #448, round 6, 2026-11-25)

`a9d5e33`: the headline's line height goes from 1.02 to 1.3, so a wrapped line's marks stay off the line above. The same worst case, the same way (6 per orientation, the first straight after a kiosk restart, the supervisor stopped):

| Orientation | First after restart | Cold, runs 2 to 6 | Warm |
| --- | --- | --- | --- |
| landscape | **502 ms** | 413, 418, 391, 432, 407 ms | 247-282 ms |
| portrait | **502 ms** | 458, 461, 399, 440, 411 ms | 316-363 ms |

- **Within the accepted exception:** the first prepare after a restart is 502 ms in both orientations (543 and 516 ms before), and every other cold prepare is under 500 ms.
- No slower than at 1.02. With one restart per orientation, read the lower first prepare as no cost, not as a gain.
- **Reverted** after the review's round 7: the headline is back at 1.02 (the owner put the demo's English look first and left other scripts' line spacing for a follow-up), so the section above holds for what ships.

## Feed images on sync and prepare (issue #196, 2026-11-25)

This branch (`e558986`) against master's player (`dc1244b`), both served beside the content from one origin by `packages/cli/bench/feed-images/serve.py`, measured with `device/pi/isolate.py` (`SF_PLAYER`; each spec starts cold, the HTTP cache and the origin's storage cleared first; 10 s to settle, 30 s measured; prepares printed after). Content from `packages/cli/bench/feed-images/make.ts`: the bench template over ten stories, `text` with no images and `photos` with each story's 1920x1080 photo and 480x270 thumbnail (20 seeded JPEGs, 4,933 kB). The stress set's `news` and `photo-kitchen` were built by master's `sf build` (schema 7, which both players play), with the bench's ten stories as `news`'s snapshot. 3 runs of each spec, cut and fade, landscape and portrait (`wlr-randr --transform 90`); the supervisor and the soak logger stopped.

**Prepare: ten stories with their photos, against the same stories as text** (this branch):

| Orientation | Spot | Overall (cut; fade) | Playing | Worst frame | Prepares, median (range) |
| --- | --- | --- | --- | --- | --- |
| landscape | text | 0.00%; 0.00% | 0.00% | 17 ms | 128 ms (110-144) |
| | photos | 0.00-0.06%; 0.00-0.22% | 0.00% | 33 ms; 67 ms | 195 ms (193-245) cut, 205 ms (196-265) fade |
| portrait | text | 0.00%; 0.00% | 0.00% | 17 ms | 147 ms (117-150) cut, 134 ms (113-148) fade |
| | photos | 0.00%; 0.06-0.17% | 0.00% | 17 ms; 50 ms | 224 ms (209-261) cut, 229 ms (206-363) fade |

Reading ten photos from the cache, decoding them and drawing them in their rows adds about 70 ms to a prepare in landscape and 80 to 90 ms in portrait. The slowest is 363 ms, inside the 500 ms budget, and nothing drops while the spot plays.

**Sync: the photos arriving while a spot plays.** `text` plays while the `photos` snapshot's 20 JPEGs, held back until then, appear 5 s into the measured window. The next 5 s pass fetches them in the download worker, checks each hash and stores it. The time is from their appearing to the cache holding all 20, polled every 100 ms. Resource Timing cannot see a worker's fetches, so it is not used.

| Orientation | Overall | Playing | Worst frame | All 20 held after |
| --- | --- | --- | --- | --- |
| landscape | 0.00, 0.00, 0.00% | 0.00% | 17 ms | 1,773, 1,665, 1,678 ms |
| portrait | 0.00, 0.00, 0.06% | 0.00% | 17-33 ms | 1,653, 1,679, 1,675 ms |

**This branch against master on shipped templates.** This branch also changes prepare for every template: framing, assets and theme in parallel, and data before framing.

| Orientation | Spot | Transition | Master: overall, playing, worst, prepare median | This branch |
| --- | --- | --- | --- | --- |
| landscape | news | cut | 0.06-0.17%, 0.00%, 33 ms, 185 ms | 0.11-0.17%, 0.00%, 33 ms, 187 ms |
| | | fade | 0.11-0.22%, 0.00%, 33 ms, 184 ms | 0.00-0.11%, 0.00%, 33 ms, 180 ms |
| | photo-kitchen | cut | 0.11-0.17%, 0.00%, 50 ms, 231 ms | 0.17-**1.72**%, 0.00-**1.59**%, **483 ms** (one, run 1, playing), 230 ms |
| | | fade | 0.11-0.22%, 0.00%, 33 ms, 230 ms | 0.17-0.33%, 0.00%, 33 ms, 229 ms |
| portrait | news | cut | 0.06-0.17%, 0.00-0.06%, 50 ms, 262 ms | 0.11-0.17%, 0.00%, 50 ms, 252 ms |
| | | fade | 0.28-0.39%, 0.00%, 50 ms, 249 ms | 0.28-0.44%, 0.00-0.06%, 50 ms, 252 ms |
| | photo-kitchen | cut | 0.50-**2.33**%, 0.17-**2.03**%, **567 ms** (one, playing), 417 ms | 0.28-**2.00**%, 0.00-**1.04**%, **467 ms** (one, loading) and 283 ms (one, playing), 412 ms |
| | | fade | **1.44-1.56%**, 0.25%, 67 ms, 416 ms | **1.28-1.61%**, 0.06-0.31%, 67 ms, 416 ms |

- **Prepares match.** The medians are within 10 ms of each other everywhere. Each build's single stalls fall in the same specs: the 4K photo, and portrait photo-kitchen above all.
- **Portrait photo-kitchen is over budget in both builds** (1.28 to 2.33% overall), as it was before: The look kit and Info frame above.
- **The one stall only this branch showed** is landscape photo-kitchen, cut, run 1: a 483 ms frame while it played, which made 1.72% overall. Runs 2 and 3 were 0.17 and 0.28%, and master's portrait run of the same spot held a 567 ms frame. Single stalls of this size come with that spot on both builds. Three runs cannot tell this one apart from them.
- **Five more runs each, later the same day** (review of #240), landscape photo-kitchen on a cut, the two builds in turn (this branch at `e675efd`, master's player at `dc1244b`, the same stress content):

  | Build | Overall | Playing | Worst frame | Prepares, median |
  | --- | --- | --- | --- | --- |
  | master | 0.17, 0.17, 0.22, 0.11, 0.11% | 0.00% | 33 ms | 230 ms |
  | this branch | 0.17, 0.17, 0.17, 0.17, 0.11% | 0.00% | 33 ms | 231 ms |

  Neither build stalled. Over all eight runs of this spec, this branch had one 483 ms frame and master none; with master's own 567 ms frame on portrait photo-kitchen, that is no sign of a regression.

## Baseline: the same player on a Mac (2026-11-17)

The stress playlist on an Apple M5 Pro laptop in Chrome for Testing 157, a windowed app on the built-in 120 Hz ProMotion panel. Same build, content and measurement as the Pi.

| Pixels drawn | Full playlist, cut | Every spot except video | Video spot | Worst frame |
| --- | --- | --- | --- | --- |
| 3024 x 1720 (native 2x) | 1.4 to 1.7% | 0.00% | 23% | 35 ms |
| 1920 x 1093 (about 1080p) | 2.2% | 0.00% | 25% | 35 ms |
| 1512 x 860 (1x) | 2.1% | 0.00% | 25% | 35 ms |

- **Resolution makes no difference.** Every template, including rain, snow and the crawl, holds 120 Hz at 5 million pixels. Pixel count limits only the Pi.
- **The video figure is the display, not the player.** While only a 30 fps video changes, macOS drops the panel to 30 Hz, so animation frames arrive 33 ms apart and the frame monitor counts them as drops. The decoder itself dropped 2 of 145 video frames, about the same as the Pi. The frame monitor assumes a fixed refresh rate; on a variable-refresh panel, read the video decoder's own count instead.
- **It found a real bug.** On a fresh profile, `weather-snow` failed on its first play: the template read `innerWidth` before its frame had been laid out, drew a 0-pixel tile, and `toBlob` returned null. Templates now size from `ctx.viewport`, and a decorative effect that fails no longer fails the spot. The same pattern was in the news crawl.

## Conclusions

1. **A Pi 4 is a 1080p player.** Transform and opacity animation holds 60 fps at 1080p. At 4K the same content drops a sixth to a third of its frames even at 30 Hz, and 4K 60 Hz is unusable. Flags and overclocking do not change this.
2. **On a 4K panel, output 1080p and let the panel upscale.** The kiosk start script now forces 1080p 60 Hz.
3. **The sandboxed frame costs nothing measurable.**
4. **Only frosted glass is expensive.** Drop shadows, blur, glows, box shadows, text shadows and gradient text all hold 60 fps, including on moving elements. `backdrop-filter` over moving content does not. The first round's blanket "no filters" conclusion was wrong.
5. **Layout-property animation costs double the CPU** and drops eight times as many frames as the transform version.
6. **The real limit is the number of separately moving DOM elements**: about 50 is safe, 150 is not. Particle-style effects belong in a single canvas, where thousands are free.
7. **Cooling is adequate** in the printed enclosure.
8. **Rive is not viable as the template format on a Pi 4.** The same scene runs at about a third of the frame rate of the HTML version. It only reaches near 60 fps at quarter the pixel count.
9. **Cuts and fades are within budget; crossfades are not.** Two full templates on screen at once costs about 10% of frames on a Pi 4 for the length of the fade.
10. **Prefer effects drawn once over CSS `filter`**, and draw particles as a sliding tile, not a per-frame canvas.

## Proposed template budgets (Pi 4, 1080p 60 Hz)

- Dropped frames: at most 1% over a full play
- No single frame longer than 50 ms after play starts
- Time to ready: at most 500 ms from cached files
- Animate `transform` and `opacity`; do not animate layout properties
- No `backdrop-filter` over moving content
- At most about 50 simultaneously animating DOM elements; use one canvas (2D or WebGL) for anything denser
- Bundle size: not measured by this spike

## Limits of this measurement

- One template, one 20 s run per configuration.
- `requestAnimationFrame` timing measures how often the page is asked to produce a frame. It does not directly observe frames the GPU process drops after that, so real smoothness can be slightly worse than reported.
- The template uses vector artwork. Large photos and video were not tested.
- The canvas and WebGL tests drew small flat squares. Heavier shaders will cost more.

## Reproducing

On the Pi, with the two service files installed and the kiosk running:

```
python3 ~/spike/run.py <label> compositor compositor:nosandbox filter layout
```

Switch modes with `wlr-randr --output HDMI-A-1 --mode 1920x1080@60` (set `XDG_RUNTIME_DIR=/run/user/1000` and `WAYLAND_DISPLAY=wayland-0` first).


## Room status (issue #199, 2026-11-21)

`templates/room-status` at `94081df`, each look a 10 s spot played on its own: a day with four bookings, busy (a meeting in progress, with its organiser and the next one) and free (the next meeting in 90 minutes), the schedule and every toggle on. No photo. The bookings were placed around the session's start, so each state held throughout. The branch's player was at `http://localhost:8090/cp199/<orientation>/` with content built per orientation; portrait was set with `wlr-randr --transform 90` and restored afterwards. Method as for the look kit: `device/pi/isolate.py`'s measurement pointed at that player, 10 s to settle and 30 s measured, the HTTP cache and the origin's storage cleared and the service worker bypassed before each spec, the supervisor stopped (the soak logger was already off), `__sf.prepares` read after each spec. The first of a spec's five prepares follows a cold load.

| Orientation | Transition | Spot | Overall | Playing | Loading next | Worst frame | Prepares (ms) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| landscape | cut | Pop, busy | 0.39% | 0.00% | 12.5% | 67 ms | 632, 285, 300, 282, 360 |
| | | Poster, busy | 0.33% | 0.00% | 12.2% | 50 ms | 714, 267, 266, 266, 277 |
| | | Night, busy | 0.44% | 0.00% | 14.6% | 67 ms | 724, 321, 303, 291, 307 |
| | | Corporate, busy | 0.44% | 0.00% | 13.6% | 67 ms | 611, 269, 410, 281, 273 |
| | | Pop, free | 0.44% | 0.00% | 14.3% | 67 ms | 569, 265, 262, 264, 385 |
| | | Poster, free | 0.28% | 0.00% | 9.4% | 50 ms | 662, 257, 256, 256, 341 |
| | | Night, free | 0.33% | 0.00% | 11.8% | 50 ms | 644, 286, 300, 284, 280 |
| | | Corporate, free | 0.44% | 0.00% | 15.7% | 67 ms | 588, 359, 337, 268, 251 |
| | fade | Pop, busy | 0.56% | 0.00% | 14.1% | 67 ms | 579, 316, 339, 366, 364 |
| | | Poster, busy | 0.33% | 0.00% | 12.0% | 50 ms | 594, 255, 254, 253, 326 |
| | | Night, busy | 0.44% | 0.00% | 14.8% | 67 ms | 605, 293, 283, 292, 306 |
| | | Corporate, busy | 0.44% | 0.06% | 13.7% | 67 ms | 582, 268, 280, 280, 282 |
| portrait | cut | Pop, busy | 0.61% | 0.06% | 14.3% | 67 ms | 681, 463, 388, 384, 401 |
| | | Poster, busy | 0.33% | 0.06% | 9.6% | 50 ms | 748, 290, 278, 286, 291 |
| | | Night, busy | 0.61% | 0.00% | 13.8% | 67 ms | 609, 414, 414, 429, 473 |
| | | Corporate, busy | 0.50% | 0.00% | 13.2% | 67 ms | 540, 367, 365, 364, 395 |
| | | Pop, free | 0.50% | 0.00% | 13.2% | 67 ms | 623, 406, 388, 368, 377 |
| | | Poster, free | 0.28% | 0.00% | 10.4% | 50 ms | 600, 273, 269, 268, 260 |
| | | Night, free | 0.56% | 0.06% | 12.3% | 67 ms | 678, 521, 399, 413, 389 |
| | | Corporate, free | 0.44% | 0.00% | 12.9% | 67 ms | 564, 349, 353, 348, 331 |
| | fade | Pop, busy | 0.67% | 0.00% | 11.6% | 67 ms | 608, 415, 411, 409, 586 |
| | | Poster, busy | 0.56% | 0.00% | 9.4% | 50 ms | 624, 272, 286, 284, 283 |
| | | Night, busy | 0.83% | 0.00% | 16.1% | 67 ms | 700, 582, 435, 417, 505 |
| | | Corporate, busy | 1.00% | 0.00% | 13.4% | 67 ms | 600, 382, 365, 519, 477 |

- Dropped frames: 0.28 to 0.67% overall in landscape and 0.28 to 1.00% in portrait, at most 0.06% while playing, nothing skipped. The one spec at 1.00% is Corporate busy, portrait fade, which dropped 7.7% while fading. The worst frames, 50 to 67 ms, came while the next spot loaded, as with the kit's test template.
- Prepares after the first (12 per look and orientation, cut and fade, busy and free):
  - Landscape medians: Pop 308, Poster 262, Night 293, Corporate 280 ms, all from 251 to 410 ms.
  - Portrait medians: Pop 404, Poster 281, Night 423, Corporate 365 ms.
  - 5 of 48 portrait prepares came in over the 500 ms budget: Night 505, 521 and 582, Corporate 519 and Pop 586 ms. Each was a single slow prepare in a spec whose others were 260 to 473 ms.
- First prepares, which follow a cold load of the page, were 540 to 748 ms in every spec, over the 500 ms budget. That is the four-look bundle's cold start (The look kit: 520 to 661 ms for its test template), not this layout.
- Poster is the quickest look in both orientations, and Night and Pop the slowest in portrait. Why was not measured.

## Info frame (issue #201, 2026-11-21)

`templates/info-frame` (bundle sha256 `c677c828d7360043afae135ed594a8202245f4a74710caec915d6ee406aadd62`, 403,207 bytes, after the review fixes for unbroken-word wrapping, live `daily.time` / `timezone` forecast dates, and subpixel `shrink`), each look a 10 s spot played on its own over the stress set's 4K kitchen photo (`sf build` scales it to 1920x1080 for landscape and 3413x1920 for portrait), with everything on: the rail on the right with the clock, the weather and the three-day forecast, the caption with a price, the demo brand kit's logo, and the crawl of five headlines running along the bottom. The branch's player was at `http://localhost:8090/cp201/<orientation>/`, content built per orientation; portrait was set with `wlr-randr --transform 90` and restored. Method as for Room status: 10 s to settle and 30 s measured, the HTTP cache and the origin's storage cleared and the service worker bypassed before each spec, the supervisor stopped, `__sf.prepares` read after each spec. The first of a spec's five prepares follows a cold load.

| Orientation | Transition | Look | Overall | Playing | Loading next | Transition | Worst frame | Prepares (ms) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| landscape | cut | Pop | **1.44%** | 0.18% | 20.9% | 0.0% | **100 ms** | 918, 607, 658, 610, 577 |
| | | Poster | 0.72% | 0.00% | 14.6% | | **83 ms** | 772, 495, 590, 456, 405 |
| | | Night | 0.67% | 0.12% | 12.3% | | **83 ms** | 763, 449, 447, 443, 444 |
| | | Corporate | 0.50% | 0.06% | 10.3% | | **67 ms** | 698, 413, 414, 426, 442 |
| | fade | Pop | **1.94%** | 0.31% | 16.1% | 16.3% | **83 ms** | 742, 448, 436, 468, 647 |
| | | Poster | 0.44% | 0.00% | 10.8% | 0.0% | **67 ms** | 764, 395, 410, 393, 409 |
| | | Night | **1.33%** | 0.25% | 10.9% | 10.9% | **67 ms** | 844, 561, 601, 458, 458 |
| | | Corporate | **1.11%** | 0.06% | 12.2% | 8.6% | **83 ms** | 855, 578, 581, 446, 457 |
| portrait | cut | Pop | **2.33%** | 1.27% | 14.8% | 0.0% | **83 ms** | 907, 795, 857, 855, 665 |
| | | Poster | 0.50% | 0.00% | 7.8% | | **67 ms** | 873, 652, 647, 611, 643 |
| | | Night | 1.00% | 0.18% | 11.7% | | **67 ms** | 860, 649, 644, 690, 795 |
| | | Corporate | **1.39%** | 0.18% | 14.8% | | **100 ms** | 950, 743, 853, 928, 706 |
| | fade | Pop | **3.33%** | 1.19% | 13.7% | 28.1% | **67 ms** | 838, 647, 618, 568, 762 |
| | | Poster | **1.33%** | 0.00% | 9.6% | 11.8% | **67 ms** | 889, 617, 665, 865, 740 |
| | | Night | **2.33%** | 0.51% | 11.0% | 22.0% | **100 ms** | 994, 757, 799, 688, 649 |
| | | Corporate | **2.22%** | 0.44% | 12.8% | 19.1% | **67 ms** | 851, 665, 656, 641, 800 |

Over budget, stated plainly (nothing skipped in any spec):

- **Dropped frames over 1%** in 10 of 16 specs: all four portrait fades (1.33 to 3.33%), Pop (2.33%) and Corporate (1.39%) portrait cuts, Pop (1.94%), Night (1.33%) and Corporate (1.11%) landscape fades, and Pop landscape cut (1.44%; Poster, Night and Corporate landscape cuts were 0.50 to 0.72%, Poster landscape fade 0.44%, Poster portrait cut 0.50%, Night portrait cut 1.00%). While playing, 14 of 16 specs stayed at or under 0.51%, while Pop portrait cut (1.27%) and Pop portrait fade (1.19%) also exceeded 1%; the bulk of the drops come while the next spot loads and during crossfades with two full-screen photo-and-crawl frames on screen.
- **Prepares over 500 ms**: 58 of 80 prepares — all 40 portrait prepares (568 to 994 ms; medians after the first: Pop 714, Poster 650, Night 689, Corporate 725 ms), all 8 landscape first prepares after a cold load (698 to 855 ms, the four-look bundle's cold start as for Room status and the kit), and 10 of 32 later landscape prepares (561 to 658 ms; landscape medians after the first: Pop 592, Poster 410, Night 454, Corporate 444 ms). The portrait photo is 6.6 megapixels against 2.1 in landscape, and the SDK waits for it to decode before `ready`.
- **Frames over 50 ms**: all 16 specs (67 to 100 ms; 100 ms in Pop landscape cut, Corporate portrait cut and Night portrait fade), occurring while the next spot loaded except for one 83 ms play frame in Pop portrait cut and one 67 ms play frame in Pop portrait fade.

What the template changed across earlier sessions (first at `b2270523`, second at `ab9802e0`, the same spots): card inks were each resolved with a 1x1 canvas read and a forced style pass, about 40 of each per prepare, and the photo, a drifting layer of its own, was painted before `ready` in every look but Poster. Batching the inks into one style pass with no canvas, and keeping the photo unpainted until play in every look, took Pop's landscape cut from 2.11% (1.37% while playing) and prepares of 988 to 1,117 ms down to 0.72% (414 to 461 ms after the first) in the second session (before landing in Chromium's slower prepare mode at 1.44% / 577 to 658 ms on the re-measure above; Pop's landscape fade prepares remained 436 to 468 ms except one 647 ms), Night's from 733 to 858 ms to 443 to 464 ms, and Corporate's from 572 to 786 ms to 392 to 448 ms; Poster, whose photo already waited, was 491 to 544 ms after the first. In the first session, portrait cuts were 0.72 to 2.83% and prepares 726 to 1,339 ms.

Ablations in the second session, as variant templates built beside it: Pop without its looping sticker wobble and glyph bob, and Pop and Night without any rounded clip (the panel's corners painted over it in the ground colour, cards not clipping). Neither moved the numbers past the run-to-run spread, which was 0.72 to 1.33% for the same landscape layout and 0.83 to 2.67% in portrait, so the canvas's wobble and rounded corners stay. The rail-off layout (the clock and the weather as a chip on the photo) was measured only in the first session, before the fixes: 0.33 to 1.83% landscape, as its rail-on spec.

## The held drift without `will-change` (issue #218, 2026-11-23)

In portrait the kit holds `.lk-drift` still but kept its `will-change: transform`, so the held photo still had a layer of its own. #218 drops it there. A/B on the Announcement (the kit's 4K photo in `.lk-drift`, the river photo scaled to 3413x1920, QR code on), portrait, cut, a 10 s spot played on its own: A built with master's `looks.css`, B with the branch's, the same player for both at `http://127.0.0.1:8090/cp218/<a|b>/`. Portrait set with `wlr-randr --transform 90` and restored. Method as for the look kit: `isolate.py`'s measurement with a base path, the HTTP cache and the origin's storage cleared and the service worker bypassed before each spec, 10 s to settle and 30 s measured, the supervisor and the soak logger stopped, `__sf.prepares` read after each spec. Two sessions: Pop and Night alternated ABBA twice (19:18 to 19:29), then Pop alone BAAB twice (19:31 to 19:36). Nothing was skipped.

| Look | Build | Overall | Playing | Worst frame | Prepares |
| --- | --- | --- | --- | --- | --- |
| Pop | A (master) | 1.11, 0.78, 0.89, 1.05, 0.72, 0.89, 0.94, 0.83% | 0.35-0.65% | 50-67 ms | median 548 ms, 5 of 24 at 732-780 |
| | B (branch) | 0.67, 0.72, 0.72, 0.67, 0.56, 0.78, 0.89, 0.56% | 0.18-0.29% | 67 ms | median 543 ms, 11 of 24 at 699-776 |
| Night | A (master) | 0.56, 0.28, 0.28, 0.33% | 0.12-0.29% | 33-50 ms | 406-440 ms, median 424 |
| | B (branch) | 0.28, 0.33, 0.28, 0.28% | 0.00-0.12% | 33-50 ms | 405-425 ms, median 408 |

- **Fewer frames dropped while playing**, in both looks: Pop 0.18-0.29% against 0.35-0.65%, Night 0.00-0.12% against 0.12-0.29%. Pop's overall fell from 0.72-1.11% (three of eight runs over 1%) to 0.56-0.89%.
- **Over budget in both builds.** Pop's prepare medians are 548 ms (A) and 543 ms (B) against the 500 ms budget, and every Pop run's worst frame was 67 ms (one A run 50 ms) against 50 ms. Night's prepares (405 to 440 ms) and worst frames (33 to 50 ms) are within it.
- **Prepares:** the same median, but Pop's fell into the slower of its two modes (about 700 ms against about 530) more often with B: 11 of 24 against 5 of 24. That difference is not significant (p ≈ 0.12, Fisher's exact test, two-sided). The two modes are the kit's (The look kit, above), and A has them too.

## News 2.0 (issue #202, 2026-11-25)

The new News template in each look, its lead turning every 6 s through four stories in a 24 s play (`rotationSeconds` 6), over ten stories from a snapshot: eight with a 1920x1080 photo and a 480x270 thumbnail (generated JPEGs, as `packages/cli/bench/feed-images/make.ts` makes them), two without, most with a summary. Each spec is `isolate.py 75 <transition>`, started cold, so its first prepare is the first after a page load (the look kit's, #232) and the others are warm. `-still` is the same spot held to one story (`rotationSeconds` 30). Memory is Chromium's summed RSS and the kernel's CmaFree, sampled every 2 s while the spec ran. The supervisor was stopped and the panel turned with `wlr-randr` for portrait.

| Look | Orientation | Cut: all%, play% | Fade: all%, play%, trans% | Worst frame | Prepares, cut / fade (ms) | Still (one story), prepares | RSS max |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Pop | landscape | 0.13, 0.02 | 0.16, 0.02, 1.11 | 50 ms | 415, 445, 427 / 413, 417, 427 | 396, 395, 377 | 1.36 GB |
| Poster | landscape | 0.13, 0.02 | 0.27, 0.00, 6.59 | 50 ms | 434, 463, 446 / 449, 462, 430 | 365, 364, 377 | 1.38 GB |
| Night | landscape | 0.18, 0.05 | 0.16, 0.05, 0.00 | 50 ms | 448, 448, 462 / 447, 452, 462 | 379, 395, 361 | 1.36 GB |
| Corporate | landscape | 0.20, 0.07 | 0.13, 0.00, 0.00 | 50 ms | 413, 412, 411 / 413, 395, 380 | 363, 344, 361 | 1.36 GB |
| Pop | portrait | 0.27, 0.07 | 0.64, 0.12, 20.88 | 67 ms | 499, 530, 509 / 512, 499, 496 | 482, 481, 463 | 1.38 GB |
| Poster | portrait | 0.27, 0.07 | 0.80, 0.16, 22.58 | 67 ms | 518, 518, 516 / 514, 515, 508 | 465, 484, 482 | 1.39 GB |
| Night | portrait | 0.18, 0.02 | 0.67, 0.07, 20.43 | 67 ms | 495, 527, 492 / 510, 511, 505 | 477, 454, 472 | 1.36 GB |
| Corporate | portrait | 0.18, 0.05 | 0.58, 0.07, 17.58 | 67 ms | 496, 528, 478 / 498, 480, 493 | 448, 478, 445 | 1.37 GB |

- **Dropped frames are within 1% in every spec**, 0.13 to 0.80% overall and at most 0.16% while playing. A portrait fade drops 17 to 23% of its own frames, as every template's portrait fade does.
- **Landscape is within the prepare budget**, 380 to 463 ms. **Portrait is over it in 14 of 24 prepares, by up to 30 ms** (478 to 530 ms), all six Poster runs among them (508 to 518 ms); the worst are warm second prepares (527 to 530 ms), not the first after a page load. The same spot held to one story takes 445 to 484. In line with the other look-kit templates (Room status, Announcement, Info frame). **Accepted by the owner** (#476).
- **Worst frames** are 50 ms in landscape and 67 ms in portrait, against 50, in the load and fade phases, never while playing.
- **The stacked stories cost little memory**: 5 to 35 MB more Chromium RSS than one story, and no CMA (CmaFree's low point is the same, 447 MB, for one story and four).
- **Each later story's photo loads in play.** With every story's photo set in prepare, the SDK decoded all four before ready: portrait prepares took 546 to 602 ms (one cold run per spec), against 499 to 531 with only the first photo. Loading each later one 3 s before its turn costs no frames while playing (0.02 to 0.16%).
- Portrait is the template as shipped. Landscape was measured just before one change: a story without a photo then sat at the foot of the lead, not in its middle (layout only).

**The N100 at 4K60, a second check** (Proxmox host `pve`, LXC 105, a virtual 4K60 HDMI display, real DRM scan-out; `isolate.py 45`, landscape, each look cut and fade): 0.00 to 0.15% of frames dropped, worst frames 17 to 50 ms, prepares 115 to 167 ms. At 4K the N100 has room to spare; the Pi sets the budget.

### News 2.0.2: small photos framed smaller (#492, 2026-11-26)

The same bench with every photo 700x560, as The Guardian's feed sends them, so each lead takes the smaller frame (at most 1.25 times its size) and the first story's prepare waits for its photo to load. `isolate.py 60 cut`, each look, the lead turning every 6 s:

| Look | Landscape: all%, play% | Landscape prepares (ms) | Portrait: all%, play% | Portrait prepares (ms) |
| --- | --- | --- | --- | --- |
| Pop | 0.14, 0.03 | 413, 411 | 0.11, 0.00 | 547, 510 |
| Poster | 0.11, 0.00 | 418, 415 | 0.14, 0.03 | 512, 526 |
| Night | 1.30, 1.18 (two stalls in play, 283 and 450 ms); again 0.11, 0.00 and 0.17, 0.00 | 429, 411; 412, 428; 429, 397 | 0.14, 0.03 | 517, 513 |
| Corporate | 0.11, 0.00 | 380, 362 | 0.11, 0.00 | 496, 530 |

- Within the budget in landscape. Night's first run dropped 1.30% to two long frames while playing; two more runs of it dropped 0.11 and 0.17%, so it is not the layout.
- Portrait prepares, 496 to 547 ms, are where 2.0.0's were with large photos (478 to 530): a small photo decodes faster and the wait for its load costs about as much. Over the budget by up to 47 ms in 7 of 8, as accepted for 2.0.0.


## The bundle cache, with and without (issue #213, 2026-11-26)

The player has kept each bundle it has read, by hash, for the manifest last prepared, since #91 (`framesFor` in `packages/player/src/slot.ts`): a spot that plays again reads nothing. #213 asked how much that saves on a large bundle. Master (`a6be8a32`) against the same build with the cache turned off (every prepare reads the bundle from Cache Storage and runs `containedFrames` on it), served beside the deployed player at `http://localhost:8090/b213/<build>/` so the kiosk's own origin and storage were not touched, the supervisor stopped while measured. `isolate.py 60 cut announcement+info-frame` on the static content, two bundles of 398 and 403 kB alternating, so every prepare after a run's first is a second play of its bundle. ABBA twice in landscape, once in portrait (output rotated with `wlr-randr --transform 90`, 1080x1920), five prepares a run.

| Orientation | Build | Prepares after the first | Median | First prepare | Overall | Loading next | Playing | Worst frame |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| landscape | cache | 324-379 (one 1,926) | 344 ms | 499-599 ms | 0.47, 0.50, 0.58, 3.14% | 13-16, 52% | 0.00-0.06% | 67 (one 1,583) ms |
| | no cache | 379-596 | 501 ms | 549-617 ms | 1.22, 1.28, 1.36, 1.44% | 27-31% | 0.06% | 117-217 ms |
| portrait | cache | 305-339 (one 575) | 311 ms | 509, 555 ms | 0.39, 0.44% | 12, 13% | 0.00, 0.03% | 50 ms |
| | no cache | 358-507 | 455 ms | 495, 551 ms | 1.11, 1.17% | 26, 28% | 0.03, 0.09% | 133, 150 ms |

- **Reading a 400 kB bundle again costs about 150 ms a prepare on the Pi** (157 ms landscape, 144 ms portrait, by median), and halves what the screen drops while the next spot loads. That is more than the 43 to 47 ms the parse and hash took timed alone in a tab (The look kit, above): inside a prepare the read and parse compete with the spot on screen.
- **The cache's numbers are the per-template tables' own.** Its repeat prepares sit where the kit's templates measured on their own (Room status, Info frame, above).
- **One cache run had a 1,926 ms prepare** with a 1,583 ms stall while loading, 3.14% overall. None of the other five cache runs, nor any no-cache run, came near it; it is not the cache (a hit does less than a miss) and was not chased further.
- **Memory.** The cache holds, for each bundle of the manifest last prepared, its wrapper document (a few hundred bytes of policy) and its template document, about the bundle's own size: about the manifest's bundle bytes in all (2.26 MB for the 12 templates of this content), within a 4 GB Pi's means and bounded by what one manifest uses. A bundle a newly prepared manifest does not use is dropped then.

## A template's first prepare (issue #232, 2026-11-26)

Where a look-kit template's first prepare after a page load goes, and what reading the bundles still to come while a spot plays (`warmBundles` in `packages/player/src/slot.ts`) changes. Builds served beside the deployed player at `http://localhost:8090/c232/<build>/` with the supervisor stopped while measured, on the static content.

**Where it goes.** A build that timed each stage of `Slot.template`, four page loads a template, each with the HTTP cache and the origin's storage cleared, landscape. Cumulative ms from the prepare's start:

| Template (bundle) | Bundle read | Parse and contain | Wrapper frame loaded | Template frame's `loaded` | `ready` |
| --- | --- | --- | --- | --- | --- |
| room-status (402 kB), first prepare | 8-12 | 73-181 | 113-227 | 254-374 | 410-546 |
| announcement (398 kB), first prepare | 10-13 | 76-128 | 116-197 | 259-347 | 466-552 |
| clock (73 kB), first prepare | 5-6 | 43-51 | 81-86 | 161-175 | 281-317 |
| room-status, later prepares in the page | 0 | 0 | 33-37 | 140-152 | 220-237 |

Of the 300 ms or so between a kit template's first prepare and its later ones, the bundle's read and parse (`containedFrames`, cold) is about 200 ms; the rest is the template's frame starting (about 35 ms more to `loaded`) and its first init (about 70 ms more to `ready`: its fonts and first style and layout in a new process). The parse varies run to run, 73 to 213 ms for the same bundle.

**The fix: the bundles still to come are read while a spot plays.** Master (`e27cb4b2`) against the branch. A kit template's first prepare when another spot plays first (a fresh page load each, `clock` then the kit template), ABBA, three loads a build per order in landscape, two in portrait:

| Orientation | Template | Before | After |
| --- | --- | --- | --- |
| landscape | room-status | 332-477 ms | 268-316 ms |
| | announcement | 440-595 ms | 361-391 ms |
| portrait | room-status | 517-549 ms | 352-381 ms |
| | announcement | 683-770 ms | 464-484 ms |

`isolate.py 60 cut room-status+announcement+countdown+info-frame`, ABBA, the first cycle's first plays inside the measured minute:

| Orientation | Build | First plays (prepares) | Repeat plays | Overall | Loading next | Playing | Worst frame |
| --- | --- | --- | --- | --- | --- | --- | --- |
| landscape | before | 472, 377, 570; 520, 511, 486 | 250-315 | 0.97, 1.08% | 25.0, 27.5% | 0.00, 0.03% | 17, 50 ms |
| | after | 354, 262, 353; 353, 260, 375 | 250-316 | 0.42, 0.42% | 11.9, 12.6% | 0.03, 0.06% | 50, 67 ms |
| portrait | before | 575, 322, 505; 616, 282, 479 | 210-394 | 0.89, 0.56% | 22.8, 14.9% | 0.03, 0.00% | 167, 17 ms |
| | after | 446, 244, 325; 428, 227, 326 | 222-391 | 0.56, 0.33% | 10.5, 10.7% | 0.23, 0.00% | 133, 67 ms |

- **Every first play but the page's first is now within the budget,** and the screen drops half as many frames while the next spot loads: a first play no longer parses its bundle while the spot before it is on screen.
- **The runs above do not show the read-ahead's cost while it runs** (review of #555): `isolate.py` starts counting 10 s after the page loads, when it is long done. Its one portrait run at 0.23% playing was a single 133 ms frame in steady state, where the read-ahead finds nothing left to read.

**While it runs.** The first seconds after a page load, nothing reset, `room-status+announcement+countdown+info-frame`, cut, landscape, ABBA, three loads a build per order (the read-ahead reads the other three bundles while `room-status` plays, from about 1 s in):

| Build | Player frame monitor, playing (first 12 s) | Its stalls while playing | Presented by the compositor, 1 to 7 s in | Gaps over 50 ms | Worst gap |
| --- | --- | --- | --- | --- | --- |
| before | 0.00% in all six | none | 198-209 frames | 8-9 | 500-509 ms |
| after | 0.42-3.95% | 67-250 ms, one to two a load | 196-207 frames | 8-9 | 500-502 ms |

- **Each bundle's read and parse is one task of about 65 to 250 ms on the player page's main thread**, started when it is idle but not cut into pieces. The player's own frame monitor (a `requestAnimationFrame` loop on that thread) counts it as dropped `play` frames, in the first seconds after a page load or a new manifest.
- **The compositor presented the same frames either way** (a `viz` trace, `Display::DrawAndSwap`): the template draws in its own process, and the player page draws nothing while a spot plays. These templates hold still between their animations, so the compositor presents only on a change, which is why the counts sit near 200 in 6 s; the gaps and the worst gap are the templates' own cadence, the same in both builds. So the stalls are the monitor's, not the panel's.
- **A prepare that starts while a read runs waits for it**: a spot of about 5 s or less, whose successor loads at once. Running `containedFrames` in a worker would take it off the main thread; not done here.
- **The page's first prepare is unchanged** (no spot plays before it to read ahead under): a kit template as the first spot after a page load took 432-558 ms before (one 948) and 455-542 ms after, landscape and portrait together. That is the cold-start cost left: its bundle's first parse and a new template process. Its bundle could be smaller (only the chosen look's fonts, as separate resources; a look-kit change, #232), and the parse itself is the containment check, which this does not touch.

## Template bundles parsed in a worker (issue #561, 2026-11-26)

The read-ahead of #232 parsed each bundle (`containedFrames`) as one 65 to 250 ms task on the player page's main thread; the frame monitor counted it as dropped `play` frames in the first seconds after a page load, and a prepare that started meanwhile waited for it. Now the parse runs in a worker, one for the page (`packages/player/src/bundles.ts`), started as the page loads; a parse asked for before it is ready (the page's first prepare) runs on the page. Master (`83e3f548`) against the branch, served beside the deployed player with the supervisor stopped while measured, landscape, ABBA.

**The first 12 s after a fresh page load**, nothing reset (`room-status+announcement+countdown+info-frame`, cut, three loads a build per order):

| Build | Frame monitor, playing | Stalls while playing | Loading next | Page's first prepare |
| --- | --- | --- | --- | --- |
| before | 0.62-2.52% | 50-133 ms, one to three a load | 18.8-28.6% | 438-566 ms |
| after | 0.00% in all six | none | 7.7-11.3% | 508-558 ms |

- **The read-ahead no longer stalls the player page.** Its parses run in the worker; the only stalls left are the prepares' own (67 ms at most).
- **The page's first prepare is about 40 ms slower by median** (524 against 482 ms), parsed on the page as before, while the worker loads beside it (157 kB of script, compiled on another core). It stays within the cold-start budget proposed for that prepare (about 600 ms, `docs/template-spec.md`). A first version that waited for the worker took 576 to 845 ms.

**A kit template's first prepare when `clock` plays first** (fresh page loads): the same, as the read-ahead had already done the parse: room-status 265-283 ms in both builds, announcement 362-392 before and 362-379 after; `clock`, the page's first prepare, 282-322 before and 308-349 after.

**From 10 s in** (`isolate.py 60 cut`, the same four): the same in both builds, as the read-ahead is done by then. Overall 1.17, 0.39% before, 0.47, 0.39% after; loading next 11.3, 11.7% against 12.8, 13.1%; playing 0.86, 0.03% against 0.09, 0.00%.

## A parse inside the bundle worker (issue #577, 2026-11-26)

The worker's hang limit (`HUNG_MS`, 750 ms in `packages/player/src/bundles.ts`) was set from the page's main-thread parse (65 to 250 ms). This times the worker itself. Master `b820dd9e`'s player, with a measuring build's timing hooks, served beside the deployed one with the supervisor and soak logger stopped. Each run: a fresh page load playing `clock` (the static content, its twelve templates), 20 s to settle, then the two largest bundles (Info frame, 403,207 bytes, and Room status, 401,771) read from the file cache and parsed through `parseBundle`: ten times one alone, then ten pairs posted together, one of each pair waiting on the other (the worker reads each Blob before it parses, so either may be answered first). Times are from the post to the answer, on the page's clock. Three runs as the player runs (the read-ahead had already used the worker), three with the read-ahead off (`requestIdleCallback` removed), so the first parse is the worker's first.

| | Alone | A pair: answered first | A pair: answered second |
| --- | --- | --- | --- |
| worker warmed by the read-ahead | 40-87 ms (the first of a run 76-83) | 41-49 ms | 79-103 ms |
| worker's first parses | 41-75 ms (the first of a run 72-75) | 41-52 ms | 87-103 ms |

- **Every read was answered by the worker, and none hung** (180 reads, `__sf.bundleHangs` 0).
- **750 ms has the margin**: the slowest answer, a read queued behind another, took 103 ms, about a seventh of it. A read would need six or seven 400 kB parses ahead of it to reach the limit; the player has at most two in flight (a prepare and the read-ahead's one).
- **The worker parses a 400 kB bundle in about 45 ms**, against 65 to 250 ms for the page's main thread at a prepare (#232): it parses with nothing else on its thread.

## The template set on master (issue #203, 2026-11-26)

Every base template at master `c08fbb3f` (after the motion refresh, #501 and #527, and the read-ahead of #555), each in every look: the look kit's four (Pop, Poster, Night, Corporate) for Announcement, Countdown, Info frame, News and Room status; Alert's four severities; Menu board's two themes; Agenda, Clock, C-store promo, Photo promo and Weather as they come. 31 spots per orientation.

**Content.** Built with `sf build` from the stress example's spots (`examples/stress`, its canonical media): each spot 10 s, its look set, its live-data bindings left out, so it plays its own data (no feed waits; News without row photos, Info frame and Room status with their sample data). Announcement over the 4K river photo with a QR code, Info frame over the 4K kitchen photo with its crawl, Photo promo the 4K river photo, Weather the rain scene, Agenda the meeting room. No brand kit; cut only. Built once per orientation (the screen's `orientation`), portrait with the output rotated (`wlr-randr --transform 90`) and restored afterwards.

**Method.** The master player served beside the deployed one at `http://localhost:8090/m203/<orientation>/`, the supervisor and the soak logger stopped while measured. Per spot, a fresh page load playing it alone (`?spots=`, the HTTP cache and the origin's storage cleared, as `isolate.py` does): its first prepare as the page made it; then, from 10 s after the load, 30 s measured with the counters reset (as `isolate.py`): frames by phase, stalls, the prepares made meanwhile (repeats of the same spot) and the worst frame. "Over budget" marks a repeat prepare over 500 ms, more than 1% dropped overall, and a first prepare over the cold-start budget proposed in #232 (about 600 ms, pending the owner). Specs over budget, and those with a single long frame, were measured twice more.


**Landscape**

| Spot | First prepare | Repeat prepares | Overall | Playing | Loading next | Worst frame | Over budget |
| --- | --- | --- | --- | --- | --- | --- | --- |
| announcement-pop | 613 ms | 326, 327, 325 | 0.39% | 0.00% | 11.7% | 67 ms | first > 600 ms |
| announcement-poster | 594 ms | 329, 328, 344 | 0.39% | 0.00% | 11.5% | 67 ms | - |
| announcement-night | 613 ms | 313, 312, 311 | 0.33% | 0.00% | 10.5% | 50 ms | first > 600 ms |
| announcement-corporate | 611 ms | 313, 312, 311 | 0.33% | 0.00% | 10.5% | 50 ms | first > 600 ms |
| countdown-pop | 614 ms | 213, 226, 225 | 0.22% | 0.00% | 9.8% | 50 ms | first > 600 ms |
| countdown-poster | 612 ms | 230, 247, 229 | 0.22% | 0.00% | 9.3% | 50 ms | first > 600 ms |
| countdown-night | 582 ms | 246, 247, 244 | 0.33% | 0.00% | 13.3% | 50 ms | - |
| countdown-corporate | 587 ms | 196, 210, 208 | 0.22% | 0.00% | 10.5% | 50 ms | - |
| info-frame-pop | 693 ms | 380, 398, 377 | 0.39% | 0.00% | 10.0% | 67 ms | first > 600 ms |
| info-frame-poster | 696 ms | 361, 376, 359 | 0.44% | 0.00% | 11.9% | 67 ms | first > 600 ms |
| info-frame-night | 716 ms | 398, 345, 394 | 0.67% | 0.06% | 15.7% | 100 ms | first > 600 ms |
| info-frame-corporate | 680 ms | 379, 360, 375 | 0.50% | 0.00% | 13.2% | 67 ms | first > 600 ms |
| news-pop | 539 ms | 197, 197, 195 | 0.22% | 0.00% | 11.1% | 50 ms | - |
| news-poster | 550 ms | 191, 191, 205 | 1.11% | 0.91% | 11.4% | 283 ms | over 1% dropped |
| news-night | 577 ms | 395, 192, 193, 193 | 0.28% | 0.00% | 10.6% | 50 ms | - |
| news-corporate | 561 ms | 190, 203, 202 | 0.22% | 0.00% | 11.4% | 50 ms | - |
| room-status-pop | 638 ms | 212, 211, 209 | 0.28% | 0.00% | 12.8% | 50 ms | first > 600 ms |
| room-status-poster | 560 ms | 217, 217, 216 | 0.28% | 0.00% | 12.8% | 50 ms | - |
| room-status-night | 566 ms | 232, 229, 229 | 0.33% | 0.00% | 14.3% | 50 ms | - |
| room-status-corporate | 558 ms | 214, 228, 210 | 0.28% | 0.00% | 12.5% | 50 ms | - |
| alert-emergency | 366 ms | 199, 194, 195 | 0.11% | 0.00% | 5.6% | 33 ms | - |
| alert-warning | 357 ms | 187, 154, 168 | 0.00% | 0.00% | 0.0% | 17 ms | - |
| alert-advisory | 340 ms | 194, 162, 160 | 0.00% | 0.00% | 0.0% | 17 ms | - |
| alert-notice | 336 ms | 179, 161, 159 | 0.72% | 0.73% | 0.0% | 233 ms | - |
| menu-dark | 297 ms | 162, 159, 160 | 0.00% | 0.00% | 0.0% | 17 ms | - |
| menu-light | 292 ms | 162, 161, 160 | 0.00% | 0.00% | 0.0% | 17 ms | - |
| agenda | 307 ms | 144, 326, 142 | 0.22% | 0.00% | 10.5% | 67 ms | - |
| clock | 322 ms | 167, 164, 165 | 0.11% | 0.00% | 6.7% | 33 ms | - |
| cstore-promo | 337 ms | 175, 178, 180 | 0.11% | 0.00% | 6.2% | 33 ms | - |
| photo-promo | 375 ms | 266, 279, 262 | 0.11% | 0.00% | 4.1% | 33 ms | - |
| weather | 829 ms | 373, 508, 413 | 1.89% | 1.28% | 15.6% | 117 ms | repeat prepare > 500 ms; over 1% dropped; first > 600 ms |

**Portrait**

| Spot | First prepare | Repeat prepares | Overall | Playing | Loading next | Worst frame | Over budget |
| --- | --- | --- | --- | --- | --- | --- | --- |
| announcement-pop | 1133 ms | 410, 409, 408 | 0.33% | 0.00% | 8.0% | 50 ms | first > 600 ms |
| announcement-poster | 1016 ms | 399, 415, 413 | 0.17% | 0.00% | 4.1% | 33 ms | first > 600 ms |
| announcement-night | 970 ms | 424, 406, 448 | 0.44% | 0.06% | 9.0% | 50 ms | first > 600 ms |
| announcement-corporate | 990 ms | 425, 422, 439 | 0.33% | 0.06% | 6.3% | 50 ms | first > 600 ms |
| countdown-pop | 629 ms | 242, 223, 222 | 0.17% | 0.00% | 7.3% | 33 ms | first > 600 ms |
| countdown-poster | 594 ms | 308, 304, 303 | 0.44% | 0.00% | 14.5% | 67 ms | - |
| countdown-night | 578 ms | 228, 210, 208 | 0.17% | 0.00% | 7.5% | 33 ms | - |
| countdown-corporate | 584 ms | 230, 229, 227 | 0.22% | 0.00% | 9.5% | 50 ms | - |
| info-frame-pop | 825 ms | 392, 395, 415 | 0.28% | 0.00% | 6.8% | 50 ms | first > 600 ms |
| info-frame-poster | 811 ms | 396, 411, 418 | 0.22% | 0.00% | 5.4% | 50 ms | first > 600 ms |
| info-frame-night | 762 ms | 394, 396, 391 | 0.33% | 0.00% | 8.1% | 50 ms | first > 600 ms |
| info-frame-corporate | 762 ms | 392, 406, 371 | 0.33% | 0.00% | 8.3% | 50 ms | first > 600 ms |
| news-pop | 551 ms | 188, 203, 200 | 0.28% | 0.00% | 13.9% | 50 ms | - |
| news-poster | 557 ms | 188, 206, 204 | 0.28% | 0.00% | 13.5% | 50 ms | - |
| news-night | 565 ms | 189, 208, 204 | 0.28% | 0.00% | 13.5% | 50 ms | - |
| news-corporate | 558 ms | 195, 193, 190 | 0.17% | 0.00% | 8.3% | 33 ms | - |
| room-status-pop | 596 ms | 239, 229, 236 | 0.28% | 0.00% | 11.9% | 50 ms | - |
| room-status-poster | 574 ms | 222, 228, 226 | 0.22% | 0.00% | 9.8% | 50 ms | - |
| room-status-night | 573 ms | 297, 282, 297 | 0.78% | 0.29% | 16.7% | 100 ms | - |
| room-status-corporate | 573 ms | 238, 221, 234 | 0.33% | 0.06% | 12.2% | 50 ms | - |
| alert-emergency | 401 ms | 246, 280, 261 | 0.28% | 0.00% | 10.4% | 50 ms | - |
| alert-warning | 387 ms | 192, 194, 190 | 0.17% | 0.00% | 8.3% | 33 ms | - |
| alert-advisory | 379 ms | 188, 188, 187 | 0.06% | 0.00% | 2.8% | 33 ms | - |
| alert-notice | 378 ms | 179, 193, 191 | 0.06% | 0.00% | 2.9% | 33 ms | - |
| menu-dark | 296 ms | 179, 178, 177 | 0.00% | 0.00% | 0.0% | 17 ms | - |
| menu-light | 301 ms | 174, 174, 173 | 0.00% | 0.00% | 0.0% | 17 ms | - |
| agenda | 310 ms | 150, 150, 147 | 0.00% | 0.00% | 0.0% | 17 ms | - |
| clock | 325 ms | 202, 199, 215 | 0.28% | 0.00% | 13.5% | 50 ms | - |
| cstore-promo | 349 ms | 197, 197, 198 | 0.17% | 0.00% | 8.6% | 33 ms | - |
| photo-promo | 724 ms | 716, 780, 747 | 0.72% | 0.12% | 8.2% | 67 ms | repeat prepare > 500 ms; first > 600 ms |
| weather | 437 ms | 472, 441, 773 | 5.06% | 4.12% | 21.2% | 100 ms | repeat prepare > 500 ms; over 1% dropped |


**Re-runs, landscape**

| Spot | First prepare | Repeat prepares | Overall | Playing | Loading next | Worst frame | Over budget |
| --- | --- | --- | --- | --- | --- | --- | --- |
| news-poster | 563 ms | 196, 194, 190 | 0.17% | 0.00% | 8.3% | 33 ms | - |
| alert-notice | 363 ms | 177, 159, 159 | 0.00% | 0.00% | 0.0% | 17 ms | - |
| weather | 481 ms | 426, 425, 428 | 1.89% | 1.16% | 18.7% | 117 ms | over 1% dropped |
| news-poster | 567 ms | 192, 192, 192 | 0.22% | 0.00% | 11.4% | 50 ms | - |
| alert-notice | 334 ms | 168, 154, 168 | 0.06% | 0.00% | 3.2% | 33 ms | - |
| weather | 471 ms | 380, 377, 470 | 2.00% | 1.33% | 17.8% | 117 ms | over 1% dropped |

**Re-runs, portrait**

| Spot | First prepare | Repeat prepares | Overall | Playing | Loading next | Worst frame | Over budget |
| --- | --- | --- | --- | --- | --- | --- | --- |
| photo-promo | 538 ms | 721, 705, 767 | 0.50% | 0.18% | 4.5% | 50 ms | repeat prepare > 500 ms |
| weather | 523 ms | 514, 477, 561 | 5.22% | 4.16% | 24.7% | 117 ms | repeat prepare > 500 ms; over 1% dropped |
| announcement-pop | 948 ms | 414, 410, 410 | 0.17% | 0.00% | 4.0% | 33 ms | first > 600 ms |
| room-status-night | 570 ms | 281, 298, 270 | 0.44% | 0.00% | 15.7% | 67 ms | - |
| photo-promo | 719 ms | 781, 756, 747 | 0.72% | 0.12% | 8.0% | 67 ms | repeat prepare > 500 ms; first > 600 ms |
| weather | 554 ms | 472, 507, 480 | 6.00% | 4.79% | 29.5% | 133 ms | repeat prepare > 500 ms; over 1% dropped |
| announcement-pop | 964 ms | 416, 415, 431 | 0.39% | 0.00% | 9.2% | 50 ms | first > 600 ms |
| room-status-night | 573 ms | 283, 283, 281 | 0.72% | 0.23% | 17.6% | 83 ms | - |

**Over budget, repeatably:**
- **Weather, rain.** Landscape 1.89 to 2.00% dropped (1.16 to 1.33% playing, worst 117 ms) in three runs, where #96 measured landscape within budget; portrait 5.06 to 6.00% (4.12 to 4.79% playing), repeat prepares up to 773 ms. #96.
- **Photo promo, 4K photo, portrait.** Repeat prepares 705 to 781 ms in all three runs (first 538 to 724 ms); drops within budget (0.50 to 0.72%). Landscape is within (262 to 279 ms).
- **First prepares after a page load** over the proposed ~600 ms cold-start budget: Announcement in portrait (948 to 1,133 ms, every look; its repeats 399 to 448 ms are within the 500 ms budget, which #229's 662 ms Pop portrait median no longer misses); Info frame (680 to 716 ms landscape, 762 to 825 ms portrait; repeats 345 to 418 ms); and just over it, Announcement in landscape but Poster (611 to 613 ms), Countdown's Pop and Poster in landscape and Pop in portrait (612 to 629 ms) and Room status's Pop in landscape (638 ms). Every other kit template's first prepare is 539 to 598 ms, and every other template's 292 to 437 ms (Weather's in landscape was 829 ms in the first pass, 471 and 481 ms in the re-runs; Photo promo's portrait ones are above).

**Within budget:** every other spec, in both orientations: repeat prepares 142 to 448 ms, 0.00 to 0.78% dropped. Two single long frames while playing in the first pass (News Poster landscape, 283 ms, 1.11% overall; Alert notice landscape, 233 ms) did not come again in two re-runs each (0.17 to 0.22%, 0.00 to 0.06%). The worst frame is 50 to 100 ms while the next spot loads in most kit specs, as in every earlier run of them; while playing it stays at 17 to 50 ms but for Weather.

## The template set on the N100 (issue #462, 2026-11-26)

The #203 batch above, rerun on the N100 test rig ([`device/n100/README.md`](../../device/n100/README.md)): the same player build (master `c08fbb3f`) and the same content, 31 spots per orientation, served beside the deployed player at `/m203/<orientation>/`, with the same method (a fresh load per spot, its first prepare, then 30 s measured from 10 s in). Only the hardware differs: an Intel N100 (4 cores, the LXC given 2 GB) with Chromium 156 on Debian 13, scanning out on its iGPU through the forced virtual display, at 1920x1080 and at 3840x2160, both at 60 Hz, portrait by `wlr-randr --transform 90`. `cadence.py` read 60.00 fps (16.6 to 16.8 ms) in all four modes before each pass. Raw rows are in [`results/n100-462/`](results/n100-462/).

Each cell is **Pi 1080p / N100 1080p / N100 4K**. The repeat prepare is the median of a spot's prepares while measured.

**Landscape** (first prepare; median repeat prepare; dropped overall; worst frame: Pi 1080p / N100 1080p / N100 4K)
| Spot | First prepare, ms | Repeat prepare, ms | Dropped | Worst frame, ms |
| --- | --- | --- | --- | --- |
| announcement-pop | 613 / 232 / 257 | 326 / 132 / 134 | 0.39% / 0.00% / 0.00% | 67 / 17 / 17 |
| announcement-poster | 594 / 224 / 276 | 329 / 133 / 132 | 0.39% / 0.00% / 0.00% | 67 / 17 / 17 |
| announcement-night | 613 / 218 / 221 | 312 / 132 / 133 | 0.33% / 0.00% / 0.00% | 50 / 17 / 17 |
| announcement-corporate | 611 / 218 / 207 | 312 / 134 / 132 | 0.33% / 0.00% / 0.00% | 50 / 17 / 17 |
| countdown-pop | 614 / 198 / 193 | 225 / 99 / 100 | 0.22% / 0.00% / 0.00% | 50 / 17 / 17 |
| countdown-poster | 612 / 183 / 240 | 230 / 99 / 99 | 0.22% / 0.00% / 0.00% | 50 / 17 / 17 |
| countdown-night | 582 / 201 / 238 | 246 / 99 / 100 | 0.33% / 0.00% / 0.00% | 50 / 17 / 17 |
| countdown-corporate | 587 / 226 / 202 | 208 / 83 / 100 | 0.22% / 0.00% / 0.00% | 50 / 17 / 17 |
| info-frame-pop | 693 / 322 / 312 | 380 / 131 / 149 | 0.39% / 0.00% / 0.00% | 67 / 17 / 17 |
| info-frame-poster | 696 / 249 / 231 | 361 / 133 / 132 | 0.44% / 0.00% / 0.00% | 67 / 17 / 17 |
| info-frame-night | 716 / 241 / 272 | 394 / 132 / 131 | 0.67% / 0.00% / 0.00% | 100 / 17 / 17 |
| info-frame-corporate | 680 / 231 / 213 | 375 / 133 / 132 | 0.50% / 0.00% / 0.00% | 67 / 17 / 17 |
| news-pop | 539 / 189 / 206 | 197 / 100 / 98 | 0.22% / 0.00% / 0.00% | 50 / 17 / 17 |
| news-poster | 550 / 162 / 177 | 191 / 99 / 97 | 1.11% / 0.00% / 0.00% | 283 / 17 / 17 |
| news-night | 577 / 160 / 175 | 193 / 100 / 99 | 0.28% / 0.00% / 0.00% | 50 / 17 / 17 |
| news-corporate | 561 / 172 / 174 | 202 / 100 / 100 | 0.22% / 0.00% / 0.00% | 50 / 17 / 17 |
| room-status-pop | 638 / 185 / 223 | 211 / 100 / 100 | 0.28% / 0.00% / 0.00% | 50 / 17 / 17 |
| room-status-poster | 560 / 172 / 180 | 217 / 97 / 96 | 0.28% / 0.00% / 0.00% | 50 / 17 / 17 |
| room-status-night | 566 / 180 / 185 | 229 / 99 / 99 | 0.33% / 0.00% / 0.00% | 50 / 17 / 17 |
| room-status-corporate | 558 / 160 / 171 | 214 / 97 / 96 | 0.28% / 0.00% / 0.00% | 50 / 17 / 17 |
| alert-emergency | 366 / 125 / 119 | 195 / 82 / 82 | 0.11% / 0.11% / 0.17% | 33 / 33 / 33 |
| alert-warning | 357 / 128 / 134 | 168 / 83 / 82 | 0.00% / 0.00% / 0.00% | 17 / 17 / 17 |
| alert-advisory | 340 / 130 / 144 | 162 / 84 / 82 | 0.00% / 0.00% / 0.00% | 17 / 17 / 17 |
| alert-notice | 336 / 135 / 126 | 161 / 83 / 82 | 0.72% / 0.00% / 0.00% | 233 / 17 / 17 |
| menu-dark | 297 / 112 / 145 | 160 / 84 / 83 | 0.00% / 0.00% / 0.00% | 17 / 17 / 17 |
| menu-light | 292 / 121 / 113 | 161 / 83 / 83 | 0.00% / 0.00% / 0.00% | 17 / 17 / 17 |
| agenda | 307 / 122 / 123 | 144 / 67 / 66 | 0.22% / 0.06% / 0.67% | 67 / 33 / 67 |
| clock | 322 / 110 / 129 | 165 / 83 / 82 | 0.11% / 0.11% / 0.00% | 33 / 33 / 17 |
| cstore-promo | 337 / 133 / 148 | 178 / 82 / 83 | 0.11% / 0.00% / 0.28% | 33 / 17 / 67 |
| photo-promo | 375 / 144 / 178 | 266 / 99 / 150 | 0.11% / 0.00% / 0.00% | 33 / 17 / 17 |
| weather | 829 / 146 / 177 | 413 / 100 / 147 | 1.89% / 0.11% / 1.50% | 117 / 33 / 67 |

**Portrait** (first prepare; median repeat prepare; dropped overall; worst frame: Pi 1080p / N100 1080p / N100 4K)
| Spot | First prepare, ms | Repeat prepare, ms | Dropped | Worst frame, ms |
| --- | --- | --- | --- | --- |
| announcement-pop | 1133 / 254 / 259 | 409 / 182 / 182 | 0.33% / 0.00% / 0.00% | 50 / 17 / 17 |
| announcement-poster | 1016 / 253 / 268 | 413 / 183 / 183 | 0.17% / 0.00% / 0.00% | 33 / 17 / 17 |
| announcement-night | 970 / 274 / 278 | 424 / 183 / 183 | 0.44% / 0.00% / 0.00% | 50 / 17 / 17 |
| announcement-corporate | 990 / 261 / 274 | 425 / 183 / 182 | 0.33% / 0.00% / 0.00% | 50 / 17 / 17 |
| countdown-pop | 629 / 205 / 204 | 223 / 99 / 98 | 0.17% / 0.00% / 0.00% | 33 / 17 / 17 |
| countdown-poster | 594 / 196 / 212 | 304 / 99 / 100 | 0.44% / 0.00% / 0.00% | 67 / 17 / 17 |
| countdown-night | 578 / 194 / 202 | 210 / 99 / 98 | 0.17% / 0.00% / 0.00% | 33 / 17 / 17 |
| countdown-corporate | 584 / 199 / 199 | 229 / 99 / 99 | 0.22% / 0.00% / 0.00% | 50 / 17 / 17 |
| info-frame-pop | 825 / 260 / 253 | 395 / 150 / 150 | 0.28% / 0.00% / 0.00% | 50 / 17 / 17 |
| info-frame-poster | 811 / 242 / 247 | 411 / 149 / 149 | 0.22% / 0.00% / 0.00% | 50 / 17 / 17 |
| info-frame-night | 762 / 251 / 306 | 394 / 133 / 132 | 0.33% / 0.00% / 0.00% | 50 / 17 / 17 |
| info-frame-corporate | 762 / 259 / 260 | 392 / 150 / 165 | 0.33% / 0.00% / 0.00% | 50 / 17 / 17 |
| news-pop | 551 / 161 / 173 | 200 / 99 / 99 | 0.28% / 0.00% / 0.00% | 50 / 17 / 17 |
| news-poster | 557 / 181 / 171 | 204 / 100 / 99 | 0.28% / 0.00% / 0.00% | 50 / 17 / 17 |
| news-night | 565 / 158 / 181 | 204 / 100 / 99 | 0.28% / 0.00% / 0.00% | 50 / 17 / 17 |
| news-corporate | 558 / 174 / 175 | 193 / 98 / 99 | 0.17% / 0.00% / 0.00% | 33 / 17 / 17 |
| room-status-pop | 596 / 182 / 178 | 236 / 99 / 96 | 0.28% / 0.00% / 0.00% | 50 / 17 / 17 |
| room-status-poster | 574 / 194 / 160 | 226 / 100 / 97 | 0.22% / 0.00% / 0.00% | 50 / 17 / 17 |
| room-status-night | 573 / 190 / 183 | 297 / 99 / 100 | 0.78% / 0.00% / 0.00% | 100 / 17 / 17 |
| room-status-corporate | 573 / 182 / 181 | 234 / 96 / 96 | 0.33% / 0.00% / 0.00% | 50 / 17 / 17 |
| alert-emergency | 401 / 143 / 136 | 261 / 82 / 82 | 0.28% / 0.17% / 0.17% | 50 / 34 / 33 |
| alert-warning | 387 / 122 / 130 | 192 / 82 / 82 | 0.17% / 0.00% / 0.00% | 33 / 17 / 17 |
| alert-advisory | 379 / 121 / 127 | 188 / 82 / 83 | 0.06% / 0.00% / 0.00% | 33 / 17 / 17 |
| alert-notice | 378 / 125 / 122 | 191 / 82 / 83 | 0.06% / 0.00% / 0.00% | 33 / 17 / 17 |
| menu-dark | 296 / 116 / 114 | 178 / 82 / 82 | 0.00% / 0.00% / 0.06% | 17 / 17 / 33 |
| menu-light | 301 / 126 / 116 | 174 / 83 / 82 | 0.00% / 0.00% / 0.00% | 17 / 17 / 17 |
| agenda | 310 / 110 / 109 | 150 / 84 / 82 | 0.00% / 0.00% / 0.00% | 17 / 17 / 17 |
| clock | 325 / 119 / 119 | 202 / 83 / 83 | 0.28% / 0.00% / 0.17% | 50 / 17 / 33 |
| cstore-promo | 349 / 130 / 119 | 197 / 82 / 82 | 0.17% / 0.00% / 0.00% | 33 / 17 / 17 |
| photo-promo | 724 / 193 / 314 | 747 / 149 / 266 | 0.72% / 0.28% / 0.00% | 67 / 67 / 17 |
| weather | 437 / 146 / 176 | 472 / 97 / 216 | 5.06% / 0.17% / 2.67% | 100 / 33 / 67 |

**What it shows.**
- **The N100 prepares 2 to 3 times faster than the Pi, at either size.** First prepares are 109 to 322 ms against the Pi's 292 to 1,133 ms, and median repeats 64 to 300 ms against 142 to 780 ms. The median of each spot's median is 99 ms on the N100 against the Pi's 214 (landscape) and 229 ms (portrait). Every spot is inside the 500 ms repeat budget and the proposed ~600 ms cold start, in both modes. 4K costs the N100 little in prepare, except where a template draws large images: Photo promo in portrait goes from 149 to 266 ms, and Weather from 97 to 216 ms.
- **At 1080p60 the N100 drops almost nothing:** at most 0.28%, and the worst frame is 33 ms, apart from 67 ms once in Photo promo portrait. The Pi drops 0.00 to 5.06%, with worst frames of 50 to 283 ms. So a Pi number cannot be judged from the N100's at 1080p: the N100 hides what the Pi shows, as a laptop does.
- **At 4K60, Weather is over 1% on the N100 too.** Across three passes, landscape dropped 1.50, 2.17 and 2.06% and portrait 2.67, 3.17 and 2.44% (in the two reruns, 1.7 to 1.8% and 2.3 to 2.6% while playing), with worst frames of 67 to 100 ms. On the Pi, Weather is the template over budget (#96). Its cost grows with the screen's pixels, so it is the template to look at for a 4K screen. Agenda (0.67%) and C-store promo (0.28%) also lost a few frames at 4K landscape; every other spot stays at 0.00 to 0.17%.
- **Nothing was skipped** in any pass.

**A rig fault, not a template's.** In the first pass of each landscape run, the player stopped getting any spot ready partway through: from the 11th spot at 4K and the 3rd at 1080p, every load reported `not ready within 2000 ms`. It stayed that way across fresh page loads, until the next `wlr-randr` mode change. The kiosk's journal had DRM page-flip errors (`Atomic commit failed: Device or resource busy`) as each stall began. Those errors also came during passes that ran clean, so they don't explain the stall alone. Plex (LXC 102) shares the iGPU, but its logs show no transcoding at those times. Both landscape passes were rerun spot by spot with memory logged, and came back whole: 31 of 31 each, memory steady (used 555 to 1,393 MB of 2,048, the most during Weather), with 13 of the same errors during the 1080p rerun and no stall. The tables use the reruns; the first passes are kept as `first-pass-*.jsonl`. On this rig, a run that stops getting spots ready is the rig: change the mode or restart the kiosk, and run it again.

## The template set on the MeLE stick (2026-12-02)

The #203 batch again, as on the N100 above, on the MeLE PCG02 Pro stick running the bootc signage OS ([`device/bootc`](../../device/bootc/README.md), image `signforge-os:canary`, the stick's first install): the same player build (master `c08fbb3f`) and the same content, 31 spots per orientation, the same method (a fresh load per spot, its first prepare, then 30 s measured from 10 s in), with the supervisor stopped. The hardware is an Intel Celeron N5100 (4 cores, 1.1 GHz base, 2.8 GHz boost, 6 W; UHD Graphics, Jasper Lake, up to 800 MHz) with 7.5 GiB RAM and eMMC storage. It runs Chromium 158.0.8127.36 from Fedora 44 (GL through ANGLE on Mesa 26.2.7), on an LG 4K panel over HDMI at 1920x1080 and 3840x2160, both 60 Hz, with portrait set by `wlr-randr --transform 90`. `cadence.py` read 60.00 fps (16.6 to 16.8 ms) in each mode, once with a light spot playing (see the cadence note below). Raw rows, memory per spot and the load samples are in [`results/mele-n5100/`](results/mele-n5100/).

**What differs from the Pi and N100 runs.** The content was rebuilt at `c08fbb3f` with #203's own generator, and both manifests match the earlier run's ids (`9665cc8000c00a12` landscape, `db3559756ee74d47` portrait). The player was rebuilt at the same commit and reports `0.0.0+c08fbb3f`. The earlier bundle's file name was not recorded, so the player can't be compared byte for byte. The build was served from a writable directory by `python3 -m http.server` on another loopback port, as the earlier runs' builds were, since the OS's own player directory is read-only. The panel is real, where the N100's display is forced.

Each cell is **Pi 1080p / N100 1080p / MeLE 1080p / MeLE 4K**. The Pi and N100 cells are copied from the tables above. The repeat prepare is the median of a spot's prepares while measured.

**Landscape** (first prepare; median repeat prepare; dropped overall; worst frame: Pi 1080p / N100 1080p / MeLE 1080p / MeLE 4K)
| Spot | First prepare, ms | Repeat prepare, ms | Dropped | Worst frame, ms |
| --- | --- | --- | --- | --- |
| announcement-pop | 613 / 232 / 393 / 393 | 326 / 132 / 179 / 176 | 0.39% / 0.00% / 0.06% / 0.00% | 67 / 17 / 33 / 17 |
| announcement-poster | 594 / 224 / 406 / 411 | 329 / 133 / 164 / 176 | 0.39% / 0.00% / 0.00% / 0.17% | 67 / 17 / 17 / 33 |
| announcement-night | 613 / 218 / 408 / 388 | 312 / 132 / 163 / 179 | 0.33% / 0.00% / 0.00% / 0.00% | 50 / 17 / 17 / 17 |
| announcement-corporate | 611 / 218 / 382 / 393 | 312 / 134 / 177 / 179 | 0.33% / 0.00% / 0.00% / 0.00% | 50 / 17 / 17 / 17 |
| countdown-pop | 614 / 198 / 336 / 361 | 225 / 99 / 114 / 129 | 0.22% / 0.00% / 0.00% / 0.00% | 50 / 17 / 17 / 17 |
| countdown-poster | 612 / 183 / 335 / 342 | 230 / 99 / 114 / 115 | 0.22% / 0.00% / 0.00% / 0.00% | 50 / 17 / 17 / 17 |
| countdown-night | 582 / 201 / 357 / 336 | 246 / 99 / 112 / 112 | 0.33% / 0.00% / 0.00% / 0.00% | 50 / 17 / 17 / 17 |
| countdown-corporate | 587 / 226 / 345 / 348 | 208 / 83 / 113 / 127 | 0.22% / 0.00% / 0.00% / 0.00% | 50 / 17 / 17 / 17 |
| info-frame-pop | 693 / 322 / 405 / 395 | 380 / 131 / 164 / 195 | 0.39% / 0.00% / 0.00% / 0.22% | 67 / 17 / 17 / 33 |
| info-frame-poster | 696 / 249 / 370 / 419 | 361 / 133 / 161 / 177 | 0.44% / 0.00% / 0.00% / 0.00% | 67 / 17 / 17 / 17 |
| info-frame-night | 716 / 241 / 395 / 357 | 394 / 132 / 177 / 192 | 0.67% / 0.00% / 0.00% / 0.00% | 100 / 17 / 17 / 17 |
| info-frame-corporate | 680 / 231 / 386 / 373 | 375 / 133 / 160 / 209 | 0.50% / 0.00% / 0.00% / 0.00% | 67 / 17 / 17 / 17 |
| news-pop | 539 / 189 / 353 / 320 | 197 / 100 / 130 / 117 | 0.22% / 0.00% / 0.00% / 0.00% | 50 / 17 / 17 / 17 |
| news-poster | 550 / 162 / 321 / 363 | 191 / 99 / 115 / 116 | 1.11% / 0.00% / 0.00% / 0.00% | 283 / 17 / 17 / 17 |
| news-night | 577 / 160 / 287 / 314 | 193 / 100 / 126 / 124 | 0.28% / 0.00% / 0.00% / 0.00% | 50 / 17 / 17 / 17 |
| news-corporate | 561 / 172 / 352 / 283 | 202 / 100 / 112 / 121 | 0.22% / 0.00% / 0.00% / 0.00% | 50 / 17 / 17 / 17 |
| room-status-pop | 638 / 185 / 370 / 309 | 211 / 100 / 111 / 124 | 0.28% / 0.00% / 0.00% / 0.00% | 50 / 17 / 17 / 17 |
| room-status-poster | 560 / 172 / 310 / 308 | 217 / 97 / 114 / 123 | 0.28% / 0.00% / 0.00% / 0.00% | 50 / 17 / 17 / 17 |
| room-status-night | 566 / 180 / 325 / 309 | 229 / 99 / 109 / 124 | 0.33% / 0.00% / 0.00% / 0.00% | 50 / 17 / 17 / 17 |
| room-status-corporate | 558 / 160 / 323 / 324 | 214 / 97 / 120 / 116 | 0.28% / 0.00% / 0.00% / 0.00% | 50 / 17 / 17 / 17 |
| alert-emergency | 366 / 125 / 244 / 238 | 195 / 82 / 96 / 99 | 0.11% / 0.11% / 0.11% / 0.06% | 33 / 33 / 33 / 33 |
| alert-warning | 357 / 128 / 233 / 263 | 168 / 83 / 113 / 96 | 0.00% / 0.00% / 0.06% / 0.11% | 17 / 17 / 33 / 33 |
| alert-advisory | 340 / 130 / 269 / 250 | 162 / 84 / 97 / 98 | 0.00% / 0.00% / 0.11% / 0.06% | 17 / 17 / 33 / 33 |
| alert-notice | 336 / 135 / 233 / 227 | 161 / 83 / 97 / 97 | 0.72% / 0.00% / 0.11% / 0.11% | 233 / 17 / 33 / 33 |
| menu-dark | 297 / 112 / 219 / 240 | 160 / 84 / 91 / 99 | 0.00% / 0.00% / 0.11% / 0.11% | 17 / 17 / 33 / 33 |
| menu-light | 292 / 121 / 195 / 205 | 161 / 83 / 96 / 97 | 0.00% / 0.00% / 0.17% / 0.17% | 17 / 17 / 33 / 33 |
| agenda | 307 / 122 / 221 / 230 | 144 / 67 / 98 / 95 | 0.22% / 0.06% / 0.00% / 0.00% | 67 / 33 / 17 / 17 |
| clock | 322 / 110 / 262 / 236 | 165 / 83 / 96 / 96 | 0.11% / 0.11% / 0.17% / 0.11% | 33 / 33 / 33 / 33 |
| cstore-promo | 337 / 133 / 210 / 216 | 178 / 82 / 97 / 99 | 0.11% / 0.00% / 0.00% / 0.00% | 33 / 17 / 17 / 17 |
| photo-promo | 375 / 144 / 245 / 304 | 266 / 99 / 114 / 197 | 0.11% / 0.00% / 0.00% / 0.00% | 33 / 17 / 17 / 17 |
| weather | 829 / 146 / 310 / 432 | 413 / 100 / 141 / 295 | 1.89% / 0.11% / 0.00% / 1.50% | 117 / 33 / 17 / 133 |

**Portrait** (first prepare; median repeat prepare; dropped overall; worst frame: Pi 1080p / N100 1080p / MeLE 1080p / MeLE 4K)
| Spot | First prepare, ms | Repeat prepare, ms | Dropped | Worst frame, ms |
| --- | --- | --- | --- | --- |
| announcement-pop | 1133 / 254 / 445 / 426 | 409 / 182 / 212 / 228 | 0.33% / 0.00% / 0.00% / 0.00% | 50 / 17 / 17 / 17 |
| announcement-poster | 1016 / 253 / 441 / 418 | 413 / 183 / 213 / 212 | 0.17% / 0.00% / 0.00% / 0.00% | 33 / 17 / 17 / 17 |
| announcement-night | 970 / 274 / 450 / 458 | 424 / 183 / 213 / 213 | 0.44% / 0.00% / 0.00% / 0.00% | 50 / 17 / 17 / 17 |
| announcement-corporate | 990 / 261 / 475 / 443 | 425 / 183 / 211 / 212 | 0.33% / 0.00% / 0.00% / 0.00% | 50 / 17 / 17 / 17 |
| countdown-pop | 629 / 205 / 360 / 342 | 223 / 99 / 130 / 130 | 0.17% / 0.00% / 0.00% / 0.00% | 33 / 17 / 17 / 17 |
| countdown-poster | 594 / 196 / 347 / 329 | 304 / 99 / 147 / 144 | 0.44% / 0.00% / 0.00% / 0.00% | 67 / 17 / 17 / 17 |
| countdown-night | 578 / 194 / 373 / 364 | 210 / 99 / 112 / 113 | 0.17% / 0.00% / 0.00% / 0.00% | 33 / 17 / 17 / 17 |
| countdown-corporate | 584 / 199 / 334 / 348 | 229 / 99 / 113 / 112 | 0.22% / 0.00% / 0.00% / 0.00% | 50 / 17 / 17 / 17 |
| info-frame-pop | 825 / 260 / 388 / 419 | 395 / 150 / 180 / 213 | 0.28% / 0.00% / 0.00% / 0.00% | 50 / 17 / 17 / 17 |
| info-frame-poster | 811 / 242 / 444 / 441 | 411 / 149 / 192 / 211 | 0.22% / 0.00% / 0.00% / 0.00% | 50 / 17 / 17 / 17 |
| info-frame-night | 762 / 251 / 437 / 429 | 394 / 133 / 181 / 196 | 0.33% / 0.00% / 0.00% / 0.00% | 50 / 17 / 17 / 17 |
| info-frame-corporate | 762 / 259 / 409 / 407 | 392 / 150 / 179 / 197 | 0.33% / 0.00% / 0.00% / 0.00% | 50 / 17 / 17 / 17 |
| news-pop | 551 / 161 / 359 / 367 | 200 / 99 / 112 / 119 | 0.28% / 0.00% / 0.00% / 0.00% | 50 / 17 / 17 / 17 |
| news-poster | 557 / 181 / 294 / 341 | 204 / 100 / 120 / 112 | 0.28% / 0.00% / 0.00% / 0.00% | 50 / 17 / 17 / 17 |
| news-night | 565 / 158 / 331 / 355 | 204 / 100 / 109 / 120 | 0.28% / 0.00% / 0.00% / 0.00% | 50 / 17 / 17 / 17 |
| news-corporate | 558 / 174 / 327 / 357 | 193 / 98 / 121 / 111 | 0.17% / 0.00% / 0.00% / 0.00% | 33 / 17 / 17 / 17 |
| room-status-pop | 596 / 182 / 280 / 324 | 236 / 99 / 118 / 111 | 0.28% / 0.00% / 0.00% / 0.00% | 50 / 17 / 17 / 17 |
| room-status-poster | 574 / 194 / 319 / 318 | 226 / 100 / 115 / 115 | 0.22% / 0.00% / 0.00% / 0.00% | 50 / 17 / 17 / 17 |
| room-status-night | 573 / 190 / 327 / 311 | 297 / 99 / 150 / 127 | 0.78% / 0.00% / 0.00% / 0.00% | 100 / 17 / 17 / 17 |
| room-status-corporate | 573 / 182 / 308 / 315 | 234 / 96 / 114 / 115 | 0.33% / 0.00% / 0.00% / 0.00% | 50 / 17 / 17 / 17 |
| alert-emergency | 401 / 143 / 269 / 260 | 261 / 82 / 95 / 113 | 0.28% / 0.17% / 0.00% / 0.00% | 50 / 34 / 17 / 17 |
| alert-warning | 387 / 122 / 219 / 290 | 192 / 82 / 96 / 94 | 0.17% / 0.00% / 0.06% / 0.11% | 33 / 17 / 33 / 33 |
| alert-advisory | 379 / 121 / 276 / 278 | 188 / 82 / 94 / 94 | 0.06% / 0.00% / 0.06% / 0.06% | 33 / 17 / 33 / 33 |
| alert-notice | 378 / 125 / 239 / 261 | 191 / 82 / 97 / 111 | 0.06% / 0.00% / 0.11% / 0.00% | 33 / 17 / 33 / 17 |
| menu-dark | 296 / 116 / 196 / 240 | 178 / 82 / 98 / 94 | 0.00% / 0.00% / 0.06% / 0.11% | 17 / 17 / 33 / 33 |
| menu-light | 301 / 126 / 234 / 213 | 174 / 83 / 97 / 96 | 0.00% / 0.00% / 0.11% / 0.11% | 17 / 17 / 33 / 33 |
| agenda | 310 / 110 / 190 / 198 | 150 / 84 / 97 / 95 | 0.00% / 0.00% / 0.00% / 0.00% | 17 / 17 / 17 / 17 |
| clock | 325 / 119 / 214 / 230 | 202 / 83 / 97 / 96 | 0.28% / 0.00% / 0.06% / 0.11% | 50 / 17 / 34 / 33 |
| cstore-promo | 349 / 130 / 200 / 217 | 197 / 82 / 97 / 115 | 0.17% / 0.00% / 0.00% / 0.00% | 33 / 17 / 17 / 17 |
| photo-promo | 724 / 193 / 340 / 455 | 747 / 149 / 180 / 469 | 0.72% / 0.28% / 0.00% / 0.00% | 67 / 67 / 17 / 17 |
| weather | 437 / 146 / 241 / 364 | 472 / 97 / 148 / 324 | 5.06% / 0.17% / 0.00% / 0.72% | 100 / 33 / 17 / 50 |

**Reruns.** Weather at 4K was the only spec over budget. No other spec had a single long frame: every other worst frame is 17 to 50 ms. Weather at 4K and Photo promo at 4K portrait (repeat prepares near 500 ms) were measured twice more each:

| Spot, 4K | First prepare, ms | Repeat prepares, ms | Dropped (playing) | Worst frame, ms |
| --- | --- | --- | --- | --- |
| weather, landscape | 432; 383; 294 | 295, 277, 464; 280, 372, 297; 351, 298, 367 | 1.50% (1.09%); 1.39% (1.09%); 1.39% (1.15%) | 133; 133; 133 |
| weather, portrait | 364; 291; 298 | 382, 309, 324; 297, 368, 334; 282, 281, 281 | 0.72% (0.40%); 0.78% (0.40%); 0.83% (0.34%) | 50; 50; 50 |
| photo-promo, portrait | 455; 465; 479 | 471, 468, 469; 465, 474, 480; 482, 365, 463 | 0.00%; 0.06%; 0.00% | 17; 33; 17 |

**Against the Pi's budgets** (repeat prepare ≤ 500 ms, ≤ 1% dropped, first prepare about 600 ms):
- **At 1080p60 the stick meets all three in every spot, in both orientations.** First prepares are 190 to 475 ms, against the Pi's 292 to 1,133 ms. Repeat prepares are 91 to 228 ms, and the median of each spot's median is 114 (landscape) and 118 ms (portrait), against the Pi's 214 and 229 ms. At most 0.17% is dropped, and the worst frame is 33 ms. Weather drops nothing; on the Pi it is over budget. The stick's first prepares take 1.3 to 2.4 times as long as the N100's (190 to 475 ms against 109 to 322 ms), and it drops as little.
- **At 4K60, every spot meets them except Weather in landscape.** Weather dropped 1.39 to 1.50% in three runs (1.09 to 1.15% while playing), with a 133 ms frame each time. In portrait it stayed within budget, at 0.72 to 0.83%. Its repeat prepares are within budget (277 to 464 ms). Photo promo in portrait comes closest to the prepare budget: its 4K photo's repeat prepares are 365 to 482 ms and first prepares 455 to 479 ms, against 180 ms at 1080p. Every other spot's repeat prepares are within 50 ms of its 1080p ones, and its first prepares within 71 ms, either way; they drop 0.00 to 0.22%.
- **Nothing was skipped**, no spot failed to get ready in any pass, and no pass had to be rerun.

**What limits Weather at 4K is the GPU.** During each 4K Weather rerun, the GPU clock held at its 800 MHz ceiling (median 800 MHz), while the CPU was about 75% idle. A light spot at 4K (Menu board, dark) kept the GPU at 200 MHz, and Weather at 1080p at a median of 350 MHz with no drops ([`reruns-load.txt`](results/mele-n5100/reruns-load.txt)). Weather's rain fills the whole screen, so at four times the pixels it runs out of the iGPU's fill rate. The N100 shows the same at 4K (1.50 to 2.17% landscape), and so does the Pi at 1080p (#96). On the N100 portrait was worse (2.44 to 3.17%); here it is better. That run's Chromium (156) and display path differ, and this one didn't look into why.

**Memory.** Used memory was 971 to 1,301 MB at 1080p and 1,122 to 2,051 MB at 4K, of 7.5 GiB, the most during Weather. At least 5.6 GB stayed available, with 12 or 13 Chromium processes.

**Cadence.** Both of the 4K landscape `cadence.py` checks read 58.0 to 58.4 fps with a 133 ms frame, because the page was still playing Weather from the pass before. With a light spot playing, the same mode read 60.00 fps (16.6 to 16.8 ms).

## Weather's rain without the rotated field (issue #96, 2026-11-26)

Weather 1.6.0's rain was two layers in a field 150% of the screen, rotated 14°. **A trace showed where the cost went:** a Pi 4 at 1080p60 in landscape drew 3 render passes per frame, against 2 with no rain at all; the other is the player's. The GPU process spent about 200 ms per second finishing passes, against 38 ms with no rain. Rotated content inside a clip needs an offscreen pass of its whole area every frame, and the template's own frame is such a clip. It isn't one that can be removed: taking `overflow: hidden` off the field dropped one pass, and taking it off `.stage` too dropped none.

**Weather 1.6.1** draws the slant into the rain's tile instead. The tile is 40 by 40 vmin, as master's was, so drawing it costs a prepare no more, and its pattern repeats no more often. Each layer slides one tile left and four tiles down per turn (atan(1/4), 14°), which lands the pattern on itself, at the same speed along the slant. It draws 2 passes per frame, as with no rain. A browser test pins the slide and checks that each layer covers the frame through its turn, at 16:9, 9:16, 8:1, 1:8 and 1:1.

**A first version was held in review.** It used a 20 by 80 vmin tile (one across, one down) and showed columns that repeated every 20 vmin, with the card and clouds hidden. On the Pi it measured the same as 1.6.1.

**Measured** on the Pi 400 at 1080p60: master's player with the stress example's rain spot alone, 10 s, cut, `isolate.py 30`, with the supervisor and soak logger stopped. ABBA twice, A = 1.6.0 and B = 1.6.1. Portrait with the output rotated (`wlr-randr --transform 90`) and restored.

| | Overall | Playing | Loading next | Worst frame | Repeat prepares |
| --- | --- | --- | --- | --- | --- |
| landscape, 1.6.0 | 1.89, 1.94, 2.06, 1.83% | 1.21, 1.10, 1.22, 1.22% | 16–21% | 117 ms | 369–542 ms |
| landscape, 1.6.1 | 0.50, 0.72, 0.50, 0.78% | 0.00, 0.35, 0.00, 0.23% | 11–15% | 50–100 ms | 327–427 ms |
| portrait, 1.6.0 | 5.84, 6.00, 5.44, 5.83% | 4.69, 4.84, 4.43, 4.86% | 18–29% | 83–117 ms | 474–826 ms |
| portrait, 1.6.1 | 1.39, 1.17, 1.33, 1.33% | 0.23, 0.23, 0.12, 0.18% | 19–25% | 67–83 ms | 462–836 ms |

- **Landscape is within budget.**
- **Portrait isn't, but not because of the rain.** With no rain at all (the field hidden), portrait dropped 0.94 and 1.05%, with prepares up to 643 ms. What is left over 1% is the rest of the template while the next spot loads.
- **Repeat prepares** are the same in both builds, with one or two outliers over 800 ms in each.
- **On the N100 at 3840x2160@60,** two rounds, the same builds and spot. 1.6.1 is better than 1.6.0 but less steady than the held 20 × 80 version. Its layer is taller (4 tiles above the screen, not 2), which at 4K is 4704 × 5616 px per layer.

| N100 4K60 | 1.6.0 | 1.6.1 | held 20 × 80 |
| --- | --- | --- | --- |
| landscape, overall | 0.83, 2.06, 1.78, 1.56% | 1.11, 1.00, 1.61, 0.61% | 0.44, 0.44% |
| portrait, overall | 3.78, 3.00, 3.49, 2.17% | 2.17, 0.89, 1.89, 0.33% | 0.89, 0.17% |

## Contained bundles kept across page loads (issue #232, 2026-11-26)

The first prepare after a page load re-measured on master `c0d984c2`, every look-kit template in every look: 498 to 671 ms in landscape and 510 to 974 ms in portrait, against 191 to 449 ms for a repeat. Built from the stress example's spots as in "The template set on master" (10 s spots, their own data, Announcement and Info frame over their 4K photos), served beside the deployed player, the supervisor and soak logger stopped, output rotated for portrait.

**Where the first prepare goes.** A measuring build marked each prepare (`performance.mark` at its start and end), and a Chromium trace of a cold page load set the first prepare against a repeat of the same spot, in portrait:

| Spot | First prepare (traced) | Repeat | Bundle read and contained | Template process, its first run | Photo decode |
| --- | --- | --- | --- | --- | --- |
| countdown-pop | 679 ms | 256 ms | 238 ms to the wrapper frame's load; 224 ms in the bundle worker, 233 ms of GC and compiling beside it | about 185 ms more than the repeat | - |
| announcement-pop | 1045 ms | 463 ms | 244 ms to the wrapper frame's load | about 380 ms more | 361 ms decoding, against 159 in the repeat, and 85 ms reading the JPEG's YUV header |

- **The bundle is contained again on every page load.** A repeat finds its frames in the page's cache; a new page has none. `containedFrames` is parse5 over the 385 to 400 kB bundle, most of it the four looks' inline fonts; the scripts it hashes are 12 to 19 kB, so the SHA-256 is under 1 ms of it.
- **The template's new process** compiles its script and resolves its styles and faces for the first time.
- **A photo's first decode** costs about twice a later one.

**The fix: each bundle kept as contained** (`storedFrames` and `storeFrames` in `packages/player/src/store.ts`). A screen keeps the frames it made beside its file cache, under the player's version, and the next page load reads them back instead of containing the bundle again. The read-ahead stores them while a spot plays; storing during the prepare added about 20 ms to it.

Per spot, through DevTools as `isolate.py` drives it: a page load with the HTTP cache and storage cleared, 12 s to settle, then three page loads keeping storage, as a kiosk restart does; the page's first prepare of each. Master `7ce782c7` (A) against the branch (B), ABBA, Pop:

| Orientation | Template | A, storage kept | B, storage kept | A, cleared | B, cleared |
| --- | --- | --- | --- | --- | --- |
| landscape | Announcement | 581-609 ms (median 601) | 409-431 ms (median 422) | 611, 591 | 592, 600 |
| | Countdown | 563-596 (572) | 388-420 (405) | 553, 552 | 567, 579 |
| | Info frame | 623-652 (629) | 444-475 (455) | 613, 612 | 622, 632 |
| | News | 502-525 (509) | 330-348 (341) | 477, 484 | 509, 500 |
| | Room status | 530-600 (559) | 363-401 (369) | 513, 509 | 533, 531 |
| portrait | Announcement | 913-950 (938) | 735-770 (759) | 900, 917 | 1207, 915 |
| | Countdown | 569-620 (596) | 388-414 (412) | 559, 566 | 586, 597 |
| | Info frame | 700-734 (713) | 520-550 (547) | 670, 691 | 712, 706 |
| | News | 516-545 (540) | 351-583 (353) | 489, 514 | 517, 547 |
| | Room status | 545-575 (549) | 368-391 (380) | 524, 539 | 549, 537 |

- **A page load that keeps storage prepares its first spot 160 to 200 ms sooner**, every template in both orientations. All five are under 500 ms in landscape; in portrait Countdown, News and Room status are, Info frame is 520 to 550 ms and Announcement 735 to 770.
- **A cleared load is about the same, 10 to 30 ms slower in four of five**: it looks for kept frames before it reads the bundle. That is a screen's first load and a load after its storage is wiped.
- **What is left in portrait** is the template's new process and, over a photo, its first decode: not the bundle.

**While the read-ahead keeps them** (review of #635). The first 12 s of plays after a cleared page load, when the read-ahead reads the bundles still to come and, on the branch, stores their frames: `room-status+announcement+countdown+info-frame`, cut, landscape, master `12f1f88b` (A) against the branch (B), ABBA, three loads a pass. Frames dropped while playing: A 0.00 to 0.15% (0 or 1 of about 675 a load), B the same, no stall over 50 ms in either; B had kept all five of the manifest's bundles by the end of each load.

## The template renderer started at page load (issue #232, 2026-11-26)

What #635 left of a look-kit template's first prepare after a page load that keeps storage: about 185 ms for the template's new process, and over a 4K photo its first decode. Pi 400 at 1080p 60 Hz, the supervisor and soak logger stopped while measured, portrait with the output rotated (`wlr-randr --transform 90`) and restored afterwards.

**Content.** The stress example's Announcement (over the 4K river photo, with its QR code), Info frame (over the 4K kitchen photo) and Countdown (no photo), each in Pop, 10 s, their own data and no bindings, built with `sf build` once per orientation. Each build was served beside the deployed player under `players/0/m232*/<orientation>/`: master `4c1d81e7` (A) and the branch (B).

**Method.** As for #635, through DevTools. For each spot and build: one page load with the HTTP cache and the origin's storage cleared, 12 s to settle, then three page loads keeping storage. The figure is the page's first prepare of each load. The runs were ABBA: A then B, then B then A.

**What the new process is.** On the Pi, Chromium runs each template's sandboxed frame out of process, a DevTools `iframe` target. Both slots' templates share one renderer. Each page load starts that renderer afresh, while Chromium keeps a spare renderer of its own warm. A sandboxed frame placed directly in the player's page stays in the page's process. Only one inside a wrapper frame, as a template's is, joins the templates' renderer: burning CPU in each frame moved the same process.

**The fix tried: a spare template frame** (`openSpareFrame`), from the page's start, holding an empty document. Each cell lists the six loads that kept storage, both passes, A's first pass first; the median follows. The two cleared loads are one per pass.

| Orientation | Template | A, storage kept | B, storage kept | A, cleared | B, cleared |
| --- | --- | --- | --- | --- | --- |
| landscape | Announcement | 415, 425, 442, 440, 422, 439 (median 432) | 413, 419, 406, 398, 390, 425 (410) | 569, 600 | 565, 566 |
| | Info frame | 452, 466, 476, 470, 463, 460 (465) | 432, 445, 432, 442, 429, 448 (437) | 620, 632 | 583, 593 |
| | Countdown | 394, 404, 409, 400, 403, 396 (402) | 362, 411, 385, 356, 363, 355 (363) | 565, 559 | 541, 534 |
| portrait | Announcement | 763, 748, 765, 762, 755, 759 (761) | 801, 754, 731, 749, 744, 753 (751) | 945, 931 | 896, 905 |
| | Info frame | 542, 594, 538, 556, 561, 548 (552) | 508, 509, 505, 501, 506, 535 (507) | 701, 732 | 672, 680 |
| | Countdown | 412, 415, 400, 382, 406, 436 (409) | 402, 375, 464, 430, 386, 384 (394) | 574, 572 | 544, 551 |

- **With storage cleared, the spare takes 19 to 40 ms off the first prepare** in every spec (the means of the two loads).
- **With storage kept, Info frame gains about 20 to 50 ms** (median 28 ms in landscape, 45 in portrait), the ranges apart. Announcement in landscape gains a little (median 22 ms, the ranges overlapping), and the rest are within the spread. Info frame in portrait stays at about 500 to 535 ms and Announcement in portrait does not move.
- Starting a renderer costs the same for any template; what differs is what each one's own document costs after.

**With the spare sandboxed with no allowances** (`sandbox=""`, review of #641, 2026-11-27, the branch at `f565a7ab`): the spare's frame is still out of process, in the template's renderer. Burning CPU in each frame moved one process.

**Playback with the spare.** `isolate.py 30 fade announcement-pop+info-frame-pop+countdown-pop` was run twice per orientation. Master at `7c509ff7` was run after it, the same way:

| | Overall | Playing | Loading next | Transition | Worst frame | Prepares |
| --- | --- | --- | --- | --- | --- | --- |
| branch, landscape | 0.33, 0.39% | 0.00, 0.00% | 9.1, 10.3% | 1.1, 1.1% | 50, 67 ms | 283-359 ms |
| master, landscape | 0.44, 0.44 | 0.00, 0.00 | 12.3, 12.5 | 1.1, 1.1 | 67, 67 | 293-341 |
| branch, portrait | 0.44, 0.44 | 0.06, 0.06 | 6.4, 7.6 | 3.3, 2.3 | 50, 50 | 258-429 |
| master, portrait | 0.50, 0.44 | 0.06, 0.06 | 9.1, 4.4 | 2.2, 4.4 | 50, 33 | 251-443 |

The spare costs playback nothing measurable: the branch is within master's spread throughout.
- **The rest of the first run belongs to the template's own document.** A spare that also laid out text, ran a script and decoded a small JPEG (a third build, C) did no better than B: 379 to 451 ms in landscape, and in portrait 736 to 769 for Announcement and 495 to 556 for Info frame. Compiling the template's script, resolving its styles and decoding its faces are each paid by its own document. So is a photo's first decode: Chromium does not share decoded images across documents or processes. Only preparing the template pays them, and at a page load nothing plays before its first prepare to hide that behind.
- **Why a photo costs more in portrait.** A 16:9 4K photo covering a 1080x1920 screen is drawn about 3413x1920, so it decodes near full size. In landscape it is drawn 1920x1080, where a JPEG decodes at half scale, a quarter of the pixels. A photo sized for the screen would cost less. That is a change to the media, not to the player.

## Info frame's photo panel (issue #239, 2026-11-26)

Info frame's portrait fades dropped 1.06 to 1.33% of frames in every look on master `c0d984c2`, 14 to 16% of the fade's own frames; landscape fades 0.44 to 0.72%, and the other look-kit templates' portrait fades 0.17 to 0.56%. Cuts and later prepares were within budget.

**Where it goes.** A trace of a portrait fade puts it on the GPU process's main thread: 316 to 334 ms of a 500 ms fade, against 179 to 206 ms in landscape, most of it `SkiaOutputSurfaceImplOnGpu::FinishPaintRenderPass` (173 to 194 ms against 89 to 102). A `viz.quads` trace counts about one more render pass a frame with the caption than without (107 to 112 in a fade, against 85 to 87).

**What makes it.** Scratch variants of Pop, faded in portrait, two runs each: off, the ticker, the rail, the logo, the clock and weather or the forecast, a 1080 photo, a photo frame not rounded, the caption without animations, without `overflow: hidden` or on a `will-change` layer, the price tag not animated, all left 0.94 to 1.39% dropped; the caption off took it to 0.50%, the photo panel off to 0.28 to 0.33%. Chromium's layer tree (CDP `LayerTree`, mid-intro, portrait) showed why: the photo panel (`.panel`, 1016x1356) is a layer whose intro animates its opacity, and the caption and its price tag, inside it, are layers of their own (they animate, and the kit gives them `will-change`). A layer whose opacity animates with layers of its own inside is drawn to an offscreen surface each frame. Without the caption the panel holds none, so the photo is drawn once.

**The fix.** The caption, chip and logo sit beside the panel in a positioned `.photo-area`, at the same place; the panel holds only the photo. Night's caption rounds its own bottom corners, as the panel's clip did. Screenshots before and after match at 1920x1080 (at most 7 levels, anti-aliasing) and at 390 px (the caption a sub-pixel apart).

Master's player, content built from master `9c09d376` (A) and from the branch (B), `isolate.py`'s method (30 s, fade 500 ms), ABBA, overall dropped:

| Orientation | Look | A | B |
| --- | --- | --- | --- |
| portrait | Pop | 1.17, 1.06% | 0.61, 0.50% |
| | Poster | 1.28, 1.11% | 0.67, 0.56% |
| | Night | 1.33, 1.28% | 0.83, 0.72% |
| | Corporate | 1.11, 1.22% | 0.72, 0.78% |
| landscape | Pop | 0.39, 0.50% | 0.39, 0.44% |
| | Poster | 1.17 (one 200 ms stall), 0.61% | 0.56, 0.56% |
| | Night | 0.67, 0.83% | 0.78, 0.61% |
| | Corporate | 0.50, 0.50% | 0.50, 0.44% |

- **Every portrait fade is under 1% now**: the fade's own frames drop 2 to 9%, against 11 to 16%.
- **Landscape is the same or better**, and later prepares are unchanged (portrait 356 to 410 ms in both; landscape 312 to 376 against 342 to 379).

**Night's caption clipped again** (review of #638). Night's caption rises into place from just below the photo's edge (7 px at 380 ms); inside the panel, the panel's rounded clip hid that. `.photo-area` now clips to the same rounded edge in Night. It never animates, but a rounded clip over layers can take a render pass of its own, so Night portrait fades, the branch without the clip (A) against it (B), ABBA, two runs a pass: A 0.78, 0.78, 0.78, 0.72%; B 0.89, 0.89, 0.89, 0.94%. About 0.15 points, under 1%, so the clip stays.

## Three portrait layout fixes (issues #616, #617, #618, 2026-11-29)

Menu board 1.5.2 steps its rows' type down (to 70% at most) before it drops rows, so ten rows of 36-character names fit; Weather 1.7.2 steps three figures down to the card's width; Room status 1.3.1 gives a long name in Pop portrait a line or two of its own over the seats and floor. Each spot at its worst case: ten rows of "Slow-roasted heirloom tomato tartine", tagged every third; 104 °F, clear by day; Pop, "Conference room in the east wing", 8 seats, floor 3, no bookings.

**Method.** The deployed player on the Pi 400 at 1080p60, content built per orientation from master `f9a632cd`'s templates (A) and from the branch (B) with the branch's `sf build`, served from `~/signforge/content` (`&content=`, removed afterwards). `device/pi/isolate.py 30 fade`, each spot on its own, ABBA (A then B, then B then A) per orientation, the supervisor and the soak logger stopped. Portrait with `wlr-randr --transform 90`, restored afterwards. Overall dropped, then the three prepares measured:

| Orientation | Spot | A | B | Prepares A | Prepares B |
| --- | --- | --- | --- | --- | --- |
| landscape | Menu board | 0.00, 0.00% | 0.00, 0.00% | 145 to 162 ms | 229 to 244 ms |
| | Weather | 0.11, 0.00% | 0.00, 0.06% | 145 to 162 ms | 144 to 163 ms |
| | Room status | 0.33, 0.28% | 0.28, 0.28% | 211 to 215 ms | 203 to 217 ms |
| portrait | Menu board | 0.00, 0.06% | 0.06, 0.00% | 162 to 177 ms | 246 to 265 ms |
| | Weather | 0.61, 0.67% | 0.61, 0.50% | 145 to 177 ms | 150 to 161 ms |
| | Room status | 0.28, 0.33% | 0.28, 0.28% | 220 to 225 ms | 220 to 235 ms |

- **Every run is under 1%**, with no frame over 50 ms, in both builds.
- **Menu board's prepare costs about 85 ms more** at this worst case: each 5% step lays the list out again. It is still about half the 500 ms budget, and a board that fits at full size takes no step.
- **Weather and Room status prepare as before**: one measurement each.

## C-Store Promo in Stage (issue #706, 2026-12-01)

C-Store Promo 1.5.0 (Stage: products rising 30vmin, lines rising from behind their own clipping edges, the price stamped down from 1.35 with a rule drawn under it, nothing moving in the hold) against master's 1.4.1. **Stage costs no measurable frames in either orientation or transition,** though in portrait on a cut the ranges barely meet (master 0.08–0.14%, Stage 0.14–0.19%), both far under 1%. **Its next prepare's median is 13 ms slower in landscape and 23 ms in portrait on a cut, but both gaps sit within the run-to-run spread:** each side's range covers the other's median, and the crossfade rows, which should show the same cost, show none (225 against 223 ms, 237 against 241). Five passes a side cannot tell these gaps from noise. Every prepare is well inside the 500 ms budget.

**Measured** on the Pi 400 at 1080p60: the demo example's `sport-drinks` spot (8 s) looped alone, built for each side and orientation and served beside the deployed player (release 4), `isolate.py 60` with #707's entrance column: `ENTRANCE_MS=2500 spike/motion-706/isolate_entrance.py 60 <cut|crossfade> sport-drinks` (`isolate.py` with one more column, copied from that branch) counts the frames in each play's first 2.5 s, here the whole entrance. Five passes per side, alternated (A B, B A, …), each about 8 plays and 1,200 entrance frames. Supervisor and soak logger stopped; portrait with the output rotated (`wlr-randr --transform 90`) and restored. Every spot played; no skip.

| Median (range) | Overall | Entrance | Transition | Next prepare |
| --- | --- | --- | --- | --- |
| landscape cut, master | 0.14% (0.03–0.78) | 0.00% (0.00–2.00) | – | 218 ms (206–232) |
| landscape cut, Stage | 0.14% (0.11–0.33) | 0.00% (0.00–0.58) | – | 231 ms (217–245) |
| landscape crossfade, master | 0.17% (0.14–0.19) | 0.00% (0.00–0.08) | 0.00–0.42% | 225 ms (197–249) |
| landscape crossfade, Stage | 0.19% (0.11–0.22) | 0.08% (0.08–0.17) | 0.00% | 223 ms (202–409) |
| portrait cut, master | 0.11% (0.08–0.14) | 0.00% (0.00–0.08) | – | 234 ms (214–315) |
| portrait cut, Stage | 0.14% (0.14–0.19) | 0.00% (0.00–0.00) | – | 257 ms (234–267) |
| portrait crossfade, master | 1.72% (1.67–1.78) | 0.91% (0.74–1.00) | 19.3–20.2% | 237 ms (215–329) |
| portrait crossfade, Stage | 1.75% (1.69–1.83) | 0.75% (0.58–0.91) | 19.6–21.3% | 241 ms (227–263) |

- **The two worst landscape-cut passes are one stall each** (master 417 ms, Stage 133 ms, both while playing); every other pass's worst frame is 33 to 67 ms.
- **Portrait with a crossfade is over 1% on master too.** About a fifth of the frames in the 500 ms crossfade drop on both sides: the player's crossfade of two portrait frames, not the template's motion.
- **Stage does more style work each play.** A Chromium trace of each side (25 s, twice each, not timed above) has the template renderer spending 110 to 140 ms more in style recalculation (`UpdateLayoutTree`) on Stage. A 25 s trace holds about three plays of the 8 s spot, so that is about 35 to 45 ms a play, spread across it: more elements animate (an edge per line, the rule, a cut and a stamp on the price). It costs no frame above, and these passes do not show it reaching the next prepare.
- **The stage's light holds still.** A first build faded it in (a 90vmin layer, 800 ms, from 0 s). Against master in landscape with a crossfade it dropped 0.47 to 0.67% overall (master 0.14 to 0.25%), 0.42 to 0.66% of entrance frames, and 0.42 to 2.08% in the crossfade; its prepares were 230 to 288 ms, about 40 ms over master's, in cut and crossfade alike; and two of its passes stalled 450 ms while playing. The same build with the light held still, alternated against it (3 passes each), measured 0.17 to 0.19% overall, 0.00% in the crossfade and prepares of 201 to 242 ms, as master. Why a finished fade on that layer slows the next prepare is not traced.

## A portrait crossfade, and the turned output (issue #709, 2026-12-02)

A crossfade into a portrait spot dropped about a fifth of its frames (#708: 1.72% overall). **The cause is the output's transform, not portrait or the player's crossfade.** wlroots scans Chromium's frames out directly only when the output is untransformed. With `wlr-randr --transform 90` (or any transform), cage draws each changed frame again, rotated, into its own buffer. During a crossfade the whole screen changes every frame, and that pass, added to Chromium's crossfade, takes the V3D past a frame's worth of work. **The player now turns its page instead (`?rotate=90|270`, the output left landscape): a portrait crossfade drops 0.28% (master 1.86%), 0.4 to 1.3% of its transition's frames (master 20 to 21%).** Landscape is unchanged.

**Measured** on the Pi 400 at 1080p60: the demo example's `sport-drinks` spot (C-Store Promo, 8 s) looped alone, built per orientation and served beside the deployed player (release 4), `isolate.py 60 <crossfade|cut> sport-drinks`, 5 passes a side alternated (A B, B A, …), about 7 crossfades a pass. Master turned the output for portrait (`--transform 90`), as every earlier portrait row here did; the fix left it `normal` and added `&rotate=90` to the spot spec. Supervisor and soak logger stopped. **The panel was off** (HDMI disconnected), so the connector was forced on with a 1920x1080@60 EDID (`/sys/kernel/debug/dri/1/HDMI-A-1/edid_override`, `status` = `on-digital`) and cleared afterwards: the HVS scans out at 60 Hz as with the panel, and only the panel itself is missing. Master's portrait crossfade on this setup (1.83 to 1.89%) matches #708's with the panel (1.67 to 1.78%), and its landscape rows match too. GPU time is the V3D's busy time (bin plus render) per process, from `/proc/<pid>/fdinfo` (`drm-engine-*`), in 0.5 s windows; its 90th percentile falls on the crossfades.

| Median (range) | Overall | Transition | Worst frame | Next prepare | GPU p90: cage + Chromium |
| --- | --- | --- | --- | --- | --- |
| portrait crossfade, master | 1.86% (1.83–1.89) | 20.2–21.1% | 50 ms | 257 ms (227–385) | 22 + 70–72% |
| portrait crossfade, `rotate=90` | **0.28% (0.25–0.33)** | **0.42–1.25%** | 33–50 ms | 244 ms (215–271) | 0 + 46–51% |
| landscape crossfade, master | 0.31% (0.22–0.39) | 0.00–0.42% | 33–50 ms | 229 ms (208–267) | 0 + 48–49% |
| landscape crossfade, fix | 0.28% (0.22–0.31) | 0.00–1.66% | 33–50 ms | 232 ms (207–259) | 0 + 47–50% |
| portrait cut, master (3 passes) | 0.22% (0.17–0.56) | – | 33–250 ms | 263 ms (239–280) | 18 + 59–60% |
| portrait cut, `rotate=90` (3 passes) | 0.14% (0.14–0.17) | – | 33–50 ms | 240 ms (214–296) | 0 + 40% |

- **How the cause was found.** Landscape content with the output turned 180° (no portrait anywhere) dropped 1.72% overall and 19.2% of its transition, as portrait does; untransformed, the same content dropped 0.28% and 0.42%. With no transform, cage used no GPU at all. With one, it used 21 to 28% of the V3D in a crossfade's windows. Neither portrait layout nor a 90° turn is the cause.
- **Chromium's own GPU time falls too** when cage stops drawing (70–72% to 46–51% at p90 in a portrait crossfade, 59–60% to 40% on a cut), to what the same crossfade costs in landscape. The two processes share the V3D, and Chromium's jobs take longer while cage's run beside them. Why exactly is not traced.
- **Not the cause: the black behind each spot.** A build that hid both slots' black halves during a crossfade (2 passes against master, portrait, output turned) dropped 1.75 and 1.92% against 1.97 and 1.89%, with the same GPU time.
- **A cut in portrait gains a little too:** cage drew every frame in which a template moved. The 250 ms frame is one stall in one master pass, while playing.
- **The next prepare** is 13 ms faster in portrait with the fix (median of 40 against 40), within the spread of either side.
- **Earlier portrait rows here were measured with the output turned**, so each includes cage's pass. That pass costs most where the whole screen changes every frame: fades and crossfades (the look kit's 7.5 to 17.4% of portrait fade frames, Pop's and Poster's portrait fades over 1%). Those numbers overstate what a portrait screen set up with `rotate=` drops. They are not re-measured here.

## Portrait video, turned by `rotate=` or by the output (issue #725, 2026-12-02)

#709 measured `rotate=` with templates only. A turned `<video>` could lose Chromium's direct path and cost more than it did on a turned output. **It doesn't: a video spot with `rotate=90` drops what it drops in landscape, and about half of what it drops with the output turned.** A crossfade between a video and a template goes from 6.17% to 3.53% overall, and the decoder drops 0.75% of video frames against 2.65%. Cage's pass on a turned output is again the difference: it takes 23 to 31% of the V3D there and none with `rotate=`. Chromium's own GPU time is the same in all three setups.

| Median (range) | Passes | Overall | Playing | Transition | Video frames the decoder dropped | Worst frame | Prepares, median | GPU p90: cage + Chromium |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| video, cut, landscape | 3 | 1.19% (0.83–1.44) | 1.12% | – | 1.45% (0.93–1.63) | 83–150 ms | 325 ms | 0 + 18–19% |
| video, cut, `rotate=90` | 5 | 1.36% (1.17–1.53) | 1.06% | – | 1.20% (0.98–1.75) | 83–133 ms | 335 ms | 0 + 16–18% |
| video, cut, `--transform 90` | 5 | 2.33% (2.19–2.61) | 1.53% | – | 2.24% (1.89–2.42) | 83–117 ms | 392 ms | 23–27 + 18–19% |
| video + template, crossfade, landscape | 3 | 3.97% (3.58–4.22) | 1.05% | 15.9% (15.5–19.1) | 1.11% (0.91–1.66) | 83–200 ms | 347 ms | 0 + 44–46% |
| video + template, crossfade, `rotate=90` | 5 | **3.53% (3.14–3.61)** | 0.90% | **14.0% (13.7–14.1)** | **0.75% (0.29–1.30)** | 67–117 ms | 346 ms | 0 + 46–47% |
| video + template, crossfade, `--transform 90` | 5 | 6.17% (6.06–6.64) | 1.99% | 28.8% (27.9–30.1) | 2.65% (2.37–2.92) | 83–117 ms | 496 ms (331–1,609) | 29–31 + 45–47% |

**Measured** on the Pi 400 at 1080p60 with the panel off, so a 1080p60 connector was forced as for #709. Master's player (`78894d1e`) was served beside the deployed one (release 4), with `examples/stress-v2` content built by `sf build` per orientation. The spots were `video-ember` (5 s, the 1920x1080 30 fps clip at 7.9 Mbit/s) and `cstore-sport` (C-Store Promo, Stage). The runs were `isolate.py`'s measurement, 60 s per spec after 10 s to settle: the video alone with `cut`, then video and template alternating with `crossfade` (500 ms, both video→template and template→video). Passes alternated L R T T R L R T T R R T L, all in one boot. Supervisor and soak logger were stopped. Added to `isolate.py`'s numbers:
- the decoder's counts, from `getVideoPlaybackQuality()` summed over every `<video>` played (1,793 to 1,849 frames a cut spec, 1,044 to 1,077 a crossfade spec, so the video played throughout);
- the V3D's busy time per process from `/proc/<pid>/fdinfo`, as for #709.

No spot was skipped and the decoder logged no error.

- **The clip is a landscape one on a portrait screen** (`fit: cover`, cropped to 1080x1920). A 1080x1920 clip, as `@signforge/media-check` asks for portrait, hung the Pi's hardware decoder in all 4 tries, with `rotate=` and with the output turned alike, and every video after it failed until a reboot: #763. Two earlier runs of this table were lost to it. The cause and fix are below (A tall video and a second decoder).
- **Which way `rotate=90` turns.** A CDP screenshot of a portrait spot under `rotate=90` has the page's top on the output's right edge, turned clockwise, as the player's docs say. The panel was not connected, so the picture was not compared with `--transform 90` on a screen.
- **Landscape is near or over the 1% budget too:**
  - the video on a cut: 0.83 to 1.44% overall, 2.4 to 5.1% of frames while the next play of the clip loads;
  - the video crossfade: 3.58 to 4.22%, 15 to 19% of its transition.

  That is the cost of video itself on the Pi, not of turning it, and is not traced here.

## A tall video and a second decoder: gpu_mem (issue #763, 2026-12-10)

**A 1080x1920 portrait clip wedged the Pi's H.264 decoder because the firmware's memory (`gpu_mem`, 76 MB on Raspberry Pi OS) cannot hold a decoder for a stream that tall beside a second 1080p one. At 128 MB it plays.** `device/pi/tune.sh` now sets `gpu_mem=128`.

The player opens a second decoder whenever it prepares a video while one plays (the next spot, or the same spot's next play) and through a video crossfade. At 76 MB the second never gives a frame: Chromium's media log has it created and `V4L2VideoDecoder` initialised, then nothing, so the player waits out its 2 s and skips it. Closing that decoder is what wedges the VPU:

```
bcm2835_mmal_vchiq: timed out waiting for sync completion
bcm2835-codec bcm2835-codec: bcm2835_codec_stop_streaming: Failed disabling i/p port, ret -62
bcm2835-codec bcm2835-codec: bcm2835_codec_flush_buffers: Timeout waiting for buffers to be returned - 16 outstanding
WARNING: ... __vb2_queue_cancel ... vb2_core_streamoff
```

and from then on every new decoder fails (`vchiq_mmal_component_init: failed to create component -62 (Not enough GPU mem?)`) until a reboot.

Which streams, with a bare test page in the kiosk's Chromium (one video playing, the next made paused with `preload=auto` 2.5 s before the switch and played at canplaythrough, as `slot.ts` does), 40 s each, the ember clip cropped or scaled with one property changed, all H.264 High 4.1 at 8 Mbit/s:

| Clip, two at a time | gpu_mem 76 | 128 | 256 |
| --- | --- | --- | --- |
| 1920x1080 | plays | plays | |
| 1080x1080, 1080x1088, 1080x1200, 720x1280, 608x1080 | plays | | |
| 1080x1440, 1072x1920, 1080x1920, 1088x1920 | second never ready, wedged at close | 1080x1920 plays | 1080x1920 plays |
| 1080x1920 playing, 1920x1080 prepared | second never ready, wedged at close | | |
| 1080x1920, four open at once | | plays (slowly: 300 of 1,100 frames dropped) | plays |

So it is the height, somewhere between 1200 and 1440 lines, not the pixel count (1920x1080 has the same 8,160 macroblocks as 1080x1920), the width's crop (1088 wide fails too, 1080x1080 plays) or the bit rate. One 1080x1920 decoder alone plays. Every failure needed a reboot.

With `gpu_mem=128` (the config.txt `tune.sh` writes), the deployed player (release 4) and `examples/stress-v2` built by `sf build`, `isolate.py`, rotate=90 for portrait, the panel off and a 1080p60 connector forced as for #709:

| Spec | gpu_mem | Overall | Playing | Loading | Transition | Worst frame |
| --- | --- | --- | --- | --- | --- | --- |
| `video-ember-portrait`, cut, 600 s (122 plays) | 128 | 1.73% | 1.50% | 5.42% | – | 117 ms |
| `video-ember-portrait`, cut, 60 s | 128 | 1.31% | 1.15% | 4.00% | – | 100 ms |
| `video-ember-portrait+video-aurora-portrait`, crossfade, 60 s | 128 | 6.66, 6.75, 6.61% | 2.64–2.89% | | 38.6–39.7% | 67–117 ms |
| `video-ember+video-aurora` (landscape), crossfade, 60 s | 128 | 6.83, 6.41% | 2.59–2.72% | | 37.7–40.5% | 84–183 ms |
| | 76 | 6.30, 7.19% | 2.51–2.96% | | 37.2–38.8% | 84–133 ms |
| `video-ember` (landscape), cut, 60 s | 128 | 1.19% | 1.09% | 3.09% | – | 117 ms |
| | 76 | 1.14, 1.42% | 0.85–1.18% | | – | 67–83 ms |

- No spot was skipped and the kernel logged no codec error in any run at 128 MB, including the 10 minutes of the portrait spot, whose every play opens a decoder beside the one playing.
- Landscape is the same at 76 and 128 MB within the spread, and portrait matches landscape. The extra 52 MB comes out of Linux's 3.7 GB.
- A video crossfade drops about 38% of its transition's frames in either orientation; that is two decoders on the Pi, not this change, and is not traced here.
- Once, as `isolate.py` moved from the portrait crossfade to a landscape spec, Chromium's browser process crashed (SIGTRAP, a minidump, the kiosk restarted itself); the kernel logged nothing, and the same sequence run again did not crash. Not reproduced.
- Not tried: a value between 76 and 128, and the image booted on a Pi (it gets the setting from `tune.sh` on its first boot). A Pi set up before this change has 76 MB until `tune.sh` runs again and it reboots.

## Menu board's sold-out marks (issue #89, 2026-12-02)

Menu board 1.6.0 draws a sold-out item in its place, name and price in the muted colour and "Sold out" for its price (or hides it, which draws less). **The marks cost no frames, and add about 12 ms to a prepare.** Two spots of the same 12 items, title, subtitle and footnote: `menu-plain` (none sold out) and `menu-soldout` (every third, four of twelve, marked).

| Orientation | Spot | Overall dropped, four runs | Prepares |
| --- | --- | --- | --- |
| landscape | plain | 0.00, 0.06, 0.00, 0.11% | 225 to 237 ms |
| | sold out | 0.00, 0.00, 0.00, 0.00% | 241 to 261 ms |
| portrait | plain | 0.00, 0.00, 0.00, 0.06% | 216 to 231 ms |
| | sold out | 0.00, 0.00, 0.00, 0.00% | 229 to 257 ms |

- The plain board's few drops are single frames while loading (load% 2.38 to 4.76, worst frame 33 ms), not in play or a fade: noise.
- Every prepare is under half the 500 ms budget. The marked board's median is about 12 ms over the plain one's: a sold-out row sets a class and a different price text, and nothing steps down.

**Measured** on the Pi 400 at 1080p60 with the panel off, so a 1080p60 connector was forced (a generated 128-byte EDID written to debugfs `edid_override`, `status` set to `on-digital`, both undone afterwards). The deployed player, content built with the branch's `sf build` and served beside it (`&content=`, removed afterwards), `device/pi/isolate.py 30 fade`, each spot on its own, ABBA twice per orientation (plain, sold out, sold out, plain; then the reverse). Portrait as #709 measures it: the output left normal and the player's `&rotate=90`, content built for a portrait screen. Supervisor and soak logger stopped, then started again; `kiosk.env` left equal to `kiosk.env.cloud`. That the marks were drawn is shown by menu-board's browser tests (`marks sold-out items`), not by a screenshot of the Pi.

## Overclock and a quiet console (2026-11-22 and 2026-11-27)

The Pi 400 as `tune.sh` left it on 2026-11-18, changed one setting at a time. Kept changes are in `device/pi/tune.sh`.

### Overclock

Master's player (`7efa7b85`) and the 21-spot stress playlist, `device/pi/bench.sh` with 4 playlist runs (2 cut, 2 fade 600 ms, 290 s each) and 5 kiosk restarts per round, each round after a reboot into its `config.txt`. Order: stock, ARM, stock, ARM. Both ARM rounds ran at `arm_freq=2000` and `over_voltage=6` (1.00 V at the core against 0.92 V; `vcgencmd` reported 2000 MHz throughout).

| Measure | Stock, 1.8 GHz (2 rounds) | ARM 2.0 GHz (2 rounds) |
| --- | --- | --- |
| Overall, cut | 0.70, 0.56, 0.67, 0.67% | 0.68, 0.62, 0.51, 0.59% |
| Overall, fade | 0.81, 0.83, 0.69, 0.71% | 0.66, 0.65, 0.65, 0.67% |
| Fade window | 2.31, 1.98, 1.37, 1.46% | 1.63, 1.29, 1.72, 1.46% |
| Loading next | 15.3-17.7% | 14.2-18.7% |
| Prepare median | 250-271 ms | 238-261 ms |
| Prepares over 500 ms, per run | 5, 4, 3, 3, 2, 3, 2, 1 | 1, 1, 1, 2, 1, 2, 0, 2 |
| Worst frame | 150-300 ms | 117-283 ms |
| Chromium launch after a restart | 2.02-2.19 s | 1.92-2.03 s |
| First prepare after a restart, median per round | 888, 737 ms | 746, 781 ms |
| Kernel start to first spot (1 boot each) | 21.9 s | 22.3 s |
| Temperature max | 59.4 C | 62.8 C |

Never throttled in any run (`get_throttled` 0x0), and no kernel error.

- **The ARM overclock is a small gain.** Prepares come 5 to 8% sooner and fewer run over 500 ms, Chromium launches 0.1 s sooner, and fade runs drop slightly fewer frames, for 3.4 C.
- **It does not move what is over budget.** Frames dropped while the next spot loads, the first prepare after a restart and boot time are where they were: those are GPU work, process start and SD reads.
- **It is an option, not the default** (`sh tune.sh --overclock`). It was measured on one Pi 400, whose keyboard plate is its heat sink. A bare Pi 4 in an enclosure has to be checked for temperature and stability before it is left on, and 2.0 GHz is as far as this went.
- **The GPU overclock is rejected**: it is slower, not faster. Next section.

One run of the first stock round was lost to a DevTools socket that timed out on the read at the end of its 290 s; `bench.py` now opens a new socket for that read, and the 16 runs after it all completed.

### The GPU clock (2026-11-27)

The V3D clock is 500 MHz by default and 550 on this rig, because `hdmi_enable_4kp60=1` raises it and the core clock together. One boot per setting, checking that the firmware answers and the display has a mode:

| `config.txt` | Result |
| --- | --- |
| `v3d_freq=750`, `over_voltage=6` (11-22) | firmware hung, no display |
| `v3d_freq=600`, `over_voltage=6` | firmware hung, no display |
| `v3d_freq=600` | firmware hung, no display |
| `v3d_freq=600`, `v3d_freq_min=600`, `over_voltage=6` | firmware hung, no display |
| `v3d_freq=550` | fine, 550 MHz |
| `hdmi_enable_4kp60=0`, `v3d_freq=600` | fine, 600 MHz |
| `hdmi_enable_4kp60=0`, `v3d_freq=700`, `over_voltage=6` | fine, 700 MHz |

With `hdmi_enable_4kp60=1`, any V3D clock above 550 MHz hangs the firmware (2026-09-14 build, kernel 6.18.50) when `vc4` takes the display over from it, 9 to 10 s into boot: `Firmware transaction 0x00030066 timeout`, then `vc4_hdmi` fails to bind with -110, `vcgencmd` hangs, and a normal shutdown takes about eight minutes (`systemctl reboot --force` takes two). Voltage and clock ramping are not the cause. With the flag off the clock can be raised.

Player release 4 and the stress playlist, `bench.sh` with 4 runs and 5 restarts per round, in this order:

| Measure | Stock (550 MHz, core 550) | V3D 750 MHz, 4kp60 off, `over_voltage=6` | The same with the ARM at 2.0 GHz | Stock again |
| --- | --- | --- | --- | --- |
| Core clock | 550 MHz | 375 MHz | 375 MHz | 550 MHz |
| Overall, cut | 0.45, 0.19% | 0.45, 0.25% | 0.48, 0.23% | 0.44, 0.22% |
| Overall, fade | 0.31, 0.31% | 0.41, 0.34% | 0.35, 0.27% | 0.32, 0.29% |
| Fade window | 0.69, 0.77% | 1.37, 0.94% | 0.86, 0.86% | 0.60, 0.86% |
| Loading next | 5.9-13.3% | 8.1-13.3% | 7.9-14.2% | 7.9-13.3% |
| Prepare median | 201-227 ms | 215-252 ms | 214-233 ms | 206-225 ms |
| Chromium launch after a restart | 2.14-2.19 s | 2.29-2.43 s | 2.18-2.24 s | 2.16-2.23 s |
| First prepare after a restart, median | 572 ms | 589 ms | 601 ms | 545 ms |
| Temperature max | 58.4 C | 60.3 C | 62.3 C | 59.9 C |

No kernel error and no throttling in any round, so 750 MHz is stable under this load.

A second series the same evening, one round each, to see whether a smaller step does better:

| Measure | V3D 600 MHz | V3D 650 MHz, `over_voltage=6` | V3D 700 MHz, `over_voltage=6` | Stock, third round |
| --- | --- | --- | --- | --- |
| Core clock | 300 MHz | 325 MHz | 350 MHz | 550 MHz |
| Overall, cut | 0.63, 0.36% | 0.60, 0.34% | 0.49, 0.28% | 0.57, 0.24% |
| Overall, fade | 0.53, 0.53% | 0.47, 0.43% | 0.42, 0.37% | 0.30, 0.26% |
| Fade window | 2.06, 2.22% | 1.37, 1.21% | 1.11, 1.03% | 0.86, 0.86% |
| Loading next | 9.2-17.2% | 8.5-16.7% | 9.1-13.9% | 7.0-15.0% |
| Prepare median | 228-260 ms | 219-242 ms | 222-249 ms | 204-230 ms |
| Chromium launch after a restart | 2.34-2.41 s | 2.32-2.39 s | 2.29-2.37 s | 2.14-2.18 s |
| First prepare after a restart, median | 633 ms | 600 ms | 596 ms | 533 ms |

All with `hdmi_enable_4kp60=0`; `kernel problems: 0` and never throttled in each.

- **Every raised V3D clock makes the player slower than stock**, and the slowest is the smallest step. With `hdmi_enable_4kp60=0` and `v3d_freq` set, the firmware runs the core clock at half the V3D clock (300, 325, 350, 375 MHz), against 550 with the flag on, and the core clock cannot be set on a Pi 4. The results follow the core clock, not the V3D clock: fade-window drops 2.1% at 300 MHz, 1.3% at 325, 1.1% at 350, 0.9 to 1.4% at 375, 0.6 to 0.9% at 550. That the core clock is the cause is an inference from that order; nothing here varied it alone.
- **The halved core clock cannot be configured away** (2026-11-28, one boot each, flag off). At the default `v3d_freq` both clocks read 500 MHz, so the halving starts only when V3D is raised. At `v3d_freq=600`, `core_freq_min=500` and `force_turbo=1` each left the core clock at 300 MHz while `get_config` still reported `core_freq=500`. It reads as one source clock feeding both, with the core clock taking a whole-number division of it; that is a guess from the readings, and the Raspberry Pi documentation only says `core_freq` cannot be changed on a Pi 4.
- **With the ARM at 2.0 GHz as well, 750 MHz is back to about stock**, 4 C hotter: the two cancel.
- So `hdmi_enable_4kp60=1` stays and the V3D clock stays at 550 MHz.

### CPU or GPU when frames drop (2026-11-27)

Stock clocks, player release 4, the stress playlist with fade 600 ms, 240 s in 462 windows of 0.5 s. Per window: the share of time the V3D had a job running (the kernel's `gpu_stats`, bin + render + tfu + csd runtime over its timestamp), the CPU share of the busiest thread among Chromium's and cage's (`/proc/<pid>/task/*/stat`), and the frames the player dropped (`__sf.byPhase`). One run; the sampler itself costs a few percent of a core.

| Windows | n | V3D busy, mean (max) | Busiest thread, mean (max) | All threads, of 400% |
| --- | --- | --- | --- | --- |
| All | 462 | 28% (102%) | 12% (56%) | 48% |
| Mostly playing | 425 | 26% (102%) | 11% (45%) | 44% |
| Mostly loading next | 6 | 25% (43%) | 43% (56%) | 154% |
| Mostly transition | 31 | 47% (95%) | 18% (34%) | 80% |
| No frame dropped | 432 | 27% (102%) | 11% (45%) | 43% |
| 1 or 2 dropped | 22 | 37% (101%) | 25% (52%) | 112% |
| 3 or more dropped | 8 | 49% (95%) | 36% (56%) | 135% |

- **The V3D is not what drops frames.** 27 windows had it over 90% busy, and 24 of them dropped nothing: it fills a 60 Hz frame at full load. The two worst windows, both while the next spot loaded, had it at 43% and 6% busy.
- **The drops are single-thread CPU bursts.** The worst window dropped 19 frames (about 320 ms) with the GPU process's main thread at 56% of the window, 280 ms of work: the driver's CPU side, not the hardware. The next dropped 8 with the template renderer's main thread at 44% and the V3D at 6%. No thread is busy for a whole window, and the four cores together are at 135% of 400 when frames drop, so more cores would not help either.
- That fits the clocks: the ARM at 2.0 GHz shortens prepares a little, and a faster V3D does nothing.

### Boot

Kernel start to the first spot, from `signforge-bootprobe.service`, 3 reboots per variant, on the cloud config. Measured twice, because the rig's player changed in between: on 2026-11-22 with master's player and its cached stress content, and on 2026-11-27 with player release 4.

| Variant | Kiosk unit starts | Navigation | First spot | Kept |
| --- | --- | --- | --- | --- |
| 11-22: as `tune.sh` left it | 7.75-8.28 s | 18.69-19.11 s | 21.88-22.29 s | |
| 11-22: `quiet`, no serial console, four services off | 7.06-7.23 s | 17.75-17.88 s | 21.20-21.39 s | |
| 11-27: as `tune.sh` left it | 7.85-8.06 s | 18.90-19.03 s | 23.20-23.78 s | |
| 11-27: `quiet`, no serial console | 7.17-7.31 s | 18.21-18.40 s | 22.37-22.83 s | **yes** |
| 11-27: the same, four services off (2 boots) | 7.14, 7.20 s | 17.95, 18.07 s | 22.23, 22.82 s | no |

- **A quiet kernel console without the serial port is kept** (`quiet` in `cmdline.txt`, `console=serial0,115200` removed): the kiosk unit starts 0.7 s sooner and the first spot comes 0.8 to 0.9 s sooner. The two were not measured apart. Errors still reach the screen and the journal has everything; a serial cable shows nothing until `tune.sh --undo`.
- **Turning off `e2scrub_reap`, `rpi-eeprom-update`, `udisks2` and `bluetooth` is rejected**: with the quiet console already on, it changed nothing beyond the spread between boots.
- Settings that act before the kernel starts (`disable_splash`, `boot_delay`, the camera and display auto-detect) were not tried: `/proc/uptime` cannot see that time, so they could not be measured.

Raw files are on the rig in `~/signforge/tuning-logs-20261122/` and `tuning-logs-20261127/`.
