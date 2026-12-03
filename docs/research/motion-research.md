# Motion for SignForge templates: research for #706

**Question.** The owner says template motion feels like PowerPoint: everything moves alike, text fades instead of coming from somewhere, and nothing has rhythm or pacing. What do primary sources say good motion is, and what concrete motion system should SignForge templates (Pi 4, 1080p60, viewed from 2–6 m, spots 8–15 s) adopt?

**Short answer.** The current rule is the cause, as #706 says. It is a phone-UI motion system: Material 3's emphasized-decelerate curve, 400–650 ms, 110 ms stagger, 1.5vmin travel (16 px at 1080p) and no overshoot. Every source below says motion should vary by role and size, put one idea in front of the eye at a time, and run longer for larger moves and larger screens. At 16 px of travel and with opacity running as long as the move, a rise reads as a fade. Every role takes the same curve, so everything moves alike. Everything lands within 1.85 s, with the price first, so there is no build and no payoff. After that the screen is dead for 6 s.

The fix is four changes:

1. Roles get different distances, durations and curves. Opacity runs short and separately from the move.
2. A spot is built in beats: stage, hero, message, payoff, details, hold, exit.
3. Springs (as CSS `linear()`) and a bounded overshoot are allowed on spatial properties only, never on opacity and never on text.
4. The hold gets one restrained accent.

The flash limit and reduced motion stay as they are.

Everything numeric in the proposal is labelled either **[source]**, with its source, or **[proposal]**. A proposal number is my synthesis and must be tried in the #706 prototypes and measured on the Pi before it becomes a rule.

---

## 1. Sources

Read means I or a fetch agent read the primary page or document. Lines marked *secondary* or *failed* were not.

