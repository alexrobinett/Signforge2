# Motion in digital signage and DOOH: research for #706

**Question.** What do signage and DOOH sources say about motion: when it helps attention, recall and sales, when it hurts, how long a message needs, what leading platforms and media owners do, what looks cheap, and what a Pi-class player can afford? How does this refine or challenge the motion system in the first report (`motion-research.md`, in this folder)?

This report does not repeat the first one. That report took its rules from animation (Lasseter) and UI design systems (Material, Apple, Carbon). This one takes them from the signage and out-of-home trade, field studies and the players.

## Strength labels

Each claim carries one label.

| Label | Meaning |
| --- | --- |
| **Strong** | Peer-reviewed field or lab study, an official standard or regulator, or our own Pi measurement. Read at the primary source or its official abstract. |
| **Moderate** | Industry body, large vendor or media-owner study with a stated method (sample, design), or official vendor documentation. Read at the source. |
| **Weak** | Vendor blog, practitioner opinion, small or undisclosed method, or a sponsor's press summary. |
| **Unverified** | Seen only in a search summary or a secondary write-up; the primary was not reachable. |

---

## Executive summary

1. **Motion earns a look, and the gain is modest.** In the two largest DOOH tests, motion beat static on noticing and awareness, but by small margins. Lumen's eye-tracking work for JCDecaux, Clear Channel, APG and Exterion found full-motion digital 16–25% more likely to be seen than static paper for head-on contacts on roads, and *no* difference in malls and transit. Vistar's 7,513-person test found aided recall of +38% for static against +41% for full motion, and concluded that "the intensity of the animation is less important than the presence of motion itself." (Moderate.)
2. **The sales evidence is about having a screen with the right message, not about animation.** The best field study (237 experiments, 30 million shoppers, *Journal of Marketing* 2026) found in-store video ads raised purchase of the featured product by 8.1%, more so for emotional messages and with the screen near the product. An earlier field study found screens lifted sales in hypermarkets, did little in supermarkets, *hurt* sales in small convenience stores, and worked only when the message promoted price. (Strong.)
3. **Motion has a cost, and it falls on everything else on the screen.** Lab work on animated web content shows a moving item draws the eye and helps it be found, but leaves less attention for the other items and lowers liking for the page. Menu-board practitioners report the same: several moving items at once distract, and motion near prices slows ordering. (Strong for the lab finding; weak for the menu boards.)
4. **People ignore screens they expect to be ads.** In the "display blindness" study, what people expected to see predicted whether they looked. Conspicuity and colour ranked well above animation among the factors people named. (Moderate.)
5. **Viewers give a screen 1–4 seconds and arrive at random.** Eye tracking puts a typical out-of-home look at 1–2 s; camera analytics put average attention on indoor screens at about 3.5 s. Few viewers see a spot from its first frame. (Moderate.)
6. **The trade's own vocabulary is three motion levels:** static, subtle motion ("fades, partial motion, especially along the edges of a graphic, and slow movement") and full motion. Media owners set the level per site: roadside is static or subtle by law, and rail, malls and transit allow full motion. (Strong; DPAA/DSF/IAB/Geopath/OAAA primer and JCDecaux UK.)
7. **What looks good** is one moving thing that shows the product's truth (steam, fizz, a drip, a turning product or a logo in motion), a message complete early and held still, and a clean change between spots. **What looks cheap** is everything flying in, text that moves while you read it, bounce on everything, decorative motion too slight to notice, jerky motion, and the brand appearing only at the end. (Moderate to weak; consistent across sources.)
8. **Hardware sets hard limits.** BrightSign's own docs say native-4K animations "will not exceed 20 FPS", graphics memory shrinks with every layer, and bitmap animations are smooth only at a third of a 1080p canvas or less. Our Pi measurements say a rotated element that moves inside a clip costs a full offscreen pass every frame. (Strong.)

**For SignForge this confirms the first report's core:** beats, one focal motion at a time, the payoff alone, text that never moves while read, and bounce only on the payoff. **It challenges four things.**

- **The build is too slow for a glance medium.** A viewer who looks at 1.5 s sees a half-built screen, and the price lands at 2.8 s. The headline, hero and price should be readable by about 1.6 s, and every frame after that should read as a finished poster.
- **Text entrances are too big.** The first report gives the headline an 800 ms, 10vmin slide. Big motion should go to pictures and products, and text should arrive short and small.
- **Ambient background drift is the kind of motion trade sources call too slight to notice.** The hold's life should be one product-truth loop on the hero, not a drifting backdrop.
- **The rotating "swing-in" should not be the default.** It is the most expensive move on the Pi (an offscreen pass per moving, rotated product) and nothing in the signage evidence asks for it.

The recommendations are in §8.

---

## 1. Sources

Read means I or a fetch agent read the primary page, PDF or official abstract. PDFs were extracted with macOS PDFKit.

