# Canvas for template motion on the Pi 4: research for #706

Date: 2026-11-30. Question from the owner: would drawing templates to a canvas, now that "HTML in canvas" exists, bring performance benefits for richer motion (longer moves, springs, line-mask reveals, rotation)?

**Short answer.** Moving whole templates to canvas would not make them faster on the Pi 4. It would make them slower, because it moves work from the compositor back into per-frame raster and fill. Rive died of that cost in our spike. Most of #706's list (longer moves, springs, line-mask reveals, rotation on entrance) is reachable in the DOM with transform and opacity, and needs Pi measurements, not a new renderer. Canvas earns a place in one niche: per-pixel effects the DOM cannot do cheaply (soft wipes, dissolves, grain, displacement) on a bounded area, for a bounded time. HTML-in-Canvas would let those effects use DOM-laid-out text. It shipped in Chrome 157, but the Pi's Chromium 156 has it only behind a flag, with the old API.

## Strength labels

- **[Primary]**: spec, explainer, Chrome docs, Blink intent mails, GitHub issues by the maintainers, Khronos/Mesa pages.
- **[Repo]**: our own Pi measurements or code on `origin/master`.
- **[Secondary]**: third-party blogs, library release notes.
- **[Inference]**: my reasoning from the above, not measured. Each one is a candidate for a spike.
- **[Weak]**: unverified or conflicting.

---

## 1. HTML-in-Canvas: API, status and cost model

### API as shipped (Chrome 157)

