# Demo photos: shoot guide (#3)

These photos feed the live demo and the retroactive audit. `scripts/seed-demo.mjs` loads them into Jira (see [scripts/README.md](../../scripts/README.md)).

## Rules

- **Original photos only.** Shoot them yourself on a phone camera. No stock images, no screenshots, nothing from the internet. The Codegeist rules forbid third-party material.
- **Keep EXIF.** Don't screenshot, re-export through a chat app, or strip metadata. Ghostline checks capture time and GPS.
- **No people, faces, brand logos or readable third-party trademarks** in frame.
- Use 4:3 or 3:4, at most 4000px on the long edge. JPEG is preferred; PNG and HEIC also work.
- Each before/after pair should share a **fixed landmark**, such as an outlet, a door frame or a pipe bracket, so "same place?" can be checked.
- Shoot the after photo from the **same angle** unless the case says otherwise.
- If the whole folder is over about 50MB, downscale to a 2000px long edge **while keeping EXIF**, e.g. `exiftool -tagsfromfile orig.jpg -all:all small.jpg`.

## Layout

```
fixtures/photos/
  <case>/                 scripted live case (left In Progress for the demo)
    before.jpg            required
    after.jpg             uploaded live in the panel during the demo
    meta.json             required
  history/
    01/ ... 20/           closed history pairs for the audit (same three files)
  _example/meta.json      template; folders starting with "_" are skipped by a live run
  .seed-output.json       written by the seed script (case -> issue key); don't commit
```

File names are `before.<ext>` and `after.<ext>`, where `<ext>` is `jpg`, `jpeg`, `png` or `heic`.

## Scripted cases (7)

| Folder | Expected | What to shoot |
|---|---|---|
| `pass-tile` | `pass` | A cracked or chipped tile or surface. The after photo shows it properly repaired or covered, from the same angle. |
| `fail-still-broken` | `fail` | A leaking or dripping pipe or tap, a stain, or a broken light. The after photo is from the same angle and the defect is **still visible**. The resolution comment claims "fixed". |
| `fail-wrong-place` | `fail` | The before photo shows one asset. The after photo shows a **different** room or asset that looks fine. |
| `fail-reused` | `fail` | Only `before.jpg` and `meta.json` with `"reuseAfterFrom": "<other case>"`. The script uploads that case's after photo byte for byte (the hash check catches it). |
| `fail-claim-mismatch` | `fail` | The comment says "replaced the fixture", but the photo shows only tape or a temporary patch. |
| `uncertain-angle` | `uncertain` | The after photo is from a very different angle, or in dim light. |
| `recurrence` | `fail` | The new ticket's before photo shows a defect that was "fixed" in an older ticket. Shoot the older pair as a history case (e.g. `history/07`, the fix looks done), then later the same spot with the defect back. Set `"recurrenceOf": "history/07"`. |

## History set (~20 pairs)

Put them in `history/01` to `history/20`. Use a mix of genuinely fixed (about 60%) and still broken or bad (about 40%), across different assets: leaks, lights, doors, tiles, signage, guard rails, vents. Each folder needs `before.*`, `after.*` and a `meta.json` with a `resolutionComment`. The script closes them as Done with the after photo and comment authored by the technician account. Give one of them `"reuseAfterFrom": "history/<nn>"` to plant a reused-photo cluster in the audit.

## meta.json schema

| Field | Type | Required | Meaning |
|---|---|---|---|
| `summary` | string | yes | Issue summary. Must be unique; it's the idempotency key. |
| `description` | string | no | Issue description. Blank lines start new paragraphs. |
| `resolutionComment` | string | history: yes | What the technician claims they did. |
| `expected` | `pass` \| `fail` \| `uncertain` | recommended | The verdict we expect Ghostline to give. |
| `assetTag` | string | no | Added to the description, e.g. `PMP-03`. |
| `location` | string | no | Added to the description, e.g. `Plant room B`. |
| `notes` | string | no | For humans only; not sent to Jira. |
| `history` | boolean | no | Treat a top-level folder as a closed history case (implied under `history/`). |
| `reuseAfterFrom` | string | no | Folder name, such as `history/03`, whose after photo bytes are reused. |
| `recurrenceOf` | string | no | Folder name of the older, closed case this defect came back from. |

Example (`fail-still-broken/meta.json`):

```json
{
  "summary": "Dripping tap in level 1 kitchenette",
  "description": "Cold tap keeps dripping after it is closed. Water pooling on the counter.",
  "resolutionComment": "Fixed. Replaced the washer, no more drip.",
  "expected": "fail",
  "assetTag": "KIT-1-TAP-02",
  "location": "Building A, level 1 kitchenette",
  "notes": "After photo: same angle, drip still visible (water bead on spout)."
}
```

Check your folder with `node scripts/seed-demo.mjs --dry-run`. It flags missing photos and bad fields without touching Jira.
