# Motion graphics: trends and craft patterns for SignForge templates (#706, part 2)

**Question.** Outside signage, what do motion designers do in 2023–2026 that makes motion look good and have rhythm? Which of those patterns can a SignForge template build with `transform` and `opacity` alone, what does each cost on a Pi 4 at 1080p60, and how should they change the motion system in the first report (`motion-research.md`, in this folder)?

**Scope.** This report covers motion graphics in general: studios, broadcast, web and product motion, and design systems. Digital-signage research is covered elsewhere. I don't repeat the first report's sources on Lasseter, Material 1, Carbon, Apple HIG, WCAG or reading rates. I cite them only where this report disagrees with or extends them.

**Labels.** Every claim carries one of these:

| Label | Meaning |
| --- | --- |
| **[P]** | A primary page that I or a fetch agent read: a studio's own case study, a design system's docs, a talk transcript, library docs |
| **[code]** | Source code read directly (androidx tokens, Chromium, easings.net) |
| **[S]** | Secondary: a search-engine summary or a third-party write-up I did not read in full. Weak. |
| **[W]** | A vendor or agency "trends" blog. Opinion, useful only to show what is fashionable. |
| **[spec]** | A measured rule in `docs/template-spec.md` (origin/master), which cites `spike/pi-perf/RESULTS.md` |
| **[calc]** | My own calculation, from short scripts that sample the curves and springs (not kept in the repo). |
| **[J]** | My judgement or inference, not sourced. Try it in a prototype and measure it on the Pi before it becomes a rule. |

---

## Executive summary

1. **The PowerPoint feel comes from grammar, not from the effects.** Professional motion has a small grammar: one hero move, overlapping offsets, front-loaded ease-outs, holds, and timing set by a beat. The fashionable effects (kinetic type, grain, liquid shapes, 3D) sit on top of that grammar and date fast. The craft sources agree:
   - Paone (DIA): "treat motion as a system rather than an effect" [P].
   - GitHub's brand toolkit: "the masking reveal is evergreen" while motifs "may change seasonally" [P].
   - School of Motion's 2025 review: the 12 principles are "the universal operating system that runs all the new software" [P].
2. **The pattern this kit lacks is the mask reveal.** A line of type rises into place from behind an invisible edge. It is the signature move of editorial and broadcast type, and it is the most direct fix for "text fades instead of coming from somewhere". It can be built with transform only: a line inside an `overflow: hidden` parent slides up 100% of its own height. It needs no opacity, so the text cannot look half-transparent. GSAP's SplitText added a `mask` option in 3.13 for exactly this [P]. eBay's brand playbook names "line-by-line" for calm headlines and "word by word" cuts for energetic ones [P].
3. **The curve in use today is so front-loaded that it hides the move.** M3 emphasized-decelerate covers **62% of its distance in the first 10% of its time** and 83% by a quarter [calc]. A 650 ms entrance therefore *looks* like about 150 ms of motion and 500 ms of creep. Over 16 px that reads as a fade. The first report keeps this curve as `--sf-ease-enter` with larger distances, which helps. Motion designers' usual "expo/quint out" is just as front-loaded (49% and 40% at 10% of time [calc]). That snap-then-settle look is deliberate in motion graphics, but it suits short masked travel. For a product travelling 20vmin, a quart-out or a spring shows more of the journey.
4. **Material 3 Expressive (2025) supports bounded overshoot, but on small, fast things, not big ones** [code]. Its expressive spatial springs:
   - fast: damping 0.6, stiffness 800, which overshoots **9.5%**
   - default and slow: damping 0.8, stiffness 380 and 200, which overshoot **1.5%**
   - effects springs (colour, opacity): always damping 1, no bounce

   In Apple's terms these are bounce 0.4 for small elements and 0.2 for larger ones. The first report's hero bounce of 0.25 and payoff bounce of 0.30 fall inside Google's band. **Google's rule of less bounce for bigger, slower things** should be adopted explicitly.
