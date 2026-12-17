# Ghostline settings (Custom UI, `jira:adminPage`)

Admin-only settings page. It appears under **Jira settings → Apps → Ghostline settings** (`ghostline-admin`) and behind the **Configure** button in Manage apps (`ghostline-admin-config`, `useAsConfig: true`). Both entries use resource `admin` and resolver `admin-resolver` (`src/resolvers/admin.js`). Every resolver call checks the Jira `ADMINISTER` permission on the server.

| Section | What it does | Backend |
|---|---|---|
| Status | API key present, models in use (and whether they come from this page, a Forge variable or the default). **Test connection** calls `GET /v1/models/{id}` for each model, which costs no tokens, and reports latency. | `testConnection` |
| Enforcement | Which projects the workflow validator enforces (all or a selected list), what happens on an *uncertain* verdict (block, or allow but keep it in the review queue), and the exemption label | `saveSettings` → `src/validator/doneGate.js` via `applyGatePolicy` |
| Thresholds | Minimum confidence for PASS, plus each project's calibrated threshold (read-only) with **Reset**. Reset ignores reviewer decisions made before that time and keeps the history. Advanced: dHash identical/reused/recurrence distances, GPS distance | `getCalibrations`, `resetCalibration` → `src/settingsCalibration.js`, used by `src/jobs/verify.js` |
| Models | Live and audit models (Opus 5.5, Sonnet 5.5, Haiku 5.5) with list prices and an estimated cost per verification | `src/settings.js modelForMode` → verify and baseline jobs |
| Usage | Verifications this month, average time to verdict, token counts and estimated cost per model, compared with last month | KVS `usage:YYYY-MM`, written by `incrementUsage` (verify job and each Claude call) |
| Setup checklist | Detects the API key, the validator in a published workflow (`/rest/api/3/workflow/rule/config`) and any sample or verified work items. MCP tool enablement has to be checked by hand, because apps can't read it. | `getSetupStatus` |

Settings live in KVS under `settings:v1`. When the value is missing or KVS fails, they fall back to the defaults in `src/contracts.js`, so the app behaves as it did before the settings page existed.

```bash
npm install
npm run dev:mock     # http://localhost:5173/?scenario=default|fresh|nokey|forbidden|slow|broken
npm run build        # -> build/ (manifest resource `admin`)
```