- Opt in on the canvas with `<canvas content="drawable">`, and on each child with the `drawable` attribute. The child gets `isolation: isolate` and becomes a containing block. **[Primary]** [explainer](https://wicg.github.io/html-in-canvas/), [Chrome 2D docs](https://developer.chrome.com/docs/web-platform/html-in-canvas/2d)
- The origin trial and Chromium 147–156 used `<canvas layoutsubtree>`. The ship intent mail still lists `layoutsubtree`. Chrome 157 renamed it to `content="drawable"`, and Chromium 156 and earlier understand only the old name. **[Primary]** for 157 ([launch post](https://developer.chrome.com/blog/html-in-canvas)). **[Secondary]** for the 156 behaviour ([html-in-canvas.dev](https://html-in-canvas.dev/docs/browser-support/)).
- 2D: `ctx.drawElementImage(element | ElementImage, dx, dy[, dw, dh][, options])`, with source-rect overloads. It also updates the element's geometry so hit testing and focus rings follow, unless you pass `{ preserveElementGeometry: true }`. It returns `undefined`; during the trial it returned a `DOMMatrix`. **[Primary]** [explainer](https://wicg.github.io/html-in-canvas/), [#174](https://github.com/WICG/html-in-canvas/issues/174)
- WebGL: `gl.texElementSubImage2D(target, level, xoff, yoff, element | ElementImage[, config])`. It does not allocate the texture, so call `texImage2D(..., null)` first. The trial's name was `texElementImage2D`. **[Primary]** [#174](https://github.com/WICG/html-in-canvas/issues/174), [#147](https://github.com/WICG/html-in-canvas/issues/147)
- WebGPU: `GPUQueue.drawElementImageToTexture(source, destination)`. The trial's name was `copyElementImageToTexture`. **[Primary]** [#174](https://github.com/WICG/html-in-canvas/issues/174)
- Events and requests:
  - The `paint` event (`CanvasPaintEvent.changedElements`) fires during update-the-rendering, after the IntersectionObserver steps. It "must fire if an element's snapshot would be drawn differently".
  - `canvas.requestPaint()` forces one `paint` on the next frame, like rAF. Chrome's docs give "request canvas paint on each rendering update for smooth animation" as the animation pattern.
  - DOM changes made inside `paint` show up only on the next frame.
  - **[Primary]** [explainer](https://wicg.github.io/html-in-canvas/), [concepts](https://developer.chrome.com/docs/web-platform/html-in-canvas/concepts.md.txt)
- Workers: `canvas.captureElementImage(el)` returns a transferable `ElementImage`, which a worker can draw onto an `OffscreenCanvas`. **[Primary]** [explainer](https://wicg.github.io/html-in-canvas/)
- Not drawn, because canvas pixels can be read back: cross-origin images and iframe content, `url()` references and tainted canvases, visited-link styles, spelling marks, autofill, system colours, **subpixel text antialiasing**, video captions and controls. Same-origin iframes paint. **[Primary]** [explainer](https://wicg.github.io/html-in-canvas/)
- Accessibility: the drawable subtree stays in the accessibility tree as normal DOM, so text drawn this way is still read, selected and found. **[Primary]** [launch post](https://developer.chrome.com/blog/html-in-canvas), [explainer](https://wicg.github.io/html-in-canvas/)

### Status

| Fact | Source | Strength |
| --- | --- | --- |
| Dev trial from M138; origin trial from M148 (Intent to Experiment, 9 Apr 2026) | [blink-dev](https://www.mail-archive.com/blink-dev@chromium.org/msg16302.html) | Primary |
| Trial extended (7 Sep 2026) for breaking changes to WebGL/WebGPU and privacy | [blink-dev](https://www.mail-archive.com/blink-dev@chromium.org/msg17385.html) | Primary |
| Intent to Ship: desktop, Android and WebView 157, "no platform restrictions" (Linux included), "enabled for all users". LGTMs 1–3 on 30 Sep 2026 | [LGTM1](https://www.mail-archive.com/blink-dev@chromium.org/msg17605.html), [LGTM2](https://www.mail-archive.com/blink-dev@chromium.org/msg17607.html), [LGTM3](https://www.mail-archive.com/blink-dev@chromium.org/msg17609.html) | Primary |
| "Chrome 157 marks the official stable release" (26 Oct 2026) | [launch post](https://developer.chrome.com/blog/html-in-canvas) | Primary |
| Flag `chrome://flags/#canvas-draw-element` (Finch `CanvasDrawElement`) for earlier builds | ship intent, [html-in-canvas.dev](https://html-in-canvas.dev/docs/browser-support/) | Primary / Secondary |
| Firefox: no position; Mozilla cites fingerprinting and compatibility. WebKit: "Positive", early implementation | ship intent mail | Primary |

**For our fleet:**

- The Pi runs Chromium 156.0.8078.79 ([Repo], `spike/pi-perf/results/1080p60-canvas.json`). It has HTML-in-Canvas only behind `--enable-features=CanvasDrawElement` or the flag, with the pre-157 attribute. Whether its WebGL method is `texElementImage2D` or the newer `texElementSubImage2D` is **[Weak]**:
  - html-in-canvas.dev says 147–156 know only the old names.
  - PixiJS 8.23's notes say "Chrome 155+" for the new WebGL/WebGPU names.
  - Check on the Pi before relying on either.
- The bootc image runs Chromium 158 ([Repo], `device/bootc/README.md`), where the feature is on by default with the shipped API.
- A template using it would have to feature-detect (`canvas.content === 'drawable'`) and fall back to plain DOM.

### Cost model: does a draw re-rasterize?

- **The snapshot is a display list, not pixels.** "A snapshot of the rendering commands of all drawable elements … is recorded on every rendering update", and `drawElementImage()` "draws the last snapshot". **[Primary]** [explainer](https://wicg.github.io/html-in-canvas/)
- Neither the explainer nor Chrome's docs say whether Chromium caches a raster of the snapshot. **[Primary]**, absence noted. The explainer's only cost statement: a synchronous paint step "may be expensive to run, and may need to be run multiple times".
- **[Inference]** The likely costs, path by path:
  - **2D:** each `drawElementImage` into a 2D canvas replays the element's paint commands into the canvas: text glyphs, gradients, shadows, images. Redrawing the canvas every frame re-rasterizes the element every frame. That is the Rive cost, with Skia as the rasterizer.
  - **WebGL/WebGPU:** each `texElementSubImage2D` rasterizes the snapshot into a texture once. After that the texture is an ordinary texture, and drawing it each frame costs only fill.
  - **Effect:** the WebGL path can rasterize once and animate many frames; the 2D path cannot, unless you draw into the canvas once and move the canvas with CSS. That is no better than the DOM.
- **Animating the element's own CSS makes it re-snapshot every frame.** `paint` fires whenever a drawable descendant's style, layout or text changes ([concepts](https://developer.chrome.com/docs/web-platform/html-in-canvas/concepts.md.txt), **[Primary]**). One user measured 48 paints/s for "animated HTML only (changing text, a moving div)" ([#189](https://github.com/WICG/html-in-canvas/issues/189), **[Secondary]**, a commenter's numbers).
- **Memory bug.** In 157/158, each capture of a drawable holding an animated canvas kept a full frame copy: about 330 MB/s at 60 captures/s, renderer OOM in about 10 s on desktop, and growth on the 2D path too. The maintainer marked it fixed by crbug 587969368 "in Canary ~tomorrow" on 20 Nov 2026 and closed it ([#189](https://github.com/WICG/html-in-canvas/issues/189)). **[Primary]** for the maintainer reply; repro numbers are **[Secondary]**. We don't know which stable milestone carries the fix. On a 4 GB Pi, capture-every-frame is unsafe until it is verified on our build.
- **Subpixel text antialiasing is never drawn** ([explainer](https://wicg.github.io/html-in-canvas/), **[Primary]**). Captured text is grayscale-AA. At 1080p on a TV it is probably invisible; worth a side-by-side shot. **[Inference]**

---

## 2. What HTML-in-Canvas would and would not buy us on the Pi

### The budget, from our own numbers ([Repo], `spike/pi-perf/RESULTS.md`)

- The rich HTML promo held 59.4–59.7 fps.
- Rive's like-for-like scene held 16–24 fps at 1080p and 56 fps at 960×540. The cost is filling a 1080p frame with vector raster 60 times a second, not any one effect.
- One WebGL canvas with 20,000 small flat squares held 59.7 fps (0.5% dropped) on top of the rich variant. The spike notes "heavier shaders will cost more". The canvas size isn't recorded in the results; the test page isn't in the repo.
- Rain redrawn on a full-screen 2D canvas dropped 8–37%. A small tile drawn once and slid by CSS dropped 0.4%.
- Two full templates composited at once (crossfade) dropped 10% during the transition. A rotated, moving element inside a clip (render surface) dropped 1.2–5.4%.
- The Pi's GPU path is ANGLE on GLES 3.1 (Mesa 26.2.6, V3D 4.2), with `skia_graphite`, `vulkan` and `webgpu` all `disabled_off` ([Repo], `1080p60-canvas.json` gpu info). The GPU runs at 500 MHz ([raspberrypi.com processors](https://www.raspberrypi.com/documentation/computers/processors.html), **[Primary]**). I found no published fill-rate figure, so I reason from the measurements above, not from specs.

**[Inference]** One rule fits all of these. The Pi has roughly the budget for the compositor's own passes, plus a little: one extra full-screen layer, a few hundred thousand pixels of fresh raster, or one cheap full-screen shader. It does not have the budget for a second full-screen layer or for full-screen re-raster each frame.

### Item by item (#706's list)

| Effect | DOM + compositor | Canvas (HTML-in-Canvas / WebGL) | Verdict |
| --- | --- | --- | --- |
| **Longer moves** (8–15vmin entrances) | Translate distance doesn't change cost: the compositor moves the same texture further. **[Inference]**, strong given the 50-element and transform measurements | No gain | DOM. Needs only a `motionContract` change. |
| **Springs, overshoot, settle** | CSS `linear()` easing approximates springs and bounces and runs on the compositor. Chrome 113+, so on the Pi. **[Primary]** [Chrome docs](https://developer.chrome.com/docs/css-ui/css-linear-easing-function). WAAPI takes the same easing. | A JS spring needs a rAF loop on the main thread. | DOM, with `linear()`. |
| **Line-mask reveal** (text rising out of a line) | An `overflow: hidden` wrapper per line, with the line translated inside it. The clip is axis-aligned, so it's a scissor, not an offscreen pass. **[Inference]**: the costly case in the spec is a *rotated* element in a clip. Animated `clip-path`/`mask` is different: Chromium has worked on compositing clip-path animations, with main-thread fallback ([paint-dev](https://groups.google.com/a/chromium.org/g/paint-dev/c/3bXUo0X3C5I), [Chrome blog](https://developer.chrome.com/blog/hardware-accelerated-animations), **[Primary]** but status unconfirmed). Assume mask animations repaint per frame. | WebGL can wipe captured text with a soft edge, at the cost of a shader pass. | DOM with overflow wrappers for hard-edged reveals. Measure (spike 1). |
| **Rotation on entrance** | Each rotated mover inside the template frame's clip costs an offscreen pass of its area per frame **[Repo]**. For a 500 ms entrance on a few product images that may be affordable; it has not been measured. | A rotated quad in WebGL costs only its own pixels, with no render surface. But the canvas layer is redrawn every frame. | Measure the DOM first (spike 1). It is the cheapest answer if it passes. |
| **Shader effects** (soft wipes, dissolves, displacement, chromatic glow, film grain) | Grain: a small noise tile slid by CSS, like the rain rule (cheap). Glow pulse: opacity on a pre-drawn radial gradient (cheap). Soft wipe over a flat background: a gradient cover slid by transform (cheap). Displacement or dissolve of the content itself: only via SVG/CSS filters, which re-run every frame (**[Repo]**: filters cost frames). | The one place canvas wins. Capture once with `texElementSubImage2D`, then run a fragment shader on the quad for the effect's duration. Cost ≈ effect area × shader cost per frame. | Canvas, bounded in area and time (spike 3). |
| **Per-frame text effects** (per-letter cascades, scramble/typewriter) | Per-letter spans are DOM elements: 50 movers max **[Repo]**. A typewriter that changes text re-lays out and re-rasters every frame. | Per-glyph quads from a texture atlas: 20,000 quads fit **[Repo]**. HTML-in-Canvas can't give per-glyph textures; you'd capture each letter as its own drawable, which hits the same count. A glyph atlas needs canvas `fillText`, which loses our DOM fitting. | DOM for ≤50 parts. Canvas only if a design needs hundreds, and none in #706 does. |

### Why canvas-for-everything gets slower

**[Inference]** from [Repo] numbers:

1. **Raster every frame.** A 2D canvas that is redrawn has to re-rasterize everything in it, every frame. That includes gradients, shadows and text, which the DOM rasterizes once. This is the Rive failure mode, and the full-screen rain canvas's.
2. **The canvas is one more full-screen layer.** A full-screen canvas is a full-screen layer the compositor draws every frame, on top of whatever DOM sits under it. That is part of what made the crossfade cost 10%.
3. **Main thread.**
   - CSS and WAAPI transform/opacity animations run on the compositor thread and survive main-thread work. A canvas animation is driven by rAF or `requestPaint` on the main thread.
   - All template frames share one renderer process ([Repo], `docs/architecture.md`), so the next spot's prepare (parse, decode, first raster) runs on the same main thread. That prepare already costs 2.6–4.6% dropped frames with compositor-only animation ([Repo], third round).
   - A main-thread animation would stall whenever the next spot loads.
4. **No worker escape.** The template CSP is `default-src 'none'; script-src <hashes>` ([Repo], `packages/player-core/src/frame.ts:62`). With no `worker-src`, workers fall back to `script-src`, so a blob worker can't start. OffscreenCanvas-in-a-worker would need a CSP change. **[Inference]** from the CSP fallback rules.
5. **No WebGPU on the Pi.** WebGPU is `disabled_off` on the Pi ([Repo]). Chromium enables it on Linux only for Intel Gen12+ (144) and NVIDIA (147); "Others: behind a flag" ([gpuweb wiki](https://github.com/gpuweb/gpuweb/wiki/Implementation-Status), [New in WebGPU 144](https://developer.chrome.com/blog/new-in-webgpu-144), **[Primary]**). The Pi 4's V3DV is Vulkan 1.3-conformant (Khronos submission 784, **[Primary]**, summary-derived), but Chromium on the Pi composites through GLES.
   - Compatibility mode (GLES 3.1) launched on Android first ([New in WebGPU 146](https://developer.chrome.com/blog/new-in-webgpu-146), **[Primary]**).
   - Plan on WebGL2 only.

### What it would actually buy us

**[Inference]** HTML-in-Canvas is useful exactly where we want a shader effect on content that must stay DOM-laid-out:

- headlines fitted by `fitWords` and line-clamp;
- non-Latin shaping;
- brand fonts;
- accessible text in the CMS preview.

Without it, a WebGL text effect needs `fillText` into a canvas. That loses HarfBuzz-quality shaping control, our fitting code, which measures DOM boxes, and line breaking. With it, we lay out in the DOM, capture once, and animate the texture for a few hundred ms. Then we hand back to the live DOM for the hold.

---

## 3. Other canvas routes, today

- **WebGL2: available.** It works and is measured: 20,000 quads in one canvas at 59.7 fps ([Repo]). ANGLE/GLES 3.1 on V3D 4.2.
- **WebGPU: not available on the Pi.** See above. ([Repo] gpu info; **[Primary]** gpuweb wiki.)
- **OffscreenCanvas in a worker: blocked by our CSP** today (above). A `worker-src blob:` would open it, but that widens the sandbox for a benefit we haven't measured. **[Inference]**
- **ImageBitmap / texture atlas.** Rasterize once, then animate quads in WebGL. Text routes:
  - canvas `fillText`: loses DOM fitting and shaping control;
  - HTML-in-Canvas capture: keeps them; 158 only, or 156 with a flag;
  - SVG `<foreignObject>` into an image: slow, PixiJS rates its `HTMLText` "slow, high memory" ([Pixi text guide](https://pixijs.com/8.x/guides/components/scene-objects/text), **[Secondary]**).
  - Photos already arrive as blobs, and the template makes its own `blob:` URLs ([Repo], `packages/template-sdk/src/index.ts:111`). photo-promo already reads canvas pixels from them ([Repo], spec), so they don't taint and can be uploaded as textures.
- **Library updates since our spike:**
  - **PixiJS v8:** `HTMLSource` for HTML-in-Canvas since 8.19 (Jun 2026). Moved to the 157 API in 8.23 (11 Nov 2026). `Text` renders natively into a texture and caches it. Pixi is far over our 600 kB budget only if bundled whole; untested. ([Pixi blog](https://pixijs.com/blog/june-2026), [releases](https://github.com/pixijs/pixijs/releases), **[Secondary]**: vendor notes.)
  - **Rive web 2.52 (19 Nov 2026):** opt-in `enableSettling` stops drawing when idle. Its renderer page still says text and paths "redraw every frame on the GPU" ([rive-wasm releases](https://github.com/rive-app/rive-wasm/releases), [rive.app/renderer](https://rive.app/renderer), **[Secondary]**). Settling saves power on a still scene, not frames during motion, so our 16–24 fps result stands. **[Inference]**
  - **Lottie:** lottie-web has no releases page activity. dotLottie-web runs on ThorVG, with software, WebGL2 and experimental WebGPU backends. ThorVG's partial rendering gives "little to no benefit" for full-screen dynamic content ([dotlottie-web](https://github.com/LottieFiles/dotlottie-web/releases), [ThorVG](https://github.com/thorvg/thorvg), **[Secondary]**). Same redraw model as Rive. **[Inference]**
  - **Three.js:** `HTMLTexture` since r184. Reported blank on Chrome 157 until a fix planned for r188 ([gabs.app](https://www.gabs.app/blog/html-in-canvas-chrome-157), **[Weak]**).
- **Compositor tricks without canvas** (all transform/opacity, all **[Repo]**-consistent):
  - `linear()` springs;
  - per-line `overflow: hidden` wrappers for reveals;
  - pre-drawn gradients for glows and shadows;
  - small tiles slid by CSS for grain and particles;
  - drawing the angle into the art instead of rotating it;
  - `will-change: transform` on the few movers, already in the rich variant.

---

## 4. Costs beyond frame rate

- **Accessibility and the CMS preview.**
  - 2D or WebGL `fillText` text is invisible to screen readers and to Find.
  - HTML-in-Canvas keeps the drawable DOM in the accessibility tree ([Primary]).
  - The preview runs the same bundle ([Repo], architecture), so it shows exactly what the screen shows, canvas or not.
  - Screens have no screen-reader users. The cost is CMS-side tooling and tests that read DOM text, which **[Inference]** says matter more than a11y here.
- **Fonts and shaping.**
  - Templates inline fonts as `data:` (`font-src data:`); canvas `fillText` can use them once `document.fonts` has loaded them. Non-Latin shaping in `fillText` is the same HarfBuzz path, but line breaking, `fitWords`, line-clamp and the zero-minimum grid rules ([Repo], spec Text) all assume DOM boxes.
  - A canvas-text route must re-implement fitting. An HTML-in-Canvas route keeps it.
  - Non-Latin is a P3 concern per the demo priority, but a rewrite of fitting is not.
- **Memory (4 GB Pi).**
  - A 1080p RGBA texture is 8.3 MB. A WebGL canvas holds front and back buffers, and each captured headline is a texture. That's fine in small numbers.
  - The #189 bug (about 5 MB per capture kept) would exhaust a Pi in seconds if captures ran every frame. Capture once per play, and verify RSS on our build (spike 4). **[Inference]** plus [Secondary] numbers.
- **Sandbox.** HTML-in-Canvas needs no network and paints only same-document content. Our blob images are same-origin to the template ([Repo] reasoning above). WebGL is listed under `uses` in the manifest ([Repo], spec). No boundary changes, unless we want workers (CSP).
- **First prepare (500 ms).**
  - WebGL context creation, shader compile and the first capture land in `prepare`. Measured 0.3–0.5 s to ready for Rive's WebGL2 runtime, which is a big WASM runtime, against 0.15 s for HTML ([Repo]).
  - A small hand-written WebGL effect should cost much less, but it is unmeasured.
  - Also: a template at opacity 0 is not rendered ([Repo]), so the `paint` event and captures must happen while the template draws underneath, as now.
- **Authoring.**
  - Every DOM template today is CSS keyframes plus look-kit classes. A canvas effect is per-template JS, shaders and a fallback path.
  - Agents author templates, so a small, fixed library of effects (`lk-wipe`, `lk-dissolve`) in the look kit is the only sane shape. **[Inference]**
- **`motionContract`.**
  - The checker seeks `document.getAnimations()` ([Repo], `packages/template-test/src/index.ts`), so it reads WAAPI/CSS only.
  - Canvas motion driven by rAF is invisible to it, including the WCAG 2.3.1 flash check and reduced motion.
  - Mitigation: drive the effect from a WAAPI animation's `currentTime` (for example a custom-property or opacity animation on the drawable element), and have the canvas read it. The checker then seeks and sees the timing; pixel-level flash checks would need screenshot sampling. **[Inference]**

---

## 5. Recommendation

1. **Do not move templates, or their text, to canvas for performance.** On the Pi, the DOM with compositor-only animation is the fast path. Canvas re-introduces per-frame raster and fill, the cost that killed Rive (16–24 fps) and the full-screen rain canvas (8–37% dropped). [Repo]
2. **Do #706 in the DOM.**
   - Longer travel, `linear()` springs with bounded overshoot, staggered beats, per-line `overflow: hidden` reveals, and rotation on entrance only, short.
   - These are `motionContract` and spec changes, plus Pi numbers (spikes 1–2).
3. **Keep canvas for what it already does** (particles, dense movers), and add one opt-in niche: **a look-kit WebGL effect** for soft wipes, dissolves and displacement on a bounded area (one headline or photo, not the screen), for ≤ 1 s. It falls back to the DOM entrance when WebGL or capture is unavailable.
   - On the bootc 158 image, use HTML-in-Canvas to capture DOM-laid-out text once.
   - On the 156 Pi image, capture photos only (blob → texture), or skip the effect.
   - Build it only if spike 3 says the shader cost fits and the owner wants that look after seeing spike 1's DOM version.
4. **Treat HTML-in-Canvas as new.** It shipped in 157 a month ago, with breaking changes as late as September and a renderer-OOM bug fixed in Canary on 20 Nov 2026. Use it only on 158+, behind feature detection, capturing once per play.

### Pi spikes

All run with `device/pi/isolate.py` at 1080p60 on the Pi 4, landscape and portrait, the full play, and the next spot loading underneath. N100 4K60 as a second line where noted.

| # | Build | Measure | Pass |
| --- | --- | --- | --- |
| 1 | **DOM motion vocabulary on C-store promo.** (a) 6 products entering from 12vmin with a `linear()` spring (≤ 8% overshoot), staggered 110 ms; (b) the same plus rotation 10°→0 on entrance; (c) headline line-mask reveal with per-line `overflow: hidden` wrappers, 3 lines; (d) a badge scale pop 0.8→1.06→1. | Dropped frames in the entrance window (first 3 s), over the play, and while the next spot loads; worst frame. Compare (a) against (b) to price rotation in the frame's clip. | ≤ 1% over the play, ≤ 3% in the entrance window, no frame > 50 ms. Same in portrait. If (b) fails and (a) passes, rotation stays out, or is drawn into the art. |
| 2 | **Reveal techniques head to head.** The same headline revealed by (a) overflow wrapper + translate, (b) animated `clip-path: inset()`, (c) animated `mask-image` gradient (soft edge), (d) a gradient cover slid by transform. | Dropped frames during the 650 ms reveal × 3 lines; main-thread time per frame from a trace. | (a) and (d) ≤ 1%. If (b) or (c) also ≤ 1%, the spec can allow it. Expected: (c) fails. |
| 3 | **WebGL effect cost frontier.** A WebGL2 canvas over the rich promo, one textured quad (a photo blob, so it runs on 156 with no flag), shaders: passthrough, grain/noise, a dissolve with a noise texture, displacement with 2 fetches. Quad at 25%, 50% and 100% of the screen; canvas sized to the quad vs full screen. | Dropped frames while the effect runs for 1 s and continuously for 20 s; prepare time added (context, compile, upload). | Effect window ≤ 1% dropped and ≤ 50 ms worst frame, ≤ 100 ms added to prepare. Report the largest area × shader that passes; that's the rule for the spec. |
| 4 | **HTML-in-Canvas capture on the bootc 158 image** (and on 156 with `--enable-features=CanvasDrawElement`, noting which API names exist). A `fitWords`-fitted DOM headline in a `content="drawable"` canvas, captured once with `texElementSubImage2D` in `prepare`, dissolved in over 650 ms, then swapped to the live DOM for the hold. Loop 200 plays. | Capture time; dropped frames in the effect; renderer RSS over the 200 plays (#189); the CMS preview and a text screenshot side by side for AA quality. | Capture ≤ 30 ms, prepare stays ≤ 500 ms, ≤ 1% dropped, RSS flat within ±20 MB after warm-up, no visible text-quality loss at 1080p. |

### Sources

- WICG explainer: https://wicg.github.io/html-in-canvas/ and https://github.com/WICG/html-in-canvas
- Issues: [#147](https://github.com/WICG/html-in-canvas/issues/147), [#174](https://github.com/WICG/html-in-canvas/issues/174), [#189](https://github.com/WICG/html-in-canvas/issues/189)
- Chrome docs:
  - [launch post](https://developer.chrome.com/blog/html-in-canvas)
  - [2D](https://developer.chrome.com/docs/web-platform/html-in-canvas/2d), [concepts](https://developer.chrome.com/docs/web-platform/html-in-canvas/concepts.md.txt), [WebGL](https://developer.chrome.com/docs/web-platform/html-in-canvas/webgl.md.txt), [WebGPU](https://developer.chrome.com/docs/web-platform/html-in-canvas/webgpu.md.txt)
  - [`linear()` easing](https://developer.chrome.com/docs/css-ui/css-linear-easing-function)
  - [hardware-accelerated animations](https://developer.chrome.com/blog/hardware-accelerated-animations)
  - [New in WebGPU 144](https://developer.chrome.com/blog/new-in-webgpu-144), [146](https://developer.chrome.com/blog/new-in-webgpu-146), [147–148](https://developer.chrome.com/blog/new-in-webgpu-147-148)
- Blink intents:
  - [Experiment](https://www.mail-archive.com/blink-dev@chromium.org/msg16302.html), [Extend](https://www.mail-archive.com/blink-dev@chromium.org/msg17385.html)
  - Ship [1](https://www.mail-archive.com/blink-dev@chromium.org/msg17605.html), [2](https://www.mail-archive.com/blink-dev@chromium.org/msg17607.html), [3](https://www.mail-archive.com/blink-dev@chromium.org/msg17609.html)
  - Chrome Platform Status feature 5172548013916160; the page didn't render for the fetcher.
- Chromium paint-dev, clip-path compositing: https://groups.google.com/a/chromium.org/g/paint-dev/c/3bXUo0X3C5I
- gpuweb implementation status: https://github.com/gpuweb/gpuweb/wiki/Implementation-Status
- Hardware:
  - Raspberry Pi processors: https://www.raspberrypi.com/documentation/computers/processors.html
  - Mesa V3D: https://docs.mesa3d.org/drivers/v3d.html
  - Khronos conformance: [Vulkan](https://www.khronos.org/conformance/adopters/conformant-products/vulkan), [GLES](https://www.khronos.org/conformance/adopters/conformant-products/opengles)
- Secondary:
  - [html-in-canvas.dev](https://html-in-canvas.dev/docs/browser-support/), [gabs.app](https://www.gabs.app/blog/html-in-canvas-chrome-157)
  - [PixiJS blog](https://pixijs.com/blog/june-2026), [releases](https://github.com/pixijs/pixijs/releases), [text guide](https://pixijs.com/8.x/guides/components/scene-objects/text)
  - [rive-wasm releases](https://github.com/rive-app/rive-wasm/releases), [rive.app/renderer](https://rive.app/renderer)
  - [dotlottie-web](https://github.com/LottieFiles/dotlottie-web/releases), [ThorVG](https://github.com/thorvg/thorvg)
- Repo (`origin/master`):
  - `spike/pi-perf/RESULTS.md`, `spike/pi-perf/results/1080p60-canvas.json`
  - `docs/template-spec.md` (Motion, Rules), `docs/architecture.md`
  - `packages/player-core/src/frame.ts:62`, `packages/template-sdk/src/index.ts:111`, `packages/template-test/src/index.ts` (`motionContract`)
  - `device/bootc/README.md`, issue #706

### Not settled here

- Whether Chromium caches a raster of a drawable snapshot. Not documented; spike 4 measures the effect, not the mechanism.
- The exact API names in Chromium 156 behind the flag. Sources conflict.
- Whether the #189 fix is in 158 stable.
- The particle spike's canvas size.
- Composited clip-path animation status in 156/158.