5. **Contrast in speed is what creates a payoff.** In the first report's timeline the price is the *slowest-settling* element: a 0.9 s spring settling at 1.31 s. In motion graphics the payoff is usually the *fastest*, a stamp or slam of 300–450 ms that lands while everything else is still. That is the "time as a character" lesson from Apple's *Don't Blink* (crescendo, then a sudden stop) [P]. I recommend a stamp: scale 1.35 → 1 on a short, lively spring, plus one follow-through element 80–120 ms later.
6. **Use an implied beat.** Pick a tempo per look (for example 120 BPM, a 500 ms beat) and land the key hits on it: hero, headline, payoff, accent. Use quarter-beats (125 ms) for staggers within a group. Animators have done this since the metronome era: frames per beat = fps × 60 ÷ BPM [S]. DIA says it breaks moving design "down into time signatures, rhythmic patterns and progressions" [P]. A beat grid makes timing *feel* intended even without sound. The first report's beats (0.2, 0.9, 1.9, 2.4, 2.9 s) are close to a 500 ms grid already. Snapping them to it moves each hit by 300 ms at most.
7. **Stagger should not be uniform within a group.** GSAP and Motion both distribute start times through an easing curve [P]. eBay says to "vary the timing to emphasize certain words" [P]. A uniform 110 ms everywhere is one of the PowerPoint tells.
8. **Pi cost is fixed by the measured rules.**
   - Translate and opacity of modest layers are cheap.
   - Rotating something that moves inside any clip costs an offscreen pass every frame [spec, weather rain #96]. **The first report's "swing in with a turn" for products hits exactly this case.** Get the arc from separate X and Y curves instead, and keep any rotation for a Pi measurement.
   - Filters, `backdrop-filter`, SVG path morphs, variable-font axis animation and per-character splits are off the table or near it.
   - Grain is free only when it is static.
9. **What reads as cheap:**
   - fly-ins from off-screen on ease-in-out
   - everything entering the same way
   - bounce on everything
   - uniform stagger
   - spinning
   - wipes as the default transition
   - letter-by-letter typing of long copy
   - continuous loops on decoration
   - opacity-led entrances

   GitHub's brand rules ban "slapping, rolling, or bouncing" outright [P]. Pentagram's TwelveLabs rule is "No idle loops. No decorative transitions." [P]
10. **Fashionable in 2023–26:** kinetic and variable type, grain and analog texture, liquid glass, squishy 3D, glitch 2.0, mesh-gradient blobs and echoed type [W, S]. **Timeless:** mask and line reveals, an editorial type hierarchy, overlap, holds with one accent, cuts on the beat, and a counter or odometer for numbers. Templates should be built on the timeless set, with at most one fashionable layer per look so it can be swapped later.

---

## 1. Sources

| # | Source | Status |
| --- | --- | --- |
| T1 | Mitch Paone (DIA), ["Time Is the Material"](https://mitchpaone.substack.com/p/time-is-the-material-from-motion), Nov 2025 | [P] read |
| T2 | Paone interview, [The Brand Identity](https://the-brandidentity.com/interview/mitch-paone-dias-kinetic-identity-systems-relocation-switzerland), 2020 | [P] read |
| T3 | GitHub Brand Toolkit, [Motion principles](https://brand.github.com/motion/principles) | [P] read |
| T4 | eBay Playbook: [Typography in motion](https://playbook.ebay.com/foundations/motion/typography-in-motion), [Using motion in marketing](https://playbook.ebay.com/foundations/motion/using-motion-in-marketing), [Motion tokens](https://playbook.ebay.com/design-system/tokens/motion-tokens) | [P] read |
| T5 | Pentagram, [TwelveLabs](https://pentagram.com/work/twelvelabs/story) and [MotoGP](https://www.pentagram.com/work/motogp/story) | [P] read (studio framing) |
| T6 | Motionographer, ["4 ways *Don't Blink* is a masterclass of type and rhythm"](https://motionographer.com/2016/09/14/4-ways-dont-blink-is-a-masterclass-of-type-and-rhythm/) (Justin Cone, 2016) | [P] read (a critic's analysis of Apple's 107 s event film; the studio is unnamed at Apple's request) |
| T7 | Motionographer, ["25 (+1) for 2025" part 2](https://motionographer.com/2025/01/02/25-for-2025-the-motionographers-crystal-ball-motion-design-predictions-part-2/) | [P] read (predictions; part 1 not found) |
| T8 | School of Motion: [Graph editor](https://www.schoolofmotion.com/blog/graph-editor-after-effects), [State of motion design 2025](https://www.schoolofmotion.com/blog/eoy2025), [Sports lower thirds](https://schoolofmotion.com/blog/sports-lower-thirds), [Stories that shaped 2026](https://schoolofmotion.com/blog/10-motion-design-stories-that-shaped-2026) | [P] read. The "12 principles" and "trends" pages are 404. |
| T9 | GSAP docs: [SplitText](https://gsap.com/docs/v3/Plugins/SplitText/), [Staggers](https://gsap.com/docs/v3/Staggers/), [Eases](https://gsap.com/docs/v3/Eases/) | [P] read |
| T10 | Motion (formerly Framer Motion): [spring](https://motion.dev/docs/spring), [stagger](https://motion.dev/docs/stagger) | [P] read |
| T11 | androidx Material 3 tokens: [ExpressiveMotionTokens.kt](https://raw.githubusercontent.com/androidx/androidx/androidx-main/compose/material3/material3/src/commonMain/kotlin/androidx/compose/material3/tokens/ExpressiveMotionTokens.kt), [StandardMotionTokens.kt](https://raw.githubusercontent.com/androidx/androidx/androidx-main/compose/material3/material3/src/commonMain/kotlin/androidx/compose/material3/tokens/StandardMotionTokens.kt), [MotionScheme reference](https://developer.android.com/reference/kotlin/androidx/compose/material3/MotionScheme) | [code] read. m3.material.io is client-rendered and returned no text. |
| T12 | Google Design, ["Expressive Material Design" research](https://design.google/library/expressive-material-design-google-research) | [P] read. It covers attention and preference, not motion timing. |
| T13 | Apple WWDC18 ["Designing Fluid Interfaces"](https://developer.apple.com/videos/play/wwdc2018/803/) and WWDC23 ["Animate with springs"](https://developer.apple.com/videos/play/wwdc2023/10158/) | [P] read (part of the WWDC18 transcript was summarised) |
| T14 | Emil Kowalski, ["Great animations"](https://emilkowal.ski/ui/great-animations) and ["Good vs great animations"](https://emilkowal.ski/ui/good-vs-great-animations) | [P] read |
| T15 | Josh Comeau, ["Springs and Bounces in Native CSS"](https://www.joshwcomeau.com/animation/linear-timing-function/), ["Spring physics"](https://www.joshwcomeau.com/animation/a-friendly-introduction-to-spring-physics/), ["CSS transitions"](https://www.joshwcomeau.com/animation/css-transitions/) | [P] read |
| T16 | Chrome, [linear() easing](https://developer.chrome.com/docs/css-ui/css-linear-easing-function), and the [Linear easing generator](https://linear-easing-generator.netlify.app/) (Archibald and Argyle) | [P] read |
| T17 | easings.net, [`src/easings.yml`](https://github.com/ai/easings.net/blob/master/src/easings.yml) | [code] read |
| T18 | Design systems: [Fluent 2 motion](https://fluent2.microsoft.design/motion), [Atlassian motion](https://atlassian.design/foundations/motion), [Dropbox brand motion](https://brand.dropbox.com/motion), [Vercel interface guidelines](https://vercel.com/design/guidelines) | [P] read |
| T19 | Chromium [`timing_function.h`](https://chromium.googlesource.com/chromium/src/+/main/ui/gfx/animation/keyframe/timing_function.h) and [`compositor_animations.cc`](https://chromium.googlesource.com/chromium/src/+/main/third_party/blink/renderer/core/animation/compositor_animations.cc) | [code] read |
| T20 | ESPN BottomLine flip redesign, 2018: [Wikipedia](https://en.wikipedia.org/wiki/ESPN_BottomLine); [NewscastStudio](https://www.newscaststudio.com/2018/08/16/espn-new-ticker) | Wikipedia [P] read; NewscastStudio [S] (403 to the fetcher; seen in search summary) |
| T21 | Rive, [Making Rive designs more visually accessible](https://rive.app/blog/making-rive-designs-more-visually-accessible) | [P] read |
| T22 | Studio Output, ["How to design a brand with motion"](https://studio-output.com/guides/how-to-design-a-brand-with-motion) | [P] read |
| T23 | Trend roundups: LottieFiles [2024 trends](https://lottiefiles.com/blog/design-inspiration/animation-and-motion-design-trends-2024), Linearity, Noble Desktop, AutoAE, Designity | [W] |
| T24 | Braves on Gray broadcast package (NewscastStudio 2025) avoiding "echoing type" for shelf life; Koto MassiveMusic and Deezer; DIA case studies (It's Nice That, The Brand Identity) | [S] search summaries only. NewscastStudio returned 403. |
| T25 | Frames-per-beat formula (animator blogs, Toon Boom tempo markers, BPM calculators) | [S] |

**Failed or thin.** Several sources returned nothing usable:
- **Pages that would not load:** m3.material.io and Apple HIG (client-rendered); bbc.co.uk; NewscastStudio and Codrops (403); the Webflow SplitText article (a parse error).
- **No primary write-up found:** Buck, ManvsMachine and Ordinary Folk have no case study with motion detail; their sites are reels.
- **Thin:** Apple's product-film type animation has no first-party write-up, so T6 is the best source. Broadcast packages are presented as talks (SVG Sports Graphics Forum) and press items, not written specs.

The **gallery (§6)** is where those studios appear, as things to watch.

---

## 2. Trends 2023–2026: fashionable vs timeless

What the trend roundups name [W, T23; T7 for Motionographer]:
- kinetic typography ("words now leap, twist, and pulse", T7)
- glitch 2.0 ("precise, intentional distortions", T7)
- custom physics
- retro-futurism
- grain and analog texture
- liquid glass
- squishy or inflatable 3D
- bento grids
- bold minimalism
- gradients and abstract patterns
- pixel and dot displays
- "imperfect, human" timing

The two studio-side sources that look past fashion:
- **School of Motion's 2025 review (T8):** "Taste is the Secret Weapon". "Your mastery of timing and visual hierarchy is portable."
- **GitHub (T3):** "Tessellation motifs may change seasonally, but the masking reveal is evergreen."

| Pattern | Status [J] | Why |
| --- | --- | --- |
| Mask and line reveal of type | **Timeless** | Decades of broadcast and editorial use; GitHub calls it "evergreen" (T3); SplitText built it in (T9) |
| Big editorial type with a clear hierarchy (one huge word, small supporting text) | **Timeless** | Swiss and International style; DIA's systems rest on "typographic rigor" (T1) |
| Overlap and offsets, ease-outs, holds, accents | **Timeless** | The 12 principles (first report S1; T8) |
| Cuts on a beat; word-by-word cuts | **Timeless** | *Don't Blink* (2016, T6), eBay's "cuts on word by word" (T4) |
| Odometer or counter for numbers | **Timeless** | Broadcast scoreboards and data graphics [J] |
| Flip ticker (item by item) | **Timeless** | ESPN moved from scrolling to "flips" in 2018 (T20) |
| Split-text staggers by *character* | Fashionable, ages fast | A web-hero trend; hurts legibility at distance [J] |
| Variable-font weight or width morphs | Fashionable | Pentagram MotoGP's variable face "works particularly well in motion" (T5). Not composited on the Pi (§4.15). |
| Grain, film texture | Fashionable now; static grain is stable | [W]. Static grain reads as print texture, animated grain as "trend". |
| Liquid, elastic and morphing shapes, mesh-gradient blobs | Fashionable (the Stripe-gradient era) | [W]; Stripe's gradient is community reverse-engineered, not documented by Stripe [S] |
| Liquid glass, `backdrop-filter` | Fashionable (2025) | Rejected by the SignForge build [spec] |
| Squishy 3D, inflatable type | Fashionable (2024) | Pre-rendered video only [J] |
| Echoed or repeated type (stacked outlines) | Fashionable in sports and editorial | Braves on Gray avoided it for "longevity" [S, T24] |
| Glitch | Dated in its VHS form; 2.0 is "intentional" (T7) | Fast luminance changes risk WCAG 2.3.1 on a big screen |
| Elastic bounce on everything | **Dated** | GitHub bans "bouncing" (T3); Apple: be cautious above 0.4 (T13) |
| PowerPoint fly-ins, spins, wipes on everything | **Dated** | §5 |

**Fit for SignForge [J].** Build every look on the timeless rows. Give each look at most one fashionable layer, for example:
- **Pop:** word-by-word cuts and a stamp
- **Poster:** big mask-reveal type
- **Night:** a slow gradient drift
- **Corporate:** none

A trend can then be swapped later without retiming the template.

---

## 3. Craft patterns: the grammar

### 3.1 Overlap and offsets

Lasseter's overlapping action is covered in the first report. Motion designers apply it at three levels [J; T8 "OVERLAPPING ACTION for fluid motion"]:

1. **Within an element:** the parts of one element are offset. A card's fill arrives, its label follows 80–120 ms later, and its rule draws after that.
2. **Within a group:** offsets of a quarter-beat (§3.4), not equal ones.
3. **Between beats:** the next group starts before the previous one settles. The first report's "start at about 70% in" rule already covers this.

Apple's spring talk gives the reason not to wait for an element to finish: "you shouldn't wait for the settling duration" (T13).

### 3.2 Non-uniform stagger

- **GSAP (T9).** The stagger `ease` "distributes the start times… `"power2"` would start out with bigger gaps and then get more tightly clustered toward the end." `from: "center" | "edges" | "random" | index` changes where the wave starts.
- **Motion (T10).** "Staggers can be redistributed through the total stagger time" by an easing function. `from: "center" | "edges"`.
- **eBay (T4).** Word-by-word headlines: "you can vary the timing to emphasize certain words."

In CSS this is just computed delays. With `n` items, a total stagger `T` and an ease `e`, item `i` starts at `T · e(i / (n−1))`. A `main.ts` writes these as `--at` custom properties in `prepare`. Nothing changes at play time, so it costs nothing on the Pi.

Two shapes are useful [J]:
- **Accelerating stagger** (ease-in: big gaps first, then a cluster). Reads as momentum, which suits lists and product rows.
- **Emphasis gap** (a deliberate pause before the key word). "Buy any 2 … **2/$4**" holds half a beat before the payoff word.

### 3.3 Easing families

The front-loading table below is the most useful number in this report [calc]. It gives the share of distance covered at a given share of time:

| Curve | 10% | 25% | 50% | 75% |
| --- | --- | --- | --- | --- |
| M3 emphasized-decelerate `(0.05, 0.7, 0.1, 1)` (**SignForge today**) | **0.62** | 0.83 | 0.95 | 0.99 |
| Atlassian ease-out bold `(0, 0.4, 0, 1)` | 0.61 | 0.79 | 0.93 | 0.99 |
| easeOutExpo `(0.16, 1, 0.3, 1)` | 0.49 | 0.83 | 0.97 | 1.00 |
| eBay quick.enter `(0, 0, 0, 1)` | 0.45 | 0.69 | 0.89 | 0.98 |
| easeOutQuint `(0.22, 1, 0.36, 1)` | 0.40 | 0.76 | 0.96 | 1.00 |
| Kowalski ease-out `(0.23, 1, 0.32, 1)` | 0.40 | 0.78 | 0.97 | 1.00 |
| easeOutQuart `(0.25, 1, 0.5, 1)` | 0.35 | 0.69 | 0.93 | 0.99 |
| easeOutCubic `(0.33, 1, 0.68, 1)` | 0.27 | 0.58 | 0.87 | 0.98 |
| Carbon expressive entrance `(0, 0, 0.3, 1)` | 0.25 | 0.52 | 0.81 | 0.95 |
| M3 standard `(0.2, 0, 0, 1)` | 0.16 | 0.61 | 0.88 | 0.98 |

Curve values come from easings.net's source (T17), the design systems' own pages (T4, T18, first report) and Kowalski (T14).

What the table means:
- **Nominal durations are not comparable across curves.** "650 ms" on emphasized-decelerate is about 160 ms of visible travel followed by a long creep. "800 ms" on cubic-out shows the journey for most of its length. Specify a role by curve *and* duration, and compare prototypes on *visible* time [J].
- **Snap-and-settle (expo, quint, emphasized-decelerate) is the motion-graphics house style** for type and UI. It reads as confident. A School of Motion example: "A burst of speed out and then an immediate stop" (T8). Kowalski: built-in CSS curves are "not strong enough" (T14). That snap needs **distance** to be seen. At 1.5vmin, which is SignForge's cap today, the whole move happens in about 100 ms and looks like a fade.
- **For large objects that should be seen travelling** (a product rising 15–20vmin), use quart- or cubic-out, or a spring. That is the speed contrast a hero needs against snappy type [J].
- **Ease-in is for exits only.** Comeau: `ease-in` is "pretty much exclusively useful" when the element ends off-screen or invisible (T15).
- **Ease-in-out is for moves between two on-screen positions** (M3's "emphasized", Dropbox's `(0.65, 0, 0.45, 1)`, eBay's `continuous`). It is never right for an entrance, which is the PowerPoint default.

### 3.4 Springs: M3 Expressive, Apple and Motion

**Material 3's two schemes** (T11), with Apple-equivalent bounce and duration computed as bounce = 1 − ζ and duration = 2π/√k [calc]:

| Scheme | Spring | ζ | k | Apple bounce | Apple duration | Overshoot |
| --- | --- | --- | --- | --- | --- | --- |
| Expressive | spatial fast | 0.6 | 800 | 0.4 | 222 ms | **9.5%** |
| Expressive | spatial default | 0.8 | 380 | 0.2 | 322 ms | 1.5% |
| Expressive | spatial slow | 0.8 | 200 | 0.2 | 444 ms | 1.5% |
| Standard | spatial default | 0.9 | 700 | 0.1 | 237 ms | 0.2% |
| Standard | spatial slow | 0.9 | 300 | 0.1 | 363 ms | 0.2% |
| Both | effects (colour, alpha) | 1.0 | 800–3800 | 0 | 0.16–0.35 s | 0 |

- **Google's own words** (T11): expressive is "for prominent UI elements and hero interactions", and standard is "for utilitarian UI elements". Colour and alpha always take effects springs.
- **Apple** (T13): bounce 0.15 "doesn't feel very bouncy yet"; at 0.3 "you do start to feel some noticeable bounciness"; "be cautious about using values higher than around 0.4". Apple prefers to describe springs by damping and response, not duration: "We actually like to avoid using duration when we're describing elastic behaviors."
- **Motion** (T10): springs are set by `visualDuration` and `bounce`, with a default bounce of 0.25 and a range of −1 to 1. Negative bounce is overdamped and "still arrives at the same time".
- **CSS** (T15, T16): `linear()` approximates springs. Comeau found about 25 stops with percentages enough, and "no framerate difference". He recommends wrapping it in `@supports (animation-timing-function: linear(0, 1))` with a `cubic-bezier` fallback. The Pi's Chromium 156 supports it, so the fallback is unnecessary.
- **Is `linear()` composited?** In Chromium, `gfx` has a `LinearTimingFunction` built from `LinearEasingPoint`s. Blink's compositor-eligibility code does not reject any easing type: it passes `timing_function->CloneToCC()` through (T19, [code]). So nothing *rejects* `linear()` off the main thread. I did not read the CSS-to-cc conversion, so it is not proven; one Pi trace settles it.
- **Signage reading [J].** The phone durations (222–444 ms) are too fast at 2–6 m. The *damping ratios* carry over, and they encode a rule the first report should adopt explicitly: **small things bounce more, big things bounce less.** A badge or price stamp may take ζ 0.6–0.65. A hero product takes ζ 0.75–0.8. Text takes ζ ≥ 0.9 or no spring.

### 3.5 Anticipation and follow-through on a screen nobody touches

- eBay: "We create this sense of anticipation by easing out of a move before the coming action"; it "works best with large moves and isn't always necessary for smaller ones" (T4).
- On signage the useful forms are [J]:
  - **Staging anticipation:** a ground shape, rule or glow arrives a half-beat before the thing it frames. The eye goes there first.
  - **A wind-up only on the payoff:** the price block dips 1vmin and scales to 0.97 for 120 ms, then stamps. One such wind-up per spot, at most.
  - **Follow-through as a second element:** after the stamp, an underline draws or a burst ring scales out and fades. The main element stays put and a dependant reacts 80–120 ms later. This keeps text from overshooting, which the first report forbids, but the moment still lands.

### 3.6 Holds and accents

- **Holds.** *Don't Blink* ends crescendos with "a sudden stop" in "minimal whitespace", which is "refreshingly… funny" (T6). A hold is a designed beat, not dead time.
- **How long to hold.**
  - School of Motion's lower-thirds advice is 3–6 s, and to "read the information twice before pulling it off screen" (T8).
  - eBay: "Leave the lower third on for a comfortable read, then fade it out" (T4).
  - Both match the first report's 3 s minimum hold.
- **Accents.** The first report allows one accent per 5 s of hold. Motion graphics adds a timing rule: **an accent lands on a beat of the template's tempo**, and it is the only thing moving when it does [J].

### 3.7 Rhythm and an implied beat

- **The formula.** Frames per beat = fps × 60 ÷ BPM. At 60 fps, 120 BPM gives 30 frames (500 ms), 100 BPM gives 36 (600 ms) and 90 BPM gives 40 (667 ms) [S, T25; calc].
- **Animators' practice.** Animate exactly to the beat, then "shift it a few frames" [S].
- **DIA.** Moving design is broken "down into time signatures, rhythmic patterns and progressions", like "a musician composing a track". The Squarespace motion follows "the rhythmic cadence of how we say 'Square' 'Space'" (T2).
- **GitHub.** "Establish rhythm and timing accordingly… Be quick, but legible." Also "Create rhythm and maintain interest without competing with the message." (T3)
- **Applying it to a silent screen [J]:**
  1. Each look gets a tempo token, `--sf-beat`. These values are proposals:
     - Pop: 500 ms (120 BPM)
     - Night and Corporate: 600 ms (100 BPM)
     - Poster: 750 ms (80 BPM)
  2. **Land hits on beats, not starts.** With expo or quint-out, 90% of the move is done at about a third of its duration [calc]. So `start = beat·n − 0.33·duration`. For springs, land the *peak*.
  3. Within a group, offset by a quarter or half beat (125–250 ms at 120 BPM). Never use a constant you made up.
  4. Leave one beat empty before the payoff. A rest is rhythm.
  5. Snap the exit start and the hold accent to the grid too.
- **Cost.** None at play time; it is just delays.

### 3.8 "60–30–10" of motion: one hero, supporting moves, details

Neither of these is a named industry rule; it is the brief's phrase and a useful budget [J]. Measure "motion energy" roughly as travel × area × liveliness:

| Share | What | How it moves |
| --- | --- | --- |
| About 60% | **One hero move** | The largest travel, the longest visible time, and the one lively spring or the stamp |
| About 30% | **Supporting moves** | Headline and copy: mask reveals or short rises, snap-and-settle, no bounce |
| About 10% | **Details** | Badge, legal, rules: tiny travel, quick, or simply cut on |

This matches:
- Material 1's "clear focal point" (first report)
- eBay's "never taking emphasis away from the products or imagery" (T4)
- Atlassian's "Lead with one clear focal point" (T18, from a summary of that page)
- Lasseter's "one thing exaggerated" (first report)

A spot where two elements both have the lively spring and big travel has two heroes and no hierarchy.

### 3.9 Contrast in speed

- *Don't Blink* uses "time as a character": it slows for one sequence and stops dead after a crescendo (T6).
- Studio Output: easing and duration set tone, so Dave's motion is "quick, almost amateur" and Cuckoo's is "smooth and effortless" (T22).
- In a template [J]: a slow, heavy hero (visible for 700–900 ms), snappy type (visible for 150–250 ms) and a *fastest* payoff (a stamp settling in 300–450 ms). The ratio between the slowest and fastest visible moves should be at least 3:1. If every visible duration sits within ±30% of the others, it reads as PowerPoint.

### 3.10 Directional consistency

- GitHub's transitions are a closed set: "Container transform, Container masking, Lateral, Enter and exit, and Simple ease" (T3).
- Fluent: "For most scenarios, a staggered animation is preferred… use short offsets" (T18).
- Rules [J]:
  - **One axis per role.** Type rises (or reveals upward in its mask). Products arrive from their own side or from below. Rules draw on the reading axis.
  - **Exits go the way the story flows:** up and out, or continuing the entrance direction ("pass-through"). Never back where the element came from, unless the look is deliberately "reversible".
  - **Origin-aware.** Elements grow from where they are anchored. Kowalski's example is `transform-origin` on a dropdown (T14); Vercel's rule is "Correct transform origin" (T18). A price stamp scales from its centre; a badge pinned to a product's corner grows from that corner.

### 3.11 Entrance and exit asymmetry

- Every source agrees exits are faster and smaller:
  - Atlassian: "Make exit motion faster than entrances" (T18, summary)
  - Comeau: the enter is "quick and snappy", the exit "a bit more relaxed" for hover; ease-in for leaving (T15)
  - the first report's M1 and Carbon sources
- Broadcast lower thirds often animate off as one unit or with a simple fade: "In some cases, a simple fade in and out is the best approach" (T8).
- [J] An exit should be **one gesture for the whole composition**: all text lines mask down together in 300–400 ms, and the hero drops or fades 60 ms later. It should not replay every entrance stagger in reverse, which looks like rewinding a slide.

---

## 4. Pattern catalogue

Each entry gives what it looks like, why it works, a CSS sketch (transform and opacity only), its **Pi cost** and its **signage fit**.

Pi cost key:
- **Low:** under the cost of today's kit, by the measured rules
- **Medium:** plausible but unmeasured; prototype and run `device/pi/isolate.py`
- **High:** measured or known to be expensive

### 4.1 Line mask reveal ("rise from behind an edge")

- **Looks like.** Each line of the headline slides up into place from an invisible baseline, a quarter-beat apart. There is no fade; the lines are simply revealed.
- **Why it works.** The text visibly comes from somewhere, and it is fully opaque the whole time, so it never looks ghostly. The clip edge gives an implied structure (a grid line). GitHub calls it "evergreen" (T3); SplitText's `mask` option exists for it (T9).

```css
.mask { display: block; overflow: hidden;            /* axis-aligned, no border-radius */
        padding-block: 0.08em 0.16em; margin-block: -0.08em -0.16em; } /* room for accents and descenders */
.mask > .line { display: block; will-change: transform;
        animation: line-up var(--dur, 700ms) var(--ease-quint-out, cubic-bezier(0.22, 1, 0.36, 1)) both;
        animation-delay: var(--at); }
@keyframes line-up { from { transform: translateY(105%); } }
```

- **Splitting lines.** After `fitWords` and the size steps in `prepare`, wrap words in spans, group them by `offsetTop`, and rewrap each line. Re-split on every `init`: the SDK restores the document on `reset`, so this stays idempotent. GSAP's SplitText is not needed. GSAP tweens run on the main thread through rAF, and the spec forbids rAF loops [spec]. Borrow its pattern, not the library [J].
- **Pi cost.** **Medium.** A translating, unrotated child inside an axis-aligned `overflow: hidden` should be a plain clip rect on the compositor [J]. But:
  - the spec says Night's *clipped* caption had the highest fade drops on Info frame [spec]
  - a rounded clip needs a mask layer
  - each line is a layer, and 3–4 lines are fine against the cap of 50

  Never rotate a masked line: GSAP's `rotationX: -100` line flip would be an offscreen pass every frame [spec, rotation rule].
- **Signage fit.** **Excellent** for headlines and the payoff text. At 2–6 m, the rise of a whole line is visible where a 16 px rise is not.
- **Contract.** `motionContract` reads opacity × scale for "unseen". A line clipped out at opacity 1 may read as a long move rather than an entrance from unseen. The contract has to treat "outside its clipping ancestor" as unseen, and allow travel of 100% of the line's own height.

### 4.2 Word-by-word cut (beat cuts)

- **Looks like.** A short headline appears one word at a time, each word *cut* on (no tween), on the beat. "BUY · ANY · TWO."
- **Why it works.** *Don't Blink* pioneered "the one-at-a-time animation that conveys a sense of urgency and excitement" at 5–7 frames per word (T6). eBay: energetic headlines cut "word by word… vary the timing to emphasize certain words" (T4). A cut is the most decisive thing a screen can do, and rhythm needs edges.
- **CSS.** `@keyframes on { from { opacity: 0 } to { opacity: 1 } }` with `animation-timing-function: steps(1, jump-start)` and 1 ms duration per word. The contract already treats this as a cut: "a change in a millisecond or none is a cut".
- **Pi cost.** **Lowest of all.** Opacity steps on small layers.
- **Signage fit.** **Good for 2–5 words, at signage pace.** Use a beat or half-beat per word (250–500 ms), not *Don't Blink*'s 200 ms: a passer-by needs time to find the text. Under WCAG 2.3.1, each word changes once, so it passes. Never cut whole-screen colour fields this fast. Best for Pop.

### 4.3 Split-text stagger by character

- **Looks like.** Letters cascade in, each slightly after the last.
- **Why designers use it.** It's energetic and shows off a typeface. It's ubiquitous in 2020s web heroes and on Awwwards.
- **CSS.** A span per character with `--i`; `animation-delay: calc(var(--at) + var(--i) * 25ms)`.
- **Pi cost.** **Medium to High.** One layer per character (the kit sets `will-change` per animated element). A 20-character headline uses 40% of the 50-element cap. Without `will-change`, Chrome may raster on the main thread.
- **Signage fit.** **Poor** [J]. A word is unreadable until its last letter lands, and per-letter motion at distance blurs into shimmer. Use lines or words instead. At most, one short display word in Pop (≤ 6 letters).

### 4.4 Stamp or slam (the payoff)

- **Looks like.** The price lands from about 135% scale to 100% in about 300 ms, with a slight squash below 100%, and stops dead. A ring or underline reacts a beat-fraction later.
- **Why it works.** It is the fastest move in the spot, landing in stillness: contrast in speed (§3.9) and staging. It mimics a physical rubber stamp, a retail idiom.

```css
/* d 0.45 s, bounce 0.35 (ζ 0.65): overshoot 6.8% of travel at 296 ms, settles (0.2%) at 702 ms  [calc] */
--sf-spring-stamp: linear(0, 0.008 1.3%, 0.030 2.7%, 0.069 4.2%, 0.120 5.7%, 0.172 7.0%, 0.236 8.5%, 0.498 14.2%,
  0.615 16.8%, 0.721 19.5%, 0.812 22.2%, 0.888 24.8%, 0.948 27.5%, 0.994 30.2%, 1.029 33.0%, 1.047 35.2%,
  1.059 37.5%, 1.066 40.0%, 1.068 42.8%, 1.059 48.2%, 1.016 62.8%, 1.002 70.7%, 0.996 81.5%, 1);
.price { animation: stamp 702ms var(--sf-spring-stamp) both, appear 120ms linear both;
         animation-delay: var(--at); transform-origin: 50% 55%; }
@keyframes stamp { from { transform: scale(1.35); } }   /* 1.35 → 0.976 → 1 */
.price-ring { animation: ring 500ms cubic-bezier(0.22, 1, 0.36, 1) both, ring-fade 500ms linear both;
              animation-delay: calc(var(--at) + 100ms); }
@keyframes ring { from { transform: scale(0.9); } to { transform: scale(1.25); } }
@keyframes ring-fade { 0% { opacity: 0; } 15% { opacity: 0.6; } 100% { opacity: 0; } }
```

- **Pi cost.** **Low to Medium.** Scale on one modest layer.
  - The text is soft while scaled. With `will-change: transform`, Chrome rasters the layer at one scale and stretches it during the animation; it may re-raster when it ends [J; known Chromium behaviour, not measured here]. Starting large and settling to 1 is the better direction: the soft frames are the fast ones.
  - The ring is a gradient border, rasterized once.
- **Signage fit.** **Excellent.** It is the retail idiom.
  - It is a single, bounded overshoot. The first report's limits allow a scale peak of 1.06 for the payoff, and this curve goes 1.35 → 0.976, so the limits need a "settles from above" case: a dip below 1 of at most 3%.
  - The ring's opacity goes up and down once (one flash pair). That passes 2.3.1 because it is one change in that second.

### 4.5 Odometer or slot roll for numbers

- **Looks like.** The digits of a price or count roll vertically into place, each column landing slightly after the one to its left.
- **Why it works.** A number seems to "arrive at" its value. Scoreboards and data graphics use it. It is transform-only.
- **CSS.** Each digit is a mask (as in §4.1) holding a column of digits, `0…9` then the target, translated by `−k × 1em` on quint-out. Columns are staggered right to left or left to right by a quarter-beat.
- **Pi cost.** **Low to Medium.** It's a mask clip again. Each column is one small layer.
- **Signage fit.** **Good for prices, countdowns and statistics.** Keep the roll short (land within about 800 ms) and land it on the beat. Under reduced motion it is the static number. The contract would read it as a long move (§4.1).

### 4.6 Hero arc entrance (product "swing")

- **Looks like.** A product rises from below on a curved path, not a straight line, and settles with a tiny overshoot.
- **Why it works.** Arcs are a Lasseter principle (first report). An object that rises and leans reads as having weight.
- **CSS.** Use separate X and Y curves. Put Y on the hero spring and X on quart-out, either with the separate `translate` property and a wrapper, or with nested wrappers. **Drop the rotation** [spec].

```css
.hero-x { animation: hx 1000ms cubic-bezier(0.25, 1, 0.5, 1) both; animation-delay: var(--at); }
.hero-y { animation: hy 1229ms var(--sf-spring-lively) both; animation-delay: var(--at); }
@keyframes hx { from { transform: translateX(-8vmin); } }
@keyframes hy { from { transform: translateY(18vmin); } }
```

- **Pi cost.**
  - **Low to Medium without rotation**: two nested layers of product size.
  - **High risk with rotation**: "A rotated element that moves, inside any clip (the template's own frame is one), costs the GPU an offscreen pass of its whole area every frame" [spec]. The first report's 6–8° swing does exactly that. If it is kept, it needs a Pi measurement first, limited to the ≈1.2 s entrance.
- **Signage fit.** **Good.** Most of the "weight" comes from the arc and the spring, not the tilt [J].

### 4.7 Depth stagger ("parallax-lite" on entrance only)

- **Looks like.** The ground, the product, the product's shadow and the type arrive from slightly different distances and settle at slightly different times. The composition seems to have depth. Nothing drifts at different speeds afterwards.
- **Why it works.** Depth cues from layered offsets, without the sustained multi-speed motion that WebKit lists as a vestibular trigger (first report S10).
- **CSS.** The same direction for every layer, with travel scaled by "depth": background 2vmin, product 12vmin, type 6vmin. Delays are staggered by quarter-beats.
- **Pi cost.** **Low.** The layers exist already.
- **Signage fit.** **Good.** Keep every layer moving the *same* direction, and stop all of them by the hold.

### 4.8 Ambient loop backgrounds (gradient or blob drift)

- **Looks like.** Soft colour fields drift slowly behind the content: the "mesh gradient" look made popular by Stripe [S].
- **Why it works.** The screen stays alive during the hold without competing with the text.
- **CSS.** Two or three large radial-gradient layers, each translating 1–3vmin one way over the whole play (as `lk-drift` does), or one slow back-and-forth with `animation-direction: alternate`. Never animate the gradient itself, which repaints.
- **Pi cost.** **Medium to High in portrait.** A full-screen layer drifting in portrait took the test template over 1% dropped frames, so `lk-drift` is off in portrait [spec]. Every extra full-screen layer adds fill cost.
- **Signage fit.** **Fine in landscape, one direction only.** Pentagram's TwelveLabs rule is "No idle loops" (T5). The test: an ambient loop must be invisible to someone reading the text.

### 4.9 Grain and texture

- **Looks like.** Film grain or paper texture over the frame. Static, or boiling at 8–12 fps.
- **Why it's used.** It counters the sterile, too-perfect digital look. It's a 2024–26 trend [W].
- **CSS.**
  - **Static:** a small noise PNG as a repeating background, `mix-blend-mode` off and a low-alpha bake. It's rasterized once.
  - **Animated:** a full-screen tile layer jumping to random offsets with `steps()`, using the spec's particle-tile pattern.
- **Pi cost.**
  - **Static: Low.** It's drawn once.
  - **Animated: Medium to High.** It's a full-screen layer composited every frame, on top of everything. Using `mix-blend-mode` or `filter` makes it worse [spec, filter rule].
- **Signage fit.** **Static only.** At 2–6 m, grain is hardly visible, and boiling grain is noise on a screen meant to be read.

### 4.10 Morphing, liquid and elastic shapes

- **Looks like.** Blobs that change shape, and elastic "jelly" squash on landing.
- **Why it's used.** Playful, organic, a 2020s brand language [W].
- **CSS.** A true path morph (`d:` or SVG SMIL) is a paint every frame: **not allowed**. The transform-only fake: a blob made of 2–3 overlapping circles that each scale or translate a little, or one shape with a non-uniform `scale(1.04, 0.96)` squash on landing.
- **Pi cost.** **Low** for the fake. **High** for path morphs, which repaint on the main thread [J].
- **Signage fit.** **One squash at most, on the stamp.** Elastic on everything is §5's "bounce everything".

### 4.11 Bold editorial or "Swiss" composition in motion

- **Looks like.** A strict grid, huge type, hard cuts and rules that draw, with sparing colour (black and white with one accent). Elements move on grid lines and stop exactly on them.
- **Why it works.** Structure *is* the motion. Paone: "typographic rigor and the procedural logic" kept Squarespace's system unchanged for "nearly eight years" (T1).
- **CSS.** Rules drawn with `scaleX` from 0 (`lk-draw`), mask reveals (§4.1), cuts (§4.2), snap-and-settle quint-out, and no springs.
- **Pi cost.** **Low.**
- **Signage fit.** **Excellent**, and the most timeless direction. It is Poster's natural character.

### 4.12 Brutalist or "raw" motion

- **Looks like.** Abrupt cuts, linear moves, deliberately "wrong" timing, raw type collisions.
- **Why it's used.** It reads as authentic and anti-corporate. Studio Output's "quick, almost amateur" Dave is a mild case (T22).
- **Signage fit.** **Poor as a default** [J]. It needs a viewer who is looking. A passer-by reads it as a glitch. Keep at most "hard cuts on the beat", which §4.2 already covers.

### 4.13 Product hero shot (hold and turn)

- **Looks like.** In product films: a slow push-in on the product, a light sweep across it and a slow rotation.
- **What carries over.**
  - A slow push-in (scale 1 → 1.04 over the hold, `lk-drift`).
  - **A sheen:** a narrow, angled gradient band translated across the product *once*, clipped to the product's box. The angle is drawn into the band image, not rotated [spec].
- **Pi cost.** Push-in: **Low** in landscape, measured as costly in portrait [spec]. Sheen: **Medium**, because it's another clipped, moving layer. Measure it.
- **Signage fit.** **Good as the single hold accent.** No 3D turn; that needs video.

### 4.14 Ticker: crawl vs flip

- **Looks like.**
  - A **crawl** scrolls text continuously, as today's `lk-crawl` does.
  - A **flip** holds one item, then the next item replaces it with a short vertical mask move.
- **Why flips.** ESPN switched BottomLine from scrolling to "flips" in 2018 and went to two lines. The reasons reported: the frustration of catching the end of a story and waiting for it to come round again, and the emphasis on readable text (T20; the rationale is [S]).
- **CSS.** Each item is a line inside a mask (§4.1). Each item's keyframes are in → hold → out, with delays `i × (hold + 2·move)`. This is one finite animation per item, not a loop, so it stays within the contract. If the list repeats within a play, it becomes a loop that `loops` must name.
- **Pi cost.** **Low.** It's the mask cost, one strip.
- **Signage fit.** **Better than a crawl at distance** [J]: no tracking needed, and each item gets a full read (about 1 s plus a third of a second per word, per the first report's reading rule). Keep the crawl for long, low-priority headlines. Offer flip as the default for scores, prices and short facts.

### 4.15 Variable-font and kinetic-identity type

- **Looks like.** Letterforms change weight or width as they move, as in DIA's identity work and Pentagram's MotoGP.
- **Why it works.** "The letterform is the smallest unit of a kinetic system" (T1).
- **CSS.** `font-variation-settings` animation re-lays out and repaints text every frame: **not allowed on the Pi** [J; it isn't transform or opacity]. The fake: a cross-fade between two weights of the same line, about 200 ms, or `scaleX` on a whole word for a squeeze.
- **Signage fit.** **Fake only, and only for the logo or one word.**

### 4.16 Wipes and transitions

- **Looks like.** A colour block sweeps across and reveals the next state.
- **CSS.** A solid panel translating across (transform), not `clip-path`, which the spec forbids.
- **Pi cost.** **Medium**, because the panel is full-screen.
- **Signage fit.** **Rarely** [J]. The player owns transitions between spots (crossfade or cut, [spec]). Inside a spot, one wipe can open a "chapter", as in news. A wipe on every element is §5.

### 4.17 3D-feel (card flips, perspective tilts)

- **Looks like.** Cards flip or tilt toward the viewer.
- **Pi cost.** **High.** `rotateX` and `rotateY` are rotations, so a moving element inside a clip gets an offscreen pass [spec]. WebKit also lists "dimensionality or plane shifting" as a vestibular trigger (first report S10).
- **Signage fit.** **Avoid.** Fake depth with scale and shadow gradients (§4.7).

### 4.18 Rule draw and underline follow-through

- **Looks like.** A rule or underline draws from the start side after the text lands.
- **CSS.** `lk-draw`: `scaleX` from 0 with `transform-origin: left` (right in RTL), on quint-out.
- **Pi cost.** **Low.**
- **Signage fit.** **Excellent** as the follow-through of a headline or price (§3.5).

---

## 5. What looks cheap or dated, and why

| Tell | Why it reads as cheap | Source |
| --- | --- | --- |
| **Fly-in from off-screen on ease-in-out**, everything from the same edge | It accelerates *into* place (no snap), travels the whole screen and looks like a slide transition. Ease-in-out is for on-screen to on-screen moves. | §3.3; Comeau on ease-in (T15) |
| **Every element enters the same way** | No hierarchy and no focal point; the eye is told everything matters equally | First report; eBay "Complementary" (T4) |
| **Opacity-led entrances** (fade with a tiny rise) | Ghosting: half-transparent text, nothing comes from anywhere. The curve's front-loading means the rise is invisible (§3.3). | [calc]; M3 effects vs spatial (T11) |
| **Uniform stagger** | Mechanical, like a list builder. Nothing is emphasised. | GSAP and Motion stagger ease (T9, T10); eBay "vary the timing" (T4) |
| **Bounce or elastic on everything** | The exaggeration loses meaning; it looks like a template pack | GitHub: "No slapping, rolling, or bouncing" (T3); Apple's caution above 0.4 (T13); Lasseter (first report) |
| **Spins and full rotations** | Gimmick; a vestibular trigger; on the Pi, an offscreen pass | GitHub "rolling" (T3); WebKit (first report); [spec] |
| **Wipes as the default transition** | Broadcast-template look of the 2000s; it repeats the same device | [J] |
| **Letter-by-letter typing on long copy** | Unreadable until finished; slow; dated | §4.3 [J] |
| **Idle loops on decoration** (pulsing icons, bobbing arrows) | They compete with the message; the screen looks restless | Pentagram: "No idle loops. No decorative transitions." (T5); GitHub "without competing with the message" (T3) |
| **Exit as the entrance played backwards** | It looks like rewinding | First report; §3.11 |
| **Durations all within ±30% of each other** | No contrast in speed, so no climax | §3.9; *Don't Blink* (T6) |
| **Constant motion with no hold** | Nothing can be read; there's no "stop" to make the next move land | *Don't Blink* "sudden stop" (T6); School of Motion "read the information twice" (T8) |
| **Zoom-blur, lens flares, bevels, drop-shadow pops** | Effects of a dated era, and filters cost on the Pi | [J]; [spec] filter rule |

Dropbox's line is the summary: "make the user smile with a wink, rather than throwing confetti in their face" (T18).

---

## 6. Gallery: what to watch

Each line says what to look for. A source not read for this report is marked.

**Type and rhythm**
- Apple, *Don't Blink* (Sept 2016 event recap, 107 s), via [Motionographer's analysis with clips](https://motionographer.com/2016/09/14/4-ways-dont-blink-is-a-masterclass-of-type-and-rhythm/): one word at a time, a crescendo then a dead stop, type animating its own meaning, one break into depth.
- [DIA](https://dia.tv/) (Squarespace, Pinterest, Mailchimp, Adidas London): kinetic identity systems. Watch how motion follows typographic structure and a rhythm (not read; the studio site is a reel).
- Paone, ["Time Is the Material"](https://mitchpaone.substack.com/p/time-is-the-material-from-motion): why systems outlast effects.
- eBay, [Typography in motion](https://playbook.ebay.com/foundations/motion/typography-in-motion): word-by-word cuts vs line-by-line, and lower-third holds. The clearest written type-motion rules found.
- Pentagram, [MotoGP](https://www.pentagram.com/work/motogp/story): a variable typeface built for motion, with moves that lean like riders through corners.

**Brand motion systems**
- GitHub, [Motion principles](https://brand.github.com/motion/principles): the five-transition vocabulary, the bounce ban and "masking reveal is evergreen".
- Pentagram, [TwelveLabs](https://pentagram.com/work/twelvelabs/story): "No idle loops. No decorative transitions."
- Dropbox, [Brand motion](https://brand.dropbox.com/motion): restraint ("a wink, rather than… confetti").
- Studio Output, [How to design a brand with motion](https://studio-output.com/guides/how-to-design-a-brand-with-motion): how easing and duration change tone.

**Physics and easing**
- Material 3 Expressive [tokens](https://raw.githubusercontent.com/androidx/androidx/androidx-main/compose/material3/material3/src/commonMain/kotlin/androidx/compose/material3/tokens/ExpressiveMotionTokens.kt): exact springs. Note the damping ratio of fast vs slow springs.
- Apple WWDC23 [Animate with springs](https://developer.apple.com/videos/play/wwdc2023/10158/): the bounce scale (0.15, 0.3, 0.4) demonstrated live.
- Apple WWDC18 [Designing Fluid Interfaces](https://developer.apple.com/videos/play/wwdc2018/803/): momentum, interruption, rubber-banding.
- Motion, [spring](https://motion.dev/docs/spring) and [stagger](https://motion.dev/docs/stagger): `visualDuration` and stagger `ease`.
- GSAP [Staggers](https://gsap.com/docs/v3/Staggers/) (the interactive demos of `from` and `ease`) and the [ease visualizer](https://gsap.com/docs/v3/Eases/): compare expo, quint and power2 side by side.
- [Linear easing generator](https://linear-easing-generator.netlify.app/) and [Easing Wizard](https://easingwizard.com/): make `linear()` springs (Easing Wizard is named by Comeau, not read).
- Josh Comeau, [Springs and Bounces in Native CSS](https://www.joshwcomeau.com/animation/linear-timing-function/): how many stops a spring needs.

**Web craft**
- GSAP [SplitText](https://gsap.com/docs/v3/Plugins/SplitText/): the masked line demo (`yPercent: 100`, `expo.out`, 0.6 s, 0.1 stagger). The reference look for §4.1.
- Emil Kowalski, [Great animations](https://emilkowal.ski/ui/great-animations): restraint, ease-out, and when *not* to animate.
- Vercel, [Web Interface Guidelines](https://vercel.com/design/guidelines): "Easing fits the subject", "Correct transform origin", "animate a wrapper instead of the text node".
- [Awwwards](https://www.awwwards.com/) "Sites of the Day" with GSAP: watch for line masks, numeric counters and stagger shapes. Ignore the scroll-driven work and per-character splits, which don't translate (not read).

**Broadcast**
- ESPN BottomLine 2018 redesign ([Wikipedia](https://en.wikipedia.org/wiki/ESPN_BottomLine)): flips instead of a crawl, two lines, no logos.
- School of Motion, [sports lower thirds](https://schoolofmotion.com/blog/sports-lower-thirds): 3–6 s holds; "read the information twice".
- CBS Sports Super Bowl LVIII package ([SVG talk page](https://www.sportsvideo.org/2024/04/10/viva-las-vegas-inside-the-design-of-cbs-sports-super-bowl-lviii-graphics-package/)): the video talk is the content (not watched).
- Sky Sports, BBC News 2023 and NBC Olympics: watch the on-air scorebugs and lower thirds for masked reveals, wipes used once per segment, and number rolls (no written source found).

**Studios to watch for craft, not trends** (reels; not read): Buck, ManvsMachine, Ordinary Folk, Koto (MassiveMusic's "visual effects into musical variables"), Gameday Creative (sports packages). Watch for:
- how few things move at once
- how long holds are
- where the single "hit" lands

**Tutorials** (not read for this report; named in the brief): Ben Marriott and Jordan Bergren on YouTube for the graph editor, overlap and offset. School of Motion's [graph editor](https://www.schoolofmotion.com/blog/graph-editor-after-effects) has the written version: "A burst of speed out and then an immediate stop."

---

## 7. Recommendations: refining or challenging the first report

Each item names the first-report section it changes.

1. **Add the line mask reveal as the default headline entrance (§4.2 role table).** The first report slides headlines from the start side 6–10vmin with a 300 ms fade. A mask reveal (rise 105% of the line's height inside an `overflow: hidden` line box, no opacity) is the established pattern for type and removes the fade entirely.
   - Poster and Night: mask reveal, line by line.
   - Pop: word-by-word beat cuts or a side slide.
   - Corporate: mask reveal with no other effect.

   *Needs:* `motionContract` to treat clipped-out as unseen and allow 105% of line height. Plus one Pi measurement of 3–4 masked lines with the photo drifting.

2. **Remove the entrance rotation from hero products (§4.2 "Swing in", §4.4) unless the Pi measures it clean.** The spec's rotation rule names exactly this case (a rotated, moving element inside the frame's clip) as an offscreen pass every frame. Get the arc from separate X and Y curves, as in §4.6 here. Keep the rotation only as direction A's experiment, measured first. The first report's direction C ("slide") is the safe baseline.

3. **Make the payoff the fastest move, not the slowest (§4.1 `--sf-spring-pop`, §4.4 timeline).** Replace the price's 0.9 s, bounce 0.30 spring (settling at 1.31 s) with a **stamp**: scale 1.35 → 1 on `--sf-spring-stamp` (d 0.45 s, bounce 0.35, settling at 0.70 s), plus a follow-through ring or underline 100 ms later. This gives the speed contrast (§3.9) and keeps text from moving sideways. Change the overshoot rule to allow a stamp that settles *from above*: a dip below 1 of at most 3%.

4. **Adopt M3 Expressive's "bounce by size" rule explicitly (§4.1, §4.7).**
   - Smallest elements (badge, sticker): ζ 0.6–0.65 (overshoot 7–9.5%)
   - Payoff stamp: ζ 0.65
   - Hero objects: ζ 0.75–0.85 (overshoot 0.6–2.8%)
   - Text: ζ ≥ 0.9 or no spring
   - Opacity: never

   This is Google's own split (T11) and matches the first report's numbers, so the change is that the rule is now stated.

5. **Specify roles by visible time, not nominal duration (§4.1 tokens).** Emphasized-decelerate covers 83% of its move in the first quarter of its time [calc]. Either:
   - keep it and say a 650 ms text entrance is about 160 ms of visible motion (fine for snappy type), **or**
   - give heroes `cubic-bezier(0.25, 1, 0.5, 1)` (quart-out) or a spring so their travel is seen.

   Do not give heroes and type the same curve at different durations and expect them to feel different: front-loading makes them alike.

6. **Put a beat grid under the beat template (§4.3).** Add `--sf-beat` per look (500, 600 and 750 ms are proposals). Land each beat's *arrival* (90% of the move) on a beat, stagger within groups on quarter-beats, leave one empty beat before the payoff, and put accents and the exit start on beats. The first report's 8 s C-store timeline snaps to a 500 ms grid by moving each hit 300 ms at most (its price spring already peaks at 2.53 s):
   - hero lands at 1.0
   - message lands at 1.5–2.0
   - one beat of rest
   - payoff hits at 2.5
   - badge at 3.0
   - legal at 3.5
   - accent at 5.5
   - exit starts at 7.5

7. **Replace the uniform 90–140 ms stagger with shaped staggers (§4.1 stagger).** Compute delays from an ease in `main.ts` (§3.2). Lists and product rows use an accelerating stagger. Headlines use an emphasis gap before the key word. The cost is zero.

8. **Make the exit one gesture (§4.6).** Instead of a 60 ms reverse-importance stagger of 450 ms exits, mask every text line down together (300–400 ms, ease-in), then fade and drop the hero 60 ms later. It's shorter and reads as one "cut to next". Keep the first report's rule that an exit is never the entrance reversed.

9. **Add the flip ticker beside the crawl (spec `lk-crawl`, unchanged in the first report).** For short items (prices, scores, departures) a flip holds each item still for a read. ESPN made that switch in 2018. The crawl stays for long headline streams.

10. **Pick one fashionable layer per look and make it swappable (new).**
    - Pop: word-by-word beat cuts plus the stamp
    - Poster: oversized mask-reveal type on a strict grid
    - Night: a single-direction gradient drift (landscape only)
    - Corporate: none

    Static grain may be added as a background asset to any look. Never animate it.

11. **Name what is forbidden and why, for template authors (spec Animation rules).** Add a short "looks cheap" list (§5) beside the performance rules. The current rules say what the Pi can afford, not what looks good, and the owner's complaint is the second.

### Pi measurements needed (in addition to the first report's §4.8)

1. Masked line reveal: 4 lines with `overflow: hidden` (square corners), each line its own layer, with `lk-drift` running. Landscape and portrait.
2. The stamp: scale 1.35 → 1 on one layer of about 20% of screen area, plus the ring. Check the text raster afterwards: is it sharp at rest?
3. Arc entrance with nested X and Y wrappers vs the separate `translate` property, with no rotation. Then the same with a 6° rotation, to price direction A.
4. Odometer: 4 digit columns in masks.
5. A flip ticker vs `lk-crawl`, under 1% in both orientations.
6. A trace confirming that a `linear()` transform animation runs on the compositor thread (Chromium has the type and Blink does not reject it, T19, but the CSS-to-cc path was not read).
