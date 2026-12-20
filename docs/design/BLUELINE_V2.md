# Blueline v2: elevation plan

**Superseded in part:** the Blueprint (v3) look now replaces this doc's colour rules where they differ. See [DESIGN_SYSTEM.md section 13](DESIGN_SYSTEM.md#13-blueprint-v3).

Owner: design director (#16). Status: v2 plan, Dec 17 2026. Builds on [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md) (v1, still in force where this doc is silent). Process rules: [FRONTEND_DESIGN_GUIDELINES.md](FRONTEND_DESIGN_GUIDELINES.md). New tokens are already in [static/shared/ghostline-tokens.css](../../static/shared/ghostline-tokens.css) under "Blueline v2 additions" and synced to all four apps.

The request: make Ghostline more visually striking, make the graphics pop, and make the four apps look like one professional product inside Jira. This doc is the brief for the agents who implement it. Read sections 0 to 3, then your surface in section 4, then the checklist in section 5.

**Ground rules for implementers.** Visual and markup/CSS changes only, plus purely presentational components. Do not change resolver calls, payloads, props contracts or state logic. Re-read each file right before editing. Other agents are working in `static/panel/src/components/capture/CaptureFlow.jsx`, `static/panel/src/lib/capture.js`, `static/panel/src/api.js`, `src/resolvers/*`, the `mockBridge.js` files, and the panel/audit empty states. Leave their work alone. Commit with `scripts/commit-own.sh "#16 v2 <surface>: <msg>" <paths>`, and keep all four builds green.

---

## 0. What v2 changes, in one paragraph

v1 got the concept right (drafting table, blueline ghost, inked/redlined/clouded marks), but it was built timidly. The photos sit on bare page with a 2px rule. The verdict is a flat coloured slab that shouts louder than the photo. Charts are thin. Each app invented its own header, lozenge, ruler and compare control. v2 keeps every v1 rule about evidence and copy. It adds **one signature graphic per surface**, all from the same drawing table, and a **shared kit** so the four apps read as one product:

| Surface | The one signature (where boldness goes) | Motion moment |
|---|---|---|
| Issue panel, verdict | **The review stamp**: the verdict drawn as a square, double-ruled drawing-review stamp in the hero print's title strip, listing all three outcomes with the chosen one inked | Marks draw on the photo, then the stamp seats (260ms) |
| Issue panel, capture | **The ghost** (unchanged from v1): registration snap | Ring closes on the crosshair (420ms) |
| Audit page | **The lightbox**: the wall of still-broken photos laid on a backlit graphite plate with a measuring grid, like transparencies on a light table | Tiles switch on in sequence while their redline brackets draw |
| Dashboard gadget | **The dimension line**: the verified bar drops back from the reported length and a drafted dimension line measures the gap | The drop (560ms), then the dimension line draws |
| Admin settings | **The title block**: the summary table drawn as a real drawing title block, with the sign-off cell using the same stamp as the panel | None. The threshold instrument answers drag |

Everything that is not a photo, a mark, the stamp, the plate or the dimension line stays quiet and Jira-native.

---

## 1. Audit of the current build (screenshots at 1280 and 375, light and dark)

Captured headless from the mock builds: panel (pass, fail, uncertain, baselined, verifying, context, capture), audit (done, review, item detail, calibration), gadget (demo, edit), admin (default). The honest read, studio-critique style:

### What already works
- The audit headline sentence ("10 of 49 work items closed as Done still show the problem.") with the photo wall under it. It is the right idea and the strongest screen.
- Shape-coded verdict glyphs, the revision cloud, the wipe compare, the calibration strip plot and the admin threshold instrument with its live consequence line.
- Barlow / Barlow Condensed and the sentence-case copy. Nothing reads as a template.

### Where it falls flat
1. **The verdict banner fights the photo.** On the panel, a full-width saturated slab (carmine, viridian, ochre) is the loudest object on screen, louder than the evidence. In dark mode the "bold fill" values are pastel (`#4FD1B0`, `#FF7A8E`, `#F2C25E`) and the slab glares like a Bootstrap alert inside Jira's dark chrome. It also repeats the status lozenge one line above it ("Not fixed" twice).
2. **Photos have no presence.** Evidence sits on bare page with a 2px top rule. There is no mat, no edge and no caption hierarchy. At 1280 the hero photo stops at ~615px inside a ~760px column, leaving a dead gutter. The close-up pair floats at the top of the right column with no "Before" / "After" labels on the crops.
3. **Marks are too thin at hero size and too heavy on thumbnails.** One 2px stroke for every scale. On the 600px hero the brackets read as hairlines. On 64px table thumbnails they clog. Callout tags are small pink pills. Five audit tiles in a row all say "Reused photo" with identical red brackets, so the wall reads as repetition rather than evidence.
4. **The wall is under-lit.** Tiles butt together on white with an 8px gap. Burned-in camera timestamps compete with the tags. The most important graphic in the product looks like a thumbnail grid.
5. **Four header grammars.** Panel: lozenge plus sentence. Audit: wordmark, tabs, select. Gadget: a caption and a refresh icon. Admin: a condensed H1 with a lede. Nothing says these are the same product.
6. **Three lozenge styles, three segmented controls, five rulers.** Status lozenges are filled in the panel, tinted in the audit table and outlined as flags. The capture meter, gadget axis, audit chart axis, calibration axis and admin instrument each draw ticks differently. The calibration threshold chart uses 14 to 16px axis labels, while the rest use 12.
7. **Compare control drift.** Panel: "After photo, Wipe, Ghost". Audit: "Wipe, Side by side, Ghost" plus a "Line up photos" checkbox. Different order and different chrome for the same idea.
8. **Charts are timid, and loud in dark mode.** Bars are 12px with no outline. The redline hatch is 2px pink on transparent, which buzzes on dark surfaces. The gadget's segment order (verified, broken, review, unchecked) differs from the audit's (verified, review, broken). The gadget leads with two big percentages (95%, 78%), the stock big-number treatment.
9. **Callout boxes multiply.** The panel's "Came back" note is a pink tinted box. The admin "Signed off." note is a green box with a thick left border, a template tell. The audit footer crams the Teamwork Graph status and a button that looks disabled.
10. **Inconsistent marks of identity.** The audit wordmark glyph is two offset frames. The gadget glyph is a frame with a check that reads as a checkbox, both in the footer and in the edit view title.
11. **Empty space with no job.** Baselined and verifying states leave half the panel blank at 1280. Verifying places two 400px photos 240px apart. The context glance has a 160px thumbnail and one line of text.
12. **Dark mode details.** The review queue's selected row is a heavy brown ochre fill. The plate-like dark areas of admin have no matching surface in the other apps.

---

## 2. The v2 graphic language

### 2.1 Prints, mats and the plate (photo presentation)

Photos are physical prints on a drawing table. Two surfaces hold them:

- **The vellum sheet** (`--gl-mat`) holds a single piece of evidence: the panel hero, the close-up pair, the baseline photo. The sheet has `--gl-sheet-pad` (8px) of vellum around the print and `--gl-radius-container` (6px). The print inside has `--gl-radius-photo` (2px).
- **The lightbox plate** (`--gl-plate`) holds photos that a person *inspects in bulk or compares*: the audit wall, the audit item detail compare, the review queue compare, and the gadget's still-broken tiles. It is graphite-blue (`#1A242B` light mode, `#0D1215` dark mode), never neutral black. It carries the light-table measuring grid (`--gl-plate-grid`: 0.75px dots every 24px at 7%). Padding is `--gl-plate-pad` (16px, 24px when the container is 1024px or wider). Radius is 6px. In dark mode it gets a 1px `--gl-plate-edge` outline, because the plate and Jira's surface are close in value. Jira's own attachment viewer is a dark lightbox, so a dark plate for inspecting photos sits natively in Jira.

Every print, on either surface:
- **Keyline.** A 1px inset line at the photo edge (`box-shadow: inset 0 0 0 1px var(--gl-photo-keyline)` on a pseudo-element over the image; on the plate use `--gl-photo-keyline-plate`). It gives the print an edge on any pixel without a border box. It is not a shadow and has no blur.
- **Role rule.** 3px (`--gl-role-rule`, up from 2px) along the top edge: `--gl-blueline-ink` for before, the verdict color for after, `--gl-border-bold` before a verdict.
- **Caption** below the print: role word in 12/600, then date and person in 12/500 subtle, as one comma-joined phrase. "Before, 3 Dec 09:14, Dana Ortiz". On the plate the caption uses `--gl-plate-text` / `--gl-plate-text-subtle`.
- **On-photo role tags** ("Before" / "After") on crops and compare stages sit top-left / top-right on `--gl-scrim`, 12/600, `--gl-mark-tag-pad`, `--gl-mark-tag-radius`.
- No drop shadows, no grain on the photo, no filters on evidence pixels. The only texture in the system is the plate's measuring grid, and it never sits on a photo.

### 2.2 Marks v2 (drafted, scale-aware)

Stroke follows the photo's *rendered* width, using container queries on the frame (`container-type: inline-size` on the frame, then `@container (min-width: 480px)` and `(max-width: 159px)`):

| Rendered photo width | Stroke | Halo | Bracket arm |
|---|---|---|---|
| 480px and wider (hero, compare) | `--gl-mark-stroke-hero` 2.5px | `--gl-mark-halo-stroke-hero` 5px | clamp(14px, 18% of short side, 32px) |
| 160 to 479px (tiles, close-ups) | `--gl-mark-stroke` 2px | `--gl-mark-halo-stroke` 4px | clamp(10px, 18%, 28px) (v1) |
| under 160px (table thumbs, chain thumbs) | `--gl-mark-stroke-thumb` 1.5px | `--gl-mark-halo-stroke-thumb` 3px | clamp(6px, 22%, 12px). No tags, no leaders. |

- **Leader line**: 1px plus a 3px halo. It ends at the bracket corner in a filled dot of radius `--gl-mark-leader-dot` (3px) in the mark color. A dimension-style leader dot is drafting practice and tells the eye where the callout attaches.
- **Callout tag**: 12/600, `--gl-mark-tag-pad` (2px 6px), radius `--gl-mark-tag-radius` (2px), filled with the mark color, text `--gl-mark-label-text`, and a hairline halo `--gl-mark-tag-keyline` (a 1px box-shadow ring, which reads as an inked edge and is not elevation). The tag carries a 12px glyph before the words when the reason is not visual: the loop glyph for "Came back", the stacked-frames glyph for "Reused photo", the clock glyph for "Taken before the report". The wall then stops reading as five identical pink pills.
- **Revision cloud**: the scallop radius scales with the box. Use 5px arcs under 160px, 7px from 160 to 479px, and 9px from 480px. Choose the count that divides each edge evenly. Alternate arc radius by ±1px so the cloud reads as drawn rather than stamped from a template.
- **Burned-in camera timestamps** in sample photos stay (they are evidence). Tags must never be placed over the bottom 12% of a tile, where cameras print them. Prefer the top-left outside corner of the region.

### 2.3 The review stamp (verdict seal)

The verdict is drawn as a **drawing-review stamp**, the rectangular stamp facilities and construction teams put on submittals and as-builts ("No exceptions taken / Revise and resubmit / Rejected"). It replaces the full-width coloured banner. It is square, crisp, sentence case and never rotated or distressed.

```
╔════════════════════════════════════════════╗   outer rule 2px, gap 3px, inner rule 1px, all in verdict ink
║ ■  Not fixed                                ║   glyph 20px + word: Condensed 600 28/32
║    Oil is still pooling below the outlet    ║   reason: Barlow 400 14/20, text color
║    flange.                                  ║
║ ─────────────────────────────────────────── ║   1px rule in verdict border color
║ ○ Verified   ■ Not fixed   ◇ Needs review   ║   outcome row: 12/500. Chosen outcome: ink color, filled glyph, 600.
║                                             ║   Others: text-subtlest, hollow glyph
║ Sure, 88%. Checked 16 Dec 18:29             ║   12/500 subtle, tabular numbers
╚════════════════════════════════════════════╝
```

- Body fill: `--gl-{state}-wash` (one step lighter than `-bg`; in dark mode a deep tint). Rules and glyph: `--gl-{state}` ink. Word: `--gl-text`. This works in Jira dark with no pastel slab.
- Size: `min-width: var(--gl-stamp-min)` (260px), `max-width: var(--gl-stamp-max)` (440px), padding `--gl-stamp-pad-block` / `--gl-stamp-pad-inline` (12px / 16px). Radius 0, because stamps are drafted objects.
- Build the double rule with `border: var(--gl-stamp-rule-outer) solid` plus `outline: var(--gl-stamp-rule-inner) solid; outline-offset: calc(-1 * (var(--gl-stamp-rule-outer) + var(--gl-stamp-rule-gap) + var(--gl-stamp-rule-inner)))`. Or use an inset `box-shadow` pair: `inset 0 0 0 3px var(--gl-{state}-wash), inset 0 0 0 4px var(--gl-{state})`. Both are flat lines, not elevation.
- The outcome row is `aria-hidden="true"`. The heading (the word) and the reason carry the accessible meaning, exactly as today.
- Reviewer overrides ("Approved by Dana Ortiz") add one more line inside the stamp, under the rule: "Reviewed by Dana Ortiz, 17 Dec 11:05". It is the countersignature.
- Pending/verifying uses the same frame with a **dashed** single rule in `--gl-pending` and no outcome chosen (all three hollow). The stamp is visibly waiting to be filled in.
- The same component (markup and CSS) appears in admin's title block for "Signed off", and as a compact version (word plus glyph, single rule, no outcome row) in the audit item detail header.

### 2.4 The dimension line (gaps)

Wherever the product measures the gap between what Jira reports and what the photos verify, draw an **architectural dimension line** under the bars: a 1px `--gl-dim-line` running from the verified end to the reported end, `--gl-dim-offset` (6px) below the lower bar. It has 45-degree slash ticks of `--gl-dim-tick` (7px) at both ends, plus 1px extension lines rising to each bar end. The label is centered above the line, 12/600, tabular: "17 points". If the gap is narrower than 56px, the label sits to the right of the reported end. The accessible name stays on the bar group ("17 percentage points not verified"), and the dimension SVG is `aria-hidden`. Use it in the gadget hero pair and the audit headline pair only, not on every row.

### 2.5 Data viz v2
- **Segment order everywhere**: Verified, Needs review, Still broken, Not checked. That runs from good to bad, so the gap sits at the right end of every bar and the dimension line measures it. The gadget must switch to this order (markup order only).
- **Patterns get a body and an outline.** Still broken = `--gl-viz-broken-pattern` (1.5px carmine hatch at 135°, 5px pitch, over `--gl-fail-bg`). Needs review = `--gl-viz-review-pattern` (1px ochre stipple at a 4px pitch over `--gl-uncertain-bg`). Each patterned segment gets a 1px inset outline in its ink (`box-shadow: inset 0 0 0 1px var(--gl-viz-broken)`). Not checked stays as a 1px outline with no fill. This calms the dark-mode buzz and still holds up in grayscale.
- **Bar heights**: `--gl-viz-bar-hero` 20px (gadget pair), `--gl-viz-bar-page` 16px (audit), `--gl-viz-bar` 12px (per-person rows, month columns are 24px wide). Radius 0.
- **Values at bar ends** use `--gl-font-figure` (Condensed 600 20/24, tabular) in the gadget and audit headline pair. They replace the 28px hero percentages.
- **One ruler** (section 3.4) on every axis.

---

## 3. Shared kit (integration)

### 3.1 Header grammar (one grammar, four surfaces)
Every surface opens with the same two-part row: **identity on the left, context and utilities on the right**, then a 1px `--gl-border` rule.

| Surface | Left | Right |
|---|---|---|
| Panel | Status lozenge, then a one-sentence state ("Checked just now"). No wordmark, because Jira already shows the app name. | Refresh icon button (32px) |
| Audit | Wordmark (glyph 20px plus "Ghostline", Condensed 600 20/24). Tabs on the next row, with a 2px `--gl-ink-fill` underline on the selected tab. | Project select, then "Getting started" and "Load sample data" as subtle buttons |
| Gadget | Scope sentence "FAC, last 90 days" in 14/600 | Refresh icon button |
| Admin | Page title "Ghostline settings" (Condensed 600 28/32) with the lede below, at most 60ch | "Saved 3 days ago", 12/500 subtle, aligned to the title's baseline |

Heights: header row 40px minimum. Gap to first content: 16px (panel, gadget), 24px (audit, admin).

### 3.2 Wordmark
One glyph everywhere: two offset frames (16px grid, 1.5px stroke). The back frame is `--gl-blueline-ink` and the front is `currentColor`. The gadget's check-in-frame glyph is retired, because it reads as a checkbox. "Ghostline" is in Condensed 600. It appears in the audit header, the admin footer line, the gadget footer and the gadget edit title, never inside the panel.

### 3.3 Lozenges and chips
- **Status lozenge** (one per item, the verdict or state): 20px high, `--gl-radius-lozenge`, 12/600, 12px glyph plus word, background `--gl-{state}-bg`, text `--gl-{state}`, and a 1px inset `--gl-{state}-border`. The same everywhere: panel status line, audit table, review list, item detail, gadget, admin examples. The panel's filled lozenge becomes this one.
- **Flag chip** (secondary reasons such as "Reused photo" or "No capture time"): 20px, transparent background, 1px `--gl-border`, 12/500 `--gl-text-subtle`, with a 12px glyph in the state color. Rows show at most 2 chips, then "+1 more" as text.
- Never fill a chip with the bold verdict fill. Bold fills are for chart bars only.

### 3.4 One ruler
A 1px `--gl-viz-grid` baseline, minor ticks `--gl-ruler-tick-minor` (4px) every 10, major ticks `--gl-ruler-tick-major` (8px) at 0, 50 and 100, and labels 12/500 `--gl-viz-label` at 0, 50 and 100 only (calibration may also label the threshold). The **index** (capture meter, admin threshold, calibration threshold) is one component: an 8px downward triangle in `--gl-ink-fill`, with a tag below it (12/600, `--gl-on-ink` on `--gl-ink-fill`, 2px radius, tabular) that shows the value. It replaces the admin's round thumb tag and the calibration's floating "Threshold 74%" text. Use it in the capture meter, gadget, audit gap chart, calibration strip plot, the threshold-moves chart (its axis labels drop from 14 to 16px down to 12) and the admin instrument.

### 3.5 One compare control
Same labels, order, icons and chrome in panel and audit: **After photo, Side by side, Wipe, Ghost**. Each surface shows only the modes it already supports, but in this order. Do not add modes or change state logic. Style: the shared segmented control (3.6). "Line up photos" is a checkbox to the right of the segmented control in both apps, with the same label. The wipe handle is a 2px white line with a 4px halo. The grip is a 32px round showing the registration glyph. Role tags sit on the stage corners.

### 3.6 Segmented control, buttons, tabs
- **Segmented**: a 32px track on `--gl-neutral-fill`, 4px radius, 2px inner padding. The selected segment is `--gl-surface` with a 1px `--gl-border-bold` inset and 14/600 text. On the plate, the track uses `--gl-plate-raised` and the selected segment uses `--gl-plate` with a 1px `--gl-plate-rule`. Used for compare modes, period pickers (audit, gadget edit), and admin choices.
- **Buttons**: primary is ink (`--gl-ink-fill`), 40px high, 14/600, 16px horizontal padding. Secondary is `--gl-neutral-fill`, 32px. Text buttons are underlined 1px at 3px offset. One primary per view. The audit footer's "Publish FAC verdicts" is secondary, not a disabled-looking grey.
- **Tabs**: 14/600, 40px row, selected underline 2px `--gl-ink-fill`, count as a status lozenge style chip.

### 3.7 Notes (no more tinted callout boxes)
Notices such as "Done is blocked", "Came back", "Sent to the review queue" and "Signed off" are **note rows**: a 16px glyph in the state color, 14/400 text, a 4px gap to an optional link, and no background box or left border. Group them under the punch list, separated from it by a 1px rule. Remove the left-border banner treatment from admin.

### 3.8 Type and rhythm
- Scale: 12, 14, 16, 20, 28, 40, plus **48** (`--gl-size-48`) only for the audit headline when its container is 1100px or wider (`--gl-font-headline` clamps from 28 to 48). Display text uses `--gl-tracking-display` (-0.012em) and `text-wrap: balance`. Body prose uses `text-wrap: pretty`.
- Tabular numbers on every figure, count and percentage (`[data-gl-numeric]`).
- Section heads: h2 Condensed 600 20/24, with 24px above (panel) or 48px above (audit, admin), and 12px below to the content. A 1px `--gl-border` rule sits 24px above the head on audit and admin only. Do not add new labels above headings.
- Spacing rhythm: panel 8/16/24, audit and admin 16/32/48, gadget 8/16/24. Nothing else.

### 3.9 Colour depth (still native in Jira)
Layers, from back to front: Jira surface (`--gl-surface`), vellum sheet (`--gl-mat`), lightbox plate (`--gl-plate`), print, marks. The verdict tints work in three steps: wash (stamp body, selected rows), bg (lozenges, chart bodies) and ink (text, rules, glyphs). Bold fills appear only in bars. There are no gradients other than the hatch, stipple and plate-grid patterns.

### 3.10 Motion summary (one moment per surface, everything else answers the user)

| Moment | Spec |
|---|---|
| Panel verdict | Brackets draw (stroke-dashoffset, `--gl-dur-moment` 420ms, `--gl-ease-out`), the tag fades in (140ms), then the stamp **seats**: `opacity 0 to 1` and `transform: scale(1.04) to scale(1)` over `--gl-dur-land` (260ms) with `--gl-ease-land`, starting at 560ms. The outcome row's chosen glyph fills in the same frame. Runs once, on the transition into a verdict (not on every mount of an old verdict). |
| Panel verifying | Punch-list rows ink in as results arrive (`--gl-dur-state` 220ms each, 120ms stagger if they arrive together). The prints follow the backend stage: during same-place the before photo is traced over the after print (blueline recipe, 0 to 40% over `--gl-dur-moment`, tag `Before, traced`), held 300ms after the answer, then faded over 220ms; from the close-up comparison on, the reported area is marked on the after print with pending dashes (`Checking here`) that ink to the answer colour over 220ms. A stage ruler in the stamp's meta line moves its index tick to tick over `--gl-dur-state`; no live stage shows a hollow index at the first tick. The stamp itself does not move. Reduced motion shows each stage's end state at once. |
| Capture | Registration snap (v1, unchanged). |
| Audit wall | **Lights on.** Each of the first `--gl-stagger-cap` (12) tiles goes from `filter: brightness(0.45) saturate(0.6)` to `none` over `--gl-dur-light` (320ms, `--gl-ease-out`), staggered `--gl-stagger` (45ms). Its brackets start drawing 120ms after the tile begins to light (420ms). Tiles after 12 render lit. Once per audit result, not on tab switches. The filter applies to the tile wrapper on the plate as a transition state only. It never persists on evidence. |
| Gadget | **The drop.** The verified bar starts at the reported width and retracts to its value over `--gl-dur-drop` (560ms, `--gl-ease-drop`). Then the dimension line's extension lines and slash ticks draw (stroke-dashoffset, 220ms), and its label fades in (140ms). |
| Admin | None. The threshold index follows the drag 1:1, and the consequence line updates in place. |
| Everywhere | Hover and press are a 140ms background or outline change. No lifts, no fade-up on sections, no count-ups. `prefers-reduced-motion` sets every new duration token to 1ms (already in the tokens). Every moment then renders in its final state. |

---

## 4. Per-surface briefs

### 4a. Issue panel (`static/panel`)
**Signature: the review stamp seated in the hero print's title strip.**

1. **Remove the full-width verdict slab** (`.gl-verdict` with `-pass/-fail/-uncertain` fills). Render the same content (glyph, word, reason, certainty line) as the review stamp (2.3) inside the hero sheet. Keep the element's heading semantics and `aria-live` exactly as now. Map the certainty line into the stamp's last line: "Sure, 88%. Checked 16 Dec 18:29".
2. **Hero sheet.** Wrap the hero (`.gl-hero`) in a vellum sheet: `--gl-mat` background, 8px pad, 6px radius. The print fills the sheet's width (remove the `justify-content: flex-start` shrink, and cap height at 520px with `object-fit: contain`, which letterboxes onto the mat). Below the print, the **title strip** is a two-column row inside the sheet: the stamp on the left (it wraps to full width under 520px container width) and the caption on the right ("After, 16 Dec 18:29, Marco Ruiz", 12/600 + 12/500), aligned to the stamp's top. The 3px role rule sits on the print. Compare modes (Wipe, Ghost) render inside the same sheet, so the sheet never jumps.
3. **Layout at 760px and wider**: hero sheet 3fr, detail 2fr, with a 24px column gap. The detail column order is: close-up pair, punch list, why, notes. At 520 to 759px everything stacks. Under 520px the stamp goes full width under the print.
4. **Close-up pair** (`.gl-closeups`): one vellum sheet holding the two crops at the same scale with an 8px gap. Each crop gets an on-photo role tag ("Before" top-left, "After" top-right) and the role rule. The caption "Close-up of the reported area" sits below. Marks use the 160 to 479px row of the marks table.
5. **Punch list** (`.gl-punch`): a 24px glyph column, label 14/600, answer 14/400, a 1px `--gl-rule` between rows, and 12px vertical padding. The row glyph for the decisive answer (the one that set the verdict) is drawn at 20px. Everything else stays as in v1.
6. **Notes**: convert `.gl-note-fail` (Came back) and the lock line to note rows (3.7). If both before-crop thumbnails for the recurrence are already in props, show the chain mini graphic: two 48×36 prints joined by a 1px redline with the loop glyph. Otherwise use the glyph only. Do not fetch.
7. **Status line**: the shared status lozenge (3.3) plus the sentence. The duplicate verdict word is gone, because the stamp now owns it.
8. **Baselined**: the before print in a vellum sheet with the blueline rule and ghost-blue numbered tags. The right column is "The reported problem" list, whose number badges use exactly the on-photo tag style (same size, color and keyline). Primary action "Capture after photo" plus the "Upload a photo instead" text button sit directly under the sheet. Show the pending stamp (dashed, all outcomes hollow) under "The reported problem" as the preview of what the check will produce. It fills the empty half and teaches the outcomes.
9. **Verifying**: before and after prints in one sheet at equal widths (1fr 1fr, 8px gap) that fill the column, with captions under each. The pending stamp sits under the pair, and the punch list rows ink in under it.
10. **Context glance** (`ContextView`): the before print fills the available width up to 320px, in a sheet. Next to it (or under it, under 360px) is an **empty after frame**: a dashed 1px `--gl-border-bold` rectangle at the same aspect ratio, with a centered 12/500 line "After photo goes here". The pair concept then reads at a glance. The lozenge and summary stay on top.
11. **Capture** (CSS only, because CaptureFlow.jsx is owned by another agent): the meter uses the shared ruler and index (3.4). The control rail keeps 44px targets. Check the camera stage frame gets the 3px blueline role rule.
12. **Dark mode**: the stamp body uses the dark washes, so there are no pastel slabs. Check the role tags and keylines on dark mats.

Done when: at 1280 the hero print, stamp and close-ups align on one top edge and nothing floats. At 375 the order is print, stamp, close-ups, punch list, notes, actions, with no overflow. The verdict is legible in grayscale by glyph, word and the stamp's outcome row.

### 4b. Audit page (`static/audit`)
**Signature: the lightbox plate under the wall, lights coming on as the redlines draw.**

1. **Header** per 3.1: wordmark left, project select and subtle buttons right, tabs on the second row with the 2px ink underline.
2. **Hero block**: a two-column grid at 1024px and wider. The headline sentence (`--gl-font-headline`, up to 48px, balanced, at most 18ch per line) sits left. The reported/verified pair (20px bars, values in `--gl-font-figure`, dimension line, shared ruler) sits right, **bottom-aligned to the headline's last baseline** (`align-items: end`). The lede sits under the headline (16/24, at most 60ch), then the "Open the review queue" text button. Under 1024px they stack: headline, lede, pair.
3. **The plate**: the wall (`.wall`) sits on `--gl-plate` with `--gl-plate-grid`, 16px padding (24px at 1024px and wider), and 6px radius. Grid: `repeat(auto-fill, minmax(176px, 1fr))`, gap 12px. Before the first row, a plate caption (12/500 `--gl-plate-text-subtle`) states the sort order, for example "Newest Done first". Tiles are 4:3 prints with the plate keyline and a 3px redline role rule. Tags follow 2.2 (reason glyph inside the tag, never in the bottom 12%). The tile caption sits on the plate: key 12/600 `--gl-plate-text`, then "Done 41 days ago, Marco Ruiz" 12/500 subtle, at most 2 lines with ellipsis. "Show all 38" is a plate text button in `--gl-plate-text`. Focus on the plate uses `--gl-plate-focus` with a 2px offset. Hover/focus cross-fades the before ghost exactly as now (140ms).
4. **Lights-on moment**, per 3.10. Gate it on the first render of a finished audit result (reuse whatever "first render" signal the existing bracket draw uses).
5. **Item detail** (`ItemDetail`): the header row is the compact stamp (word plus glyph, single rule), the key and the summary. The compare stage (`.compare__stage`) sits on the plate. The compare control follows 3.5. The details list uses the punch-list row grammar from the panel (glyph column, label, answer). "Open FAC-143 in Jira" is the secondary button with the open-in-Jira icon.
6. **Where the gap is**: bars 16px, v2 patterns with outlines, segment order per 2.5, a one-line legend (glyph swatch plus word, 12/500), counts right-aligned and tabular ("3 of 9" 14/600, "4 still broken" 12/500 subtle), and the shared ruler.
7. **Came back**: prints at 120×90 on a vellum sheet, joined by a 1px redline connector with the loop glyph in a 20px circle (`--gl-surface` fill, 1px redline). Captions use the print caption grammar.
8. **Reused photos**: the stacked-frames graphic uses real offset prints (2 to 3 layers, 4px offset, keylines, top layer with the redline rule) at 96×72.
9. **Every checked work item (table)**: thumbnails 80×60 prints with thumb-scale marks (no tags). Verdict is the status lozenge. Flags are at most 2 chips plus "+n more". Certainty is "Sure" in 14/400 with the number in 14/400 subtle and tabular. Row padding is 12px. Filter buttons use the segmented/chip style with counts in a 12/600 tabular span.
10. **Review queue**: list rows have 88×66 prints. The selected row gets `--gl-{state}-wash` with a 3px inset left rule in the state ink. Remove the heavy brown fill in dark mode. The compare stage sits on the plate. The decision buttons stay equal weight (secondary, 40px, glyph plus word), and show keyboard-shortcut keycaps as 20px outlined boxes, 12/600.
11. **Calibration**: the strip plot uses 10px shape glyphs (circle approved, square rejected) on a 1px baseline. The threshold is the shared index plus a 2px `--gl-ink-fill` line. The threshold-moves chart moves to the shared ruler, with axis labels at 12px and the line at 2px ink. The "this project" mark is the registration glyph. Corrections list rows use the punch-list grammar, and the reviewer's quote uses the existing quote rule.
12. **Footer** (`TeamworkGraphStatus`, `PublishReportButton`: CSS only, because another agent is editing PublishReportButton.jsx): one note row (3.7) with the status glyph and sentence, with the publish action as a secondary button aligned right. Body 12/500 subtle at most 80ch.

Done when: in both modes the wall reads as one lit object from across the room, and the plate, tags and captions hold 4.5:1. The headline and pair share a baseline at 1280. At 375 the plate is edge-to-edge inside the 16px page gutter, with 2 tiles per row (`minmax(148px, 1fr)` under 520px).

### 4c. Dashboard gadget (`static/gadget`)
**Signature: the drop and the dimension line.**

1. **Header** per 3.1: scope sentence and refresh.
2. **Hero pair**: the label above each bar is 14/600 ("Reported fixed", "Verified fixed"). Bars are `--gl-viz-bar-hero` (20px), with the value at the right end of each bar in `--gl-font-figure` (20px, not 28). The verified bar uses v2 segment order and patterns. The **dimension line** (2.4) sits under the verified bar, measuring to the reported end, labeled "17 points". The shared ruler sits below it. Drop the standalone big percentages.
3. **Claim line**: "13 work items closed as Done still show the problem." in 16/600, then "6 more need review." in 14/400 subtle, then the "Open audit" text link. At most 52ch.
4. **By month**: 24px-wide columns with v2 patterns and outlines and a 1px baseline. The selected month gets `--gl-neutral-fill` behind its column and label (current), with the summary line above it as now.
5. **Where the gap is**: per-person rows with 12px bars in v2 order, the name as a text link 14/600, and "6 of 12 verified" right-aligned 12/500 tabular.
6. **Still broken tiles** (360px and wider): on a small plate (12px padding, 8px gap), using the same tile component and tags as the audit wall. Captions on the plate.
7. **Footer**: the coverage line at 12/500 subtle and the new wordmark (3.2).
8. **Edit view**: the title row is the wordmark glyph plus "Real fix rate" Condensed 600 20/24, with the description 12/500 subtle at most 48ch. Fields are 16px apart, labels 14/600 above. Period uses the shared segmented control. Save is ink primary, Cancel secondary. The checkbox-looking glyph is gone.
9. **Loading**: two ruler outlines (v1). The dimension line is not drawn until data arrives.

Done when: at 300px wide the hero pair, dimension line and claim line fit with no wrap in the numbers. At 500px the tiles show. Reduced motion shows the final bars and dimension line instantly.

### 4d. Admin settings (`static/admin`)
**Signature: the title block.**

1. **Header** per 3.1: "Ghostline settings" and the lede on the left, "Saved 3 days ago" on the right.
2. **Title block** (`.title-block`): one table, not cards. It has a 2px `--gl-ink-fill` outer rule and 1px `--gl-border-bold` inner rules, with radius 0 (it is a drafted object). Cells have 12px/16px padding. The label is 12/500 subtle (sentence case, no caps, even though real title blocks use caps). The value is `--gl-font-figure` (Condensed 600 20/24). The sub line is 12/500 subtle with an optional 12px glyph. **The bottom-right cell** (where a drawing's sign-off lives) holds the compact review stamp: "Signed off" with the pass glyph when setup passes, or the dashed pending stamp "Not signed off" with the count of open checks. At under 720px the block becomes 2 columns, and at under 420px 1 column, with the sign-off cell last.
3. **Setup checklist**: the punch-list row grammar (glyph column, title 16/600, body 14/400). The status word sits right-aligned in 12/600 state ink. The "Signed off." note under the list becomes a note row (3.7) because the title block now owns the stamp. No left-border banner.
4. **Section nav** (left rail): 14/500, selected item 14/600 with a 2px `--gl-ink-fill` left rule. The count "3 of 3" in 12/500 subtle.
5. **Threshold instrument**: it sits on `--gl-mat` in both modes, so it is no longer a dark well in one mode and light in the other. The pass zone is `--gl-pass-wash` with a 1px `--gl-pass-border` left edge at the threshold. Example markers are the 16px verdict glyphs on 1px stems. The axis is the shared ruler, and the threshold is the shared index plus tag. The consequence sentence sits above the instrument in 16/600.
6. **Project rows**: the key chip is 12/600 on `--gl-neutral-fill`, 3px radius. The gate state ("Blocked if its workflow has the rule") is 12/500 with the lock glyph, right-aligned.
7. **Choice rows** (When Ghostline isn't sure): the selected row is `--gl-surface-sunken` with a 1px `--gl-border-bold` inset, not a heavy left bar. Example lozenges use the shared status lozenge.
8. **Save bar**: the primary "Save changes" button is ink, 40px. The toast copy is unchanged.

Done when: the title block reads as one drafted object in both modes, and the same stamp is recognizably the panel's. Each section starts with a rule plus an h2 and nothing else.

### 4e. Cross-cutting (every app)
1. Tokens: use only `--gl-*`. The v2 tokens are already synced. Do not hand-edit `src/styles/ghostline-tokens.css` copies.
2. Shared kit, implemented per app (each app has its own components folder, so copy the CSS rules and keep class names parallel, prefixed as the app already does): print + keyline + role rule + caption; plate; marks v2 with container queries; status lozenge and flag chip; the review stamp (full, compact and pending); the dimension line; the ruler and index; the segmented control; note rows; the wordmark glyph.
3. Icons: one set grammar (16px grid, 1.5px stroke, square caps, miter joins). New glyphs needed: clock ("Taken before the report"). Reuse the loop, stacked frames, lock, open-in-Jira and registration glyphs. Each app's `Icons.jsx` gets the same path data for shared glyphs. Diff them while you work and keep the panel's as the reference.
4. Focus: `--gl-focus-ring` on surfaces and `--gl-plate-focus` on the plate, with `--gl-focus-halo` on photos.
5. Copy: unchanged from v1, section 11. New strings in this doc: "Newest Done first", "After photo goes here", "17 points", "Not signed off", "+1 more", "Reviewed by Dana Ortiz, 17 Dec 11:05". All are sentence case, and no new label sits above a heading.

---

## 5. Integration checklist (run on every surface before calling it done)

- [ ] The header row follows 3.1 (identity left, context right, rule under).
- [ ] The wordmark glyph is the two-offset-frames glyph wherever it appears.
- [ ] Every photo is a print: keyline, 3px role rule, caption grammar, on a vellum sheet or the plate.
- [ ] Inspection surfaces (wall, compare, review, gadget tiles) are on the plate, with the measuring grid.
- [ ] Marks use the scale-aware strokes. Tags have the keyline and reason glyph, and avoid the bottom 12%.
- [ ] Verdicts appear as the status lozenge (small) or the review stamp (large). There are no full-width coloured slabs and no bold fills outside chart bars.
- [ ] Bars use v2 order (Verified, Needs review, Still broken, Not checked), patterns with body and outline, and one ruler.
- [ ] Compare controls read "After photo, Side by side, Wipe, Ghost" (in that order, showing only supported modes).
- [ ] Segmented controls, buttons, tabs and chips match 3.3 and 3.6.
- [ ] Notices are note rows, with no tinted boxes or left-border banners.
- [ ] Type sizes are only 12/14/16/20/28/40/48, with tabular figures on all numbers.
- [ ] Exactly one thing moves unasked, and reduced motion shows final states.
- [ ] Light and dark are checked with `html[data-color-mode]` at 320, 375, 768, 1280 and 1440. There is no horizontal overflow.
- [ ] No ALL CAPS, no middle-dot meta, no arrows on buttons, no monospace, no drop shadows on prints or cards.
- [ ] `node tools/ui-smoke/smoke.mjs` passes (no console errors, axe serious/critical clean, no 375px overflow).

---

## 6. Review against the brief and the generic-defaults list: what changed and why

A first draft of this plan was written, then checked against the skill's list of AI-design defaults and against "would a similar prompt land here anyway?". Each revision:

| First draft | Tell or problem | Revised to | Why |
|---|---|---|---|
| "Make it pop" with neon glow halos (blurred `drop-shadow` in mark colour) around every bracket and tag | Glow is the generic way to make graphics pop. It also blurs evidence edges. | Scale-aware stroke weights, crisp hairline halos, a leader dot, and reason glyphs in tags | Pop comes from line weight and contrast, the way a drafter would do it. The evidence stays sharp. |
| Soft drop shadows under every photo to give "depth" | The SaaS-card kit's identical soft shadow | A 1px print keyline plus two physical surfaces (vellum sheet and lightbox plate) | Depth comes from layering real materials, not from one shadow on everything. |
| A rotated, distressed rubber stamp reading "FIXED" / "NOT FIXED" | ALL CAPS, fake texture, cliché (v1 already rejected it) | A square, double-ruled drawing-review stamp in sentence case that lists all three outcomes with one inked | Grounded in submittal and as-built review practice. The outcome row is information, not decoration. |
| The whole audit page in a dark theme with mark colours as accents | Near-black page with bright accents (tell #2) | Only the inspection surface is a graphite-blue plate (`#1A242B`, not `#111`). The page stays Jira-native. | Light tables and Jira's own media viewer are dark for photos. The darkness is a bounded object with a job. |
| Film grain and a paper texture on the mats and photos for "lighting" | Decorative texture with a performance cost, and it alters evidence | A 0.75px measuring-dot grid on the plate only, never on a photo | Cutting mats and light tables have measuring grids, so the texture carries a meaning (scale and alignment). |
| Gadget hero: 56px "78%" with "VERIFIED FIXED" eyebrow, gradient bar and count-up | Big number with small label, caps eyebrow, gradient, scattered motion | Values at bar ends at 20px, and a dimension line that measures the gap ("17 points") | The gap is the story. A drafted dimension says "measured" more convincingly than a large number. |
| A coloured accent word in the audit headline ("still show the problem" in carmine) | Accenting a single phrase | Headline in one colour, larger (48px) and balanced, with the measured pair aligned to its baseline | v1 rule kept. Emphasis comes from size and alignment. |
| Section eyebrows ("Evidence", "Findings", "Calibration") above each h2 | Unnecessary labels above headings | Rule plus h2 only | Headings already say it. |
| Admin summary as six stat cards with icons | Identical rounded cards | One drafted title block (2px outer rule, shared inner rules), with the sign-off cell holding the stamp | It is a title block. Facilities admins read drawings. |
| Fade-and-rise entrance on every panel section, plus hover lifts on audit tiles | Scattered motion | One moment per surface (stamp seats, lights on, the drop). Hover is a 140ms colour change only. | Motion means "registered" or "resolved", as in v1. |
| Left-border coloured banners for notes ("Came back", "Signed off") | Template callout | Note rows: glyph plus sentence, with no box | Fewer containers, and the photo stays the loudest thing. |
| Status lozenges with mixed fill styles per app | Inconsistency, not a tell, but it reads as unfinished | One lozenge and one chip spec | Integration was the user's explicit ask. |

**The similar-prompt test.** A generic "make the verification dashboard pop" lands on dark mode, glowing neon charts, big KPI numbers, glassmorphism cards and animated counters. v2 lands on a stamp, a light table, a dimension line and a title block. Each comes from facilities drawings, and each is placed once per surface. The rest of the screen stays quiet and Jira-native. Spend the boldness there, and take one accessory off everything else.

---

## 7. Token additions (already in `static/shared/ghostline-tokens.css`, synced to all apps)

| Group | Tokens | Light | Dark |
|---|---|---|---|
| Plate | `--gl-plate`, `--gl-plate-raised`, `--gl-plate-text`, `--gl-plate-text-subtle`, `--gl-plate-rule`, `--gl-plate-edge`, `--gl-plate-focus`, `--gl-plate-grid`, `--gl-plate-pad`, `--gl-plate-gap` | `#1A242B`, `#222E36`, `#E4ECEF` (13.2:1), `#A3B3BC` (7.3:1), 14% rule, no edge, `#85B8FF` (7.7:1) | `#0D1215`, `#151C21`, same text, edge `#2B353C` |
| Prints | `--gl-photo-keyline`, `--gl-photo-keyline-plate`, `--gl-role-rule` (3px), `--gl-sheet-pad` (8px) | keyline graphite 16% | keyline white 10% |
| Washes | `--gl-pass-wash`, `--gl-fail-wash`, `--gl-uncertain-wash`, `--gl-pending-wash` | `#F2FAF7`, `#FDF4F6`, `#FDF7E8`, `#F1F8FB` (state ink on wash 5.7 to 6.1:1) | `#10241F`, `#2C161B`, `#271F0E`, `#0F252E` (ink on wash 6.8 to 9.8:1) |
| Stamp | `--gl-stamp-rule-outer` 2px, `-rule-inner` 1px, `-rule-gap` 3px, `-pad-block` 12px, `-pad-inline` 16px, `-min` 260px, `-max` 440px, `-glyph` 20px | | |
| Marks | `--gl-mark-stroke-hero` 2.5px, `--gl-mark-halo-stroke-hero` 5px, `--gl-mark-stroke-thumb` 1.5px, `--gl-mark-halo-stroke-thumb` 3px, `--gl-mark-leader-dot` 3px, `--gl-mark-tag-pad`, `--gl-mark-tag-radius` 2px, `--gl-mark-tag-keyline` | | |
| Dimension | `--gl-dim-line`, `--gl-dim-stroke` 1px, `--gl-dim-tick` 7px, `--gl-dim-offset` 6px | | |
| Viz | `--gl-viz-broken-pattern`, `--gl-viz-review-pattern`, `--gl-viz-bar-hero` 20px, `--gl-viz-bar-page` 16px, `--gl-viz-bar` 12px, `--gl-ruler-tick-minor` 4px, `--gl-ruler-tick-major` 8px, `--gl-ruler-index` 8px | | |
| Type | `--gl-size-48`, `--gl-leading-48` 52px, `--gl-font-headline`, `--gl-font-figure`, `--gl-tracking-display` | | |
| Motion | `--gl-dur-land` 260ms, `--gl-dur-light` 320ms, `--gl-dur-drop` 560ms, `--gl-ease-land` `cubic-bezier(0.22, 1.25, 0.36, 1)`, `--gl-ease-drop` `cubic-bezier(0.65, 0, 0.35, 1)`, `--gl-stagger-cap` 12 | | Reduced motion: all 1ms, linear |

Forced colours: the plate maps to `Canvas` / `CanvasText`, and the grid is removed.
