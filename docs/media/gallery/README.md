# Devpost gallery

Eleven 1800x1200 (3:2) images for the Devpost image gallery, in story order. Upload them in this order and paste each caption into the image's caption field. `00-cover.jpg` is the project thumbnail.

All screens (00 to 09) are the Custom UI apps in mock mode with Ghostline's sample data (made-up projects, people and contractors). No real site, account or email appears.

| # | File | Caption |
|---|---|---|
| 00 | [`00-cover.jpg`](00-cover.jpg) | Ghostline: proof of fix for Jira. "Done" should mean fixed, not "someone said it's fixed." |
| 01 | [`01-before-photo-baseline.jpg`](01-before-photo-baseline.jpg) | The reporter's photo becomes the baseline, with the reported problem marked |
| 02 | [`02-capture-ghost-overlay.jpg`](02-capture-ghost-overlay.jpg) | Capture with a ghost: the before photo over the live camera, and an alignment meter |
| 03 | [`03-verdict-not-fixed.jpg`](03-verdict-not-fixed.jpg) | Not fixed: the close-ups show the leak is still there, and each answer says why |
| 04 | [`04-verdict-verified-dark.jpg`](04-verdict-verified-dark.jpg) | Verified: same place, problem gone, photo matches the comment (Jira dark mode) |
| 05 | [`05-done-gate-refusal.jpg`](05-done-gate-refusal.jpg) | The Done gate: Jira refuses to move a work item to Done until the photo shows the fix |
| 06 | [`06-audit-headline-photo-wall.jpg`](06-audit-headline-photo-wall.jpg) | Retroactive audit: how many Done work items still show the problem, with the photos |
| 07 | [`07-came-back-repair-history.jpg`](07-came-back-repair-history.jpg) | Came back: every earlier visit to this spot, in the technician's words, and how long it held |
| 08 | [`08-dashboard-gadget.jpg`](08-dashboard-gadget.jpg) | Dashboard gadget: the real fix rate, from marked Done to verified fixed |
| 09 | [`09-admin-get-started.jpg`](09-admin-get-started.jpg) | Get started: a setup checklist and one button that loads a sample project |
| 10 | [`10-architecture.jpg`](10-architecture.jpg) | How it works: photo checks first, then Claude compares close-ups in Forge queues; the Done gate only reads the sealed result, and agents use the same nine actions |

## Re-make them

After a UI change, from the repo root:

```bash
npm run build:ui                                    # installs static/<app>/node_modules (fonts, vite)
node tools/gallery/compose.mjs                      # images 00 to 09 into docs/media/gallery/
node tools/gallery/compose.mjs --only 00,03         # just some of them
```

[`tools/gallery/compose.mjs`](../../../tools/gallery/compose.mjs) builds each app in mock mode (or reuses `--build-dir <smoke out>/.build` from `npm run smoke:ui`), screenshots each scenario at 2x with Playwright, and lays it on the Blueprint ink background with its caption in Barlow Condensed. The capture frame uses Chromium's fake camera fed with the sample after photo. Frame regions and captions are in the `FRAMES` list at the top of the script; every region is measured from the page (an element's bounding box, or the app's content height), so it follows layout changes. Each JPEG should stay under 600 KB; the script prints the sizes.

`10-architecture.jpg` is not a screenshot: it is the hand-written diagram [`docs/media/architecture.svg`](../architecture.svg) rendered with Playwright at 1800x1200 (JPEG quality 88). The 2400x1500 Devpost version is [`docs/media/architecture.png`](../architecture.png). Re-render both after editing the SVG.
