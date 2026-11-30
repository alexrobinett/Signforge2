# CMS UX audit and the tells of AI-made UI

Researched 2026-11-30 on `master` at `07d89dd0`. Status: research, not a decision. Nothing here changes code. The owner triages from it.

It covers four things:

1. The Screens page's Tiles/Table toggle.
2. Selects that look wrong when open.
3. Where #354's findings stand, and a new audit of what #354 did not cover.
4. Research on the UX problems typical of AI-generated UI, mapped to the CMS.

Claims are tagged as in `cms-ux.md` and `less-slop.md`:

- **[verified]**: checked this session against the source linked beside it.
- **[measured]**: read from the running CMS this session, with computed styles or a screenshot.
- **[unverified]**: not confirmed against a primary source this session.
- **[judgement]**: my own reading, with no source behind it.

**How the screenshots were made.** The CMS e2e's own global setup (`apps/cms/e2e/global-setup.ts`) built the player and the CMS, and started the API and `vite preview`. A scratch Playwright spec, not committed, then did the rest through the e2e helpers (`signInAs`, `createOrg`, `tool`):

- It signed in as a made-up `@example.com` address and made two fake orgs: "Empty Example Org" and "Harbour Cafe".
- It seeded the Harbour Cafe org with four spots, two playlists, five screens (paired through the device API, four of them synced), a group, a schedule entry and one publish.
- It took full-page screenshots at 1440×900 and 390×844, in the light and the dark theme. It also took 1440 px shots of the open menus and dialogs, and read computed styles from the Screens toolbar.

