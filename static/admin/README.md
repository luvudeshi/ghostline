# Ghostline settings (Custom UI, `jira:adminPage`)

Admin-only settings page. It appears under **Jira settings → Apps → Ghostline settings** (`ghostline-admin`) and behind the **Configure** button in Manage apps (`ghostline-admin-config`, `useAsConfig: true`). Both entries use resource `admin` and resolver `admin-resolver` (`src/resolvers/admin.js`). Every resolver call checks the Jira `ADMINISTER` permission on the server.

| Section | What it does | Backend |
|---|---|---|
| Status | API key present, models in use (and whether they come from this page, a Forge variable or the default). **Test connection** calls `GET /v1/models/{id}` for each model, which costs no tokens, and reports latency. | `testConnection` |
| Enforcement | Which projects the workflow validator enforces (all or a selected list), what happens on an *uncertain* verdict (block, or allow but keep it in the review queue), and the exemption label. Projects that are not enforced are still verified (and billed) but never blocked. | `saveSettings` → `src/validator/doneGate.js` via `applyGatePolicy` |
| Thresholds | Minimum confidence for PASS, plus each project's calibrated threshold (read-only, 30 at a time with a project search) with **Reset**. Reset ignores reviewer decisions made before that time and keeps the history. Advanced: dHash identical/reused/recurrence distances, GPS distance (the recurrence distance is passed to `findRecurrenceCandidates` by the baseline job and the Rovo `find-recurrences` action) | `getCalibrations`, `resetCalibration` → `src/settingsCalibration.js`, used by `src/jobs/verify.js` |
| Models | Live and audit models: **Use Forge variable / Ghostline default** (stored as `null`) or an explicit Opus 5.5 / Sonnet 5.5 / Haiku 5.5, with list prices and an estimated cost per verification. Only an explicit choice overrides `GHOSTLINE_MODEL_LIVE` / `GHOSTLINE_MODEL_AUDIT`. | `src/settings.js modelForMode` → verify and baseline jobs |
| Usage | Live verifications and retro-audit items this month (counted separately), average time to verdict (live only), token counts and estimated cost per model, compared with last month | KVS shards `usage:YYYY-MM:<id>`: each job (`withUsageScope` around verify / baseline) folds its Claude calls in memory and writes once; `getUsage` sums the shards (plus the legacy `usage:YYYY-MM` key) |
| Setup checklist | Detects the API key, the validator in a published workflow (`/rest/api/3/workflow/rule/config`) and sample (`ghostline-sample` / `ghostline-seed`) or verified work items. A failed search shows "check manually", never a false "to do". MCP tool enablement has to be checked by hand, because apps can't read it. | `getSetupStatus` |

Settings live in KVS under `settings:v1`; calibration resets live in their own keys (`calibrationReset:<PROJECT>`) so a settings save cannot revert them. Saves send the `updatedAt` the page loaded; if another admin saved in between, the save is rejected (`code: 'conflict'`) and the page offers to load the latest values. When the value is missing or KVS fails, they fall back to the defaults in `src/contracts.js`, so the app behaves as it did before the settings page existed.

Unsaved changes: inside Jira the admin-page iframe is sized to its content, so the Save / Discard bar sits in the masthead (normal flow), each edited section gets its own **Save** button, and a host flag with Save / Discard is shown while there are unsaved edits.

```bash
npm install
npm run dev:mock     # http://localhost:5173/?scenario=default|fresh|nokey|forbidden|slow|broken
npm run build        # -> build/ (manifest resource `admin`)
```
