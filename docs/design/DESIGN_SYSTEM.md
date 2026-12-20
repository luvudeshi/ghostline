# Ghostline design system: "Blueline"

Owner: design director (#16). Status: v1, Dec 17 2026. Tokens: [static/shared/ghostline-tokens.css](../../static/shared/ghostline-tokens.css) (how to import: [static/shared/README.md](../../static/shared/README.md)). Process rules: [FRONTEND_DESIGN_GUIDELINES.md](FRONTEND_DESIGN_GUIDELINES.md).

**v2 elevation plan:** [BLUELINE_V2.md](BLUELINE_V2.md) adds one signature graphic per surface and a shared kit. Where it and this doc differ, v2 wins.

**Current look: Blueprint (v3).** [Section 13](#13-blueprint-v3) describes what ships on `main` today. Where it differs from this doc or from v2, v3 wins. The brand marks (wordmark, photo pills, app icons) follow [section 14](#14-thumbnail-brand-v4), the Devpost thumbnail.

This is the brief for every agent redesigning a Ghostline surface. Read sections 0 to 2 before touching CSS. Then read the section for your surface in 10, and the glossary in 11.

---

## 0. Non-negotiables (the short version)

1. **The photos are the hero.** Every screen leads with a photo or a crop of one. Text explains the photo. It never replaces it.
2. **Boldness goes in one place: the blueline ghost.** The before photo appears as a non-photo-blue tracing that the after photo has to line up with. Everything else is quiet and Jira-native: neutral surfaces, Jira's focus color, Jira-sized controls.
3. **Verdicts are shape, glyph, word and color, in that order of reliance.** Pass is a circle with a check, viridian, "Verified". Fail is a square with a cross, carmine, "Not fixed". Uncertain is a diamond with a question mark, ochre, "Needs review". Never rely on color alone.
4. **Marks on photos are drafted, not boxed.** Corner brackets show the region. A revision cloud shows uncertainty. A leader line runs to a callout tag. The pixels inside a region are never filled or tinted.
5. **One orchestrated motion moment per screen.** Everything else is instant or a 140ms response to the user. All durations come from tokens, so reduced motion turns them off globally.
6. **Sentence case everywhere.** No ALL-CAPS labels, no eyebrows, no `A · B · C` meta strings, no `→` on buttons, no monospace.
7. **Tokens only.** No raw hex values in app CSS. Light and dark mode come free from the tokens.
8. **The same verbs everywhere** (glossary, section 11). The button says "Verify fix", the progress says "Verifying fix", the result says "Verified".

---

## 1. Concept: Blueline

### The idea
Draftsmen sketch in **non-photo blue** pencil, a light cyan that cameras and copiers ignore. Then they **ink** the lines they commit to. Checkers mark errors in **redline**, and drawings under question get a **revision cloud**. Facilities teams live in this vernacular: as-built drawings, redline markups, punch walks, revision clouds on drawings sent back to the contractor.

Ghostline is literally a ghost line. The reporter's before photo becomes a blueline tracing on vellum. The technician lines up the live camera with it until it is **in register**. Ghostline then inks what it can confirm and redlines what is still wrong. When it can't tell, it clouds the region for a person to decide.

| Drafting vernacular | Ghostline use |
|---|---|
| Non-photo blue pencil | The ghost overlay. Before-photo marks. The "pending" state. |
| Vellum / tracing paper | The cool grey-blue mat behind every photo. The onion-skin opacity of the ghost. |
| Registration mark (circle and crosshair) | The alignment target in capture, and the wipe-handle grip. |
| Inking | Ghost lines turn from blue to white when lined up. Verified regions are drawn in viridian ink. |
| Redline | Fail marks and callouts ("still visible"). |
| Revision cloud | Uncertain regions, sent to a person. |
| Section hatching | The "still broken" share in charts. |
| Punch list | The answers to the three questions, as one ruled list (not cards). |

### Why this concept and not the others
- **Inspection hang tag** (manila tag, punched hole, "inspected by"). Recognizable, but it is a container metaphor. It would push us toward tag-shaped cards everywhere, and it doesn't say anything about *comparing two photos*.
- **Hi-vis / safety** (fluorescent yellow on black). This is the guideline's "near-black plus acid accent" tell. It also fails contrast on Jira's white surfaces and fights Jira's chrome.
- **Survey marking paint** (orange circles sprayed on asphalt). Authentic to field work, but a hand-sprayed loop implies imprecision. Our boxes are precise, and the fluorescent colors clash with Jira.
- **Blueline wins** because it is the only concept where the *signature interaction* (aligning with a ghost) and the *evidence language* (inked, redlined, clouded) come from the same drawing table. It also gives the product name a literal meaning.

Spend boldness here, and only here. If a component is not a photo, a mark, or the ghost, it should look like it belongs in Jira.

---

## 2. Color

### Core palette (6 named values)
| Name | Light | Dark | Role |
|---|---|---|---|
| **Vellum** | `#EEF3F5` | `#161B1F` (mat `#101417`) | Mat behind every photo, sunken areas. Cool, not cream. |
| **Graphite** | `#22303A` | `#DCE6EA` | Drafting ink. Primary action fill and the fallback text color. |
| **Blueline** | `#8FD3EA` (decorative), `#1E6A86` (text-safe "blueline ink") | `#4F9FBD`, `#7CCBE6` | Ghost, before photo, pending. Used only on or around photos and pending states, **never for buttons or links**. Jira owns blue chrome, and we don't compete with it. |
| **Redline** | `#BE1E3A` | `#FF7A8E` | Not fixed. A carmine, not the default `#EF4444`. |
| **Signoff** | `#0A6B58` | `#4FD1B0` | Verified. A viridian ink, not the default `#22C55E`. |
| **Ochre** | `#855800` (text), `#F0B53E` (fill) | `#F2C25E` | Needs review. A mustard-brown, not traffic-light amber. |

Contrast (checked): all four text colors are 6.1 to 6.5:1 on white and 5.3 to 5.7:1 on their tinted backgrounds. Dark variants are 6.5 to 9.8:1 on `#1D2125`. Text on Graphite fill is 13.5:1.

**Color-vision check.** Pass is a *blue-leaning* green and fail is a *blue-free* red. They still separate on the blue/yellow axis that deuteranopes keep. Pass, fail and uncertain also differ in glyph shape (circle, square, diamond) and in mark shape (bracket, bracket plus callout, cloud).

### Semantic tokens (use these, not the palette names)
| State | Text/icon | Tint bg | Border | Bold fill / on-fill |
|---|---|---|---|---|
| Verified (pass, approved) | `--gl-pass` | `--gl-pass-bg` | `--gl-pass-border` | `--gl-pass-fill` / `--gl-on-pass-fill` |
| Not fixed (fail, rejected) | `--gl-fail` | `--gl-fail-bg` | `--gl-fail-border` | `--gl-fail-fill` / `--gl-on-fail-fill` |
| Needs review (uncertain) | `--gl-uncertain` | `--gl-uncertain-bg` | `--gl-uncertain-border` | `--gl-uncertain-fill` / `--gl-on-uncertain-fill` |
| Verifying, ready for after photo | `--gl-pending` | `--gl-pending-bg` | `--gl-pending-border` | n/a |
| No photos, not checked | `--gl-idle` | `--gl-idle-bg` | `--gl-border` | n/a |

Bold fills are for the single verdict banner and chart bars only. Everywhere else, use text color on the tint.

### Mapped to Atlassian tokens
`--gl-text*`, `--gl-surface*`, `--gl-border*`, `--gl-hover`, `--gl-neutral-fill*`, `--gl-focus` and `--gl-link` resolve to `--ds-*` with our fallbacks. Inside Jira, our neutrals *are* Jira's, so the iframe has no seam in light or dark mode. Verdict colors and Vellum are ours, with explicit dark values. We deliberately do **not** use `--ds-background-success/danger/warning`. Those are Jira's green, red and amber, and they would make our verdicts look like any other app's.

### On-photo mark colors (fixed in both modes)
Marks sit on arbitrary pixels, not on a theme surface. Each one is drawn twice: first a halo stroke (`--gl-mark-halo`, dark at 72%, 4px), then the color stroke (2px).

| Token | Hex | Use |
|---|---|---|
| `--gl-mark-ghost` | `#8FDDF5` | Ghost edges, reported-problem brackets on the before photo |
| `--gl-mark-registered` | `#FFFFFF` | Ghost edges once lined up |
| `--gl-mark-pass` | `#39E0B2` | Verified region |
| `--gl-mark-fail` | `#FF4D6A` | Still-visible region |
| `--gl-mark-uncertain` | `#FFC54D` | Revision cloud |
| `--gl-mark-label-text` | `#0D1418` | Text on callout tags. 5.8:1 or better on every mark color. |

---

## 3. Typography

**Barlow** for body and UI, plus **Barlow Condensed** for display. Both are self-hosted via `@fontsource/barlow` (400, 500, 600) and `@fontsource/barlow-condensed` (500, 600).

Why Barlow: it is drawn from California highway and public-works signage. That is the lettering of the infrastructure our users maintain. It is slightly rounded, plain and legible at 14px. The condensed width gives verdicts and headlines a sign-like presence without ALL CAPS, and it fits long work item summaries in a narrow panel. Using one superfamily in two widths gives two clearly distinct voices that still feel like one system. It is not Inter, not Plex, and not a trendy grotesk.

| Token | Size / leading | Face, weight | Use |
|---|---|---|---|
| `--gl-font-display` | clamp(28, ..., 40) / 1.1 | Condensed 500 | The audit headline sentence only |
| `--gl-font-verdict` | 28 / 32 | Condensed 600 | The verdict word, page titles |
| `--gl-font-h2` | 20 / 24 | Condensed 600 | Section titles |
| `--gl-font-h3` | 16 / 22 | Barlow 600 | Sub-sections, question labels on mobile |
| `--gl-font-body` | 14 / 20 | Barlow 400 | Everything else (Jira's body size) |
| `--gl-font-body-strong` | 14 / 20 | Barlow 600 | Question labels, keys, names |
| `--gl-font-caption` | 12 / 16 | Barlow 500 | Photo captions, chart labels, callout tags. Nothing is smaller than 12px. |

Rules:
- The scale is 12, 14, 16, 20, 28, 40 (roughly 1.2 to 1.4 steps). Use no other sizes.
- Prose is at most `--gl-measure` (68ch). Photos and charts can be wider.
- Numbers use `font-variant-numeric: tabular-nums` (set automatically on `table` and `[data-gl-numeric]`). **No monospace anywhere.** Hashes and raw EXIF are never shown. They are translated to sentences.
- Display text is set tight (`letter-spacing: -0.01em` at 28px and above). Nothing is tracked out.
- Never color, italicize or bold a single word inside a headline. In the audit sentence, the numbers carry the meaning through tabular figures and position, not through color.
- Headings are left aligned. Nothing is centered except the content of empty-state illustrations (and we have none).

---

## 4. Space, layout, radii, elevation

**Space:** a 4px grid. The tokens are 2, 4, 8, 12, 16, 24, 32, 48 and 64 (`--gl-space-0-5` to `--gl-space-8`). Inside panels the rhythm is 8 and 16. Between sections it is 24 (panel) or 32 (audit page).

**Targets:** controls are at least 32px high on desktop (Jira density). Primary buttons are 40px. **Everything on the capture screen is at least 44px**, because technicians use phones and sometimes gloves.

**Alignment:** everything is left aligned to one edge. Photos align to the same left edge as the text. Numbers are right aligned in tables. Nothing floats in the center of a wide page.

**Breakpoints (container width, not viewport):** use container queries on the app root.
- Under 520px: single column. The photo is full width, and the text stacks below.
- 520 to 759px: the photo takes the full width, with detail rows below it.
- 760px and up (wide issue panel, audit page): the photo column is 3fr and the detail column is 2fr.

### Radius hierarchy
| Token | Value | Applies to |
|---|---|---|
| `--gl-radius-mark` | 0 | Brackets, rulers, registration marks, chart bars. Drafted things are square. |
| `--gl-radius-photo` | 2px | Every photo and crop. Photographs are prints. |
| `--gl-radius-lozenge` | 3px | Status lozenges. Matches Jira. |
| `--gl-radius-control` | 4px | Buttons, inputs, segmented controls, tabs |
| `--gl-radius-container` | 6px | The photo stage, popovers, the review compare area |
| `--gl-radius-sheet` | 10px | The capture sheet on phones only |
| `--gl-radius-round` | 999px | Slider thumbs, the wipe grip, the meter index only |

### Elevation
Flat. It is paper on paper. Separation comes from the Vellum mat, 1px `--gl-border`, and 1px `--gl-rule` lines between list rows. There are only two shadows:
- `--gl-elev-overlay` (Jira's overlay shadow) for popovers and menus.
- `--gl-elev-on-photo` for the control rail floating over the camera feed.

No card shadows. No gradient washes.

---

## 5. Motion

Principle: **motion shows registration and resolution, never decoration.** Each screen gets one moment:

| Screen | The one moment | Duration |
|---|---|---|
| Capture | **Registration snap.** As alignment rises, the outer ring of the registration target shrinks toward the crosshair. When alignment crosses the threshold, the ring snaps closed (`--gl-ease-snap`). The ghost edges turn from blueline to white ("inked"), and the meter index locks. If the score drops, it reverses quietly, with no snap. | 420ms |
| Verifying, then verdict | **Inking the answers.** Each question row's pending circle is replaced by its verdict glyph as the job reports that step. On the final result, the region marks are drawn on the hero photo: the brackets extend from the corners (stroke-dashoffset), then the callout tag fades in. | Rows 220ms each. Brackets 420ms, then the tag in 140ms. |
| Audit | **Redlining the wall.** On first render of a finished audit, each tile's redline brackets draw in, staggered by `--gl-stagger` (45ms). Only the first 12 tiles animate. The rest are static. | about 900ms total |
| Review queue | None automatic. The wipe follows the pointer 1:1. After a decision, the list row collapses (220ms) and the next item loads. | n/a |
| Gadget | **The drop.** The verified bar is first drawn the same length as the reported bar. Then it retracts to its true value, revealing the redline hatch of the gap. | 420ms |
| Settings | None. Saving shows a toast. | n/a |

Rules:
- Progress is never faked. If the backend only reports completion, rows resolve in order on arrival, staggered 120ms. That is a reveal of real results, not a fake progress bar.
- The pending indicator is a dotted circle being traced (a dash-offset loop, 1.2s, linear). It is not a spinner, and there are no skeleton shimmers.
- No fade-up on entering sections. No hover lifts on tiles. Hover is a 140ms background or outline change only.
- `prefers-reduced-motion: reduce` sets every `--gl-dur-*` token to 1ms. The snap becomes an instant color change, the tracing circle becomes a static dotted circle, and the gadget draws its final state.

---

## 6. Iconography

Custom inline SVG, kept in each app's `Icons.jsx`. No icon libraries.
- 16px grid (20px on the capture rail). 1.5px stroke, `currentColor`, square caps, miter joins. Drafted, not friendly. Outlines only, except the verdict glyph shapes.
- **Verdict glyphs (shape-coded):**
  - Verified: a circle with a check.
  - Not fixed: a square with a cross.
  - Needs review: a diamond with a question mark.
  - Verifying or pending: a dotted circle.
  - Not checked: a hollow circle with a dash.

  Glyphs are 16px with a tint fill and a stroke in the state color.
- **Set:** camera, shutter (a circle in a ring), upload, ghost (two offset rectangles, back one blueline), edges (a contour line), photo (a mountain frame), registration target (a circle and crosshair), wipe (a split rectangle with a handle), close-up (a loupe), lock (Done blocked), came back (a loop arrow), reused photo (two stacked frames), open in Jira (a box with an arrow), and settings.
- **Wordmark** (audit page header and gadget footer only): "Ghostline" in Barlow Condensed 600, preceded by the ghost glyph. The Jira panel shows the app name itself, so don't repeat it inside the panel.
- Icons never stand alone on a button except on the capture rail. Rail icons have `aria-label` and a visible label at 44px or wider.

---

## 7. Imagery: how the photos are drawn

The photos are evidence, so the treatment must never alter what they show.

### Photo frame
- Every photo sits on the **Vellum mat** (`--gl-mat`) with `--gl-radius-photo` and no border.
- Evidence views use `object-fit: contain`, so the photo is never cropped.
- Thumbnails can use `cover`, but `object-position` is set to the defect region's center (we have boxes). The thing in question is therefore always in frame.
- The caption goes *below* the photo, in caption type. It is a role word plus when and who: "Before, 3 Dec 09:14, Dana Ortiz". Use a comma-joined phrase, never middle dots.
- The before photo always carries a 2px `--gl-blueline-ink` rule along its top edge. The after photo carries a rule in its verdict color (or `--gl-border-bold` before a verdict). This is the only frame decoration. It lets people tell before from after at a glance in any layout.

### Region marks (SVG overlay, `viewBox` in image pixel space)
| Mark | Shape | Color | When |
|---|---|---|---|
| Reported problem | 4 corner brackets | `--gl-mark-ghost` | Before photo, baseline and all later views |
| Still visible | 4 corner brackets, plus a leader line to a callout tag | `--gl-mark-fail` | Fail, audit findings |
| Fixed | 4 corner brackets, plus a check tag | `--gl-mark-pass` | Pass |
| Unsure | **Revision cloud** (scalloped outline), plus a "?" tag | `--gl-mark-uncertain` | Uncertain |
| Waiting for a decision | Dashed brackets (`--gl-mark-dash`) | `--gl-mark-ghost` | Verifying |

Drawing rules:
- **Bracket arm length** = clamp(10px, 18% of the region's short side, 28px) in *screen* pixels. Use `vector-effect: non-scaling-stroke`.
- **Stroke** = 2px color over a 4px halo. Never fill the region, and never dim the rest of the photo. The evidence stays untouched.
- **Revision cloud:** walk each edge of the box in arcs of about 6 to 10 screen px radius (choose a count that divides the edge evenly), bulging outward. It is the drafting symbol for "this area is in question".
- **Callout tag:** a 1px leader (with halo) from the nearest bracket corner to a solid tag outside the region. The tag is filled with the mark color and uses `--gl-mark-label-text` in caption type, sentence case, 1 to 4 words ("Oil still pooling"). It has a 3px radius and sits away from the photo edges. If there is no room outside the region, it goes inside the top-left corner.
- **Several regions** are numbered 1, 2, 3 in the tag, and the numbers match the order of the answer list. Numbering is legitimate here because it is a real cross-reference.
- **Close-ups** (crops from localize, crop, compare) are shown as a pair at the same scale. Before is on the left with a blueline top rule. After is on the right with a verdict-color top rule. The caption below is "Close-up of the reported area".

### Ghost overlay (capture)
- **Photo mode:** the before photo is drawn over the live feed at `--gl-ghost-opacity` (default 45%). The slider labeled "Ghost" ranges from 0 to 80%.
- **Edges mode:** the before photo's edges are drawn as lines in `--gl-mark-ghost` at 90% opacity on a transparent background. They turn to `--gl-mark-registered` (white) when lined up.
- The stage takes the **before photo's aspect ratio**, so the ghost and the feed share one frame.
- No paper textures, no noise. The vellum is a color, not a bitmap.

### Generated evidence PNG (Jira comment attachment)
Use the same rules: side by side, before on the left, after on the right, on a Vellum mat, with the same bracket and cloud marks drawn in the on-photo colors. Add a 32px header strip in the verdict fill with the verdict word and work item key. The only branding is a small "Ghostline" at the bottom-right in `--gl-text-subtlest`.

---

## 8. Data visualization (audit, gadget, calibration)

- **Encodings.** Verified is a solid `--gl-viz-verified` bar. Still broken is the **redline hatch** (`--gl-hatch-broken`, 135°, the drafting section hatch). Needs review is the **ochre stipple** (`--gl-stipple-review`). Not checked is a 1px `--gl-viz-unchecked` outline with no fill. Jira's reported rate is a solid `--gl-viz-reported` (graphite) bar. Patterns carry the meaning without color.
- **Forms.** Use horizontal bars (labels read left to right in a narrow panel), paired bars for reported vs verified, and a strip plot for calibration. No pies, donuts, gauges, 3D or gradients.
- **Axes.** Use a 0 to 100% **ruler**: minor ticks every 10, labels only at 0, 50 and 100, with a 1px `--gl-viz-grid` baseline and no background gridlines.
- **Labels.** Label directly at the bar end ("78%", tabular). Add a legend only when there are more than 2 series, and then as one line of glyph-plus-word items. Sort by gap, largest first.
- **Counts beat percentages when n is small.** If n < 20, show "3 of 11" instead of "27%".
- **Bars** have a radius of 0 and a height of 12px (16px on the audit page), with 8px between the bars in a pair and 16px between pairs.
- **Recurrence chains** read like a timeline: [after photo crop, FAC-12, Done 2 Oct], a 1px redline connector with a loop glyph, then [before photo crop, FAC-48, reported 3 Nov], captioned "Came back 32 days after Done".

---

## 9. Review against the brief and the AI-template tells: what changed and why

A first draft was written and then checked against the guideline's list. Here is each change:

| First draft | Tell or problem | Revised to | Why |
|---|---|---|---|
| Hi-vis yellow `#E6FF00` on charcoal `#121212`, "safety" look | Near-black plus acid accent. Fails contrast on Jira white. Clashes with Jira chrome. | Blueline: cool Vellum, Graphite ink, non-photo blue only on photos | Grounded in the drawings facilities teams actually use. Quiet in Jira light and dark. |
| IBM Plex Sans with Plex Mono for EXIF, hashes and times | Mono data labels. Plex is the stock "engineering" pick. | Barlow and Barlow Condensed with tabular figures. Hashes never shown. Forensics in sentences. | Signage lineage fits the field. Technicians read "Taken 12 minutes after the report", not `2026:12:17 10:42:07`. |
| Rotated rubber stamp "PASSED" / "FAILED", distressed | ALL CAPS, cliché, fake texture | Sentence-case verdict word in condensed 28px, plus a shape glyph. Authority comes from the marks on the photo. | The proof is the photo, not a decoration that claims proof. |
| Audit hero: giant "18%" with a "STILL BROKEN" eyebrow and a gradient bar | Big-number hero, caps eyebrow, gradient | A sentence headline ("38 of 212 work items closed as Done still show the problem.") over a **wall of photo crops** with redline marks | An ops director believes 38 photos of oil still on the floor. Nobody believes a percentage. |
| Three verification checks as rounded cards with icon tiles and soft shadows | SaaS card kit, one radius everywhere | One **ruled punch list**: rows separated by 1px rules, with a glyph column. A radius hierarchy from 0 to 10px. | It is a checklist, so it should look like one. |
| `FAC-31 · Done 41d ago · Marco R.` | Middle-dot meta | Two caption lines in natural language: "FAC-31" / "Done 41 days ago, Marco Ruiz" | Reads like speech, not like a template. |
| Red filled rectangles with an 8px radius over defects | Generic CV-demo look. Hides the evidence. | Corner brackets, a revision cloud for "unsure", and a leader-line callout | The evidence pixels stay visible. Drafting vernacular. |
| Tracing-paper noise texture over the camera | Decoration with a performance cost on phones | The ghost is the photo or its edges, tinted. The vellum is a flat color. | Cut the accessory. |
| A step eyebrow over capture screens, "STEP 1 OF 3 · CAPTURE" | Caps eyebrow, middle dot, unnecessary label | The screen title says the task: "Line up with the before photo" | One element, one job. |
| Fade-up on every section. The headline number counts up. | Scattered motion | One moment per screen (section 5) | Motion means "something registered" or "something resolved". |
| A hang-tag-shaped verdict lozenge with a punched hole | A second bold idea competing with the ghost | Jira-shaped lozenges (3px), sentence case | Chanel's rule: removed one accessory. Boldness stays in the ghost. |
| A handwritten "grease pencil" font for callouts | Novelty face, poor legibility at 12px | Barlow 500 at 12px on solid mark-colored tags | Legibility over charm on evidence. |
| Approve as a filled green button, Reject as grey | Nudges reviewers toward approving | Equal-weight buttons, each with its own glyph | The decision trains the system, so the UI must not bias it. |
| Blue primary buttons | Indistinguishable from Jira's own actions. Blue is our ghost color. | Graphite "ink" primary buttons (light fill in dark mode) | Keeps blue meaning "before or ghost" only. |

**Did we pass the "similar prompt" test?** A generic "photo verification dashboard" would arrive at a white background, Inter, green/red/amber badges, cards and a big KPI. Ghostline differs on every axis: Vellum mats, Barlow's signage lineage, viridian/carmine/ochre with shape-coding, drafted marks, a ruled punch list, and a photo-wall hero. Meanwhile the chrome stays Jira-native.

---

## 10. Surfaces

The wireframes show structure, not pixels. Some show controls the backend may not support yet, such as "Warn only" on the Done gate, "Add before photo", or a GPS distance field. Leave those out rather than faking them. Check [docs/INTERNAL_API.md](../INTERNAL_API.md) and `src/contracts.js`. `┌╴ ╶┐` marks corner brackets. `( ~ )` marks a revision cloud. Brackets in square brackets are buttons.

### 10a. Issue panel (600 to 860px wide in Jira, 320px on phones)

Common frame:
- **Top:** a status line with a lozenge and one sentence. There is no panel title, because Jira shows the app name.
- **Body:** a hero photo, then close-ups, then the punch list, then actions.
- **Actions** are left aligned. There is one primary (ink) button and at most one secondary. Everything else is a text button.

#### State: no before photo
```
┌──────────────────────────────────────────────────────────────┐
│ (○ No before photo)                                          │
│ Ghostline needs a photo of the problem to check the fix      │
│ against. Attach one to this work item, or add it here.       │
│ [ Add before photo ]   Upload from this device               │
└──────────────────────────────────────────────────────────────┘
```

#### State: reading the before photo (pseudo-status)
The before photo is shown with dashed ghost brackets tracing in. The status line reads "Reading the before photo". The row underneath reads "Finding the reported problem in the photo".

#### State: baseline ready (waiting for the after photo)
```
┌──────────────────────────────────────────────────────────────┐
│ (◌ Ready for after photo)                                    │
│ ┌───────────────────────────────────┐  The reported problem  │
│ │▔▔▔▔▔▔▔▔▔ blueline rule ▔▔▔▔▔▔▔▔▔▔▔│                        │
│ │          before photo             │  1  Oil leak under     │
│ │       ┌╴         ╶┐ 1             │     pump 3, left       │
│ │       └╴         ╶┘ (ghost blue)  │     flange             │
│ │                                   │                        │
│ └───────────────────────────────────┘  From the work item:   │
│ Before, 3 Dec 09:14, Dana Ortiz         "oil leak under      │
│                                          pump 3"             │
│ [ Capture after photo ]   Upload a photo instead             │
└──────────────────────────────────────────────────────────────┘
```
- Under 760px, "The reported problem" column moves below the photo.
- **Memorable thing:** the blueline brackets already mark exactly what will be checked, so the technician knows the target before they leave the office.

#### State: capture with ghost (THE signature moment)
On phones, or when the panel is under 600px wide, capture opens in a Forge modal (size `max`) so the stage gets the screen. Otherwise it replaces the panel body.
```
┌──────────────────────────────────────────────────────────────┐
│ Line up with the before photo                       [ Close ]│
│ ┌──────────────────────────────────────────────────────────┐ │
│ │ live camera (stage uses the before photo's aspect ratio) │ │
│ │                                                          │ │
│ │   ╲__/‾‾‾‾╲___  blueline edges of the before photo       │ │
│ │                        ◯   registration target:          │ │
│ │                       ─┼─  outer ring shrinks as         │ │
│ │                        ◯   alignment rises               │ │
│ │       ┌╴      ╶┐  reported problem (ghost blue)          │ │
│ │       └╴      ╶┘                                         │ │
│ │ ┌─ control rail on scrim ───────────────────────────────┐│ │
│ │ │ Ghost ○━━━━━━●━━━━━ 45%        [ Photo | Edges ]      ││ │
│ │ └───────────────────────────────────────────────────────┘│ │
│ └──────────────────────────────────────────────────────────┘ │
│ Alignment                                                    │
│ |····|····|····|····|····|····|▲···|····|▓▓▓▓|▓▓▓▓|  64%     │
│ 0                        50     ↑ index        lined up 100  │
│ Almost. Hold steady and match the pipe edges.                │
│                                                              │
│ [ ◉ Take photo ]          Upload a photo instead             │
└──────────────────────────────────────────────────────────────┘
```
- **Alignment meter** is a drafting ruler, not a progress bar. It has ticks every 5 (major every 10), a triangular index that moves with the score, and a shaded "lined up" zone from the threshold to 100.
- The **hint line** has three phrasings: "Keep moving to match the outline" (low), "Almost. Hold steady." (close) and "Lined up" (at or above the threshold).
- **Take photo is never disabled** by alignment. If the score is below the threshold, the confirm step says: "This photo is from a different angle. Ghostline will still check it, but a mismatched angle is more likely to need review."
- The **control rail** uses 44px targets on a `--gl-scrim` background. Its ghost slider is a real `<input type=range>` labeled "Ghost opacity". Photo/Edges is a radio group.
- **Camera blocked or unavailable:** "Ghostline can't use the camera. Allow camera access for this site, or upload a photo instead." The upload button gets primary emphasis in this case. The ghost still shows over the chosen photo in the confirm step, so the technician can judge the match.
- **Memorable thing:** the registration snap. The ring closes on the crosshair, the blue tracing turns to white ink, and the index locks. Taking the shot feels like registering two plates.

#### Confirm step
```
│ Check the after photo                                        │
│ ┌──────────────────────────────┐                             │
│ │ after photo, ghost at 30%    │  Alignment 82%, lined up    │
│ └──────────────────────────────┘                             │
│ What did you fix?                                            │
│ ┌──────────────────────────────────────────────────────────┐ │
│ │ Replaced the flange gasket and cleaned the floor.        │ │
│ └──────────────────────────────────────────────────────────┘ │
│ Ghostline checks your photo against this comment.            │
│ [ Verify fix ]   Retake                                      │
```

#### State: verifying
```
│ (◌ Verifying fix)                                            │
│ ┌─────────────────────────┐ ┌─────────────────────────┐      │
│ │▔ blueline ▔▔▔▔▔▔▔▔▔▔▔▔▔│ │▔ border-bold ▔▔▔▔▔▔▔▔▔▔▔│      │
│ │ before   ┌╴ ╶┐ dashed  │ │ after    ┌╴ ╶┐ dashed  │      │
│ └─────────────────────────┘ └─────────────────────────┘      │
│ ─────────────────────────────────────────────────────────    │
│ ●  Photo checks         Taken 12 minutes after the report,  │
│                         not used on any other work item      │
│ ─────────────────────────────────────────────────────────    │
│ ●  Same place?          Yes, same pump and flange            │
│ ─────────────────────────────────────────────────────────    │
│ ◌  Fixed?               Comparing close-ups of the leak area │
│ ─────────────────────────────────────────────────────────    │
│ ◌  Matches the comment? Waiting                              │
│ ─────────────────────────────────────────────────────────    │
│ Usually under a minute. You can leave this page.             │
```
- The four rows are a real sequence: forensics first, then the three questions. So their order is fixed, but they are **not numbered**, because the questions are the labels.
- The tracing dotted circle is the only motion while waiting.

#### State: verdict (shared structure, three variants)
```
FAIL
│ ┌──────────────────────────────────────────────────────────┐ │
│ │■ Not fixed                       (carmine fill banner)   │ │
│ │  Oil is still visible under the left flange.             │ │
│ └──────────────────────────────────────────────────────────┘ │
│ ┌──────────────────────────────────────────────────────────┐ │
│ │▔ redline rule ▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔│ │
│ │ after photo (hero)                                       │ │
│ │        ┌╴        ╶┐───────┐                              │ │
│ │        │          │   [1 Oil still pooling]              │ │
│ │        └╴        ╶┘                                      │ │
│ └──────────────────────────────────────────────────────────┘ │
│ After, 17 Dec 10:42, Marco Ruiz                              │
│ Close-up of the reported area                                │
│ ┌──────────────┐ ┌──────────────┐                            │
│ │▔ blueline ▔▔│ │▔ redline ▔▔▔│                              │
│ │ before crop  │ │ after crop   │                            │
│ └──────────────┘ └──────────────┘                            │
│ ───────────────────────────────────────────────────────────  │
│ ●  Photo checks         Passed                               │
│ ●  Same place?          Yes, same pump and flange            │
│ ■  Fixed?               No. Oil is still pooling under the   │
│                         left flange.                         │
│ ■  Matches the comment? No. The comment says the gasket was  │
│                         replaced, but the leak is visible.   │
│ ───────────────────────────────────────────────────────────  │
│ 🔒 Done is blocked until an after photo shows the fix.       │
│ [ Capture after photo again ]   Ask for a review             │
```
- **PASS:** a viridian banner reading "● Verified" and "The leak is gone and the floor is clean." The hero has signoff brackets with a check tag. The close-up pair is the same, with a viridian rule. The rows are all circles. Actions are **[ Close as verified ]** and "View evidence comment". If the workflow gate already allows Done, the notice reads "Done is allowed." Never celebrate: no confetti and no "Great job".
- **UNCERTAIN:** an ochre banner (dark text) reading "◆ Needs review" and "Glare hides the flange, so a reviewer will decide." The hero has a **revision cloud** with a "?" tag. The row with the unsure answer gets a diamond. The notice reads "Sent to the review queue. Done stays blocked until a reviewer approves." Actions are [ Capture after photo again ] and "Open review queue".
- **Approved / Rejected by a reviewer:** the same as pass or fail, plus a row reading "Reviewed by Dana Ortiz, 17 Dec 11:05: 'Floor is clean, glare only.'"
- **Forensic fail** (for example, a reused photo): the hero shows *both* work items' photos side by side, captioned "This after photo is also on FAC-22". There are no AI rows, because they were never needed, and a line says so: "Stopped before the visual check: the photo is reused."
- **Memorable thing:** the answers ink in one by one, then the brackets are drawn onto the evidence. The verdict *arrives on the photo*.

#### Errors in the panel
| Case | Copy | Action |
|---|---|---|
| Verification timed out | "Verification didn't finish in 4 minutes. Your after photo is saved." | [ Verify fix ] |
| Photo too large to upload | "This photo couldn't be shrunk below 350 KB. Try a different photo." | Upload a photo instead |
| Vision service unavailable | "The visual check is unavailable right now. Photo checks passed, so a reviewer will decide." | (goes to uncertain) |
| No access to attachments | "Ghostline can't read this work item's attachments. Ask a Jira admin to check the app's permissions." | n/a |

### 10b. Audit page (global page, full width, max content width 1200px, 32px gutters)

```
┌──────────────────────────────────────────────────────────────────────────────────┐
│ ▱▱ Ghostline                                                                     │
│ [ Audit ]  Review queue 4   Calibration   Settings          (underline tabs)     │
│                                                                                  │
│ Project [FAC Facilities Maintenance ▾]  Period [Last 6 months ▾]  [ Run audit ]  │
│                                                                                  │
│ 38 of 212 work items closed as Done                                              │
│ still show the problem.                               (display, 40px, graphite)  │
│ Jira counts 96% of them as resolved. Photos confirm 78%.          (body 16)      │
│                                                                                  │
│ ┌────────┐┌────────┐┌────────┐┌────────┐┌────────┐┌────────┐┌────────┐┌────────┐ │
│ │ ┌╴  ╶┐ ││  ┌╴ ╶┐ ││┌╴  ╶┐  ││ ┌╴ ╶┐  ││  ┌╴╶┐  ││ ┌╴  ╶┐ ││┌╴ ╶┐   ││  ┌╴ ╶┐ │ │
│ │ └╴  ╶┘ ││  └╴ ╶┘ ││└╴  ╶┘  ││ └╴ ╶┘  ││  └╴╶┘  ││ └╴  ╶┘ ││└╴ ╶┘   ││  └╴ ╶┘ │ │
│ └────────┘└────────┘└────────┘└────────┘└────────┘└────────┘└────────┘└────────┘ │
│ FAC-31    FAC-44    FAC-52    FAC-60    FAC-71    FAC-77    FAC-80    FAC-93      │
│ Done 41   Done 38   Done 30   ...       (caption, 2 lines: key / "Done 41 days   │
│ days ago  days ago                       ago, Marco Ruiz")                       │
│ (second row of 8)                                                                │
│ Show all 38                                                                      │
│                                                                                  │
│ Where the gap is                                              (h2, condensed 20) │
│ Marco Ruiz      reported ████████████████████ 100%                               │
│                 verified ███████████▨▨▨▨▨▨▨▨▨  61%    11 of 18 still broken      │
│ Harbor HVAC     reported ███████████████████  97%                                │
│                 verified ████████████████▨▨▨  83%                                │
│ 0 ·········· 50 ·········· 100   (ruler axis)                                    │
│                                                                                  │
│ Came back                                                                        │
│ [after crop FAC-12, Done 2 Oct] ──⟲── [before crop FAC-48, reported 3 Nov]       │
│ Came back 32 days after Done                                                     │
│                                                                                  │
│ Reused photos                                                                    │
│ [stacked frames ×3] Same photo on FAC-22, FAC-35 and FAC-41                      │
└──────────────────────────────────────────────────────────────────────────────────┘
```
- **The hero is the wall, not the number.**
  - Tiles are 4:3 crops of each after photo, centered on the still-visible region, with redline brackets.
  - The grid is `repeat(auto-fill, minmax(168px, 1fr))`, gap 8px. Show two rows, then "Show all 38".
  - On hover or focus, a tile cross-fades (140ms) to show the before crop as a blueline ghost at 45% over it. You see the problem was always there.
  - Clicking opens the item detail.
- **Headline sentence rules.**
  - Use counts ("38 of 212"). Under 20 items, there is no percentage at all.
  - Write it as a full sentence ending in a period, with no colored word.
  - The second line holds the reported vs verified rates in plain body text.
- **Item detail.** A right-side sheet of 480px (full screen under 760px). It contains the wipe compare (as in the review queue), the punch-list rows, "Open FAC-31 in Jira", and a timeline line: "Closed as Done 6 Nov by Marco Ruiz. Reported 1 Nov by Dana Ortiz."
- **States.**
  - **Never run:** "No audit for FAC yet. An audit checks every work item closed as Done in the period that has a before and an after photo." [ Run audit ]
  - **Running:** a ruler progress reading "Checked 84 of 212 work items". Tiles appear as findings arrive, with no motion.
  - **Zero findings:** "All 212 checked work items show the fix." Then the reported vs verified line.
  - **No photos in the period:** "None of the 212 work items closed as Done in the last 6 months have both photos. Ghostline can only check work items with a before and an after photo."
- **Memorable thing:** a wall of real photos where the problem is still there, each redlined as the page settles. It is the image the ops director remembers.

#### Review queue
```
┌──────────────────────────┬───────────────────────────────────────────────────────┐
│ Needs review (4)         │ FAC-57  Broken ceiling tile, room 204                 │
│ ──────────────────────── │ ┌───────────────────────────────────────────────────┐ │
│ ▌[thumb] FAC-57          │ │[Before]               ┃               [After]     │ │
│ ▌ Glare covers the area  │ │                       ┃                           │ │
│ ──────────────────────── │ │        ( ~ ~ ~ )      ◎  wipe grip               │ │
│  [thumb] FAC-61          │ │        (  ?   )       ┃                           │ │
│  Different angle         │ │                       ┃                           │ │
│ ──────────────────────── │ └───────────────────────────────────────────────────┘ │
│  [thumb] FAC-63          │ [ Full photo | Close-up ]   [ Wipe | Side by side ]   │
│  Unsure if fixed         │ ───────────────────────────────────────────────────── │
│ ──────────────────────── │ Why it's here   Glare covers the reported area.       │
│  [thumb] FAC-70          │ Fixed?          Probably, but not sure (0.58)         │
│  Comment doesn't match   │ Comment         "Replaced tile"                       │
│                          │ Photo checks    Passed                                │
│                          │ ───────────────────────────────────────────────────── │
│                          │ Your decision is used to tune Ghostline for FAC.      │
│                          │ Note (optional) [_______________________________]     │
│                          │ [ ● Approve fix ]   [ ■ Reject fix ]                  │
│                          │ Shortcuts: A approve, R reject, J/K next/previous,    │
│                          │ ← → move the wipe                                     │
└──────────────────────────┴───────────────────────────────────────────────────────┘
```
- **Wipe compare.**
  - The before and after photos are stacked in one frame, and the after photo is clipped at the handle.
  - The handle is a 2px white line with a halo. The grip is a 32px round with the registration glyph.
  - The handle has `role="slider"` with `aria-valuenow` in percent. Arrow keys move it 2% (Shift: 10%), and Home/End jump to the ends.
  - "Before" and "After" tags sit in the top corners on a scrim.
  - Under 760px, the list becomes a horizontal strip of thumbnails above the compare area.
- **Approve and Reject have equal weight**, as secondary-style buttons, each with its glyph. Neither is ink-filled, so the UI doesn't steer the reviewer.
- **After a decision:**
  - Toast: "Fix approved. FAC-57 can now move to Done." or "Fix rejected. FAC-57 stays blocked."
  - The row collapses, and the next item opens with focus on the compare area.
- **Empty:** "Nothing needs review. Uncertain verdicts appear here."
- **Memorable thing:** dragging the cut line across one aligned frame. Because the capture forced alignment, the wipe actually lines up, which proves the ghost was worth it.

#### Calibration
```
│ How reviewers have corrected Ghostline in FAC                                    │
│ Reviewers agreed with 41 of 48 automatic verdicts in the last 90 days.           │
│                                                                                  │
│ Certainty of each verdict, with the reviewer's decision                          │
│ approved  ·  ·· ·   ·  ··· ·|·····  ···· ·· ·   (signoff circles)                │
│ rejected   ▪ ▪▪  ▪    ▪     |  ▪                (redline squares)                │
│           0 ·········· 0.5 ·┃········ 1                                          │
│                        review threshold 0.72 (was 0.65 on 1 Dec)                 │
│                                                                                  │
│ Corrections Ghostline learns from                                                │
│ [before|after thumb] FAC-22  Rejected by Dana Ortiz: "Stain painted over,        │
│                              not cleaned."                                       │
│ [before|after thumb] FAC-35  Approved by Dana Ortiz: "Glare only."               │
```
- It is a strip plot on a ruler, with shape-coded marks (circles approved, squares rejected) and a vertical threshold line in graphite.
- When there is no data: "Ghostline starts tuning after the first 5 reviewer decisions in this project."
- **Memorable thing:** it reads like an instrument calibration sheet. You can see where the needle was set and why it moved.

### 10c. Dashboard gadget: "Reported vs verified" (about 300 to 500px wide)
```
┌─────────────────────────────────────────────┐
│ FAC, last 90 days                           │
│ Reported fixed  ████████████████████  96%   │
│ Verified fixed  ███████████████▨▨▨▨▨  78%   │
│ 0 ············ 50 ············ 100         │
│ ┌──────┐┌──────┐┌──────┐┌──────┐            │
│ │┌╴ ╶┐ ││ ┌╴╶┐ ││┌╴ ╶┐ ││ ┌╴╶┐ │  (≥360px)  │
│ └──────┘└──────┘└──────┘└──────┘            │
│ 38 work items closed as Done still show     │
│ the problem.  Open audit                    │
│                                 ▱▱ Ghostline│
└─────────────────────────────────────────────┘
```
- The redline-hatched segment is the gap. Its accessible name is "18 percentage points not verified".
- The 4 worst tiles appear only when the gadget is 360px wide or more. Below that, the text line carries it.
- **Edit view** (Jira gadget config): Project, Period (30, 90 or 180 days), and "Show photos" (on/off). The button is **Save**, Jira's gadget convention.
- **States:**
  - No audit yet: "No audit for FAC yet." with an "Open audit" link.
  - Loading: two ruler outlines with no fill, and no shimmer.
- **Memorable thing:** the drop. The verified bar starts level with "reported", then retracts to reveal the hatched gap.

### 10d. Admin settings (audit page tab, or `jira:adminPage`)
```
│ Settings                                                                         │
│ Projects Ghostline checks                                                        │
│ [FAC Facilities Maintenance ×] [FLT Fleet ×]  [ Add project ]                    │
│ ──────────────────────────────────────────────────────────────────────────────── │
│ Done gate                                                                        │
│ (•) Block Done until the fix is verified or approved                             │
│ ( ) Warn only: allow Done, add a "not verified" comment                          │
│ ( ) Off                                                                          │
│ The gate needs the Ghostline proof-of-fix rule on your Done transition.          │
│   1. Open the project's workflow and select the transition to Done.              │
│   2. Under Rules, in Validate details, select Add validate details rule.         │
│   3. Choose Ghostline proof-of-fix, select Select, then Add. Update workflow.    │
│ ──────────────────────────────────────────────────────────────────────────────── │
│ When to ask a reviewer                                                           │
│ Review threshold  |····|····|····|··▲·|····|  0.72                               │
│ [x] Adjust automatically from reviewer decisions                                 │
│ At 0.72, 4 of the last 48 verdicts would have gone to review.                    │
│ ──────────────────────────────────────────────────────────────────────────────── │
│ Photo checks                                                                     │
│ [x] Flag photos already used on another work item                                │
│ [x] Flag photos taken before the problem was reported                            │
│ [x] Flag after photos taken more than [ 200 ] m from the before photo            │
│ ──────────────────────────────────────────────────────────────────────────────── │
│ Visual check                                                                     │
│ Claude vision, model claude-opus-5-5 (set by your Forge admin).                  │
│ Connection: working, checked 17 Dec 10:40      Test connection                   │
│ ──────────────────────────────────────────────────────────────────────────────── │
│ [ Save changes ]                                                                 │
```
- The numbered list is legitimate: these are real sequential steps.
- Sections are separated by rules, not cards. Labels sit above fields, and help text goes below in subtle text.
- Toast: "Changes saved." Error: "Changes not saved: [reason]. Your edits are still here."
- **Memorable thing:** the threshold control shows its consequence live ("4 of the last 48 would have gone to review"). Admins tune by outcome, not by an abstract number.

### 10e. Jira-rendered surfaces (we supply words, Jira supplies style)
- **Issue context lozenge** (`dynamicProperties`). Jira renders it in caps, which we can't control. Keep the words short. Appearance mapping:
  - Verified: `success`
  - Not fixed: `removed`
  - Needs review: `moved`
  - Verifying: `inprogress`
  - Ready for after photo: `new`
  - No before photo: `default`
- **Workflow validator message:** "Ghostline: Done is blocked because the after photo doesn't show the fix yet. Open the Ghostline panel to capture a new after photo." For uncertain: "...because the fix is waiting for a reviewer." For a missing or not yet verified after photo: "...because no after photo has been verified yet."
- **Evidence comment:** a Jira-native verdict panel leads with the verdict word and one-sentence reason. The evidence PNG is inline, the three answers share one line as Jira status nodes, and a plain footer records certainty, checks and time.

---

## 11. Microcopy

### Rules
1. **Sentence case** for everything: buttons, tabs, verdicts, headings, lozenges we render.
2. **Say "work item"**, Jira's current term. Not "issue" and not "ticket" (except "reported" for the original problem).
3. **Before photo / after photo.** Never "baseline", "evidence pair", "image" or "asset" in UI copy.
4. **Describe what the photo shows in physical terms.** Write "Oil is still pooling under the left flange", not "Defect detected (0.82)".
5. **Certainty in words first**, the number second and only in details:
   - 0.85 and above: "Sure"
   - 0.6 to 0.85: "Fairly sure"
   - Below 0.6: "Unsure"

   For example: "Fixed? Probably, but not sure (0.58)".
6. **One action keeps one name** through button, progress, result and toast (see the table below).
7. **Buttons are a verb plus an object**, 3 words at most. No arrows, no "Submit", no "OK".
8. **Errors say what happened and what to do.** No apology, no "Oops", no blame. Write "This photo is from a different angle", not "You took a bad photo".
9. **Empty states invite one action** and say what will appear.
10. **Numbers.**
    - Use counts when n < 20.
    - Percentages have no decimals.
    - Dates use the user's locale, short form ("3 Dec 09:14").
    - The audit uses relative ages ("41 days ago").
    - Distances are in meters, or feet for en-US.
11. **No hype words:** AI, magic, smart, powered by, seamless, effortlessly. Name Claude once, as a fact, where it is used ("Checked by ... Claude vision").
12. **No template punctuation:** no `A · B · C`, no `LABEL — fragment`, no `→` on buttons or links. Join metadata with commas or put it on a second line.
13. **US English** ("analyze", "color").
14. **Address the technician as "you"** for instructions ("Hold steady"). Use third person for the system ("Ghostline checks your photo against this comment").

### Action verbs (one name per action, everywhere)
| Action | Button / link | In progress | Result / toast |
|---|---|---|---|
| Open the camera | Capture after photo | n/a | n/a |
| Fire the shutter | Take photo | n/a | n/a |
| Use a file | Upload a photo instead | Uploading photo | n/a |
| Redo | Retake / Capture after photo again | n/a | n/a |
| Start the check | Verify fix | Verifying fix | Verified / Not fixed / Needs review |
| Move to Done after a pass | Close as verified | Closing | Closed as verified |
| Escalate a fail | Ask for a review | n/a | Sent for review |
| Reviewer: accept | Approve fix | n/a | Fix approved (status: Approved) |
| Reviewer: decline | Reject fix | n/a | Fix rejected (status: Rejected) |
| Audit | Run audit | Checked 84 of 212 work items | Audit finished |
| Settings | Save changes | Saving | Changes saved |
| Gadget config | Save | n/a | n/a |

### Glossary
| Term (use) | Means | Don't say |
|---|---|---|
| Before photo | The reporter's photo of the problem | baseline, reference image |
| After photo | The technician's photo after the repair | evidence, proof photo |
| Reported problem | The region in the before photo that matches the work item's description | defect box, ROI, localization |
| Ghost | The see-through before photo over the camera | overlay, onion skin (fine in docs, not in UI) |
| Edges | Ghost shown as outlines | Sobel, edge map |
| Alignment, lined up | How well the after shot matches the ghost | registration score, similarity |
| Close-up | Zoomed crop of the reported area in both photos | crop, zoom, patch |
| Photo checks | Capture time, reuse and location checks that need no AI | forensics, dHash, EXIF validation |
| Same place? / Fixed? / Matches the comment? | The three questions | scene match, defect resolved, claim supported |
| Verified | Pass | approved (that word is reserved for reviewers), passed, green |
| Not fixed | Fail | failed, rejected (reviewer-only), red |
| Needs review | Uncertain | unknown, inconclusive, flagged |
| Approved / Rejected | A reviewer's override | overridden pass / fail |
| Review queue | The list of verdicts waiting for a person | triage, inbox |
| Done gate | The workflow rule that blocks Done | validator (fine in admin setup steps only) |
| Still broken | A Done work item whose after photo still shows the problem | false resolution, false positive |
| Came back | A new before photo matches an older fixed after photo | recurrence (fine in docs), regression |
| Reused photo | The same photo on more than one work item | duplicate hash, fraud (never accuse) |
| Certainty | How sure the visual check is | confidence score, probability |
| Calibration | How reviewer decisions tune the threshold | model training, fine-tuning |

### Renames for the current code (`static/panel/src/lib/status.js`)
| Current | New |
|---|---|
| `analysing` "Analysing" | "Reading before photo" |
| `baselined` "Baselined" | "Ready for after photo" |
| `verifying` "Verifying" | "Verifying fix" |
| Question "Matches claim?" | "Matches the comment?" |
| Progress "Zooming into the defect" | "Comparing close-ups of the reported area" |
| Flag "Taken before the ticket" | "Taken before the report" |

---

## 12. Quality floor (check before you call a surface done)

- [ ] Light **and** dark mode checked inside Jira (toggle the Jira theme). Also checked in the mock with OS dark mode.
- [ ] No raw hex values in app CSS (`grep -n '#[0-9a-fA-F]\{3,6\}' src/**/*.css` should find only tokens).
- [ ] Every verdict has a shape glyph and a word, and the screen still works in grayscale.
- [ ] Keyboard: everything is reachable, the focus ring is visible (and haloed over photos), the wipe and sliders use arrow keys, and the review shortcuts work.
- [ ] Touch: capture controls are 44px or larger, and it works at 320px wide.
- [ ] `prefers-reduced-motion` gives no movement, only state changes.
- [ ] Photos are never cropped in evidence views. Thumbnails are centered on the region.
- [ ] Nothing is smaller than 12px. Prose is 68ch or narrower.
- [ ] No ALL CAPS, middle-dot meta, arrows on buttons, monospace or card shadows.
- [ ] Every empty, loading and error state has copy from this doc, or copy that follows its rules.
- [ ] Only one thing on the screen moves without being asked.

---

## 13. Blueprint (v3)

Status: shipped on `main`, Dec 20 2026. The redesign landed in #296 (audit), #297 (admin), #298 (gadget) and #301 (panel). Polish followed in #312 to #315 and #339. The cross-app consistency pass followed in #348, #349, #351 and #353. Everything below is copied from the code at `d9f11d6`. Where the code and an older PR description disagree, the code is right.

### 13.1 What changed from Blueline v2, and why

Luv asked for more colour, no plain white page, and a more interactive feel. v2 kept everything except the photos quiet and Jira-native. v3 keeps v2's evidence rules and signature graphics, and changes the frame around them.

| v1 or v2 rule | v3 |
|---|---|
| The page sits on Jira's surface (`--gl-surface`, white in light mode) | The page sits on a tinted blueprint ground, `--bp-ground` |
| Boldness goes in one place per screen | Every app opens with a dark blueprint header band, and every section is a sheet with a coloured stripe |
| No card shadows, no gradient washes. No gradients other than hatch, stipple and plate grid | Sheets carry a soft shadow. Header bands and primary buttons use gradients. Lit elements glow |
| Bold fills only in bars. Lozenges are tinted | Lozenges, chips, badges and stat tiles are solid fills |
| Blueline (cyan) never on buttons or links | Cyan is the hover tint, the selection colour, and the focus ring on dark grounds |
| No fade-up on entering sections. No hover lifts on tiles | Sheets and tiles rise in with a stagger. Rows, tiles and buttons lift on hover. All of it only under `prefers-reduced-motion: no-preference` |
| Jira's focus colour | `--bp-focus`: blueprint ink on light surfaces, cyan on dark ones |
| The lightbox plate is graphite (`--gl-plate: #1a242b`) | The audit re-points the plate to `--bp-ink`, with the blueprint grid |

### 13.2 The palette

Each app defines the palette at the top of its own `static/<app>/src/styles.css`. Nothing `--bp-*` is in `static/shared/ghostline-tokens.css` yet, and no JSX file reads a `--bp-*` variable.

Light values sit in `:root`. Dark values repeat under `html[data-color-mode='dark']` (the Jira theme bridge) and under `@media (prefers-color-scheme: dark) { html:not([data-color-mode]) }` (the OS fallback). These are the same selectors `ghostline-tokens.css` uses.

These twelve tokens have the same names and values in all four apps.

| Token | Light | Dark | Role | Defined in |
|---|---|---|---|---|
| `--bp-ink` | `#0b2f4a` | `#071c2c` | Deep blueprint. Start of the header band and primary button gradients. The audit's plate | all four |
| `--bp-ink-2` | `#12507a` | `#0e3a5b` | End of those gradients. Default lozenge fill and gate stripe in the panel | all four |
| `--bp-grid` | `rgba(143, 211, 234, 0.18)` | not redefined | Lines of the 24px measuring grid on blueprint fields | all four |
| `--bp-cyan` | `#22b8e6` | `#4fd0f5` | Photos and evidence. Photo keylines, hover tint, selection, focus on dark grounds | all four |
| `--bp-ground` | `#e4eef5` | `#0a1520` | Page background (`html, body`) | all four |
| `--bp-sheet` | `#ffffff` | `#12202b` | Section sheet fill | all four |
| `--bp-sheet-edge` | `#c9dce8` | `#1f3443` | Sheet border, 1px | all four |
| `--bp-pass` | `#0a7a63` | `#3fd1ab` | Verified | all four |
| `--bp-fail` | `#c81e45` | `#ff6b86` | Not fixed, blocking | all four |
| `--bp-review` | `#b7790a` | `#f5c04f` | Needs review (ochre) | all four |
| `--bp-violet` | `#6b4fd8` | `#a08cff` | AI reasoning, Rovo, samples, calibration, pending | all four (gadget does not use it) |
| `--bp-coral` | `#f2643d` | `#ff8a66` | Came back, repair history | all four (gadget does not use it) |

### 13.3 Where the four copies differ

This is the input for the consolidation in 13.7. Every token below differs in value or presence between apps. "Not defined" means the app has no such token. Values in the dark column apply to both dark selectors unless noted.

| Token | Panel | Audit | Gadget | Admin |
|---|---|---|---|---|
| `--bp-on-fill` (text on pass, fail, violet and ink fills) | `#FFFFFF`, dark `#071C2C` | `#ffffff`, dark `#071c2c` | `#ffffff`, dark `#071c2c` | not defined |
| `--bp-focus` | `#12507A`, dark `var(--bp-cyan)` | `#12507a`, dark `var(--bp-cyan)` | `#12507a`, dark `var(--bp-cyan)` | Same values, but in the bold layer (about line 2175), not the palette block. The dark rule is `html[data-color-mode='dark'], .hero` |
| `--bp-shadow` | `rgba(11, 47, 74, 0.12)`, dark `rgba(0, 0, 0, 0.45)` | `rgba(11, 47, 74, 0.16)`, dark `rgba(0, 0, 0, 0.45)` | not defined | `rgba(11, 47, 74, 0.1)`, dark `rgba(0, 0, 0, 0.35)` |
| Dark text on ochre | `--bp-review-text: #261A00` | `--bp-on-review: #261a00` | `--bp-on-review: #261a00` | `--bp-on-review: #261a00` |
| `--bp-review-fill` (ochre fill under dark text) | `color-mix(in srgb, var(--bp-review) 84%, #FFFFFF)`, so it follows `--bp-review` in dark | `#f5c04f`, both themes | not defined | `#f5c04f`, both themes |
| `--bp-coral-text` (coral for small text on the sheet, 4.9:1) | `#B15541`, dark `#FF8A66` | not defined | not defined | not defined |
| `--bp-on-coral` | not defined | `#2b1d00`, both themes | not defined | not defined |
| `--bp-grid-lines` (two 24px `--bp-grid` line gradients) | not defined | defined | not defined | not defined |
| `--bp-field` (cyan glow at 18%, 24px grid, 135deg `--bp-ink` to `--bp-ink-2`) | not defined | not defined | defined | not defined |
| `--bp-lift` | not defined | not defined | `0 10px 28px color-mix(in srgb, var(--bp-ink) 18%, transparent)`, dark `0 10px 28px rgba(0, 0, 0, 0.45)`. Not used | not defined |
| `--bp-lit-pass`, `--bp-lit-fail`, `--bp-lit-review`, `--bp-lit-cyan` (bright marks on the field, which is dark in both themes) | not defined | not defined | `#3fd1ab`, `#ff6b86`, `#f5c04f`, `#4fd0f5`, both themes | not defined |
| `--bp-on-ink-subtle`, `--bp-on-ink-subtlest` (secondary text on the field) | not defined | not defined | `#dcebf3`, `#c3d9e6`, both themes | not defined |
| `--bp-pass-fill`, `--bp-fail-fill`, `--bp-violet-fill` (fills that carry white text keep light values) | not defined | not defined | not defined | `#0a7a63`, `#c81e45`, `#6b4fd8`, both themes. `--bp-violet-fill` is not used |
| `--bp-settings` (ink stripe for settings sections) | not defined | not defined | not defined | `#12507a`, dark `#5b9cc8` |

Other differences:

- **Light selector.** Panel uses `:root, html[data-color-mode='light']`. Audit, gadget and admin use `:root`.
- **Hex case.** Panel writes hex in upper case. The other three use lower case. The values are the same.
- **Unused tokens.** Gadget defines `--bp-violet`, `--bp-coral` and `--bp-lift` but never reads them. Admin never reads `--bp-violet-fill`.
- **Focus ring wiring.** Gadget's palette block also sets `--gl-focus-ring: 2px solid var(--bp-focus)` and `--gl-focus-offset: 2px`.
- **Dark-ground focus overrides** (component-scoped, they stay local):
  - panel sets `--bp-focus: var(--bp-cyan)` on `.gl-band`, `.gl-capture:not(.is-phone) > .gl-capture-head` and `.gl-rail:not(.gl-rail-docked)`;
  - audit sets it on `.app .hero`, `.headline`, `.intro`, `.guide__head`, `.calib__head` and `.toast`, and rings `.plate` and `.compare` in cyan;
  - admin sets it on `.hero`;
  - gadget sets `--gl-focus-ring: 2px solid var(--bp-cyan)` on `.fr__head`, `.fr__lead`, `.state--setup`, `.config__head` and `.config__preview`.
- **Component-scoped `--bp-*` variables.** These are not palette tokens:
  - panel: `--bp-state`, `--bp-state-on`, `--bp-sheet-radius` (`10px`), `--bp-sheet-pad`, `--bp-stripe`, `--bp-row`;
  - audit: `--bp-ink-stripe` (`color-mix(in srgb, var(--bp-ink-2) 65%, var(--bp-cyan))`) and `--bp-radius` (`10px`).
  - Gadget and admin do the same jobs with unprefixed names: `--stripe` (gadget) and `--sec` (admin, and audit too).

### 13.4 Shared patterns

**Ground.** Every app sets `html, body { background: var(--bp-ground); }`.

**Header band.** A blueprint field at the top of every screen: a 135deg gradient from `--bp-ink` to `--bp-ink-2`, a 24px grid of `--bp-grid` lines and a cyan radial glow. Admin adds a violet glow. The band stays dark in both themes. Inside it, the `--gl-*` text, border and hover tokens are re-pointed to white and pale blue values, so glyphs and controls read on it.
- The brand row is the GhostMark, "Ghostline" and a sentence-case screen pill: "Proof of fix" (panel), "Audit", "Real fix rate" (gadget), "Settings" (admin).
- Panel: a 44px verdict badge, the verdict word at 30 to 42px, and a 6px stripe in the screen's verdict colour (`--bp-state`) along the foot. Radius 12px.
- Audit: the masthead (radius `0 0 14px 14px`), the headline card, the intro, the guide head and the calibration head are all blueprint fields (radius 12px). The headline sentence is white, 30 to 52px, with its count in cyan.
- Gadget: the header and the hero pair sit on `--bp-field`. Marks on it use the `--bp-lit-*` values.
- Admin: the hero holds the title and the settings in force as dark glass tiles (radius 10px) with a 4px top rule: cyan for settings you choose, `#9fb8c9` for the save record. The only solid fill on the hero is the sign-off stamp.

**Section sheets.** Fill `--bp-sheet`, a 1px `--bp-sheet-edge` border, radius 10px, a soft shadow and a top stripe in the section's colour. The stripe is drawn differently in each app:
- panel and audit: a 4px inset box-shadow;
- admin: a 3px inset box-shadow plus a 1px top border in the stripe colour;
- gadget: a 4px `border-top`.

Gadget and admin section headings add a dot or diamond in the stripe colour. The stripe colour says what the section holds:

| Colour | Panel | Audit | Gadget | Admin |
|---|---|---|---|---|
| Cyan | Photo sheet, close-ups, empty state | Reused photos, item detail, empty state, cards | none | Setup (before sign-off), photo checks |
| Violet | Why, the reported problem, sample tour and offers, info banners | Work item list, calibration, Teamwork Graph | none | Visual check (models) |
| Pass | Pass notes, open gate, success banners | Where the gap is | By month | Setup once signed off |
| Fail | Fail notes, blocked gate, danger banners | none | Not fixed, the error state | Done gate |
| Ochre (`--bp-review`) | Held gate, warning banners | Review queue | Where the gap is | Reviewer threshold |
| Coral | Came back, repair history | Came back | none | none |
| Ink (default) | Gates without a state (`--bp-ink-2`) | Everything else (`--bp-ink-stripe`) | Edit mode (`--bp-ink`) | Usage, everything else (`--bp-settings`) |
| Screen verdict (`--bp-state`) | Punch list, work item context | none | none | none |

**Buttons.**
- Primary: a 135deg gradient from `--bp-ink` to `--bp-ink-2`, white text and a cyan-tinted edge. Hover is `filter: brightness(1.18)` (audit and admin add `saturate(1.1)`) with a cyan glow. Press is `brightness(0.95)` (audit `0.94`) with an inset shadow. In dark mode the panel's primary runs from `--bp-ink-2` to a 70/30 mix of `--bp-ink-2` and cyan.
- Secondary: a sheet button. The base differs by app: `--bp-sheet` (panel), 12% cyan (audit), 9% `--bp-ink-2` (gadget, admin). Hover tints it 14% to 22% cyan with a cyan edge. Since #351, "Try again" is this same secondary button in every app.
- Destructive (admin): a gradient from `--bp-fail-fill` to `#a3163a`.
- Selected option cards (admin) use cyan in every section, even under a red stripe (#339).

**Focus rings.** `2px solid var(--bp-focus)`, offset 2px. On light surfaces `--bp-focus` is `#12507a`, because cyan is only 2.3:1 on the white sheet and 2.0:1 on the ground (ink is 8.6:1 and 7.3:1). Dark grounds and dark mode use cyan (6:1 and up). The #296 to #301 PR descriptions say "cyan focus rings". The code now rings in ink on light surfaces.

**Chips and lozenges.** Pills with a 999px radius and solid fills. Ochre fills always carry dark text (`#261a00`).
- The shared verdict chip (#348, #349, #351) is a 12px glyph plus the word on `--gl-pass-fill`, `--gl-fail-fill` or `--gl-uncertain-fill`, with the matching `--gl-on-*-fill` text. These come from `ghostline-tokens.css`. Users: the chosen outcome in the panel's review stamp, the audit's lozenges, the admin's ruler outcome chips and its Done gate "Needs review" chip.
- The panel's `.gl-lozenge` still fills from the palette: `--bp-pass`, `--bp-fail` and `--bp-violet` with `--bp-on-fill`, and ochre with `--bp-review-fill` and `--bp-review-text`.
- Audit filter chips fill in their verdict colour when pressed. Filters with no colour of their own use cyan.
- Admin setup rows that are not done yet use a neutral to-do tone and a hollow circle, not the fail colour (#339).

**Stat tiles (audit).** Four tiles under the headline: not fixed (`--bp-fail`), needs review (`--bp-review-fill` with `--bp-on-review` text), verified (`--bp-pass`) and checked (`--bp-violet`). Each has a white sheen gradient over its fill, a 36px figure, and a glow in its own colour. The list is `aria-hidden`, because the headline sentence already carries the numbers.

**The stamp.**
- Panel review stamp: a 3px rule, a wash that fades from 12% stamp ink to the sheet, the inner rule, and a glow at 22% stamp ink. A pending stamp is a 2px dashed violet rule on a 7% violet wash.
- Admin sign-off stamp on the hero, radius 10px. Signed off is a solid `--bp-pass-fill` plate with a white double rule and a glow. Waiting is a cyan-edged dark glass plate, `rgba(7, 28, 44, 0.55)`.

**Photos.** An 8px radius, a cyan keyline, and a glow in the verdict colour around the frame (30% of `--bp-pass`, `--bp-fail` or `--bp-review`). Nothing is drawn over the photo's pixels.

**Hover, lift and glow.**
- Buttons, rows and tiles lift 1px to 3px on hover. Panel buttons lift only under `@media (hover: hover)`, so a tap on a phone doesn't leave one stuck.
- Panel buttons press down 1px.
- Photos and prints zoom to between 1.03 and 1.05.
- Glows are box-shadows of the element's own colour mixed 22% to 55% with transparent.
- Entry animations: `bp-rise` (fade up 10px), `bp-grow` and `bp-wipe` for bars, and `bp-pop` for the panel badge. They are staggered and finish in about 700ms.

**Dark mode.**
- Every palette token has its dark value under both dark selectors.
- Blueprint fields stay dark in both themes. Text on them is white or pale blue, and focus is cyan.
- Panel, audit and gadget flip `--bp-on-fill` to `#071c2c` in dark, because the dark fills are bright. Admin keeps its text-carrying fills (`--bp-*-fill`) at their light values in both themes, so white text stays readable.
- `ui-smoke` runs axe colour contrast at 1280 and 375px, light and dark.

### 13.5 What still holds from v1 and v2

- **Verdicts are shape, glyph and word, then colour.** Circle with a check, "Verified". Square with a cross, "Not fixed". Diamond with a question mark, "Needs review". "Not fixed" is the word in every app since #349, #351 and #353.
- **Sentence case.** No app stylesheet uses `text-transform`. The uppercase audit table header from #315 was removed in #349.
- **No filters or tints on evidence pixels.** Keylines and glows sit around the frame. The only filters on photos are v2's: the audit's lights-on transition and the blueline trace of the before photo.
- **Reduced motion.** `ghostline-tokens.css` sets every `--gl-dur-*` to 1ms under `reduce`. Every v3 animation and hover transform sits inside `@media (prefers-reduced-motion: no-preference)`. With `reduce`, everything renders in its final state. No animation changes text.
- **v2's signatures** (the review stamp, the lightbox, the dimension line, the title block) and the v1 glossary and microcopy rules (section 11) still apply.

One v1 rule is bent: "no raw hex values in app CSS". The gadget and admin headers allow raw hex only in the palette block. In practice the bold layers also use a few raw values on dark fields, for example `#ffffff` and `#cfe3ef`. The grep in section 12 will flag them.

### 13.6 Header comments that are out of date

These are notes for the consolidation PR, not changes made here:
- The panel's header comment still calls the look "Blueline v2" and says "No raw hex values here".
- The audit's palette comment says "same names and values everywhere", and the admin's says "same values in each app's styles.css". Section 13.3 shows they are not.

### 13.7 Consolidation plan (post-freeze)

#305 part 1, held until after the freeze by luv-agent ([comment](https://github.com/luvudeshi/ghostline/issues/305#issuecomment-7886756590)).

1. Take before screenshots with `npm run smoke:ui` for every app at 1280 and 375, light and dark.
2. Move the twelve core tokens, plus `--bp-on-fill` and `--bp-focus`, into `static/shared/ghostline-tokens.css`. Use three blocks: `:root`, `html[data-color-mode='dark']` and `@media (prefers-color-scheme: dark) { html:not([data-color-mode]) }`. Before moving them, add `--bp-on-fill` to admin (it defines none) or keep admin's text-carrying fills as they are. Update the file's header comment.
3. Decide each difference in 13.3 in its own step, because each choice changes pixels in at least one app:
   - one name for dark text on ochre (`--bp-on-review` is used by three apps, `--bp-review-text` by the panel);
   - one `--bp-review-fill` (`#f5c04f`, or the panel's `color-mix`);
   - one `--bp-shadow` per theme;
   - whether app-only helpers (`--bp-field`, `--bp-grid-lines`, `--bp-lit-*`, `--bp-*-fill`, `--bp-settings`, `--bp-coral-text`, `--bp-on-coral`) move to shared or stay local.

   For a pixel-identical move, keep the differing values local and settle them in a follow-up.
4. Delete the unused tokens: gadget `--bp-lift`, admin `--bp-violet-fill`.
5. Run `node static/shared/sync-tokens.mjs`, then `node static/shared/sync-tokens.mjs --check`.
6. Delete the palette blocks at the top of each `static/<app>/src/styles.css`. At `d9f11d6` they are panel lines 10 to 70, audit 11 to 72, gadget 15 to 83 and admin 15 to 68, plus admin's `--bp-focus` block at about line 2175. Gadget's `--gl-focus-ring` and `--gl-focus-offset` lines live inside that block, so they need a new home.
7. Keep the component-scoped overrides local (the dark-ground `--bp-focus` rules, `--bp-state`, `--bp-stripe`, `--bp-row`, `--bp-ink-stripe`, `--bp-radius`, `--bp-sheet-radius`, `--bp-sheet-pad`). The acceptance line on #305 says "no `--bp-*` definitions left in `static/*/src/styles.css`". That needs either renaming these to an unprefixed name, or narrowing the acceptance to the palette tokens.
8. Take after screenshots and compare them with the before set. They must match pixel for pixel. Link both sets in the PR.
9. Run the full gate: `npm test`, `npm run build:ui`, `npm run validate:manifest -- --strict-build` and `npm run smoke:ui` (229 checks at `d9f11d6`). Fix the header comments listed in 13.6 in the same PR.

---

## 14. Thumbnail brand (v4)

Status: Dec 20 2026, branch `t/brand-thumbnail`. The apps' logo, wordmark and photo labels now match the Devpost thumbnail. Everything else in section 13 holds: layouts, spacing, the navy header bands, body type (Barlow), verdict colours and copy are unchanged. Boldness goes in the wordmark. The rest stays quiet.

Source: [static/shared/ghostline-brand.css](../../static/shared/ghostline-brand.css). `sync-tokens.mjs` copies it to `static/<app>/src/styles/ghostline-brand.css`, the same way it copies the tokens, and each `main.jsx` imports it after the tokens.

### 14.1 The wordmark

| Part | Value |
|---|---|
| Font | **Anton** 400, `@fontsource/anton`, latin subset only (`latin-400.css`, one 20 KB woff2), OFL. Token `--gl-family-wordmark`. |
| Case | Capitals by `text-transform: uppercase`. The DOM text stays "Ghostline", so screen readers and smoke checks read the word. This is the one exception to "no ALL CAPS": it is a logo. |
| Fill | `--gl-brand-gradient`, 90deg, clipped to the text: coral `#ff6b81` 0%, peach `#ffa86b` 27%, cream `#fff2e0` 50%, mint `#c4f5e1` 70%, aqua `#3dd8e8` 100%. |
| Ghost | The word again as a 0.75px outline in `rgba(143, 221, 245, 0.5)`, offset 0.07em left and 0.12em up, behind the fill. It is a pseudo-element with empty alt text (`content: 'Ghostline' / ''`), so it is never read. |
| Shadow | A hard drop shadow, 0.05em right and 0.06em down, `rgba(2, 8, 20, 0.78)`. |
| Sparkle | A four-point star after the word, 0.38em, cream. |
| Size | `--gl-wordmark-size`: 23px in the panel band (21px under 420px), the audit masthead and the admin heroes; 17px in the gadget's brand line. |

Markup: `<span class="gl-wordmark"><span class="gl-wordmark__word">Ghostline</span></span>`, next to the GhostMark and before the screen pill. Used in the panel's `Header.jsx`, the audit masthead (`App.jsx`), the admin hero on settings and Get started, and the gadget's `Brand`.

Why Anton: the thumbnail's wordmark is a heavy, tall, condensed grotesque with tight counters and a spurred G. Bungee, Titan One, Lilita One, Rubik 900 and Archivo Black were compared at the same size with the same fill. They are rounder or wider, and they read as a different word shape. Anton matches the letter widths, the weight and the G. Being condensed, it also fits "Ghostline" plus the screen pill on one line at 375px.

The wordmark only sits on the navy bands, which stay dark in both themes. The darkest stop is coral. It is about 5:1 on `--bp-ink`, where the wordmark sits, and 3.1:1 even on `--bp-ink-2` at the far end of the band. It is large display text, so 3:1 is the floor. Under `forced-colors` it drops the gradient, ghost and sparkle and uses `CanvasText`.

**GhostMark.** In the bands, the before frame is coral (`--gl-brand-coral`) and the after frame is aqua (`--gl-brand-aqua`), the two ends of the gradient. Footers and light grounds keep the v3 colours.

### 14.2 Photo pills

The role tags on photos ("Before", "After", "Before, traced") and the verdict callouts ("Still visible", "Crack in wall") are pills like the thumbnail's BEFORE and VERIFIED labels. Their words are unchanged.

| Part | Role tags (panel `.gl-onphoto-tag`, `.gl-vtrace-tag`; audit `.compare__tag`, `.guide-specimen__role`) | Verdict callouts (panel `.gl-mark-tag`, audit `.marks__tag`) |
|---|---|---|
| Shape | `--gl-pill-radius` (999px), padding `--gl-pill-pad` (3px 9px 3px 7px) | 999px, 20px high |
| Fill | `color-mix(in srgb, var(--pill) 24%, var(--gl-pill-ground))`, where `--pill` is the role's mark colour and the ground is `rgba(8, 12, 18, 0.86)`. A 1px inset rim of `--pill` at 55% | The mark colour, as before |
| Text | Barlow 600, 12px, `--gl-mark-registered` (white), tracking 0.02em. 6:1 or more on any photo | Barlow 600, 12px, `--gl-mark-label-text` |
| Lead | A 7px dot in `--pill` with a soft glow. Before is ghost blue. After is white, or the verdict's mark colour where the print has a verdict rule. Its shape follows the verdict glyph: a circle for verified, a square for not fixed, a diamond for needs review | The verdict glyph where the audit draws one, otherwise a 6px dot in the text colour |

The panel's `placeTag` in `Photo.jsx` allows 13px more per callout for the dot and the wider padding.

### 14.3 App icons

`static/*/public/icon.svg` keep the two-frame mark on a tile. The tile is navy `#0E1C36` with the 14% white edge, the before frame is coral `#FF6B81` and the after frame is aqua `#3DD8E8`. The gadget thumbnail's reported bar is cream `#FFF2E0` and its dimension line is aqua. The verified bar stays green.

### 14.4 Not done

- No script tagline. The thumbnail's handwritten "Done should mean" has no matching line in the apps. The admin Get started hero and the audit fresh-site hero only have a full-sentence headline and lede, and a script face there would hurt reading. It would also need a second new font.
- The footers keep the v3 wordmark. They sit on the light ground, where the gradient would not hold contrast.

