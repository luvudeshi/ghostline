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
```
