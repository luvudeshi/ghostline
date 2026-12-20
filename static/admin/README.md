# Ghostline settings (Custom UI, `jira:adminPage`)

Admin-only settings page. It appears under **Jira settings → Apps → Ghostline settings** (`ghostline-admin`) and behind the **Configure** button in Manage apps (`ghostline-admin-config`, `useAsConfig: true`). Both entries use resource `admin` and resolver `admin-resolver` (`src/resolvers/admin.js`). Every resolver call checks the Jira `ADMINISTER` permission on the server.

Sections, in page order (the side navigation in `App.jsx` lists the same names; components in `src/components/sections.jsx`):

| Section | What it does | Backend |
|---|---|---|
| Setup checklist (`setup`) | One row per setup step. **Claude API key**: key present, and **Test connection** calls `GET /v1/models/{id}` for each model in use (no tokens) and reports latency. **Done gate rule on a workflow**: the validator in a published workflow (`/rest/api/3/workflow/rule/config`). **Rovo agent and MCP tools**: has to be checked by hand, because apps can't read MCP tool enablement. **Work items with photos to check**: sample (`ghostline-sample` / `ghostline-seed`) or already verified work items. A failed search shows "check manually", never a false "to do". | `getSetupStatus`, `testConnection` |
| Done gate (`enforcement`) | Where Done is blocked (all projects or a selected list), what happens when Ghostline isn't sure (block until a reviewer decides, or allow Done and keep it in the review queue), and the exemption label. Projects that are not enforced are still verified (and billed) but never blocked. | `saveSettings` → `src/validator/doneGate.js` via `applyGatePolicy` |
| When to ask a reviewer (`thresholds`) | Minimum certainty to pass on its own (PASS threshold), plus how reviewer decisions moved each project's calibrated bar (read-only, 30 at a time with a project search) with **Reset**. Reset ignores reviewer decisions made before that time and keeps the history. | `getCalibrations`, `resetCalibration` → `src/settingsCalibration.js`, used by `src/jobs/verify.js` |
| Photo checks (`forensics`) | File checks that run before the visual check, no AI: dHash distances for "after photo is the before photo" (identical), "photo reused from another work item" (reused) and "problem came back" (recurrence, passed to `findRecurrenceCandidates` by the baseline job and the Rovo `find-recurrences` action), and the GPS distance for "GPS far from the before photo". | `saveSettings`; `src/settings.js forensicThresholds` → `runForensics` in the verify job |
| Visual check (`models`) | Live and audit models: **Use the Forge variable / Ghostline default** (stored as `null`) or an explicit Opus 5.5 / Sonnet 5.5 / Haiku 5.5, with list prices and an estimated cost per verification. Only an explicit choice overrides `GHOSTLINE_MODEL_LIVE` / `GHOSTLINE_MODEL_AUDIT`. | `src/settings.js modelForMode` → verify and baseline jobs |
| Usage (`usage`) | Live verifications and retro-audit items this month (counted separately), average time to verdict (live only), token counts and estimated cost per model, compared with last month | KVS shards `usage:YYYY-MM:<id>`: each job (`withUsageScope` around verify / baseline) folds its Claude calls in memory and writes once; `getUsage` sums the shards (plus the legacy `usage:YYYY-MM` key) |

Settings live in KVS under `settings:v1`; calibration resets live in their own keys (`calibrationReset:<PROJECT>`) so a settings save cannot revert them. Saves send the `updatedAt` the page loaded; if another admin saved in between, the save is rejected (`code: 'conflict'`) and the page offers to load the latest values. When the value is missing or KVS fails, they fall back to the defaults in `src/contracts.js`, so the app behaves as it did before the settings page existed.

Unsaved changes: inside Jira the admin-page iframe is sized to its content, so the Save / Discard bar sits in the masthead (normal flow), each edited section gets its own **Save** button, and a host flag with Save / Discard is shown while there are unsaved edits.

```bash
npm install
npm run dev:mock     # http://localhost:5173/?scenario=default|fresh|nokey|forbidden|slow|broken
npm run build        # -> build/ (manifest resource `admin`)
```