| # | Source | Type | Status |
| --- | --- | --- | --- |
| D1 | DPAA, DSF, IAB, Geopath, OAAA, *Digital Out of Home: A Primer, Section 4: Creative & Content* (March 2019), [PDF on oaaa.org](https://oaaa.org/wp-content/uploads/2022/09/DOOHCreativeAndContent.pdf) | Industry bodies | Read (full text) |
| D2 | Lumen Research with JCDecaux, *Attention: the common currency for media* (Mike Follett, 2018), [PDF on jcdecaux.com](https://www.jcdecaux.com/jcdecaux/download-file?url=public%3A%2F%2Fblocks%2Fdownloadable_file%2F2018-06%2F1805attenioncommoncurrencymediajcdecauxlumenoohresearchwhitepaperen.pdf); and [Lumen's summary of the AM4DOOH study](https://lumen-research.com/white-papers/study-with-jcdecaux-clear-channel-exterion-and-apg-the-reality-of-attention-to-dooh/) | Media-owner consortium, eye tracking | Read |
| D3 | Vistar Media with Omnicom Media and JCDecaux, [*Science in Motion*](https://www.vistarmedia.com/science-in-motion-research) (2026) | Vendor study | Read (page; no full report) |
| D4 | Ströer Infoscreen neuro study (Neuro-Impact, Neuro-Insight, 2009), reported by [sixteen-nine/invidis](https://invidis.com/sixteen-nine/2009/10/26/study-contradicts-conventional-wisdom-on-static-vs-motion-spots/) | Sponsor study via trade press | Read (article) |
| D5 | Ocean Outdoor / Neuro-Insight wave 3 (2017), via [LBB](https://lbbonline.com/news/new-ocean-outdoor-study-reveals-the-brand-building-power-of-full-motion-dooh-displays) | Sponsor study via trade press | Search summary only |
| D6 | JCDecaux UK, [Creative guidelines](https://www.jcdecaux.co.uk/what-we-do/our-services/campaign-management/creative-guidelines) (motion table by format) | Media owner | Read |
| D7 | JCDecaux, *Transvision production specifications* (c. 2008), [PDF copy](https://hyperspacemedia.wordpress.com/wp-content/uploads/2008/08/jcd-transvision-production-specifications.pdf) | Media owner | Read (full text; old, third-party host) |
| D8 | OOH Media Association of Aotearoa, [*Creative Best Practice Guide*](https://polygon-rhubarb-k49a.squarespace.com/s/30523-Creative-Best-Practice.pdf) (2022) | Industry body | Read (full text) |
| D9 | FHWA, guidance on off-premise changeable message signs (2007), [archived](https://webarchive.library.unt.edu/web/20120916015839/http:/www.fhwa.dot.gov/realestate/offprmsgsnguid.htm); Caltrans [preliminary investigation](https://dot.ca.gov/-/media/dot-media/programs/research-innovation-system-information/documents/preliminary-investigations/digital-display-safety-pi-a11y.pdf) summarising Wachtel (2009) | Regulator | Search summaries quoting the memo; primary page empty in the archive |
| A1 | Herhausen, de Jong & Grewal, "In-Store Advertising with Digital Signage", *J. Marketing* 90(3), 2026, [doi](https://doi.org/10.1177/00222429251351578); [Bath portal abstract](https://researchportal.bath.ac.uk/en/publications/in-store-advertising-with-digital-signage/) | Peer-reviewed field experiments | Read (abstract) |
| A2 | Roggeveen, Nordfält & Grewal, "Do Digital Displays Enhance Sales? Role of Retail Format and Message Content", *J. Retailing* 92(1), 2016, [EconPapers](https://econpapers.repec.org/article/eeejouret/v_3a92_3ay_3a2016_3ai_3a1_3ap_3a122-131.htm) | Peer-reviewed field experiments | Read (abstract) |
| A3 | Müller et al., "Display Blindness: The Effect of Expectations on Attention towards Digital Signage", Pervasive 2009, [PDF at DFKI](https://www-live.dfki.de/fileadmin/user_upload/import/4186_1569165667.pdf) | Peer-reviewed | Read (full text) |
| A4 | Hong, Thong & Tam, "Does Animation Attract Online Users' Attention?", *Information Systems Research* 15(1), 2004, [EconPapers](https://econpapers.repec.org/RePEc:inm:orisre:v:15:y:2004:i:1:p:60-86) | Peer-reviewed lab | Abstract via search summary |
| A5 | Sundar & Kalyanaraman, "Arousal, Memory, and Impression-Formation Effects of Animation Speed in Web Advertising", *J. Advertising* 33, 2004, [Penn State](https://www.bellisario.psu.edu/medialab/research-article/arousal-memory-and-impression-formation-effects-of-animation-speed-in-web-a) | Peer-reviewed lab | Abstract via search summary; memory result secondary |
| A6 | Ravnik & Solina, "Audience measurement of digital signage", *Interacting with Computers*, 2013, [ResearchGate](https://www.researchgate.net/publication/251231398_Audience_Measurement_of_Digital_Signage_Quantitative_Study_in_Real-World_Environment_Using_Computer_Vision) | Peer-reviewed field | **Unverified**: every copy refused the fetch; figures from search summaries |
| V1 | Quividi iQ Index ([2020 attention time](https://quividi.com/quividi-iq-index-sheds-light-on-the-evolution-of-attention-time-in-covid-times/)) | Vendor, camera analytics | Search summary |
| V2 | Mood Media, [*Digital Signage Best Practices*](https://us.moodmedia.com/wp-content/uploads/2023/03/Digital-Signage-Best-Practices.pdf) | Vendor guide | Read (full text) |
| V3 | Appspace, [Playlist best practices](https://community.appspace.com/channels-120/optimize-your-fullscreen-signage-channels-best-practices-for-building-playlists-1864); Poppulo, [8 design best practices](https://www.poppulo.com/digital-signage/blog/8-digital-signage-design-best-practices); Rise Vision, [9 design rules](https://www.risevision.com/blog/digital-signage-design); ScreenCloud, [CSS animations](https://screencloud.com/digital-signage/css-animations-digital-signage) and [dwell time](https://screencloud.com/blog/importance-of-dwell-time); Yodeck, [dwell time](https://yodeck.com/news/digital-signage-dwell-time); Cornell, [CUView best practices](https://it.cornell.edu/cuview/best-practices-creating-content-your-digital-sign); Spectrio, [motion graphics](https://www.spectrio.com/digital-signage/best-practices-for-digital-signage-content-animation/) | Platform vendors, a university | Read |
| V4 | Samsung VXT Canvas docs, [animation options](https://docs.samsungvx.com/eng/006_vxtcanvas_4.html) | Platform docs | Search summary |
| V5 | Vistar, [DOOH creative spotlight](https://www.vistarmedia.com/blog/dooh-creative-spotlight-campaigns-spark-double-take) and [3 ways to capture attention](https://www.vistarmedia.com/blog/creative-strategies-dooh); The Media Leader, ["Think your DOOH creative stands out?"](https://uk.themedialeader.com/think-your-dooh-creative-stands-out-here-is-how-to-know-for-sure/) (by a Vistar VP) | Vendor | Read |
| M1 | SmarterSign, ["Animation on digital menu boards: the good, the bad and the ugly"](https://smartersign.com/articles/animation-on-digital-menu-boards-the-good-the-bad-and-the-ugly) (2022) | Vendor | Read |
| M2 | Mike Sisco (Embed Digital), ["When digital menu content distracts from the goal"](https://www.qsrweb.com/blogs/when-digital-menu-content-distracts-from-the-goal/), QSR Web, 2019 | Vendor in trade press | Read |
| M3 | SeenLabs, ["Animation vs information"](https://seenlabs.com/blog/animation-vs-information-when-hero-shots-hurt-your-qsr-revenue) (2025) | Vendor | Read |
| H1 | BrightSign docs: [HTML content restrictions](https://docs.brightsign.biz/develop/html-content-restrictions.md), [HTML video](https://docs.brightsign.biz/develop/html-video.md), [Animations and add-on libraries](https://docs.brightsign.biz/develop/animations-and-add-on-libraries.md) | Player vendor docs | Read |
| H2 | SignForge `docs/template-spec.md`, Animation and Performance (Pi measurements) | Our own measurements | Read |

**Failed or not found.** The Digital Signage Federation timing article, Extron's videowall font guide, Wirespring and the University of Michigan guide (all HTTP 403); QSR Magazine's menu-board piece (403); Coca-Cola Solutions (expired certificate); the 2024 *J. Retailing* price-discount study (403); Dalton et al.'s eye-tracking follow-up to display blindness (403); Bauer Media Outdoor's examples page (404). I found no published motion guidance from Broadsign, Scala, Novisign, Raydiant, Geopath or Route, and no Intel/Arbitron study comparing video with static signage. The 2004 Arbitron/CoolSign study compared video screens with traditional media, not with static screens.

---

## 2. Evidence: does motion help, and when does it hurt?

### 2.1 Attention and noticing

- **Digital is noticed more than static paper, mostly where people move fast.** AM4DOOH tracked the eyes of 464 people in the UK, France, Sweden and Switzerland. They viewed three "hyper realistic 3D virtual environments" (a road trip, a train station and a shopping centre). An ad counted as seen at a fixation over 100 ms. Findings (D2):
  - "Viewable digital panels are more likely to get noticed than their static counterparts, especially in faster moving environments."
  - "LTS [likelihood to see] of full motion digital creative is 25% higher than static frames amongst head-on contacts for drivers and 16% more amongst head-on contacts for roadside pedestrians."
  - But "those exposed head-on to full motion video ads in malls and transit locations are equally likely to be seen as static paper."
  **Moderate.** It is media-owner funded and simulated, though the method is stated. *For us:* indoors, where SignForge screens live, the noticing gain from motion is the smallest.
- **A look lasts 1–2 seconds.** Same paper: "average dwell times of different media and formats are almost always somewhere between 1 and 2 seconds", with out-of-home "often higher… especially for pedestrians and larger formats". Lumen adds that "2 seconds attention is plenty of time to deliver powerful brand messaging" (D2). **Moderate.**
- **Indoor screens get about 3.5 s of attention.** Quividi's camera analytics put average attention at 3.5 s in 2020 and 3.7 s in 2019. An older benchmark gives 4.6 s. Attention is higher in boutiques, corporate sites and food stores than in malls and outdoors (V1). **Moderate.** Vendor data, but very large samples.
- **Dynamic content increases attention time.** Ravnik and Solina (A6) measured passers-by with a camera at a real display and reported that dynamic content raised attention time by 43% over static, while dwell time was not affected. **Unverified.** These figures come from search summaries; I could not read the paper.
- **Expectations beat motion.** In Müller et al. (A3), interviews with 91 people at 11 displays found "for most public displays, the audience expects boring advertisements and so ignores the displays". A display showing student information was looked at more than one showing shop coupons. A repertory-grid study (17 people) ranked what people believe makes them look:
  - conspicuity, 60%
  - colourful content, 57%
  - interesting content, 54%
  - aesthetic content, 43%
  - emotional content, 40%
  - animated content, 38%
  - display size, 36%
  The paper cites Burke et al.'s web eye tracking: "no amount of banner manipulation increased their pull. Longer exposure time, animation, and the presence of images did not make the task irrelevant ads more conspicuous." **Moderate.** Peer reviewed, but small and based on self-report. *For us:* a screen that looks like an ad is skipped however it moves, and colour and beauty count for more than motion.

### 2.2 Recall and brand effects

- **Vistar *Science in Motion*** (D3) tested 7,513 people in the Netherlands. They watched footage of a person walking past a DOOH ad, were "not asked to focus on the ad", and were then surveyed against a control group.
  - Aided recall: static +38%, full motion +41%, 3D +44%.
  - Top-of-mind awareness: subtle motion +8%, full motion +8%, 3D +10%.
  - Spontaneous recall: full motion +18%.
  - "The data reveals a narrow gap in ad recall between different formats."
  - "the intensity of the animation is less important than the presence of motion itself."
  - Subtle motion is defined as "such as a spinning product or animating your logo."
  **Moderate to weak.** It is a seller's study with no per-cell sample sizes or significance tests. *For us:* a small, well-chosen motion gets most of the benefit, and more motion buys little.
- **Ströer Infoscreen** (D4): 84 people on a virtual transit journey, measured by brain-activity sensors. Moving campaigns beat static posters: recall +28%, brand recognition +46%, emotional intensity +36%. **Weak.** Small sample, from 2009, sponsor commissioned.
- **Ocean Outdoor / Neuro-Insight** (D5): more than 100 people walked past three campaigns, and full motion was "2.5 times more impactful" than static, by an index of memory encoding and emotion. **Weak.** Sponsor press summaries only.
- **Animation speed.** Fast animation raised arousal, measured by skin conductance, and its effect depended strongly on the order speeds were shown. A secondary summary says faster animation held attention while slower animation helped brand outcomes (A5). **Moderate** for arousal, **unverified** for memory.

### 2.3 Sales

- **In-store video ads raise purchase of the featured product by 8.1%** (A1). The data cover 237 field experiments and 30 million shoppers between 2018 and 2022, from cart RFID. The effect is larger:
  - for hedonic, novel and low-priced products, and for popular brands
  - for "emotional advertising messages"
  - on weekends, later in the day, in good weather and in crowded stores
  - when no other promotional cue competes
  - when the screen is "placed near the advertised product"
  Signage "does not affect spending for those who purchase", and sales of the brand's other products rise too. **Strong.** But it compares ad against no ad, not motion against static.
- **Format and message decide whether a screen sells at all** (A2). In three field experiments plus a follow-up:
  - Screens raised sales in hypermarkets, and the lift held five months later.
  - They had "minimal effect" in supercenters and supermarkets.
  - They had a **negative** effect in small convenience stores.
  - "for the digital display to result in a sales lift, the message content must promote the price."
  **Strong.** *For us:* C-store promo is exactly the format where a screen can hurt. Its job is the price, said clearly and calmly.

### 2.4 When motion hurts

- **A moving item takes attention from everything else.** Hong, Thong and Tam (A4, lab): Flash "does attract users' attention and facilitates quicker location of the flashed target item", but "when users have to use their limited attentional resources on suppressing the distraction of flash, they will have less mental resources to process information", and processing an item depends on "the attention that other items on the same screen attract." Flash lowered focused attention and attitude toward the site. A 2007 follow-up found animated items clicked and bought more often in browsing, with worse task performance and perceptions. **Strong** (lab, web context). *For us:* one moving element helps that element. A second one taxes the first and the text.
- **Menu boards: several moving things distract, and motion near prices slows ordering.**
  - With "3 or 4 or even more" animations at once, "the customer is going to be distracted". Jerky, badly timed motion gets "a negative response from customers" (M1).
  - "'Now you see me... now you don't' tactics do not lend themselves to a satisfying ordering experience." Customers need "a realistic opportunity to see the menu, but not have to chase down or wait for the content" (M2).
  - "Information first, sizzle second": keep roughly 70% static and 30% dynamic (80/20 or 90/10 at peak), and do not animate order-point or price-dense screens (M3).
  **Weak.** These are vendor heuristics, but they agree with each other and with A4.
- **Moving text is lost text.** "The text whooshes away" before it is read. Constant motion makes screens "less pleasing to the eye — and the camera", because people photograph screens mid-animation (V3, Spectrio). Mood Media: "Try to leave the main message static and add subtle motion to secondary elements" and "Being too heavy-handed with motion graphics can create a disorienting visual experience" (V2). **Weak.**
- **Motion that is too slight is wasted.** Vistar's VP cites "slow zooms of background images or pulsing of small buttons" as motion too slight to work. Their example of failure is a poultry ad whose logo appeared only in the final frame; the fix was a bigger logo kept in frame throughout (V5). **Weak.**
- **Roads: motion is banned because it works too well.** The FHWA's 2007 guidance accepts digital billboards that do not flash, move or scroll. Each message should show for 4–10 s, with 8 s recommended, and transitions between messages should take 1–4 s, with 1–2 s recommended (D9). Wachtel's review for AASHTO concludes that digital billboards lengthen drivers' glances and that gaze is "reflexively drawn to objects of different luminance". **Moderate:** the memo's text is quoted in search results, and its archived page is empty. *For us:* this is why "subtle motion" exists as a trade category (D1: "Subtle motion ads exist because of federal and state regulations"). Indoors, the viewer is not driving, so the constraint is legibility and taste, not safety.

### 2.5 What the evidence adds up to

Motion buys a modest, real gain in noticing and recall. Most of it comes from having *some* motion, and its intensity adds little (D2, D3). Its cost is attention taken from the rest of the screen (A4) and, in some settings, slower decisions (M1–M3). Sales come from the message, price for promos and emotion for brands, from placement near the product, and from a screen people expect to be interesting (A1–A3). No study isolates CSS-style entrance choreography against a static poster on indoor signage. That is a real gap; nothing here can tell us whether springs beat ease curves.

---

## 3. Context rules

### 3.1 The trade's three motion levels

D1 defines three levels that media owners use in specs and contracts:

- **Static**: "still images with no motion or video."
- **Subtle motion**: "the addition of some limited motion graphics to otherwise static creative. Examples are fades, partial motion, especially along the edges of a graphic, and slow movement… Studies have shown that even subtle motion on a digital advertisement can have a positive impact."
- **Full motion**: "video or full-motion, computer-rendered graphics".

The level is set by "what technical capabilities the displays have and what level of motion and sound is permitted based on the contractual or municipality obligations". JCDecaux UK's table (D6) shows the pattern:
- Roadside, large-format landscape, LDN and The Towers are static only.
- "Roadside Subtle Motion" and Edinburgh street 6-sheets are static or subtle.
- Rail 6-sheets, Transvision, escalator panels, malls and M-Vision allow full motion.
New Zealand's first roadside screens approved for motion ("Subtle by LUMO") took two years of council consent (search summary of [NZ Marketing](https://nzmarketingmag.co.nz/how-subtle-by-lumo-was-set-in-motion/), **unverified**). **Strong** (D1, D6).

### 3.2 By venue

| Context | Audience | What the sources say | Strength |
| --- | --- | --- | --- |
| **Roadside, street-facing windows** | Moving; glance under 2 s | Static or subtle only; 4–10 s per message; no flashing or scrolling; 1–2 s transitions (D9). "Exterior or street-facing screens should have very simple, bold and short messaging" (V2). | Moderate |
| **QSR menu boards** | Queueing, deciding; 30 s to minutes | Menu static and readable; motion on one featured item or LTO; ambient motion (steam, bubbles) preferred; no animation on price-dense or order-point screens; no content that disappears before it is read (M1–M3). | Weak (vendor), consistent with A4 |
| **Retail promo, end caps** | Passing, 1–4 s | Price-led message (A2); near the product (A1); emotional message for brands (A1); one promo per slide (Yodeck, V3). | Strong (A1, A2) |
| **Convenience stores** | Short trip, small space | Screens can lower sales (A2). Calm, price-led, few messages. | Strong for the effect; the cause is not established |
| **Transit, malls** | Moving to dwelling | Full motion allowed (D6); digital no more noticed than static head-on (D2); "Use the time not space" (D7). | Moderate |
| **Corporate and office** | Repeated daily viewers, 5–30 s | 5–10 s per item in hallways, 20–30 s in break rooms and lobbies, about four chances to see each message per dwell (Appspace, V3); 8–12 s per slide and "1-2 bullet points' worth" (Cornell, V3); refresh at least every 3 months or regulars ignore the screens (V2). Motion "intentional, not excessive" (Poppulo, V3). | Weak to moderate |
| **Wayfinding** | Task-driven | One airport field study found directional animation with clear vertical motion helped, and faster animation was rated more positively ([J. Navigation](https://cambridge.org/core/services/aop-cambridge-core/content/view/A16DD1DDAAB2CE1487AB7DD7CAF59315/S0373463319000092a.pdf/effect_of_light_projections_for_wayfinding_purposes_within_an_airport_context.pdf), search summary). Dynamic signs follow the airport's sign standards (ACRP). Motion here carries direction, not decoration. | Unverified |

### 3.3 Why indoor differs from roadside

Roadside rules limit motion because drivers' glances must stay short (D9). Indoors, the viewer is on foot or standing, is not at risk, and often has more time (V1: boutiques, corporate sites and food stores get more attention than outdoors). The constraints that remain are the ones in §2.4: motion competes with reading, too much reads as disorienting or cheap, and moving text is lost. Indoor screens may use more motion, but the reason to use it is the same.

---

## 4. Timing: how long a message needs

| Question | Guidance | Source, strength |
| --- | --- | --- |
| How long is a look? | 1–2 s per look (eye tracking); about 3.5 s average attention indoors | D2, V1: Moderate |
| How long to "get it"? | "If someone can understand your message in five seconds (or less), you're probably on the right track" | Poppulo: Weak |
| Words | Headline of **7 words or less**; 3 elements (image, message, logo); logo at least 10% of the area | D8: Moderate |
| | Phrases of 3–4 words; one message per screen; a single word "can draw a lot of attention" | V2: Weak |
| | "3x5 rule": three lines of at most five words, or five lines of at most three | Rise Vision: Weak |
| Time on screen | Read it aloud: if you finish before it leaves, customers can read it. "If it takes customers six seconds to pass a screen, then they will probably only be able to read the screen for four seconds." | V2: Weak |
| | Hallways 5–10 s; lobbies and break rooms 20–30 s | Appspace: Weak |
| | 8–12 s a slide; 8–15 s for a slide with a URL | Cornell: Weak |
| | Roadside 4–10 s, 8 s recommended | D9: Moderate |
| Slot lengths in DOOH | Static loops often 10 s per ad; video 15 s; video slots 8, 10, 15 or 30 s; Transvision 20 s in a 6-minute loop | D1, D2, D7: Strong |
| Messages per loop | "Typically digital panels loop through six 10 second ads" | D2: Moderate |
| | Repeat key messages often; aim for about four chances to see each message in the audience's dwell time | V2, Appspace: Weak |
| Text size | One inch of character height per 10 ft of distance; never below 20–30 pt at 10 ft | V2: Weak |
| | Others range from 1 in per 15 ft (Extron) to 1 in per 25–50 ft (Daktronics, wayfinding texts) | Search summaries: Unverified |
| "3-second rule" | No primary source found. SeenLabs uses a "3-second test" for menus: find the category, the top price and the seasonal item within 3 s. It matches the 1–4 s look data. | M3: Weak |

*For us:* an 8–15 s spot fits the trade's 8, 10 and 15 s slots. The first report's hold rule (1 s plus a third of a second per word) agrees with Mood Media's read-aloud test and with the 7-word headline. What the timing data change is **when** the message must be complete (see §8, R2), not how long it stays.

---

## 5. What platforms and media owners ship and recommend

### 5.1 Signage platforms

| Platform | Motion it ships | What it recommends | Strength |
| --- | --- | --- | --- |
| **Samsung VXT Canvas** | Per-element animation: "None, Left to Right, Right to Left, Top to Bottom, Bottom to Top" with a speed setting; page transitions; custom CSS effects (V4) | No published guidance found | Search summary |
| **ScreenCloud** | CSS text-animation examples from CodePen in "Playgrounds"; one rotates text every 8 s | "If the screen is too bland, people will ignore it. But the same is true if it's too busy or overstimulating." Calls digital signage "a glance medium". | Read; Weak |
| **Yodeck** | 800+ templates; MP4 recommended for video | "Only highlight one sale or promo code per screen slide"; a key message should "appear two or three times in your playlists" | Read; Weak |
| **OptiSigns** | Designer with "eye-catching animations", GIPHY GIFs and animated stickers | — | Read; marketing page |
| **Rise Vision** | Hundreds of templates, called animated in listings | 3x5 rule; plan by dwell (passers-by about 30 s; waiting areas 30 s to 2 min; offices 2–30 min) | Read; Weak |
| **Appspace** | Playlists with duration and frequency rules | 5–10 s in transit points, 20–30 s in interval points, about four views per message per dwell | Read; Weak |
| **Poppulo** (formerly Four Winds Interactive) | Templates | "Use motion intentionally, not excessively"; "Excessive motion… can distract from the message", "especially on screens viewed from a distance"; animate to emphasise an announcement or reveal information in sequence | Read; Weak |
| **BrightSign** | Player only | CSS animations over JavaScript timers; images at native size; video on the hardware compositor (§7) | Read; Moderate |
| Broadsign, Scala, Novisign, Raydiant, Screenly | — | No published motion guidance found. JCDecaux asks HTML creatives to be "tested in Broadsign Administration" with a fallback embedded. | — |

**Pattern.** The mass-market platforms ship PowerPoint's vocabulary: per-element fly-ins by direction, a speed slider, slide transitions, stickers and GIFs. Their written advice is uniformly "subtle, intentional, one message". The tools invite what the advice warns against. That gap is SignForge's opening: templates whose motion is designed per role and per beat, not picked from a menu.

### 5.2 Media owners and creative guidance

- **JCDecaux Transvision** (D7), for creatives on large station screens:
  - "Use the time not space and avoid packing too much information onto one frame."
  - "Use moving typefaces and images to bring the posters to life."
  - "Still images can be separated and run in parts to tell a visual story."
  - "Give the audience time to read into the message."
  - "With TV/Video slow motion is very effective."
  - For animation: "hold end frame and ensure that it doesn't fade or animate out."
  **Moderate.** Primary, but from about 2008.
- **NZ OOH association** (D8): "It is predominantly an 'at a glance' medium"; its golden rule is three elements, seven words or fewer and a 10% logo. It quotes Mark Ritson: brand codes matter because "to the customer, they are gone in a second." **Moderate.**
- **Vistar** (D3, V5):
  - Recommended subtle motion is "a spinning product or animating your logo".
  - Motion that worked in practice: Coca-Cola's bottles slide in fast, then the buy-one-get-one offer appears; McDonald's Hot Honey shows honey dripping over the food.
  - Keep the logo in frame throughout.
  **Weak to moderate.**

---

## 6. What looks good and what looks cheap

Each line cites its source. The test throughout: would this frame, paused at a random moment, still be a good poster?

### Looks good

1. **One moving thing, and it is the product or the brand.** "A spinning product or animating your logo" (D3). McDonald's honey drip and Coca-Cola's bottles (V5). Steam and bubbles on menus (M1). Product truth, not decoration.
2. **Motion that serves the message, then stops.** Animate briefly, then hold the message still (D7 "give the audience time to read"; V2 "leave the main message static").
3. **A complete end frame.** "Hold end frame and ensure that it doesn't fade or animate out" (D7). Every frame should read clearly to a camera (V3, Spectrio).
4. **Slow, weighty movement on pictures.** "Slow motion is very effective" (D7). Slow movement is in the primer's definition of subtle motion (D1).
5. **Bold colour and contrast before motion.** Colourfulness ranked above animation in why people look (A3). "Dominant bright graphics, contrast and large elements of colour will guarantee impact" (D7).
6. **Live data that changes for a reason**, such as scores, weather or times (V5's Underdog example; D1's dynamic creative). SignForge's live-data templates already do this.
7. **Smooth playback.** Jerky motion is worse than none (M1).

### Looks cheap

1. **Everything flies in from a different direction**: the directional fly-in menu of VXT Canvas and most CMS editors (V4). This is the PowerPoint look the owner names.
2. **Text moving while it is read**: tickers, kinetic headlines, text that "whooshes away" (V3, Spectrio; M2).
3. **Several animations at once**, "3 or 4 or even more" (M1), or bounce on everything (first report, S1).
4. **Motion too slight to register**, such as slow background zooms and pulsing small buttons (V5). It costs frames and buys nothing.
5. **Brand or price only at the end.** Viewers who glance mid-spot never see it (V5, D2).
6. **Stickers, GIFs and gimmick transitions**: cube spins, page curls, GIPHY overlays (OptiSigns, V4).
7. **Flashing, or content that appears and vanishes** (M2; D9; WCAG 2.3.1 in the first report).
8. **Low frame rate**: a 20 fps animation on a 4K BrightSign (H1), or a dropped-frame stutter on the Pi.

---

## 7. Hardware realism

- **BrightSign, official docs (H1). Strong.**
  - On native-4K players (XTx44, XTx43), "Animations will not exceed 20 FPS (and intensive animations may exhibit very low framerates)". Video off the hardware plane is also limited to 20 fps.
  - Graphics memory is fixed per model: 256–512 MB on Series 4, and "reduced by… the number of CSS layers, the complexity of animations, and the use of WebGL".
  - Bitmap animations "display smoothly when they are 1/3 or less of a 1080p HTML canvas."
  - JavaScript timers such as jQuery `.animate()` "do not make efficient use of GPU resources"; use CSS animations.
  - Rotate images at their native size rather than scaling down large images first.
  - Send video to the hardware compositor. "If you want to use CSS transforms on video, player performance will decrease", and GPU-routed video "requires a graphics repaint for every frame".
  - Series 3 and 4 render graphics at up to 1920×1200 and upscale to 4K.
  - Community reports describe XD-class players at "10-12 fps" for CSS animations (forum post: **Weak**).
- **Chromium (Strong).** Only `transform`, `opacity`, `filter` and `backdrop-filter` can change on the compositor thread ([Blink animation README](https://chromium.googlesource.com/chromium/src/+/main/third_party/blink/renderer/core/animation)). Whether a `linear()` easing stays on the compositor is still unverified, as the first report noted. A Chromium commit tests serialising linear easing points for the compositor, which suggests it does, but this is unconfirmed.
- **SignForge on the Pi 4 (H2). Strong; our own measurements.**
  - Budgets: at most 1% dropped frames over a play, and no frame over 50 ms.
  - Animate `transform` and `opacity` only. `filter: blur()` and `drop-shadow()` "are reapplied on the GPU every frame", and "a transition puts two templates on screen and doubles the cost".
  - Particles as a repeating tile slid one tile per loop: "under 0.4% dropped". A full-screen canvas redrawn every frame "stalled for up to half a second".
  - "A rotated element that moves, inside any clip (the template's own frame is one), costs the GPU an offscreen pass of its whole area every frame." Weather's rotated rain dropped 1.2–1.4% of frames in landscape and 4.5–5.4% in portrait, over budget.
  - At most about 50 elements animating at once.
- **Community Pi reports** of jerky Chromium animation and regressions after OS updates exist ([Defold forum](https://forum.defold.com/t/html5-performance-on-linux/70830), [balena forum](https://forums.balena.io/t/graphics-performance-worse-after-updating-to-balenaos-2-51-1/206816)). **Weak.** Our own measurements supersede them.

**What works on Pi-class and BrightSign-class players:**
- translating and fading elements smaller than the screen
- scale settles
- tile-based particles
- one product image moving at native size
- pre-rendered gradients and shadows
- video on the hardware plane

**What doesn't:**
- rotating moving things inside a clip
- per-frame filters
- full-screen canvas redraws
- many large layers at once
- JavaScript-timed animation
- anything at native 4K on BrightSign
- transforms on video

---

## 8. Recommendations for SignForge templates

Each recommendation names whether it **confirms**, **refines** or **challenges** the first report (FR). All timings are proposals to try in the #706 prototypes and measure on the Pi.

### R1. Keep the core: beats, one focal motion, payoff alone (confirms FR §4.3)

The signage evidence supports the first report's spine:
- A moving item pulls attention from everything else on screen (A4).
- Menus fail when several things move at once (M1).
- A little motion gets most of the recall benefit (D3).
So "only one thing moving when the payoff lands" and "bounce only on the hero group and the payoff" stand.

### R2. Finish the poster by about 1.6 s and keep it finished (challenges FR §4.3–4.4)

A look lasts 1–4 s and starts at a random moment (D2, V1). The first report's C-store timeline lands the price at 2.8 s and the details at 3.35 s. A viewer who glances at 1.5 s sees products with no price, the failure Vistar describes for a logo that arrives last (V5). Roggeveen et al. (A2) say the price *is* the sale in promos.

Proposal for an 8 s promo:

| Beat | Start | Landed |
| --- | --- | --- |
| Hero products | 0.15 s | ≈ 0.9 s |
| Headline lines | 0.35 s | ≈ 1.0 s |
| Price | 0.85 s | ≈ 1.6 s (still the only thing moving as it lands) |
| Badge and small print | 1.4 s | ≈ 2.0 s |

That gives a 5.4 s hold instead of 4 s.
- Keep the beat order, and overlap more (the next beat starts at about 50% of the last, not 70%).
- Use shorter spring durations on the hero, about 700–800 ms perceptual.
- The test for every template: **every frame from 1.6 s to the exit is a complete, legible poster.**
- This also makes the 4 s minimum spot workable without a separate compressed mode.

### R3. Big motion on pictures, small motion on words (refines FR §4.2)

The trade advice is consistent: animate the product, the image or the logo, and keep the message still (V2, D3, D7, M2).
- **Text entrances**: about 400–550 ms, 2–4vmin of travel, on the decelerate curve, with no spring. FR's headline slide of 6–10vmin over 800 ms is the move most likely to read as "PowerPoint fly-in" from the CMS menus the owner is reacting to.
- **Products, photos and the payoff** keep FR's larger travel and springs.
- Optional, as a Poster-look flourish to test: a headline reveal by line, sliding inside its own line box. This needs `overflow: clip` on the line, and clip plus moving content has a Pi cost (H2). Measure before adopting.

### R4. The hold's life is one product-truth loop, not background drift (challenges FR §4.5)

FR keeps the ground, glow and photo drifting 1.5vmin over the play. Vistar's practitioners call slow background zooms too slight to register (V5), and every frame of drift is GPU work on the largest layers.

Proposal:
- Drop default background drift. Keep it only where a template has no hero object, such as a full-bleed photo spot, where the photo's slow settle *is* the motion ("slow movement", D1).
- During the hold, give the **hero** one living loop that tells a product truth, chosen per template:
  - a slow float of the product (≤ 1vmin translate, about 4 s period, one element)
  - steam, fizz or sparkle particles as a sliding tile, measured cheap on the Pi (H2)
  - a single light sheen across the product or badge
- One loop per spot. It never sits on text, and it is visible from 4 m (≥ 1vmin of travel, or a sheen with clear contrast).
- FR's "accent" becomes this loop's moment of emphasis. **Do not scale the price numerals during the hold**: moving text while it is read is the menu-board failure (M2, M3). Put the emphasis on the price's backplate (a sheen) or on the badge.

### R5. No rotating swing-in by default (challenges FR §4.2 and §6, direction A)

Rotation while moving inside the template frame costs an offscreen pass per element per frame on the Pi (H2). Three products swinging in at once, during the player's crossfade, is the worst case for the 1% budget. No signage source asks for rotation.
- Make FR's **direction B** (weighty, no rotation) or **C** (level slide from the sides) the default.
- Keep A as a Pop-look option only if the Pi measurement passes in portrait, where the rain case dropped 4.5–5.4%.
- If a tilt is wanted, draw it into the product artwork (H2: "Draw an angle into what moves rather than rotating it").

### R6. Exits: shorter, or none (refines FR §4.6)

JCDecaux asks animations to "hold end frame and ensure that it doesn't fade or animate out" (D7), and the player already crossfades between spots.
- For the Corporate and Poster looks: no per-element exit. The crossfade carries the change, and the message stays fully legible until it starts.
- For Pop: FR's staggered exit is fine, at no more than 300–450 ms and starting no earlier than 0.5 s before the end.

### R7. Map the looks onto the trade's motion levels (refines FR §4.2, "Look character")

Use the industry's own words so owners and media buyers recognise them:

| Look | Level | Motion |
| --- | --- | --- |
| Corporate, Poster | Subtle | Quick entrance, one living loop, no springs past `settle` |
| Night | Subtle | Side slides, settle springs |
| Pop | Full | Springs on the hero and payoff, a stamp on the badge |

Reduced motion stays the static level. Whether a screen should be able to force static, for street-facing windows or order points, is a product decision for the owner, not a template rule. The evidence for it is D6, D9 and M3. AGENTS.md says not to add options nobody asked for, so it is noted here, not proposed.

### R8. Menu-board and dense-text templates are static by default (new)

For templates whose job is reading a list, such as menus, timetables and price lists:
- The list never moves.
- At most one animated item: the featured item or LTO, with ambient motion such as steam (M1–M3).
- No animation on price columns.
- Page changes in a multi-page menu no faster than every 8–10 s, never a flash cut back and forth (M2).
This follows A4: every moving pixel taxes the reading of every other item.

### R9. C-store and small-store promos: calm and price-first (new)

Small convenience stores are the one format where screens *lowered* sales (A2). The study does not say why, so this is a hypothesis to test, not a rule: in small stores the C-store promo should run at the subtle level, keep the price dominant and early (R2), and avoid stacking several promos with heavy motion back to back in one loop.

### R10. Measure, then keep the Pi budget the arbiter (confirms FR §4.8)

Add these to FR's measurement list:
- the R2 timeline, with more overlap at the entrance
- one hero float loop for the whole play, alone and during a crossfade
- a tile-particle steam or fizz layer over a product, in both orientations

Nothing in the signage literature justifies spending frames that the Pi does not have. Smooth beats ambitious (M1, H1).

---

## 9. Gallery: references worth watching

Some pages block automated fetches but open in a browser. Each line says what to look at. Search links are marked as such.

**Studies and guidance with examples**
1. [Vistar, *Science in Motion*](https://www.vistarmedia.com/science-in-motion-research): the four motion levels side by side; note how small the recall gap between static and full motion is.
2. [Vistar, DOOH creative spotlight](https://www.vistarmedia.com/blog/dooh-creative-spotlight-campaigns-spark-double-take): Coca-Cola's bottles slide in before the offer (a fast build, then a held message), and McDonald's Hot Honey drip (product-truth motion).
3. [Vistar, 3 ways to capture attention](https://www.vistarmedia.com/blog/creative-strategies-dooh): the Honey Nut Cheerios mall GIF, one character animating while the copy stays put.
4. [The Media Leader, "Think your DOOH creative stands out?"](https://uk.themedialeader.com/think-your-dooh-creative-stands-out-here-is-how-to-know-for-sure/): what "too slight" motion is, and the logo-in-the-last-frame failure.
5. [JCDecaux UK creative guidelines](https://www.jcdecaux.co.uk/what-we-do/our-services/campaign-management/creative-guidelines): the static, subtle and full motion table by format.
6. [DOOH Primer, Creative & Content (PDF)](https://oaaa.org/wp-content/uploads/2022/09/DOOHCreativeAndContent.pdf), pp. 6–7: the industry definition of subtle motion.

**Campaign and creative showcases**
7. [Ocean Outdoor digital creative competition, 2024 UK winners](https://oceanoutdoor.com/digital-creative-competition/2024-uk-winners/): full-motion DOOH at its best; watch for one idea per spot and long holds.
8. [How Subtle by LUMO was set in motion (NZ Marketing)](https://nzmarketingmag.co.nz/how-subtle-by-lumo-was-set-in-motion/): the roadside subtle-motion format; the slowest motion that still registers.
9. [McDonald's digital menu board food film (DDB, on Vimeo)](https://vimeo.com/736297224): a slow, lit food hero that moves while the menu around it does not. Vimeo blocks bots, so open it in a browser.
10. [Imaginar, retail and POS motion graphics](https://imaginar.co.uk/project-tags/motion-graphics-retail-and-pos/): shelf strips, end caps and checkout screens, motion sized for small retail screens.

**The baseline to beat (what CMS tools ship)**
11. [Samsung VXT Canvas animation options](https://docs.samsungvx.com/eng/006_vxtcanvas_4.html): directional fly-ins plus a speed slider, the PowerPoint vocabulary.
12. [ScreenCloud, CSS animations for digital signage](https://screencloud.com/digital-signage/css-animations-digital-signage): CodePen text effects, and what text-driven motion looks like on a sign.
13. [Canva digital signage templates](https://www.canva.com/ja_jp/digital-signage/templates/) and [Canva animated logos](https://www.canva.com/animated-logos/templates/): the mass-market look ("pops, slides, spins").
14. [OptiSigns templates](https://www.optisigns.com/templates) and [Yodeck templates](https://www.yodeck.com/free-digital-signage-templates/): stickers, GIFs and stock layouts.

**Searches (results vary; open in a browser)**
15. [YouTube: "digital menu board animation"](https://www.youtube.com/results?search_query=digital+menu+board+animation): compare boards where one item moves with boards where everything moves.
16. [YouTube: "subtle motion DOOH"](https://www.youtube.com/results?search_query=subtle+motion+DOOH): media-owner reels of the subtle level.
17. [Behance: "digital signage motion"](https://www.behance.net/search/projects/digital%20signage%20motion): agency work; useful for the good-versus-cheap contrast in §6.

---

## 10. Gaps and caveats

- **No study isolates entrance choreography on indoor signage.** The motion evidence compares static, subtle, full and 3D creative, mostly in simulated outdoor walks (D2, D3). Nothing measures springs against ease curves, or beats against a single fade. The first report's motion vocabulary rests on animation craft and design systems, not on signage trials.
- **Sales studies test screens and messages, not motion.** A1 is video ads against no ads; A2 is screens on against screens off.
- **Many trade sources sell motion or screens.** D3–D5 come from media sellers and M1–M3 from menu-board vendors. Their agreement with the independent lab work (A3, A4) is what gives them weight.
- **Primaries I could not read:** Ravnik and Solina (A6), Dalton et al.'s eye-tracking follow-up to display blindness, the 2024 *J. Retailing* price-discount screen study, Ocean's neuro papers, the DSF timing article, and the FHWA memo's archived text.
- **A cheap test the owner could run:** pair two comparable screens or stores, run the R2 timeline against the current one for 2–4 weeks each, and compare sales of the featured item. Only POS data is needed (method after M3, which suggests 2–4 sites and 2–4 weeks per variant).