| # | Source | Used for | Status |
| --- | --- | --- | --- |
| S1 | John Lasseter, "Principles of Traditional Animation Applied to 3D Computer Animation", *Computer Graphics* 21:4 (SIGGRAPH 87), pp. 35–44. [UCI copy](https://www.ics.uci.edu/~fowlkes/class/ics162/exercises/lasseter.pdf); [ACM record](https://history.siggraph.org/?p=116057) | The animation principles: timing, anticipation, staging, overlap, slow in/out, arcs, exaggeration, secondary action | Read (full text) |
| S2 | Material Design 1, [Duration & easing](https://m1.material.io/motion/duration-easing.html), [Choreography](https://m1.material.io/motion/choreography.html), [Material motion](https://m1.material.io/motion/material-motion.html) | Durations by device size, enter vs exit, focal point, stagger, arcs | Read |
| S3 | Material 3 tokens, from material-web [`_md-sys-motion.scss`](https://raw.githubusercontent.com/material-components/material-web/main/tokens/versions/v0_192/_md-sys-motion.scss) | M3 duration and easing tokens | Read (generated token file) |
| S4 | Material Components Android, [Motion.md](https://github.com/material-components/material-components-android/blob/master/docs/theming/Motion.md) | M3 emphasized path, spring tokens, spatial vs effects | Read |
| S5 | Apple HIG, [Motion](https://developer.apple.com/design/human-interface-guidelines/motion) (read via its [JSON](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/motion.json)) | Purposeful, brief motion; make motion optional | Read |
| S6 | Apple SwiftUI [`Spring`](https://developer.apple.com/documentation/swiftui/spring) and presets; WWDC23 [Animate with springs](https://developer.apple.com/videos/play/wwdc2023/10158/) | Duration and bounce parameters, bounce amounts that feel bouncy, perceptual vs settling duration | Read (docs JSON and transcript) |
| S7 | IBM Carbon, [Motion overview](https://carbondesignsystem.com/elements/motion/overview/), [Choreography](https://carbondesignsystem.com/elements/motion/choreography/) | Productive vs expressive, duration tokens, curves, sequencing | Read |
| S8 | W3C, [CSS Easing Functions Level 2](https://www.w3.org/TR/css-easing-2/); Chrome, [Introducing linear()](https://developer.chrome.com/docs/css-ui/css-linear-easing-function); MDN [animation-timing-function](https://developer.mozilla.org/en-US/docs/Web/CSS/animation-timing-function), [translate](https://developer.mozilla.org/en-US/docs/Web/CSS/translate), [rotate](https://developer.mozilla.org/en-US/docs/Web/CSS/rotate), [scale](https://developer.mozilla.org/en-US/docs/Web/CSS/scale) | `linear()` for springs; overshoot in `cubic-bezier`; separate transform properties | Read |
| S9 | W3C, Understanding WCAG 2.2: [2.3.1 Three Flashes](https://www.w3.org/WAI/WCAG22/Understanding/three-flashes-or-below-threshold.html), [2.3.3 Animation from Interactions](https://www.w3.org/WAI/WCAG22/Understanding/animation-from-interactions.html), [2.2.2 Pause, Stop, Hide](https://www.w3.org/WAI/WCAG22/Understanding/pause-stop-hide.html) | Flash thresholds, vestibular triggers, the 5 s rule | Read |
| S10 | MDN, [prefers-reduced-motion](https://developer.mozilla.org/en-US/docs/Web/CSS/@media/prefers-reduced-motion); WebKit, [Responsive Design for Motion](https://webkit.org/blog/7551/responsive-design-for-motion/) (James Craig, 2017) | Vestibular trigger list, what to reduce | Read |
| S11 | Marc Brysbaert (2019), "How many words do we read per minute?", *J. Memory and Language* 109:104047, [doi](https://doi.org/10.1016/j.jml.2019.104047) | Reading rate | Read (abstract and text) |
| S12 | Netflix, [Timed Text Style Guide: General Requirements](https://partnerhelp.netflixstudios.com/hc/en-us/articles/215758617-Timed-Text-Style-Guide-General-Requirements) and [Subtitle Timing Guidelines](https://partnerhelp.netflixstudios.com/hc/en-us/articles/360051554394-Timed-Text-Style-Guide-Subtitle-Timing-Guidelines) | Minimum and maximum time text stays up | Read |
| S13 | FHWA guidance on off-premise changeable message signs ([archived memo](https://webarchive.library.unt.edu/web/20120916015839/http:/www.fhwa.dot.gov/realestate/offprmsgsnguid.htm)) | Dwell time per message on digital billboards | *Secondary*: the archive page came back empty, and the figures (4–10 s dwell, 8 s suggested, 1–4 s transitions) come from a search summary. Unverified. |
| S14 | Subtitle rate 160–180 wpm attributed to Ofcom and BBC ([BBC R&D blog, 2015](https://www.bbc.co.uk/rd/blog/2015-09-how-fast-should-subtitles-be)) | Reading rate for moving-image text | *Secondary*: bbc.co.uk refused the fetch and the Ofcom PDFs returned 403. Seen only in search summaries. |
| S15 | Lower-third practice, e.g. [BU video branding standards](https://www.bu.edu/brand/files/2019/06/bu-video-branding-standards.pdf) and practitioner blogs | How long broadcast captions stay up | *Secondary*: no network or EBU standard was found. Figures (3–6 s up, 2–4 s for short IDs) are practitioner guidance. |

**Failed**: m3.material.io and m2.material.io (client-rendered, title only), the Android TV motion page (404), the Ofcom flashing-images PDF (403) and bbc.co.uk (refused). The M3 facts come from the token sources S3 and S4 instead. I found no first-party motion guidance written for TV or signage. tvOS has "no additional considerations" in Apple's HIG (S5).

---

## 2. What the sources say

### 2.1 Principles (Lasseter, S1)

Lasseter restates the Disney principles for computer animation and says they "apply in the same way" there.

- **Timing.** Timing "gives meaning to movement… It reflects the weight and size of an object." Spend "enough time (but no more)" on the anticipation, the action and the reaction. With too little time, "the movement may be finished before the audience notices it, thus wasting the idea." *For us:* a heavy bottle and a line of fine print must not share a duration.
- **Anticipation.** It is "a device to catch the audience's eye, to prepare them for the next movement and lead them to expect it before it actually occurs", and it directs "the attention of the audience to the right part of the screen at the right moment." Without it, "many actions are abrupt, stiff and unnatural."
- **Staging.** Staging is "the presentation of an idea so it is completely and unmistakably clear… only one idea be seen by the audience at a time. If a lot of action is happening at once, the eye does not know where to look." Also: "In a still scene, the eye will be attracted to movement… The animator is saying, in effect, 'Look at this, now look at this, and now look at this.'" *For us:* this is the beat structure, and it is why one accent during a still hold works.
- **Follow-through and overlapping action.** "Actions very rarely come to a sudden and complete stop, but are generally carried past their termination point." "An action should never be brought to a complete stop before starting another action, and the second action should overlap the first." *For us:* the next beat starts while the last one settles, and a hero may carry slightly past its mark.
- **Slow in and out.** Bunch the inbetweens "closer to each extreme, with only one fleeting drawing halfway between… a very spirited result." *For us:* a strong decelerate such as emphasized-decelerate, and not ease-in-out.
- **Arcs.** "The visual path of action from one extreme to another is always described by an arc… much smoother and less stiff than a straight line." Material 1 says the same (S2).
- **Exaggeration.** "If just one thing is exaggerated in an otherwise lifelike scene, it will stick out", but "exaggerating everything in a scene can be equally unrealistic." *For us:* a bounce on everything is cheap. Bounce only the payoff.
- **Secondary action.** It is "always kept subordinate to the primary action. If it conflicts, becomes more interesting, or dominates in any way, it is either the wrong choice". *For us:* ambient motion during the hold must never compete with the text.

### 2.2 Design systems

**Material 1 (S2)**
- Durations: mobile transitions "typically occur over 300ms". Large full-screen transitions take 375 ms, entering elements 225 ms and leaving elements 195 ms. "Transitions that exceed 400ms may feel too slow" (phone context).
- "Durations on tablet should be about 30% longer than on mobile" (300 → 390 ms), and wearables about 30% shorter.
- "Use longer durations when objects need to travel large distances or have dramatic changes in surface area."
- "Objects leaving the screen may have shorter durations, as they require less attention."
- Choreography: "Maintain a clear focal point". "If only a single element will be present after the transition, that element should be the focal point… controlling all other elements." "Avoid creating scenes without focus." "Items shouldn't appear… all at once. It's overwhelming and eliminates a clear focus." Stagger "no more than 20ms apart", which is for list items in a phone UI. Movement goes "along an arc rather than in a straight line".

**Material 3 (S3, S4)**
- Duration tokens: short 50–200 ms, medium 250–400, long 450–600, extra-long 700, 800, 900 and 1000 ms.
- Easing tokens:
  - emphasized-decelerate `cubic-bezier(0.05, 0.7, 0.1, 1)`, for entering
  - emphasized-accelerate `cubic-bezier(0.3, 0, 0.8, 0.15)`, for exiting
  - standard `cubic-bezier(0.2, 0, 0, 1)`
  - emphasized, a two-segment path `M 0,0 C 0.05,0 0.133333,0.06 0.166666,0.4 C 0.208333,0.82 0.25,1 1,1`, the default for M3 motion that "begin[s] and end[s] on screen"
- "Duration should increase as the area/traversal of an animation increases."
- Springs come in two families:
  - **Spatial** springs, "used for animations that move something on screen", have damping 0.9: fast at stiffness 1400, default 700, slow 300.
  - **Effects** springs, for "color or opacity where the property's value should not be overshot", have damping 1: stiffness 3800, 1600 and 800.
  - Example: "a background's alpha shouldn't bounce or oscillate above 100%." Full-screen animations use the slow spring.
- **SignForge today is exactly M3's phone defaults**: the same two emphasized curves and long1–long4 durations.

**Apple (S5, S6)**
- HIG: "Add motion purposefully, supporting the experience without overshadowing it. Don't add motion for the sake of adding motion. Gratuitous or excessive animation can distract people and may make them feel… physically uncomfortable." "Make motion optional": motion must not be the only carrier of information.
- Springs are described by **duration**, a "perceptual duration, which defines the pace", and **bounce**. Apple's example `Spring(duration: 0.5, bounce: 0.3)` gives stiffness 157.9 and damping 17.6. That is stiffness = (2π/duration)² and damping ratio = 1 − bounce, which I checked numerically.
- WWDC23: "A bounce of 0 feels like a smooth, gradual change. A small bounce, like around 15%, doesn't feel very bouncy yet… for larger bounce values like 30%, you do start to feel some noticeable bounciness." Also: "be cautious about using values higher than around 0.4." And: "When you're not sure, use a spring with bounce 0."
- The *settling* duration is longer than the perceptual one, and "you shouldn't wait for the settling duration" before the next change. *For us:* start the next beat at the perceptual duration, overlapping the tail, which matches Lasseter's overlap.

**IBM Carbon (S7)**
- Two modes:
  - **Productive** "creates a sense of efficiency and responsiveness, while remaining subtle and out of the way."
  - **Expressive** "delivers enthusiastic, vibrant, and highly visible movement", for "occasional, important moments".
- Durations: 70, 110, 150, 240, 400 and 700 ms. The 700 ms token is for "background dimming".
- Curves:
  - expressive entrance `cubic-bezier(0, 0, 0.3, 1)` and exit `cubic-bezier(0.4, 0.14, 1, 1)`
  - productive entrance `cubic-bezier(0, 0, 0.38, 0.9)`
- "The larger the change in distance… or size… the longer the animation takes." Carbon uses "a non-linear duration scale".
- Sequence: shell, then body, then dynamic content, then primary action, then animated content. "Semantic consistency": the same meaning takes the same motion.
- *For us:* a promo spot is all "important moment". Signage is the expressive mode, and the current system is the productive one.

### 2.3 Durations at distance

No first-party source gives signage durations. What the sources do establish:

1. Duration grows with travel and area (S2, S4, S7).
2. Larger screens take about 30% longer than phones (S2).
3. Full-screen moves take the slowest spring or the longest token: 375 ms in M1, extra-long at 700–1000 ms in M3 (S2–S4).
4. Exits are shorter than entrances (S2).

A 55-inch panel at 3 m subtends about 23° across, close to a tablet at arm's length. But a sign's viewer is not attending to it. They are passing or queueing, and must notice the motion before they can follow it (S1, Timing: "finished before the audience notices it"). So hero moves belong at or past M3's extra-long range, and text one step shorter.

### 2.4 Pacing, reading and holds

- Adult silent reading averages **238 wpm for non-fiction** (Brysbaert, S11; oral reading 183 wpm). That is about 4 words a second for a focused reader of continuous text. A sign adds time to find the text and is read at a glance.
- Subtitles, the closest studied case of text on a screen at distance, are held to about **160–180 wpm** (S14, secondary). Netflix sets the minimum per event at "5/6 of a second" (20 frames) and "Subtitles which stay on-screen for around half a second after the end of dialogue allow more time for reading" (S12).
- Broadcast lower thirds stay up about 3–6 s (S15, secondary). FHWA suggests 8 s dwell per roadside digital-billboard message (S13, unverified).
- So the text of an 8 s spot should be complete and still for at least **3–4 s** **[proposal, from S11 and S14]**.

### 2.5 Easing in CSS

- `linear(<number> <percentage>…)` approximates any curve, springs included. "The output progress value is a real number in the range [-∞, ∞]", so overshoot is allowed (S8).
- Chrome shipped `linear()` in **113**. The Pi runs Chromium 156 (`docs/backend-plan.md`).
- `cubic-bezier` y values are unbounded too, so a single overshoot fits in one bezier. A spring's settle does not.
- The easing on a keyframe applies until the next keyframe (MDN). So a multi-keyframe "bounce" built from beziers is possible but harder to tune than `linear()`.
- `translate`, `rotate` and `scale` are separate properties: "Baseline widely available since August 2022" (S8). Each can take its own animation and easing, which is how to get an **arc**: an X move and a Y move on different curves.

### 2.6 Accessibility (S9, S10)

- **2.3.1 (Level A).** Nothing may flash "more than three times in any one second period" above the general or red flash threshold. A flash is "a pair of opposing changes in relative luminance of 10% or more… where the darker image is below 0.80." Analyse "at the largest scale at which a user may view the content". Signage is that case, since a large screen "takes up a larger part of the visual field".
- **2.3.3 (AAA)** covers motion triggered by interaction, which a sign has none of. Its vestibular reasoning still applies: "dizziness, nausea and headaches". It names parallax ("backgrounds move at a different rate to foregrounds") as a trigger.
- **2.2.2 Pause, Stop, Hide** requires a pause control for moving content that lasts more than 5 s and is "presented in parallel with other content". A full-screen spot is the only content on screen, and the page exempts an ad that fills the page. A crawl inside a spot that also holds other content is the closer case. It is unchanged here.
- **Vestibular triggers** (WebKit, S10):
  - "Scaling and Zooming" ("the illusion that the viewer is moving forward or backward")
  - "Spinning and Vortex Effects"
  - "Multi-Speed or Multi-Directional Movement" (parallax)
  - "Dimensionality or Plane Shifting"
  - "Peripheral Motion"
  MDN: "scaling or panning large objects can be vestibular motion triggers". WebKit adds "Don't Reduce Too Much".
- *For us:* large rotation, large zoom and opposed-direction layers are the risks. Small settles on objects smaller than the screen are not.

### 2.7 What reads as cheap or "PowerPoint"

Each item is drawn from the sources above.

1. **One motion for everything.** The same duration, curve and direction for every role (S1 Timing; S7 says motion follows meaning, and a product is not a line of fine print).
2. **Opacity carries the entrance.** The fade runs as long as a tiny move, so the element is half-transparent for most of its travel and seems to come from nowhere. M3 itself splits spatial from effects (S4).
3. **No focal point or order.** Everything arrives within about a second with equal weight (S2: "eliminates a clear focus"; S1: "the eye does not know where to look").
4. **The payoff first.** In C-store promo today the price starts at 0.1 s, before the products (0.45–0.75 s) and the headline (0.35–0.65 s). Nothing builds to it.
5. **Straight lines and symmetric ease-in-out**, rather than arcs and slow in/out (S1, S2).
6. **Dead holds**, or the opposite: loops on everything (S1 Secondary action; S5 "gratuitous").
7. **Bounce on everything, bounce on text, or several oscillations.** "Exaggerating everything… equally unrealistic" (S1). Use bounce above about 0.4 with caution (S6).
8. **Exits as reversed entrances.** The spec already avoids this.

---

## 3. Diagnosis: SignForge today

These are the rules from `docs/template-spec.md` (Looks, **Motion**) and C-store promo's `style.css` at 1.4.1:

- Every entrance:
  - uses emphasized-decelerate, 400–650 ms and 110 ms stagger
  - travels at most 1.5vmin (about 16 px at 1080p)
  - scales only between 0.94 and 1.04
  - never overshoots
  - never rotates (outside progress)
- Opacity and transform share one keyframe and one curve, so opacity takes the full 650 ms.
- C-store promo timeline (start → landed):

  | Element | Start | Landed |
  | --- | --- | --- |
  | price | 0.10 s | 0.75 s |
  | promo line | 0.35 s | 1.00 s |
  | centre product | 0.45 s | 1.10 s |
  | product name | 0.50 s | 1.15 s |
  | left product | 0.60 s | 1.25 s |
  | detail line | 0.65 s | 1.30 s |
  | right product | 0.75 s | 1.40 s |
  | badge | 1.00 s | 1.65 s |
  | legal | 1.20 s | 1.85 s |

  Then nothing moves until the 300 ms exit at 7.7 s of an 8 s spot. Products and text share `rise-in`.
- Result: eleven elements, one gesture and one beat, with the price first and a dead hold that fills 73% of the spot. That is the PowerPoint feeling exactly.

---

## 4. Proposed motion system

### 4.1 Tokens

**Durations [proposal].** These sit at and beyond M3 extra-long, per S2's tablet scaling and the S1/S7 rule that duration grows with size.

| Token | Value | Use |
| --- | --- | --- |
| `--sf-dur-fade` | 300 ms | Opacity of any entrance, run alongside its move |
| `--sf-dur-detail` | 450 ms | Small print, captions, icons |
| `--sf-dur-text` | 650 ms | Supporting text lines |
| `--sf-dur-headline` | 800 ms | Headline, the main line |
| `--sf-dur-hero` | 1000 ms | Hero object, perceptual duration (spring; settles about 1.25 s) |
| `--sf-dur-photo` | 1100 ms | A full-bleed photo's settle |
| `--sf-dur-exit` | 450 ms | Every exit (shorter than entering, S2) |
| `--sf-dur-accent` | 700 ms | The single accent during the hold |

**Stagger [proposal].** 20 ms (S2, S7) is a phone-list value. At a distance each arrival must read as its own.

- **Within a group** (the lines of one message, or the three products), 90–140 ms.
- **Between groups** (beats), start the next group when the previous one is about 70% through its perceptual duration. That is about 300–500 ms of overlap, so groups overlap (S1, Overlap) yet read in order (S1, Staging).

**Easings.** Opacity never uses a spring.

| Token | Value | From |
| --- | --- | --- |
| `--sf-ease-enter` | `cubic-bezier(0.05, 0.7, 0.1, 1)` | M3 emphasized-decelerate (S3), kept |
| `--sf-ease-exit` | `cubic-bezier(0.3, 0, 0.8, 0.15)` | M3 emphasized-accelerate (S3), kept |
| `--sf-ease-move` | `cubic-bezier(0.2, 0, 0, 1)` | M3 standard (S3), for mid-play moves and draws, kept |
| `--sf-ease-fade` | `cubic-bezier(0, 0, 0, 1)` | M3 standard-decelerate (S3), for entrance opacity |
| `--sf-spring-settle` | bounce 0.15 (overshoot 0.6%, invisible) | S6 "doesn't feel very bouncy yet": a heavy, natural landing |
| `--sf-spring-lively` | bounce 0.25 (overshoot 2.8%) | Hero objects |
| `--sf-spring-pop` | bounce 0.30 (overshoot 4.6%) | The payoff (price or badge) only. S6: 30% is "noticeable bounciness". |

The springs below were computed with Apple's parameters (stiffness = (2π/d)², ζ = 1 − bounce). Each was sampled to its 0.2% settle and simplified to within 0.0025, using `spring.py` beside this report. **The CSS `animation-duration` is the settle time**, not the perceptual duration.

```css
/* d 0.9 s, bounce 0.15: overshoot 0.63% at 854 ms; animation-duration 1154ms */
--sf-spring-settle: linear(0, 0.005 1.3%, 0.023 2.8%, 0.054 4.5%, 0.097 6.3%, 0.190 9.5%, 0.412 16.3%, 0.509 19.5%,
  0.607 23%, 0.689 26.3%, 0.755 29.5%, 0.814 32.8%, 0.861 36.2%, 0.901 39.7%, 0.936 43.7%, 0.964 48.2%, 0.983 53%,
  0.997 58.7%, 1.006 71.3%, 1);
/* d 1.0 s, bounce 0.25: overshoot 2.84% at 756 ms; animation-duration 1229ms */
--sf-spring-lively: linear(0, 0.006 1.5%, 0.026 3.2%, 0.058 4.8%, 0.106 6.8%, 0.211 10.3%, 0.446 17.3%, 0.553 20.7%,
  0.65 24%, 0.735 27.3%, 0.804 30.5%, 0.862 33.7%, 0.91 37%, 0.949 40.3%, 0.98 44%, 1.003 48%, 1.018 52.3%,
  1.027 57.3%, 1.027 66%, 1.009 86.8%, 1);
/* d 0.9 s, bounce 0.30: overshoot 4.60% at 629 ms; animation-duration 1311ms */
--sf-spring-pop: linear(0, 0.007 1.3%, 0.027 2.7%, 0.061 4.2%, 0.11 5.8%, 0.157 7.2%, 0.22 8.8%, 0.476 15%,
  0.587 17.8%, 0.693 20.8%, 0.78 23.7%, 0.848 26.3%, 0.908 29.2%, 0.957 32.2%, 0.993 35.2%, 1.017 38%, 1.033 41%,
  1.043 44.2%, 1.046 47.8%, 1.042 53.5%, 1.016 67.8%, 1.005 76.5%, 0.999 86.5%, 1);
```

For reference, bounce 0.4 overshoots 9.5% and dips back 0.9% under the target. That is past Apple's "be cautious" line, so this system does not use it.

**How a keyframe uses a spring.** Write the start state in `from`, leave the end implicit, and put the spring on the transform animation alone. Run opacity as a second animation on `--sf-ease-fade`, 300 ms. The element is then fully visible by the time it is about a third of the way there and is seen travelling: it comes from somewhere.

```css
.product { animation: product-in var(--sf-settle-hero, 1229ms) var(--sf-spring-lively) both,
                      appear 300ms var(--sf-ease-fade) both, product-out 450ms var(--sf-ease-exit) forwards;
           animation-delay: var(--at), var(--at), var(--out); }
@keyframes product-in { from { transform: translateY(18vmin) rotate(-6deg); } }
@keyframes appear { from { opacity: 0; } }
```

Two animations on one property (`transform`) do not combine; the later one wins. So an arc made of an X move and a Y move on different curves goes on either a wrapper and its child, or on the separate `translate` and `rotate` properties (S8).

### 4.2 Entrance styles by role [proposal]

Travel is measured in vmin, where 1vmin is 10.8 px at 1080p. Rotation turns about the element's foot (`transform-origin: 50% 100%`) and settles to 0°.

| Role | Entrance | Travel and turn | Transform easing | Overshoot |
| --- | --- | --- | --- | --- |
| Stage and background | Present at frame 0, or a 700 ms fade. Ambient drift for the whole play (as `lk-drift`). | none | — | none |
| Hero object (product, cut-out) | **Swing in**: rises from below or from its own side toward the centre on an arc, turning from up to 6° | 12–20vmin, or from just off-frame for an element at the edge; ≤ 8° | `--sf-spring-lively` (hero) | ≤ 3% of travel, ≤ 1° of turn |
| Full-bleed photo | Settle from 1.05 with a 300 ms fade, or a slide of the photo inside its own frame | scale 1.05 → 1 (≤ 1.06) | `--sf-ease-enter`, 1100 ms | none (large zoom is a vestibular trigger, S10) |
| Headline | **Slide on the reading axis**: from the start side (left for LTR, right for RTL), line by line, 110 ms apart | 6–10vmin | `--sf-ease-enter`, 800 ms | none (text never bounces) |
| Supporting text | Rise | 3–5vmin | `--sf-ease-enter`, 650 ms | none |
| Payoff (price, offer) | **Land**: rises and grows into place | 4–6vmin and scale from 0.8 | `--sf-spring-pop` | ≤ 5% of travel, scale peak ≤ 1.01 |
| Badge, sticker, burst | **Stamp**: grows from 0.5 with a turn that settles | scale 0.5 → 1 (peak ≤ 1.06), turn ≤ 12° | `--sf-spring-pop` | scale peak ≤ 1.06, turn ≤ 1.5° past 0 |
| Rule, bar | Drawn along its axis (scaleX 0 → 1) | full length | `--sf-ease-move`, 600 ms | none |
| Small print, legal | Rise and fade, last | 1–1.5vmin | `--sf-ease-enter`, 450 ms | none |
| Live data (clock, crawl) | Unchanged | — | — | — |

**Look character.** The kit's four looks keep the table in the spec. Each changes the *roles'* styles, not the beat. For example:

- **Pop** takes the stamp and the swing.
- **Poster** slides headlines larger and slower, with no bounce anywhere.
- **Night** uses settle springs and side slides.
- **Corporate** uses productive-feeling values at the short end of each range, with no spring past `--sf-spring-settle`.

Carbon's productive/expressive split (S7) is the model for that last one: Corporate is productive and Pop is expressive.

### 4.3 The beat template for an 8–15 s spot [proposal]

Here D is the spot's duration and t is time from play. The structure is S1's "Look at this, now look at this" with overlap, and S2's single focal path.

| Beat | Starts | What | Rule |
| --- | --- | --- | --- |
| B0 Stage | 0 | The ground and glow are present; ambient drift starts | Nothing to read yet |
| B1 Hero | 0.15–0.3 s | The hero objects, the largest first, 120 ms apart | The focal point: the eye goes to the biggest moving thing |
| B2 Message | when B1's first object is about 70% in (about 0.9 s) | The headline lines, 110 ms apart, then supporting text | Overlaps B1's settle |
| B3 Payoff | when B2's last line is about 70% in (about 1.9 s) | The price or offer, alone | **The only thing moving when it lands**, so the eye goes to it (S1 Staging) |
| B4 Details | about 0.5 s after B3 starts | Badge, then small print | Subordinate |
| Hold | from when B4 lands (≤ 3.5 s, or ≤ 40% of D if shorter) to D − 0.6 s | Everything still except ambient drift and **one accent** | Every line holds still ≥ 3 s before the exit, and the copy is up, from the first line landing to the exit, ≥ 1 s + (words ÷ 3) s, which is 180 wpm plus 1 s to find it |
| Accent | the middle of the hold, not before 1.5 s into it, ending ≥ 1.5 s before exit | One 700 ms nudge or sheen on the payoff | Once per 5 s of hold at most (so 15 s spots get two) |
| Exit | D − 0.6 s → D | Details, then message, then hero and payoff, 60 ms apart, 450 ms each | Ends exactly at D |

The entrance **does not stretch with D**. A 15 s spot's extra time goes to the hold, which gets a second accent or a second message beat. A 4 s spot (the minimum) compresses: durations at the low end of each range, 80 ms staggers, no accent, and the entrance done by 1.6 s.

### 4.4 Timeline: C-store promo, 8 s, landscape [proposal]

"Lands" is the perceptual end, when the element looks done. A spring's settling tail runs about 0.3 s longer, under what follows.

| t (s) | Element | Motion | Lands |
| --- | --- | --- | --- |
| 0.00 | Ground and glow | Present; the glow drifts 1.5vmin one way over the play | — |
| 0.20 | Centre product (tallest) | Swings up from 18vmin below with a −5° turn that settles; opacity in 300 ms; `--sf-spring-lively` | 1.20 |
| 0.32 | Left product | Swings in from the lower left (14vmin, −6°) on an arc: X on `--sf-ease-enter` 900 ms, Y on `--sf-spring-lively` | 1.30 |
| 0.44 | Right product | Mirror of the left (from the lower right, +6°) | 1.40 |
| 0.90 | Promo line, "Buy any 2" | Slides in from the left, 8vmin, 800 ms | 1.70 |
| 1.01 | Product name, "Sport Drinks" | Slides in from the left, 8vmin, 800 ms | 1.81 |
| 1.12 | Detail, "All flavours, 710 mL" | Rises 4vmin, 650 ms | 1.77 |
| 1.90 | **Price "2/$4"** | Lands from 5vmin below and 0.8 scale, `--sf-spring-pop`. Nothing else is moving now. | 2.80 |
| 2.40 | Points badge | Stamps in from scale 0.5 with a −10° turn, `--sf-spring-pop` | 3.30 |
| 2.90 | Legal line | Rises 1.2vmin and fades in, 450 ms | 3.35 |
| 3.35 → 7.40 | **Hold** (4 s). About 13 words need 1 + 13 ÷ 3 ≈ 5.3 s from the first line landing (1.70 s); they get 5.7 s, and the last line gets 4 s. | Text completely still. The glow and ground drift. The products may drift 1vmin up together, one way (ambient). | — |
| 5.20 | Accent | The price nudges once (scale 1 → 1.04 → 1, 700 ms, `--sf-ease-move`), or a light sheen crosses the badge once | 5.90 |
| 7.40 | Legal and detail | Exit: fade and lift 1vmin, 450 ms, `--sf-ease-exit` | — |
| 7.46 | Promo line and product name | Exit: fade and slide 3vmin toward where they came from | — |
| 7.52 | Products, badge, price | Exit: fade and drop 3vmin (products), shrink to 0.96 (price, badge) | ends 7.97–8.00 |

What this changes:

- The eye goes to the products first, then to the message, then to the price on its own.
- The price is the one moment with real bounce. The badge echoes it smaller.
- The hold is 4 s of still text with one re-catch.
- Every element still uses only `transform` and `opacity`.
- At most 9 elements animate at once, far under the cap of 50.

### 4.5 Ambient motion during the hold [proposal]

- **Allowed**:
  - The ground, a glow or a full-bleed photo drift one way, ≤ 1.5vmin or ≤ 1.04 scale over the whole play (the current rule and `lk-drift`).
  - A hero object may drift ≤ 1vmin, one way.
  - The live loops already allowed (crawl, ping, weather, the clock's burn-in drift).
- **One accent per 5 s of hold**, on the payoff or a badge only:
  - a single scale nudge (≤ 1.05, there and back, 600–800 ms), or
  - a single sheen (a gradient band translated across the element once).
  Lasseter: "In a still scene, the eye will be attracted to movement." The accent re-points a passer-by to the offer. It is secondary action and must stay subordinate (S1).
- **Never**:
  - text moving while it is being read
  - two layers drifting in opposite directions or at very different speeds (parallax, S9 and S10)
  - loops on decoration
  - a spin
  - anything that changes luminance three or more times a second

### 4.6 Exit [proposal]

- 450 ms on `--sf-ease-exit`.
- Order: least important first, the hero last, 60 ms apart. The exit ends at D.
- Travel ≤ 4vmin. No overshoot and no rotation. Each element's keyframes are its own (the current rule).
- It is shorter and smaller than the entrance because "objects leaving the screen… require less attention" (S2). It also must not fight the player's crossfade into the next spot.

### 4.7 Overshoot limits [proposal, from S4 and S6]

- **Opacity never overshoots** and never oscillates. This is M3's effects rule (S4), and it keeps 2.3.1 safe.
- **Text never overshoots.** At most `--sf-spring-settle` (0.6%, below perception) is allowed, to soften the landing.
- **Spatial overshoot**, on an entrance only:
  - one peak past the target, ≤ 5% of the element's travel and ≤ 1.5vmin
  - then any dip back past the target ≤ 0.5% of travel, and nothing after that
- **Scale**: peak ≤ 1.06 for a badge or the payoff, ≤ 1.01 for anything larger than a quarter of the screen.
- **Rotation**: on entrance only, ≤ 8° for a hero and ≤ 12° for a badge, overshooting 0° by ≤ 1.5°, settling at exactly 0. No rotation of anything wider than half the screen. Never a full turn (spinning is a vestibular trigger, S10).
- **Bounce budget**: bounce above 0.15 only on the hero group and the payoff, so at most two lively beats in a spot. Exaggerate one thing, not everything (S1).
- **Spring bounce ≤ 0.3** in this system. 0.4 is Apple's caution line (S6).

### 4.8 Accessibility and the Pi

- **The flash limit stays** (WCAG 2.3.1): opacity × smallest scale changes 3 times at most by ≥ 0.1 in any second. Every spring above changes scale by under 0.06 after its first rise, so it passes. The accent is one there-and-back, so it passes.
- **Reduced motion stays**: every element shows its final frame, and the crawl is one cut line. WebKit's "Don't Reduce Too Much" (S10) would allow plain fades under reduced motion. That is a possible later refinement, not part of #706.
- **2.2.2**: a full-screen spot is the only content. The 5 s pause rule exempts that case (S9).
- **Vestibular**: no full-screen zoom past 1.06, no parallax, no spin. Rotation stays small, settles within about 1 s, and only on objects. MDN names "scaling or panning large objects" as a trigger (S10), which is why the photo's settle is capped and the hero's travel is bounded.
- **Pi measurements needed before adopting** (`device/pi/isolate.py`, dropped frames in the entrance and over the play, both orientations):
  1. **Rotation while moving.** The spec measured a large rotated, moving field costing an offscreen pass every frame (weather rain, #96). Products are smaller and turn only during their ≈1.2 s entrance, but this must be measured.
  2. **`linear()` with about 20 stops on a compositor animation.** I believe Chromium's compositor runs `linear()` timing without falling back to the main thread, but I have not verified it on the Pi.
  3. Separate `translate` and `rotate` properties versus nested wrappers, for arcs.
  4. More overlap: up to 9 elements entering at once, against 4–5 today.

---

## 5. Changes to `docs/template-spec.md`

These are quoted from origin/master, **Looks → Motion**, unless noted. Each new rule is a proposal for after the owner picks a prototype (#706 step 3). The proposed wording follows the spec's plain style.

1. **Curves and timing**
   - *Now:* "an element arrives decelerating (`--lk-ease-in`, `cubic-bezier(0.05, 0.7, 0.1, 1)`) in 400 to 650 ms by role, 110 ms after the one before it in reading order, and leaves accelerating (`--lk-ease-out`, `cubic-bezier(0.3, 0, 0.8, 0.15)`) in 300 ms, on keyframes of its own, not its entrance reversed."
   - *New:* "A spot plays in beats: stage, hero, message, payoff, details, hold, exit (the beat table). Within a beat, elements start 90 to 140 ms apart in reading order. A beat starts when the one before it is about 70% in. An element's move takes its role's duration (450 ms for small print to 1000 ms for a hero object; the role table), on the emphasized decelerate curve or one of the kit's springs. Its opacity is a separate 300 ms fade on the standard decelerate curve, starting with the move. Every element leaves accelerating in 450 ms, the least important first, 60 ms apart, ending at `--sf-duration`, on keyframes of its own, not its entrance reversed."
2. **Travel, scale and overshoot**
   - *Now:* "It travels at most 1.5vmin in and 0.6vmin out, scales no further than 0.94 to 1.04, and never overshoots."
   - *New:* "An entrance travels as far as its role allows: 20vmin for a hero object (or from just off the frame), 10vmin for a headline, 5vmin for supporting text and the payoff, 1.5vmin for small print. An exit travels 4vmin at most. Scale runs from 0.5 (a badge) or 0.8 (the payoff) to 1, and a full-bleed photo settles from 1.06 at most. Only a hero object or a badge turns on entrance (8° and 12° at most), settling at 0°. A spatial value may overshoot once, by 5% of its travel and 1.5vmin at most, and turn back past its target by 0.5% at most; a scale peaks at 1.06 at most (1.01 for anything over a quarter of the screen). Opacity and text never overshoot. Only the hero group and the payoff use a spring livelier than `--lk-spring-settle`."
3. **What may animate.**
   - *Now:* "Only `transform` and `opacity` move: no clip-path or mask reveal, which the Pi has not measured."
   - *New:* the same, plus "The individual `translate`, `rotate` and `scale` properties count as `transform`." Add this only if the Pi measurement (§4.8, item 3) shows them composited.
4. **The kit table**
   - *Now:* "`lk-text`, 650 ms | rise…; `lk-fade`, 500 ms…; `lk-badge`, 400 ms | press in from 0.94…; `lk-photo`, 600 ms…"
   - *New:* the role table in §4.2, by look: Pop swings and stamps; Poster slides larger and slower with no spring; Night settles and slides from the side; Corporate takes the short end of each range with `--lk-spring-settle` at most. Add `lk-hero` and `lk-headline` classes, and the duration and easing tokens of §4.1 to `looks.css`.
5. **Outro**
   - *Now:* "Its outro ends as the spot ends (`calc(var(--sf-duration) - var(--lk-out))`): text, fades and badges fade as they lift 0.6vmin (`lk-leave`)…"
   - *New:* "…text, fades and badges fade as they lift or slide up to 4vmin toward where they came from, in 450 ms, the details first, then the message, then the hero and payoff, 60 ms apart."
6. **Kit-less templates**
   - *Now:* "Templates without the kit (…) write the same motion into their own keyframes: `--d-in` and `--d-out` hold the two curves, and `--out` starts the 300 ms exit before `--sf-duration`."
   - *New:* "…`--d-in`, `--d-out` and the springs hold the curves, and `--out` starts the 450 ms exit, staggered by role, before `--sf-duration`."
7. **`motionContract`: what fails**
   - *Now:* "It fails on a clip-path or mask animation, a rotation outside progress, a finite animation that runs more than once, a value that turns back on its way (an overshoot), through any number of keyframes, …"
   - *New:* "It fails on a clip-path or mask animation; a rotation outside progress, except an entrance turn of 12° at most that settles at 0°; a finite animation that runs more than once; an overshoot beyond the limits above (once, 5% of travel and 1.5vmin; a dip back of 0.5%; a scale of 1.06), or any overshoot of opacity, …". The contract also needs each entrance's travel checked against its role's limit, or against one global ceiling of 20vmin if roles are not marked.
8. **`motionContract`: moves mid-play**
   - *Now:* "anything else is a move mid-play, which takes the standard curve (`cubic-bezier(0.2, 0, 0, 1)`) and travels 1.5vmin at most, all of an element's mid-play moves together"
   - *New:* add "…; an accent is one there-and-back on an element `accents` selects (the payoff or a badge), a scale of 1.05 at most or a sheen crossing it once, no more than once per 5 s of play, and never in the last 1.5 s before the exit."
9. **`motionContract`: entrance window**
   - *Now:* "to rest from unseen, or from anywhere in the first 2 s (`INTRO_WINDOW_MS`), is an entrance"
   - *New:* raise `INTRO_WINDOW_MS` to 4 s (or 40% of the play if shorter), since the beat entrance runs to about 3.5 s.
10. **Hold time.** This is a new rule; nothing in the spec covers it. *New:* "Each line of text holds still for at least 3 s before the exit. From the first line landing to the exit, the copy is up for at least 1 s plus a third of a second per word: reading at 180 words a minute, with a second to find it from a distance. A spot whose default copy cannot meet this at its minimum duration raises `minMs`." At the 4 s minimum, C-store's default copy would not fit, which is why the 4 s case drops to short durations and no accent. Whether to raise `minMs` is the owner's call.
11. **Unchanged**:
    - **Alert**, Motion: "Emergency and warning arrive hard and quick (400 to 550 ms…)". An alert must start at once and is not a promo.
    - **News**, Motion: its story change is a separate, measured choreography (#476).
    - The flash rule, the loop rules, the reduced-motion rule, `lk-drift` in portrait, and the cap of about 50 elements animating at once.

---

## 6. What to try first (#706 steps 1–2)

1. **C-store promo, direction A** ("lively"): §4.4 as written, with hero `--sf-spring-lively`, price and badge `--sf-spring-pop`, and products turning ≤ 6°.
2. **Direction B** ("weighty, no bounce"): the same beats and distances, every spring replaced by `--sf-spring-settle`, and no turns. This tests whether distance and beats alone remove the PowerPoint feel. It also suits the Poster and Corporate looks.
3. **Direction C** ("slide"): the products slide in level from their own sides, 20vmin, on `--sf-ease-enter`, with no turn and no spring. This is the cheapest on the Pi.

Record each at 1080p60. Measure each on the Pi: dropped frames in the first 3.5 s, and over the play, in both orientations.