All names and addresses are fake. The screenshots are on the orphan branch [`cms-ux-audit-screenshots`](https://github.com/alexrobinett/Signforge2/tree/cms-ux-audit-screenshots), named `<nn>-<page>-<desktop|phone>-<light|dark>.png`. Every link below points into it.

**What this box cannot show.** The run was headless Chromium on Linux. It cannot open an operating system's own select popup, so item 2's "open" state is reasoned from the code and the platforms' documented behaviour, not photographed. The spot and playlist stages had not drawn their first frame when the shots were taken, so they appear black. That is not reported as a finding.

## Summary

- **The view toggle is three boxes, not one control.** A bordered `fieldset` holds two `Choice` buttons that each have their own border. The selected one's blue edge touches Table's grey edge. The group is 42 px tall beside 40 px buttons. Its inner radius ignores the 1 px border.
  - Fix: a real segmented control, with one outer border, no border on the segments, the selected segment a filled tint, and 40 px tall. shadcn's `toggle-group` (Radix `ToggleGroup`) is the piece; the repo already depends on `radix-ui`. See §1.
- **Selects: keep native, fix the closed control and the label, then opt in to `appearance: base-select` on fine pointers only.** Customizable select now ships in Chrome and Edge (135+) and Safari (27.0+). Firefox falls back to the native control.
  - Scoped to `(pointer: fine)` in one CSS rule, desktops get a styled picker. Phones keep their own wheel or sheet. All 35 call sites stay as they are.
  - Radix `Select` everywhere would mean rewriting 35 call sites in 19 files. It would take the native picker from phones, and its default "item-aligned" position copies the very macOS behaviour that covers the label. See §2.
- **#354 is nearly done.** 28 of its 29 sub-issues are closed, and the evidence is in the screenshots. Still open or partial:
  - #366, one save model (the schedule dialog still offers Save draft).
  - U9, boxes in boxes (Settings is a card per field).
  - U12, nested radii (the Screens toggle).
- **New High findings:**
  - The audit log prints raw tool input (`idempotencyKey`, `templateVersionId`, JSON) to operators.
  - "Selected" is one component in four shapes and three heights.
  - The Screens toolbar is nine equal controls on two rows that happen by accident. On a phone it pushes the first screen out of the first view, the opposite of what its comment promises.
  - The Screens table clips its last column at 1440 px.
  - Buttons' focus ring is 2.56:1, under the 3:1 the rest of the design holds itself to.

---

## 1. The Screens page's Tiles/Table toggle

![The Screens toolbar at 1440 px, light](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/42-screens-toolbar-closeup-light.png)

Full page: [02-screens-tiles-desktop-light](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/02-screens-tiles-desktop-light.png), [dark](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/02-screens-tiles-desktop-dark.png), [focus on Table](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/40-focus-ring-toggle-light.png), [phone](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/43-screens-toolbar-phone-light.png).

### What it is made of

`apps/cms/src/routes/_app/screens/index.tsx:251-269`:

```tsx
<fieldset className="flex rounded-lg border border-border-strong bg-card p-0.5">
  …
  <Choice … className="flex h-9 items-center gap-1.5 rounded-[calc(var(--radius-lg)-(--spacing(0.5)))] px-3 text-sm font-medium">
```

`Choice` (`components/ui/choice.tsx:17-28`) is the CMS's one "selected" look (#373). It is designed for a stand-alone toggle or an option card. It always draws `border`: `border-border-strong` when not selected, and `aria-pressed:border-primary aria-pressed:bg-accent` when selected.

### Measured [measured]

These are computed styles at 1440 px, light theme, from the running CMS:

| Element | Height | Radius | Border | Shadow |
| --- | --- | --- | --- | --- |
| `fieldset` (outer box) | **42 px** | 10 px | 1 px `#D0D5DD` | none |
| Tiles (selected) | 36 px | **8 px** | 1 px `#1F3FBF` | none |
| Table | 36 px | 8 px | 1 px `#D0D5DD` | none |
| + Filter (`Button variant="outline" className="h-10"`) | **40 px** | 10 px | 1 px `#D0D5DD` | `shadow-xs` |
| ⋯ (`Button size="icon"`, `size-10`) | 40 px | 10 px | 1 px `#D0D5DD` | `shadow-xs` |
| Group by select (`NativeSelect`) | 40 px | 10 px | 1 px **`#858FA1`** | `shadow-xs` |
| Search (`Input`) | 40 px | 10 px | 1 px `#858FA1` | `shadow-xs` |

Tiles spans x 315–395 and Table starts at x 395. The two segments touch, so their borders sit side by side: one blue line against one grey.

### Root cause

1. **Three borders where there should be one.** The `fieldset` has a border, and so does each `Choice`. Between the outer edge and a segment's face there are 1 px border + 2 px padding + 1 px border. That is the "box a few pixels around two buttons" in the owner's screenshot. Each segment also reads as a button of its own, because it has its own edge and radius.
2. **No gap and no shared edge.** The segments sit flush (`flex`, no `gap`, no `-ml-px`). The selected segment's 1 px `border-primary` touches Table's 1 px `border-border-strong`, which makes a 2 px two-colour seam.
3. **Heights add up instead of matching.** The segments are `h-9` (36). The `fieldset` adds `p-0.5` (2 + 2) and its border (1 + 1), so the group is 42 px. Every other control on the row is `h-10` (40). The spacing scale has no step that makes 36 + 6 equal 40.
4. **The radius formula leaves out the border.** The inner radius is `--radius-lg − --spacing(0.5)` = 10 − 2 = 8 px. A concentric corner inside a bordered, padded box is the outer radius less (border + padding) = 10 − 3 = **7 px**.
   - The difference is 1 px, but it is visible next to the doubled edges.
   - `docs/proposals/cms-ui.md:22` says "the Screens page's segmented controls already fit". That is no longer true, and the line should change when the control does.
5. **The padding looks uneven because of the colours.** On Tiles' side the gap between the outer grey edge and the inner blue edge reads as wider. On Table's side the gap runs grey to grey and almost disappears. The padding is an even 2 px; it only looks uneven because two edge colours sit in a 4 px band.
6. **It does not match its neighbours.** Fields use the 3:1 edge `#858FA1` (`--input`, on purpose: `cms-ui.md:16`, WCAG 1.4.11). Buttons use `#D0D5DD` (`--border-strong`, 1.47:1 on white [measured]). The toggle has no `shadow-xs` and the buttons beside it do.
   - So one 40 px row holds three edge colours and two depths.

The same `Choice` is used for three other "segmented" groups, each built differently. See finding **A2** below.

### What a correct segmented control is here

- **One container** with the button edge (`border-border-strong`, `rounded-lg`) and **40 px outside height**, the same as `Button` and the fields.
  - Either no inner padding, with segments that fill it and share dividers.
  - Or 3 px of inset padding (border included), with segments at 34 px and a `rounded-[calc(var(--radius-lg)-3px)]` corner.
- **Segments carry no border.** Not selected: transparent, with muted text and a `hover:bg-muted`. Selected: a filled tint (`bg-accent text-accent-foreground`, or a white "raised" face on a `bg-muted` track). The edge is optional, and if present it is the container's own.
- **No `shadow-xs` on the segments.** If the outline buttons beside it keep `shadow-xs`, give the container the same one.
- **Semantics.** A single-choice view switch is a radio group in effect. Radix `ToggleGroup type="single"` gives roving focus and arrow keys. The page keeps `?view=table` in the URL as today [unverified: Radix's exact role and ARIA output for `type="single"` was not read this session].
- **Under forced colors.** Keep `Choice`'s idea that the selected segment gets a thicker edge (`forced-colors:aria-pressed:border-4` today), so the choice still shows without colour.

### Does shadcn already have it?

Yes. shadcn's `toggle-group` sits on Radix `ToggleGroup`. The repo depends on `radix-ui` 1.8, so nothing new is installed beyond the generated file. The install is `pnpm dlx shadcn@latest add toggle-group`. It takes `type="single"`, `variant="outline"`, `size` and `spacing`. Since the 2026-05-17 changelog, `spacing` defaults to 2, and `spacing={0}` gives connected items [verified: [shadcn toggle-group](https://ui.shadcn.com/docs/components/radix/toggle-group)].

`docs/proposals/cms-ui.md:67` already lists `toggle-group` among the components to adopt.

**Recommendation:** add `components/ui/toggle-group.tsx` from shadcn. Restyle it on the CMS tokens as above: one edge, a filled selected segment, `h-10`, selected look from `choiceVariants`' colours but without its per-item border. Use it for the Screens view toggle and the stage's Landscape/Portrait and Fit/100% (`components/spots/player-stage.tsx:53-63`), so there is one segmented control. Keep `Choice` for stand-alone toggles and option cards [judgement].

---

## 2. Selects that look wrong when open

`components/ui/select.tsx` is `NativeSelect`: a native `<select>` with `appearance-none`, the field tokens and a lucide chevron. Its comment gives the reason for it: "every platform's own picker, which a phone needs".

### Why it looks wrong

- **The open menu is not the page's.** On macOS, Chrome's open `<select>` is the system's pop-up menu, drawn in the OS's appearance (dark and translucent when macOS is in dark mode), whatever the page's theme. The CMS sets `color-scheme: light` on `:root` and `dark` on `.dark` (`styles.css:115,188`; the meta tag says `light dark`, `__root.tsx:16`). Those settings decide the form controls' own colours but cannot restyle the OS menu.
  - Tags: [judgement] from platform behaviour. [unverified] whether this Chrome version passes `color-scheme` to the macOS menu; this Linux box cannot open one.
- **It opens over its own label.** A macOS pop-up menu places the **selected item over the control's text** and adds a checkmark gutter to its left. So the menu's left edge lands to the left of the control. The Screens toolbar puts its labels inline, `gap-2` (8 px) before the control (`screens/index.tsx:209,224-225,236`: "Group", "Group by", "Status"), so the gutter covers the label.
  - That is the OS's placement, not CSS. Any inline label to the left of a native select will be covered on a Mac [judgement].
- **The closed control is fine on its own.** It is 40 px, has the 3:1 edge and a 10 px radius. Its problem is the row it sits in: inline labels, a "Group" next to a "Group by", and edges that differ from the buttons beside it (§1, A3).

### Call sites [measured]

There are 35 `<NativeSelect>` in 19 files, and no raw `<select>` outside `ui/select.tsx`:

| File | Count |
| --- | --- |
| `routes/_app/screens/index.tsx` | 4 |
| `routes/_app/audit.tsx` | 4 (uses `<optgroup>`) |
| `components/spots/table-source.tsx` | 4 |
| `components/screens/pair-screen-form.tsx` | 3 (one is every time zone, `Intl.supportedValuesOf('timeZone')`) |
| `routes/_app/settings/members.tsx`, `settings/general.tsx` (time zones), `screens/$screenId.tsx` (time zones), `components/spots/field-form.tsx`, `components/screens/rule-builder.tsx` | 2 each |
| `routes/connect.tsx`, `spots/$spotId.tsx`, `settings/notifications.tsx`, `settings/ai.tsx`, `spots/source-section.tsx`, `spots/source-parts.tsx`, `spots/player-stage.tsx`, `schedule/playlist-field.tsx`, `schedule/first-default-note.tsx`, `brand/kit-fields.tsx` | 1 each |

Three of them list about 420 time zones. Two have `<optgroup>`s.

### The options

**(a) shadcn's Radix `Select` on every platform**

- **Phone:** loses the OS wheel or sheet. It gets an in-page list that is harder to scroll and hit with a thumb, and the long time-zone list becomes a long page.
- **Keyboard and screen reader:** good. It follows the ListBox pattern, with Enter, Space, arrows, Esc and typeahead. It renders a hidden native `select` for forms [verified: [Radix Select](https://www.radix-ui.com/primitives/docs/components/select)]. It has no search, which hurts a 420-item list.
- **Code:** all 35 sites change from `<option>` children to `Select`/`SelectItem`. `optgroup` becomes `SelectGroup`, and the time-zone lists want a `command` combobox instead.
  - Radix's default `position="item-aligned"` behaves "similarly to a native MacOS menu" [verified, same page]. That is the label-covering placement. It needs `position="popper"`.
  - A new client component on every form also adds SSR and hydration cases to the e2e's "disabled until hydrated" checks (#140).

**(b) Radix on desktop, native on touch**

- **Phone:** keeps the native picker.
- **Keyboard and screen reader:** two implementations to test.
- **Code:** the most work. Both trees per site, or one wrapper that picks by `(pointer: coarse)`. Picking at render time cannot match between the server and the client, and hiding one tree with CSS doubles the controls in the DOM [judgement]. This is the worst trade.

**(c) CSS customizable select, `appearance: base-select`**

- **Phone:** under base-select the picker no longer triggers "built-in mobile operating system components" [verified: [MDN appearance](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/appearance)]. So scope it to `@media (pointer: fine)` to keep the phone's own picker.
- **Keyboard and screen reader:** native semantics and keyboard, so nothing to rebuild.
- **Code:** one rule in `styles.css`, plus `::picker(select)` styles on the tokens, inside `@supports (appearance: base-select)`. No call site changes.
  - Plain `<option>`s work. The richer `<button><selectedcontent>` markup is optional and best skipped: MDN warns some frameworks hit hydration failures with it under SSR [verified: [MDN customizable select](https://developer.mozilla.org/en-US/docs/Learn_web_development/Extensions/Forms/Customizable_select)].
  - **Support:**
    - Chrome and Edge 135+ [unverified: several secondary sources agree, MDN's compat table did not come through].
    - Safari 27.0+, refined in 27.2 [verified: [WebKit, Safari 27.2](https://webkit.org/blog/18515/webkit-features-for-safari-27-2/), which says customizable select "originally landed in Safari 27.0"].
    - Firefox: not on by default, behind a pref [unverified].
    - MDN marks it "Limited availability", not Baseline [verified]. Browsers without it show today's control.

**(d) Keep native, fix the closed control and the label**

- **Phone:** native.
- **Keyboard and screen reader:** native.
- **Code:** labels move above the control, or into it as a prefix ("Group by · Nothing"). One component prop, and the 4 toolbar sites on Screens plus `audit.tsx`'s 4.
  - The open menu still looks like the OS's on desktop.

### Recommendation

Do **(d) now and (c) on top**:

1. **Put the label inside the closed control**, as a muted prefix, on the toolbars: Screens' Group, Group by and Status, and the audit log's filters. For example, a `label` prop on `NativeSelect` that draws "Group by" in muted text before the value and pads the select to clear it. Dialog forms already stack their labels above, which is fine.
   - With the label inside, the OS menu can only cover the control itself.
   - It also saves the toolbar ~60 px per select.
2. **Add base-select for fine pointers only**, in `styles.css`:
   - `@supports (appearance: base-select) { @media (pointer: fine) { [data-slot=select], [data-slot=select]::picker(select) { appearance: base-select } } }`
   - Style `::picker(select)` with `--popover`, `--border`, `--radius-lg` and the dropdown menu's item padding, and position it under the control (`position-area: block-end span-inline-end`, as the dropdown menu does).
   - Chrome and Safari on desktop then get a menu in the page's theme, under the control. Phones and Firefox get today's native menu.
3. **Leave the time-zone selects native everywhere.** If they need search, that is a `command` combobox, a separate change.

This keeps the documented reason for `NativeSelect`, touches 2 files plus the toolbar call sites, and needs no new dependency.

**(a)** solves the desktop look but costs a rewrite of 35 sites and the phone's picker. It should only come in if the CMS needs things a select cannot hold, like icons, two-line options or search [judgement]. GOV.UK goes further and calls select "a last resort" in public services, pointing to radios for short lists [verified: [GOV.UK select](https://design-system.service.gov.uk/components/select/)]. Several CMS selects have 2–4 options (Orientation, Theme, Status, Tag) and would read better as a segmented control (§1) or radios.

---

## 3. Audit

### 3.1 Where #354 stands

#354's findings became sub-issues #357–#385. As of today, 28 of 29 are closed. #366 is open, and #354 (the parent) is open. Each line below gives the evidence checked this session.

| #354 finding | Issue | Status | Evidence |
| --- | --- | --- | --- |
| H1 Overview is a site map | #357 | **Fixed** | Overview shows the setup checklist, Needs you, Playing now, Unpublished drafts and the latest publish ([01-overview-desktop-light](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/01-overview-desktop-light.png)) |
| H2 ⌘K shows the raw API | #358 | **Fixed** | Opens on "For this page" and "Ask the agent" ([35-command-menu-light](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/35-command-menu-light.png)) |
| H3 Contract error strings | #359 | **Fixed** | The playlist row says "No image for Background photo: choose one." ([08-playlist-editor-desktop-light](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/08-playlist-editor-desktop-light.png)); `lib/field-words.ts` |
| H4 New spot starts empty | #360 | **Fixed** | `createSpot(…, sample)` (`state/spot-editor.ts:139-140,443`) |
| H5 Drafts and needs-you invisible | #361 | **Fixed** | Sidebar counts, plus "5 unpublished changes · Publish" ([02](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/02-screens-tiles-desktop-light.png)) |
| M1 Two settings pages named alike | #365 | **Fixed** | "AI model", "Connected agents (MCP)" ([16](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/16-settings-general-desktop-light.png)) |
| M2 Three ways to save | #366 | **Open, mostly done** | Editors show Publish and ⋯ only ([06](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/06-spot-editor-desktop-light.png)). Settings autosave ("Changes save as you make them.", `settings/parts.tsx:112`). Left: the schedule dialog's **Save draft** beside Save and publish (`schedule/entry-dialog.tsx:213`, [39](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/39-schedule-new-entry-light.png)), and Notifications' "Save URL" (`settings/notifications.tsx:136`). AI's Save key is a secret, as intended |
| M3 Screen page's actions look alike | #367 | **Fixed** | "Play on this screen…" is the primary beside Needs you; Take over is amber ([04](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/04-screen-detail-desktop-light.png)). The layout around it has a new problem (B3) |
| M4 Integrations opens on 26 | #368 | **Fixed** | Defaults to Built (`routes/_app/integrations.tsx:61`) |
| M5 Empty states say nothing | #369 | **Fixed, one gap** | Playlists' empty state has New spot ([00-playlists-empty](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/00-playlists-empty-desktop-light.png)). Schedule's has no action (B8) |
| M6 Publish history names versions | #370 | **Fixed** | `publishes.tsx:141` |
| M7 First default asked twice | #371 | **Fixed** | `first-default-note.tsx:55` |
| U1 Show the product | #362 | **Fixed** | Template thumbnails on spot rows ([05](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/05-spots-desktop-light.png)) |
| U2 Small stage | #363 | **Fixed** | The sidebar folds to a rail in editors ([06](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/06-spot-editor-desktop-light.png)) |
| U3 One primary per view | #364 | **Fixed** | New spot's Fill is outline ([34](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/34-new-spot-dialog-light.png)) |
| U4 Design system bypassed | #372 | **Fixed** | 0 `text-[Npx]` in `src` [measured]. 14 files import `ui/badge`. Hex only in the two colour pickers (`brand/kit-fields.tsx`, `spots/field-form.tsx`) |
| U5 "Selected" four ways | #373 | **Fixed in code, not in shape** | One `Choice`, but four sizes and shapes: A2 |
| U6 Filler badges | #374 | **Fixed** | Only the portrait tile says 9:16 ([02](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/02-screens-tiles-desktop-light.png)) |
| U7 Mono on words | #375 | **Mostly fixed** | `tabular-nums` in 27 files. The screen page's Versions still sets the word "none" in mono beside sans values (C4) |
| U8 No loading state | #376 | **Fixed** | `defaultPendingComponent: PageSkeleton`, 300 ms (`router.tsx:28-30`) |
| U9 Boxes inside boxes | #377 | **Partly** | Settings is still a card per one or two fields; the editors are one card around everything (B10) |
| U10–U14, L3, L4, L5, L7 | #378–#385 | **Fixed** | Delete is in the editor's ⋯ ([08](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/08-playlist-editor-desktop-light.png)). Brand kits has its own nav item. Titles balance (`titleLayout` in `e2e/helpers.ts`). U12's radius is right except on the Screens toggle (§1). The motion in U14 was not checked in stills |

### 3.2 New findings

Each finding gives the page, the code (`apps/cms/src/…`), a screenshot, the impact on a signage operator and a fix. The fixes keep the CMS rules: no `useState` or `useEffect`, state in the store, axe in both themes at both widths.

#### High

**A1. The audit log shows operators the tool's raw input.**

- **Page:** Audit log. **Code:** `lib/audit.ts:323-337` (`detailText`, `short`). **Screenshot:** [12-audit-desktop-light](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/12-audit-desktop-light.png).
- **What it shows:** under each event, every input key and value of the tool call. For example:
  - `idempotencyKey: 0fa8174e-0625-…`
  - `templateVersionId: tpv_bqxechqhy4d2f…`
  - `data: {"headline":"Weekend scones",…}`
  - `transition: {"type":"cut"}`
  - `spotIds: ["spt_…","spt_…"]`
  - `ifVersion: 1`

  The Target column adds two lines of mono ids per row.
- **Impact:** the page is meant to answer "who changed the lunch menu, and when". Instead each row is three lines of developer noise, and the one useful fact (the spot's name) is buried in it. It is #354's H3 again, on another page. Its CSV export is for machines and can keep the raw form.
- **Fix:**
  - Word the detail per action from a short allow-list of fields people know: the spot's or playlist's name, the time, the target. Use the same word tables as `eventText`.
  - Never show `idempotencyKey`, `ifVersion` or any `*Id` that the Target column already links.
  - Show the target by name with its id in the `title`.
  - Keep `detailText` for the CSV.

**A2. "Selected" is one component in four shapes, three heights and two edge rules.**

- **Pages:** Screens, the spot and playlist editors' stage, Settings → General, the Schedule dialog.
- **Code:**
  - `screens/index.tsx:251-269` (view toggle: bordered group, bordered segments, 36 in 42).
  - `spots/player-stage.tsx:53-63` (stage: borderless track, bordered selected segment, 36 in 44, `rounded-xl` track).
  - `screens/display-hours-editor.tsx:51` (Always on / Set hours: separate **pill** buttons, `rounded-full`, 36).
  - `schedule/entry-dialog.tsx:139-147` (days: seven separate boxes, `rounded-md`, 40 tall, `text-xs`).
- **Screenshots:** [42](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/42-screens-toolbar-closeup-light.png), [06](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/06-spot-editor-desktop-light.png), [16](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/16-settings-general-desktop-light.png), [39](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/39-schedule-new-entry-light.png).
- **Impact:** the same idea (pick one of a few) looks like four different widgets. It makes the product look assembled from parts. It is the "controls that don't match each other" tell (§4).
- **Fix:** one `ToggleGroup` (§1) for every single-choice group of 2–4 options, at `h-10` with one radius: view, stage orientation and zoom, display hours. Days are a multi-select, so `ToggleGroup type="multiple"` with the same look. Keep `Choice` for option cards (templates, transitions).

**A3. The Screens toolbar is nine equal controls on two rows that happen by accident, and on a phone it buries the screens.**

- **Page:** Screens. **Code:** `routes/_app/screens/index.tsx:179-273`, and the comment at `:222`. **Screenshots:** [02-screens-tiles-desktop-light](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/02-screens-tiles-desktop-light.png), [43-screens-toolbar-phone-light](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/43-screens-toolbar-phone-light.png).
- **Desktop:** at 1440 px, search, Group, Manage groups, Group by and Status fill row 1. The view toggle, Filter and ⋯ wrap onto row 2 because `flex-wrap` ran out of room, not by design.
- **Labels:** "Group" (a filter) and "Group by" (a layout) sit next to each other, and nothing says how they differ.
- **Phone:** Group, Group by and Status stack on three lines, though the comment at `:222` says "Group by and Status share a line on a phone, so the first screen stays in the first view". The first tile starts about 660 px down a 844 px screen.
- **Impact:** an operator who opens Screens on a phone because something is wrong sees filters, not screens. On desktop nothing says which control matters. Search and Status do; Group by and the label file menu are rare.
- **Fix:**
  - Row 1: search, Status, view toggle.
  - "Group" becomes a chip in the Filter menu (it is a filter).
  - "Group by" moves into the view toggle's menu or the ⋯ menu.
  - On a phone, show search plus one "Filters" button that opens a sheet.
  - Fix or delete the comment at `:222`.

**A4. The Screens table hides its last column at 1440 px.**

- **Page:** Screens → Table. **Code:** `routes/_app/screens/index.tsx:1070-1071` (`overflow-x-auto` around `min-w-[68rem]`). **Screenshot:** [03-screens-table-desktop-light](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/03-screens-table-desktop-light.png).
- **What happens:** with the sidebar open, the content column is 1086 px and the table needs 1088. The "Last heard" column is cut ("L… HE…", "1(") behind a scroll bar the operator may not notice. The thumbnail column spends 96 px on "Nothing published yet" in 11 px type (`text-2xs`).
- **Impact:** on the most common laptop width, the column that says whether a screen is alive is off screen.
- **Fix:**
  - Drop the table's minimum to fit 1086 px. Narrow the thumbnail to 64 px and wrap "What it is doing" to two lines.
  - Or let the sidebar fold here too.
  - Pin the name column with `sticky left-0` so a scroll keeps the name in view.

**A5. Buttons' focus ring is 2.56:1. Choice's is full strength.**

- **Pages:** every page. **Code:** `components/ui/button.tsx:7` (`focus-visible:ring-[3px] focus-visible:ring-ring/50`), the same in 35 places [measured], against `components/ui/choice.tsx:18` (`focus-visible:ring-3`, full `ring-ring`).
- **Screenshot:** [40-focus-ring-toggle-light](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/40-focus-ring-toggle-light.png) (Choice's full ring). Compare any button with Tab.
- **Measured contrast** [measured]:
  - `#1F3FBF` at 50 % over white is 2.56:1 against white.
  - The dark theme's ring at 50 % over `#0B0D12` is 2.84:1.

  Fields also turn their border to `--ring`, so they pass. Buttons only get the faint ring.
- **Impact:** a keyboard user loses their place on buttons, which are the most common target. WCAG 2.4.13 (AAA) asks for a 3:1 change [verified: [Understanding 2.4.13](https://www.w3.org/WAI/WCAG22/Understanding/focus-appearance.html)]. `README.md` ("every edge, ring … at 3:1") and `test/tokens.test.ts` hold the token to 3:1, but the `/50` in the class undoes it. This is stock shadcn left as it came.
- **Fix:** one focus utility (`focus-visible:ring-3 focus-visible:ring-ring` plus `outline-transparent` for forced colors, as `Choice` has) used by `button`, `input`, `select`, `dropdown-menu` items and links. Add the `/50` case to `tokens.test.ts`'s ring checks.

#### Medium

**B1. The sidebar's header row is wider than the sidebar.**

- **Page:** every page, sidebar open. **Code:** `components/app-shell.tsx:97-115`. **Screenshot:** [02](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/02-screens-tiles-desktop-light.png) (top left).
- **What happens:** "Search and actions ⌘K" is `flex-1` but `whitespace-nowrap` with no `min-w-0`. It will not shrink, so the ✦ Ask the agent button runs to x 272, on the sidebar's border. The nav items stop at x 255, inside 16 px of padding.
- **Impact:** the first thing on every page is misaligned. It reads as unfinished.
- **Fix:** `min-w-0` on the search button and `truncate` on its label, or shorten it to "Search" and keep ⌘K.

**B2. The screen page's Labels card says "No labels yet." above three labels.**

- **Page:** Screen. **Code:** `routes/_app/screens/$screenId.tsx:410-411`. **Screenshot:** [04-screen-detail-desktop-light](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/04-screen-detail-desktop-light.png).
- **What happens:** the empty check counts only the person's labels, then `LabelChips` draws the system labels: `orientation: landscape`, `kind: device`, `timezone: America/New_York`.
- **Impact:** the card contradicts itself, so an operator doubts what a rule or smart group will match.
- **Fix:** say "No labels of your own yet." and title the chips "Automatic", or hide the sentence when system labels show. Give system labels their own row with a muted heading.

**B3. The screen page's header wraps into three uneven rows.**

- **Page:** Screen. **Code:** `routes/_app/screens/$screenId.tsx:192-215`. **Screenshots:** [04 desktop](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/04-screen-detail-desktop-light.png), [04 phone](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/04-screen-detail-phone-light.png).
- **Desktop:** the title row is followed by "Nothing is published to it yet." and Play on this screen…. Then a right-aligned row of Take over, Identify, Restart, Sleep and ⋯ floats under them. Then "Landscape · No group · America/New York" comes after the buttons.
- **Phone:** five buttons take four rows before any content.
- **Impact:** the page's facts (orientation, group, zone) come after its controls, and the actions don't line up with anything.
- **Fix:**
  - Title row: title, status and the meta line together.
  - Action row: Play on this screen… (primary), Take over…, then one "Screen" menu with Identify, Restart and Sleep (live-device actions, rare).
  - On a phone, the primary plus ⋯.

**B4. "+ Filter" opens a modal dialog to pick one label.**

- **Page:** Screens. **Code:** `routes/_app/screens/index.tsx:540-560`. **Screenshot:** [31-screens-filter-open-light](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/31-screens-filter-open-light.png).
- **What happens:** the page dims, and a dialog with one select and Apply says "Screens with any of the values you tick", but there is nothing to tick until a label is chosen.
- **Impact:** a two-step modal for a filter interrupts scanning, and Apply (disabled, pale blue) reads as broken.
- **Fix:** a `popover` (in `cms-ui.md:67`'s list) anchored to Filter, with a `command` list of keys, then values with checkboxes, applied as ticked. On a phone, a sheet.

**B5. One toolbar, three edge colours and two depths.**

- **Pages:** Screens, Audit log, Schedule. **Code:** `ui/input.tsx`, `ui/select.tsx` (`border-input`, `#858FA1`), `ui/button.tsx:13` (`outline`: `border-border-strong`, `#D0D5DD`, `shadow-xs`), the toggle (no shadow). **Screenshot:** [42](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/42-screens-toolbar-closeup-light.png).
- **What happens:** fields at 3:1 are a deliberate choice (`cms-ui.md:16`). But an outline button at 1.47:1 beside them looks like a disabled field, and the toggle looks like a third kind of thing.
- **Impact:** the row looks assembled rather than designed. The light-edged buttons look less clickable than the fields.
- **Fix:** give `outline` buttons `border-input` too (it passes 3:1 and makes them read as controls), and drop `shadow-xs` from both fields and buttons, or keep it on both. Then the toggle (§1) takes the same edge.

**B6. The Schedule dialog mixes native and styled controls.**

- **Page:** Schedule → Schedule a playlist. **Code:** `components/schedule/entry-dialog.tsx:139-147,156-165`. **Screenshot:** [39-schedule-new-entry-light](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/39-schedule-new-entry-light.png).
- **What happens:**
  - The `type="time"` and `type="date"` fields show Chrome's `--:-- --` and `mm/dd/yyyy` with the picker icon in the middle of the field.
  - "Playlist" has a chevron-down and "Plays on" an up-down chevron.
  - Days are `text-xs` in 40 px boxes.
  - The amber note's checkbox label has gaps around the playlist's name ("Publish  Morning loop  too").
- **Impact:** the one form that decides what plays when looks the least finished.
- **Fix:**
  - Style the native date and time fields' `::-webkit-calendar-picker-indicator` to sit at the right, as the select's chevron does.
  - Use one chevron for both pickers.
  - Make days a `ToggleGroup type="multiple"` at `text-sm` (A2).
  - Render the note's label as one text run.

**B7. ALL-CAPS tracked eyebrows, and two sizes of field label in one form.**

- **Pages:** the editors, Settings, ⌘K, the Screens table.
- **Code:**
  - `components/editor.tsx:41` (SOURCE, CONTENT, TIMING).
  - `components/settings/parts.tsx:31,39` (ORGANIZATION, ADMIN).
  - `components/ui/command.tsx:52` (FOR THIS PAGE).
  - `routes/_app/screens/index.tsx:1072` and `settings/screens.tsx:222` (table headers).
  - `components/spots/field-form.tsx` (top-level labels are 15–16 px medium, list-row labels 14 px regular).
- **Screenshots:** [06](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/06-spot-editor-desktop-light.png), [03](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/03-screens-table-desktop-light.png).
- **Impact:** uppercase eyebrows are the template chrome Anthropic's design guidance names as a tell (§4). In the table they also wrap ("SHOULD BE / SHOWING", "DISPLAY / HOURS"). Two label sizes in one form blur what belongs to what.
- **Fix:**
  - Section headings in sentence case at `text-sm font-semibold`, with space above.
  - Table headers in sentence case at `text-xs font-medium`, `whitespace-nowrap`.
  - One label style for every field, with list rows set off by a divider, not a smaller label.

**B8. Empty states: still the dashed box and the icon in a circle, and Schedule's has no way forward.**

- **Pages:** Playlists, Schedule, and every `EmptyState` user. **Code:** `components/page.tsx:18-31`, `lib/sections.ts:78`, `routes/_app/schedule.tsx:97`. **Screenshots:** [00-schedule-empty](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/00-schedule-empty-desktop-light.png), [00-playlists-empty](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/00-playlists-empty-desktop-light.png).
- **What happens on Schedule:**
  - "Nothing scheduled" has no button.
  - The page's Take over and Schedule a playlist are dimmed with no reason given.
  - Publish is the only bright button, with nothing to publish.
  - The plain sentence "No default playlist yet: open a playlist and choose Play on every screen…" is the real next step, but it is not a link.
- **Impact:** a new operator sees a blank page with the wrong button lit. NN/g: say what could be shown and "provide direct pathways" to fill it [verified: [NN/g empty states](https://www.nngroup.com/articles/empty-state-interface-design/)].
- **Fix:**
  - The empty state's action is the step that unblocks: "Choose a default playlist" (to Playlists), or "Make a playlist" when there is none.
  - Disabled buttons say why (`title`, or text beside them).
  - Publish is disabled when nothing is unpublished.
  - Drop the dashed border and the icon disc for a left-aligned line and button in the page's flow. The dashed box is #354's own unslop item.

**B9. In the dark theme, an empty screen's thumbnail melts into its card.**

- **Pages:** Screens tiles, table, screen page. **Code:** `components/screens/screen-thumb.tsx:40` (`bg-stage`), `styles.css:92` (`--stage: #18181a`) against `.dark` `--card: #12151c` (`styles.css:121`). **Screenshot:** [02-screens-tiles-desktop-dark](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/02-screens-tiles-desktop-dark.png).
- **Impact:** in dark mode a tile has no picture edge. "Nothing published yet" floats in the card, and the tile loses its shape and hierarchy.
- **Fix:** an edge on the thumbnail in dark (`ring-1 ring-border`), or a `--stage` one step darker than `--card` in `.dark` (`#000` is the letterbox). Check it with `tokens.test.ts` as an edge at 3:1, or at least 1.5:1 as a surface.

**B10. Settings is a card per field. The editors are a card around the whole page.**

- **Pages:** Settings → General, the spot and playlist editors. **Code:** `routes/_app/settings/general.tsx` (four cards: one input; two selects; one choice; one number), `components/settings/parts.tsx:112` (the save note under the last card), the editors' outer frame (`components/editor.tsx`). **Screenshots:** [16](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/16-settings-general-desktop-light.png), [06](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/06-spot-editor-desktop-light.png), [08](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/08-playlist-editor-desktop-light.png).
- **Settings:** each card repeats a heading and a sentence around one control. "Changes save as you make them." sits under the last card, below the fold at 900 px, where nobody reads it before changing something.
- **Editors:** the editor is one rounded card about 1086 px wide in a 1368 px column. The dark stage stops at 848 px and leaves an empty white panel under it.
- **Impact:** the boxes add borders without adding meaning (#354 U9). The save model, the one thing an operator needs to trust, is hidden.
- **Fix:**
  - Settings: one column of sections with headings and dividers, not cards. The save note goes beside the page title.
  - Editors: drop the outer card and let the stage column fill the height (`sticky top-0 h-svh`) so there is no empty panel.

#### Low

**C1. Copy that makes the operator stop and parse.**

- `components/publishes/latest-publish.tsx:45`: "It changed what no screen plays." On Overview, "None of the screens is playing its latest publish right now."
- **Screenshots:** [01](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/01-overview-desktop-light.png), [02](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/02-screens-tiles-desktop-light.png).
- **Fix:** "No screen plays anything from this publish yet." and "No screen is playing the latest publish."

**C2. Page headers put their button at different heights.**

- **Code:** `components/page.tsx:7` (`sm:items-end`). **Screenshots:** [05](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/05-spots-desktop-light.png), [02](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/02-screens-tiles-desktop-light.png).
- **What happens:** with a two-line description, New spot sits on the description's last line. On Screens, Pair a screen sits on the title's line.
- **Fix:** `sm:items-start`, with the button aligned to the title's line.

**C3. A playlist row's warning is squeezed between the name and the arrows.**

- **Code:** `routes/_app/playlists/$playlistId.tsx:272`. **Screenshot:** [08](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/08-playlist-editor-desktop-light.png).
- **What happens:** "Not in the preview yet. No image for Background photo: choose one." wraps to four lines in about 140 px.
- **Fix:** put the warning on its own full-width line under the row's controls, with a "Choose one" link to the spot.

**C4. Versions mixes mono and sans values.**

- **Code:** `routes/_app/screens/$screenId.tsx:449-466`. **Screenshot:** [04](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/04-screen-detail-desktop-light.png).
- **What happens:** "none" ×3 and `0.0.0-audit` are mono and sit lower than the sans labels and values beside them.
- **Fix:** sans for words (`none`); mono only for the version string, at the same size and baseline (#375's rule).

**C5. The New spot dialog's Create button is below the fold.**

- **Code:** `components/spots/new-spot-dialog.tsx`. **Screenshot:** [34](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/34-new-spot-dialog-light.png).
- **What happens:** at 900 px the dialog opens on the agent's flyer path, then the type radios, then the template grid. The Name field and Create are only reached by scrolling.
- **Fix:** a sticky footer with Name and Create, as the Schedule dialog has. Or put the template grid first and the agent path in a tab.

**C6. Settings' sub-nav repeats the sidebar.**

- **Code:** `components/settings/parts.tsx:39`. **Screenshot:** [16](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/16-settings-general-desktop-light.png).
- **What happens:** "Audit log" and "Your account" appear in Settings' own nav as well as the sidebar and account menu, so at 1440 px there are three columns of navigation.
- **Fix:** drop the two, or link them as text under the sub-nav.

### 3.3 Checked and fine

- **Loading:** `PageSkeleton` after 300 ms, as #376 asked.
- **Error:** `components/route-error.tsx` gives the sentence and Reload for `org_changed`.
- **Menus:** the dropdown menu's items fit the menu's corner ([32](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/32-screens-more-open-light.png)).
- **⌘K:** reads as a menu for people ([35](https://raw.githubusercontent.com/alexrobinett/Signforge2/cms-ux-audit-screenshots/35-command-menu-light.png)).
- **Icons:** one set (lucide), `size-4` almost everywhere.
- **Type:** no arbitrary sizes left in `src`.
- **The sign-in scrim** is the only gradient.

---

## 4. The UX problems typical of AI-generated UI

The problems below recur in UI written by models and by people starting from a kit. Anthropic's own frontend guidance says why: without direction, generated design falls back on defaults that "are defaults rather than choices, and they appear regardless of subject" [verified: [Anthropic, frontend-design skill](https://github.com/anthropics/skills/blob/main/skills/frontend-design/SKILL.md)].

`docs/research/cms-ux.md` §3 already lists the look-level tells (Inter, purple gradients, glass, KPI tiles, sparkles). This list is about **interaction and structure**, and maps each problem to the CMS.

| # | Problem | What the sources say | Where the CMS shows it |
| --- | --- | --- | --- |
| 1 | **A card inside a card; borders inside borders** | NN/g: cards suit "collections of heterogeneous items". For homogeneous items, "consider using a standard vertical list", and do not use cards as "a modern-looking replacement for a list" [verified: [NN/g, Cards](https://www.nngroup.com/articles/cards-component/)]. Anthropic: "content chopped into identical rounded cards" [verified: frontend-design skill]. Refactoring UI's advice to "use fewer borders" (space, background or shadow instead) [unverified: book, not re-read this session] | **Yes.** The view toggle's three borders (§1). Settings' card per field (B10). The editor card around the stage (B10). The latest-publish card on Screens. Spot and playlist **lists** are lists, which is right |
| 2 | **Every element given the same weight** | The same NN/g article: cards give equal weight to every item. Hierarchy comes from making secondary things quieter, not the primary louder [judgement] | **Yes.** Nine equal controls on the Screens toolbar (A3). Five equal outline buttons on the screen page (B3). The Overview's Needs you rows, all one tone though a screen not heard from and one missing a publish are different urgencies |
| 3 | **Generic gradients and shadows** | Anthropic names "purple gradients on white" as the stock look [verified in `cms-ux.md` §3, [Anthropic blog](https://claude.com/blog/improving-frontend-design-through-skills)] | **No.** One `shadow-xs` on controls, no decorative gradients beyond the sign-in scrim. The ✦ purple agent icon is a deliberate actor colour (#354) |
| 4 | **Mixed spacing and sizing scales** | A component kit fixes its own heights (shadcn's Button `h-10`, size `sm` `h-8`). Mixing them with hand-set `h-9` is where the steps drift [judgement] | **Yes, in heights.** 36 (Choice, stage), 40 (Button, fields), 42 (the toggle group), 44 (the stage track) on rows that sit together (A2, §1). Text sizes are clean (0 arbitrary) |
| 5 | **Default shadcn left as it came** | shadcn: "This is not a component library. It is how you build your component library"; the code is "open for modification" [verified: [shadcn docs](https://ui.shadcn.com/docs)] | **Partly.** The tokens are the CMS's own (blue, 3:1 fields, Geist). Left stock: the `ring-ring/50` focus ring (A5), the `shadow-xs` on outline buttons (B5), and the dialog layouts (header, body, right-aligned Cancel and primary) |
| 6 | **Controls that don't match each other** | WAI-ARIA APG gives one pattern per job: a select-only combobox is "functionally similar to an HTML `select`" [verified: [APG select-only combobox](https://www.w3.org/WAI/ARIA/apg/patterns/combobox/examples/combobox-select-only/)]. shadcn ships `toggle-group` for segmented choices [verified] | **Yes.** Four segmented looks (A2). Two select chevrons (B6). Native date and time beside styled fields (B6). Three edge colours on one row (B5) |
| 7 | **Missing states** | NN/g: "Do not default to totally empty states"; say what could appear and how to add it [verified]. WCAG 2.4.7 needs a visible focus state, and 2.4.13 (AAA) asks for a 3:1 change [verified: [Understanding 2.4.13](https://www.w3.org/WAI/WCAG22/Understanding/focus-appearance.html)] | **Mostly covered.** Loading (`PageSkeleton`), refusals and not-current notices exist. Gaps: Schedule's empty state (B8), disabled buttons that don't say why (B8, B4's Apply), and the faint button focus ring (A5) |
| 8 | **Labels written for developers** | #354 H2 and H3 (raw schema names, contract errors) [repo]. GOV.UK lists people trying "to type into the select" among selects' known problems, a reminder that the control has to match the person's model, not the code's [verified: [GOV.UK select](https://design-system.service.gov.uk/components/select/)] | **Yes, in one place.** The audit log's detail line (A1). Elsewhere the copy is plain, with two sentences worth rewording (C1) |
| 9 | **Template chrome: ALL-CAPS eyebrows, a paragraph under every title** | Anthropic's skill calls these default typographic treatments "the commonest tells of a generated page" [verified: frontend-design skill] | **Yes.** Uppercase tracked section labels in editors, Settings, ⌘K and table headers (B7). Most pages still have a one-line description under the title. It is short and mostly useful, so it is not reported |
| 10 | **Target size** | WCAG 2.5.8: pointer targets at least 24×24 CSS px [verified: [Understanding 2.5.8](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html)] | **No problem.** Controls are 36–40 px |

**What makes it read as AI-made, in one line** [judgement]: not one bad component, but the same idea built four ways. The CMS's tokens and copy are already its own. The remaining tells are structural: parts that each look fine and don't agree with each other (A2, B5, B6), boxes that add edges instead of meaning (§1, B10), and the one page that still talks in the API's words (A1).

---

## Sources

- shadcn/ui: [Introduction](https://ui.shadcn.com/docs), [Toggle Group (Radix)](https://ui.shadcn.com/docs/components/radix/toggle-group) [verified]
- Radix Primitives: [Select](https://www.radix-ui.com/primitives/docs/components/select) [verified]
- W3C WAI: [APG select-only combobox](https://www.w3.org/WAI/ARIA/apg/patterns/combobox/examples/combobox-select-only/), [Understanding 2.4.13 Focus Appearance](https://www.w3.org/WAI/WCAG22/Understanding/focus-appearance.html), [Understanding 2.5.8 Target Size (Minimum)](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html) [verified]
- MDN: [`appearance`](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/appearance), [Customizable select elements](https://developer.mozilla.org/en-US/docs/Learn_web_development/Extensions/Forms/Customizable_select) [verified; their compat tables did not come through]
- WebKit: [WebKit Features for Safari 27.2](https://webkit.org/blog/18515/webkit-features-for-safari-27-2/) (Jen Simmons, 2026-10-26) [verified]
- GOV.UK Design System: [Select](https://design-system.service.gov.uk/components/select/) [verified]
- Nielsen Norman Group: [Cards: UI-Component Definition](https://www.nngroup.com/articles/cards-component/) (Page Laubheimer), [Designing Empty States in Complex Applications](https://www.nngroup.com/articles/empty-state-interface-design/) (Kate Kaplan) [verified]
- Anthropic: [frontend-design skill](https://github.com/anthropics/skills/blob/main/skills/frontend-design/SKILL.md) [verified], [Improving frontend design through Skills](https://claude.com/blog/improving-frontend-design-through-skills) [verified in `cms-ux.md`]
- Adam Wathan and Steve Schoger, *Refactoring UI* ("Use fewer borders") [unverified: the Medium excerpt returned 403]
- Repo: #354 and its sub-issues #357–#385; `docs/proposals/cms-ui.md`; `docs/research/cms-ux.md`
