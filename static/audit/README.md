# Ghostline Audit (Custom UI, Jira global page)

React + Vite app for the `jira:globalPage` module `ghostline-audit` (resource `audit` → `static/audit/build`).
It talks only to the `audit-resolver` through `@forge/bridge` `invoke` (contracts in `docs/INTERNAL_API.md`).

Tabs
- **Audit**: pick a project and window (30/90/180/365 days), run a retroactive audit (`startAudit`), poll
  `getAuditReport` every 3 s while the run is queued/running. Headline still-broken rate (+ upper bound incl.
  uncertain), stat cards, real-fix-rate by assignee (pure CSS stacked bars), recurrence chains, reused-photo
  clusters, filterable item table with inline evidence (before/after via `getImage`, ghost overlay, reasons, flags).
- **Review queue**: `listReviewQueue` cards with side-by-side / ghost overlay photos, model reasons, forensic flags,
  reviewer note and Approve / Reject (`submitReview`, optimistic removal with rollback on error).
- **Calibration**: `getCalibration`: current PASS threshold, reviewer agreement, decisions logged, recent decisions
  and the tuning rule plotted as an SVG curve.

Styling uses Atlassian design tokens (`view.theme.enable()`), so it follows Jira light/dark mode. Notifications use
native Jira flags (`showFlag`). Evidence opens inline (Jira auto-sizes the iframe, so fixed overlays would be off-screen).

Pure view-model logic lives in `src/lib/report.js` and is unit-tested from the repo root:
`npx vitest run test/ui-audit.report.test.js`.

```bash
npm ci
npm run build   # -> build/
npm run dev:mock  # local preview with a simulated @forge/bridge
```

Mock preview: open `http://localhost:5173/?scenario=<name>`. The demo data is project FAC "Facilities Maintenance": 49
audited Done tickets over 180 days, about 20% still broken and 10% needing review. It has 3 reused-photo clusters,
2 recurrence chains, 6 assignees/contractors (Northside HVAC Ltd has the lowest real fix rate), and generated
before/after photos.

| scenario | what you see |
|---|---|
| `done` (default) | Finished audit, 4 items in the review queue, 14 calibration decisions |
| `running` | An audit already in progress; it finishes after about 15 s, and partial results fill in on each poll |
| `review` | Same data as `done`, opened on the Review queue tab. Approve/Reject updates the audit and the calibration. Only FAC-187 was closed with a repair comment, so only its review has the **Matches the comment?** row |
| `empty` | No audit, review items or calibration decisions yet. **Run audit** simulates an 8 s run |
| `fresh-audited&project=KAN` | A new site after the sample audit, looking at another project: its own dashboard with **Run audit**. Add `&guide=open` for the guide opened there, whose audit step offers **Open the audit of GHST** |

**Run new audit** works in every scenario and for every project in the picker. The window (30/90/180/365 days)
filters the tickets. The mock lives in `src/dev/mockBridge.js`. It is aliased in only for `--mode mock` and never
ships in the Forge build.
