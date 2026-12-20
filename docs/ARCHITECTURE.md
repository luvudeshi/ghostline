# Ghostline architecture

![How Ghostline works: Jira and agents call Forge resolvers, triggers, the Done gate and nine Rovo actions; queue jobs run photo checks first, then localize, crop and compare with Claude; results land in the issue property, an app-only KVS seal and Forge SQL, and become the verdict, the evidence comment, the audit report and the Done gate decision.](media/architecture.png)

*One-picture overview ([SVG source](media/architecture.svg)). The sections below give the detail.*

Ghostline is a Forge app for Jira. It checks that maintenance work marked "Done" is really fixed. It compares the reporter's BEFORE photo with the technician's AFTER photo and the resolution comment, then gates the Done transition on the result. This document describes the components, the data flows, the method, and how the design fits inside Forge's limits.

Function-level contracts are in [INTERNAL_API.md](INTERNAL_API.md). Shared data shapes are in [`src/contracts.js`](../src/contracts.js).

---

## 1. System diagram

```mermaid
flowchart LR
  subgraph Browser["Jira (browser, Custom UI)"]
    P["Issue panel<br/>ghost-overlay capture,<br/>verdict + evidence"]
    A["Ghostline Audit page<br/>headline, review queue,<br/>calibration"]
    L["Issue context lozenge"]
  end

  subgraph Agents["Agents"]
    R["Rovo: Fix Auditor agent<br/>+ ghostline-verifier skill"]
    M["MCP clients<br/>(Claude Code, ...)<br/>via mcp.atlassian.com/forge/&lt;APP_ID&gt;"]
  end

  subgraph Forge["Forge backend (nodejs24.x, 1024 MB)"]
    PR["panel-resolver ≤25s"]
    AR["audit-resolver ≤25s"]
    RA["rovo-actions ≤55s<br/>(9 actions, asUser auth)"]
    TR["triggers<br/>created / updated"]
    VG["done-gate<br/>workflow validator<br/>(reads property only)"]
    SL["status-lozenge"]
    subgraph Q["Queues (IDs only)"]
      QB["ghostline-baseline<br/>≤300s"]
      QV["ghostline-verify<br/>≤600s"]
      QA["ghostline-audit<br/>≤900s"]
    end
    subgraph Pipe["Pipeline"]
      F["forensics<br/>dHash, EXIF, GPS"]
      I["image (jimp)<br/>normalize, crop,<br/>annotate, side-by-side"]
      C["claude client<br/>structured output"]
      V["verdict combiner"]
    end
  end

  subgraph Store["State"]
    IP["Issue property 'ghostline'<br/>(JQL: ghostlineStatus)"]
    KVS["Forge KVS<br/>hash index, jobs"]
    SQL["Forge SQL<br/>audit runs/items,<br/>review decisions"]
    J["Jira: comments,<br/>evidence PNG, labels"]
  end

  EXT[("api.anthropic.com")]

  P -- invoke --> PR
  A -- invoke --> AR
  L --> SL
  R --> RA
  M --> RA
  PR -- enqueue --> QB & QV
  AR -- enqueue --> QA
  RA -- enqueue --> QV & QA
  TR -- enqueue --> QB & QV
  QB & QV & QA --> Pipe
  C -- HTTPS --> EXT
  Pipe --> IP & KVS & SQL & J
  VG -- read --> IP
  SL -- read --> IP
  PR & AR & RA -- read --> IP & KVS & SQL
```

The same picture in plain text:

```
Browser (Custom UI)            Forge backend                                     External
Issue panel ── invoke ──▶ panel-resolver (≤25s) ──┐
Audit page  ── invoke ──▶ audit-resolver (≤25s) ──┤ enqueue IDs   ┌─────────────────────┐
Rovo agent / MCP ───────▶ rovo-actions (≤55s) ────┼──────────────▶│ Queues (≤900s)      │── Claude vision ──▶ api.anthropic.com
Jira events ────────────▶ triggers ───────────────┘               │ baseline / verify / │
Workflow "Done" ────────▶ done-gate (reads property only)          │ audit consumers     │
                                ▲                                 └─────────┬───────────┘
                                └──── issue property `ghostline` ◀──────────┘ writes: property, comments,
                                                                               evidence PNG, labels, KVS, SQL
```

## 2. Components and files

| Component | Manifest module | Code |
|---|---|---|
| Issue panel (ghost capture, verdict, evidence) | `jira:issuePanel` `ghostline-panel` | `static/panel/`, resolver `src/resolvers/panel.js` (`panelResolver`) |
| Repair history and root-cause work item (a spot that keeps coming back) | `jira:issuePanel` `ghostline-panel` | `src/resolvers/panelHistory.js` (read-only), `src/resolvers/panelRootCause.js`: on a confirmed click it writes to Jira as the user: one root-cause work item in the same project, labelled `ghostline-root-cause` and `ghostline-exempt` and linked to the visits. KVS keeps a create lock (`lock:rootcause:<KEY>`, with a TTL) and, when Jira did not link or label the item, its key (`rootcause:<KEY>`) |
| Status lozenge | `jira:issueContext` `ghostline-status` | `src/validator/doneGate.js` `statusLozenge` (dynamic properties, exported via `src/index.js`) |
| Audit page (headline, review queue, calibration) | `jira:globalPage` `ghostline-audit` | `static/audit/`, resolver `src/resolvers/audit.js` (`auditResolver`) |
| Real fix rate gadget (Jira's resolution rate next to the share of Done work items verified as fixed, trend, worst work items) | `jira:dashboardGadget` `ghostline-fix-rate-gadget` | `static/gadget/`, resolver `src/resolvers/gadget.js` (`gadgetResolver`, read-only: JQL, the `ghostline` property and the latest audit run) |
| Admin settings (where the gate applies, check thresholds, models, API key test, usage, calibration reset) | `jira:adminPage` `ghostline-admin`, plus `ghostline-admin-config` and `ghostline-get-started` on the same page | `static/admin/`, resolver `src/resolvers/admin.js` (`adminResolver`; every handler checks the caller is a Jira admin), settings in `src/settings.js` |
| Done gate | `jira:workflowValidator` `ghostline-done-gate` | `src/validator/doneGate.js` (`doneGate`; label `ghostline-exempt` is the audited emergency bypass) |
| JQL index | `jira:entityProperty` `ghostline-index` | `ghostlineStatus`, `ghostlineConfidence` |
| Event triggers | `trigger` `ghostline-issue-created/updated` | `src/triggers/issueCreated.js`, `src/triggers/issueUpdated.js` |
| Deleted work item cleanup (removes photo fingerprints, close-ups, SQL rows and graph evidence) | `trigger` `ghostline-issue-deleted` | `src/triggers/issueDeleted.js` (`onIssueDeleted`) |
| Weekly personal data report (erases closed accounts) | `scheduledTrigger` `ghostline-personal-data-report` | `src/privacy/personalData.js` (`personalDataReport`) |
| Queue consumers | `consumer` baseline / verify / audit | `src/jobs/baseline.js`, `verify.js`, `audit.js`, `effects.js`, `enqueue.js` |
| Jira REST helpers | n/a | `src/pipeline/jira.js` |
| Attachments + photo classification | n/a | `src/pipeline/attachments.js` |
| EXIF (time, GPS, device) | n/a | `src/pipeline/exif.js` (exifr) |
| Perceptual hash | n/a | `src/pipeline/hash.js` (dHash, 64-bit) |
| Image ops | n/a | `src/pipeline/image.js` (jimp, pure JS, no native modules) |
| Forensics | n/a | `src/pipeline/forensics.js` (pure) |
| Claude client | n/a | `src/pipeline/claude.js` |
| Prompts + JSON schemas | n/a | `src/pipeline/prompts.js` (pure) |
| Verdict combiner | n/a | `src/pipeline/verdict.js` (pure) |
| Orchestration | n/a | `src/pipeline/analyze.js` |
| Recurrence candidates | n/a | `src/pipeline/recurrence.js` |
| KVS store | n/a | `src/store/kvs.js` |
| SQL store + calibration | `sql` `main` | `src/store/sql.js` |
| Rovo actions (9) | `action` × 9 | `src/rovo/actions.js` (`rovoActions`, dispatch on `context.moduleKey`) |
| Rovo agent | `rovo:agent` `fix-auditor` | `prompts/fix-auditor.txt` |
| Rovo skill | `rovo:skill` `ghostline-verifier` | `skills/ghostline-verifier/SKILL.md` |
| MCP server | `rovo:mcp` `ghostline-mcp` | the same 9 actions; open-source client skill in `mcp/SKILL.md` |
| Teamwork Graph evidence (each verdict as one `atlassian:document` tied to its work item, for Rovo Search and Chat) | `graph:connector` `ghostline-evidence-connector` | `src/graph/publish.js` (called after verdicts and reviews), `backfill.js`, `connection.js`; `connector.js` (`twgConnectionChange`) handles connect and disconnect |
| Shared shapes | n/a | `src/contracts.js` |

## 3. Data flows

### 3.1 Baseline (BEFORE photo)
1. A work item is created with a photo, or the reporter adds one. The `avi:jira:created:issue` / `created:attachment` trigger fires. The panel's `requestBaseline` is the primary path, because events can lag by up to 3 minutes.
2. `enqueueBaseline(issueKey)` puts `{issueKey}` on `ghostline-baseline`.
3. `runBaseline`:
   - classify photos (`classifyPhotos`);
   - download the BEFORE photo and normalise it (EXIF orientation, ≤1568 px long edge);
   - read EXIF and compute dHash;
   - call `baselinePrompt`, which uses the ticket's own summary and description as the localization prompt.
4. The result `Baseline {defectLabel, defectBox, sceneDescription, before: PhotoRef}` is written to the issue property, and status becomes `baselined`. The photo is indexed in KVS (`hash:<project>:<issue>:<att>`, role `before`).
5. **Recurrence check:** the BEFORE hash is compared with the indexed AFTER hashes of earlier work items in the same project that were closed as Done, whatever their verdict, within `DHASH_RECURRENCE_CANDIDATE` (default 18, set in admin settings). Each candidate's status and resolution date are checked in Jira: it must have been resolved before the new work item was reported. Close hashes (above `DHASH_IDENTICAL`, at most `DHASH_REUSED`) count outright; looser ones count only when a Claude same-place check says yes. Matches are stored in `recurrenceOf` and linked as "Relates" (`src/pipeline/recurrence.js`).
6. **Closed work and the sweep** (`src/jobs/recurrenceSweep.js`): when a work item is closed as Done, its photos are hashed into the KVS index with no model call, so it can be matched even if Ghostline never verified it. After a retroactive audit, open work items with a baseline are checked again against the larger index (up to 40 per sweep), so recurrences that only show up after the audit are still linked.

### 3.2 Verify (AFTER photo, live)
1. The technician opens the panel. The BEFORE photo appears as a translucent **ghost overlay** over the camera feed, with a live alignment score.
2. The browser downscales the capture to a JPEG until its base64 is 350 KB or less, and sends the base64 to `uploadAfterPhoto`. The resolver posts it as `ghostline-after-<ts>.jpg`, with `X-Atlassian-Token: no-check`, and enqueues verify with `{issueKey, afterAttachmentId}`.
3. `runVerify` → `verifyFix`:
   1. **Forensics first.** These checks are deterministic and cannot hallucinate. If there is a hard flag, the result is FAIL with confidence 95, and no model is called.
   2. **Same place?** `pairPrompt` on the full pair gives `samePlace`, a confidence, and `afterRegionBox` (the region in AFTER that corresponds to the BEFORE defect).
   3. **Fixed?** Crop and zoom both images: BEFORE at `baseline.defectBox`, AFTER at `afterRegionBox`, with 25% padding, at 768 px. Then run `cropComparePrompt` with recent reviewer corrections as few-shot exemplars. This gives `defectResolved` and `remainingDefectBox`, which is mapped back from crop coordinates to AFTER coordinates.
   4. **Matches the claim?** `claimPrompt` compares the resolution comment with the visual observation.
   5. `combine()` turns this into `pass | fail | uncertain`, confidence and reasons, using the project's calibrated threshold.
4. `applyVerdictEffects`:
   - write the issue property;
   - post an ADF comment with the verdict and reasons;
   - upload the evidence PNG: an annotated side-by-side with a verdict-coloured header, and the remaining defect boxed red on FAIL;
   - set labels;
   - index the AFTER hash in KVS.
5. **Gate:** the `done-gate` validator reads the property and its KVS seal and makes no model call. It allows Done for `pass`/`override_pass` (while the verified after photo is still attached) and otherwise returns an error message that says why.

### 3.3 Retroactive audit
1. `startAudit({projectKey, days})` creates an `AuditRun` in SQL. It runs JQL for work items resolved in the window, keeps the ones with a usable BEFORE+AFTER pair, and enqueues one event per work item on `ghostline-audit` (4 processed at a time by default).
2. `runAuditBatch` runs the same `verifyFix` in `audit` mode, with the cheaper audit model. It does not post comments, change labels or apply gate effects, so history is never rewritten. It writes `audit_items` rows and updates the run counters.
3. Reused-photo clusters group audited work items whose after photo raised the `after_reused_from_other_issue` flag (see §5). Recurrences come from BEFORE-vs-earlier-AFTER hash matches.
4. `getAuditReport` returns:
   - the **headline still-broken rate**, which is the share of audited Done work items that are not fixed;
   - results by assignee or vendor;
   - reused clusters and recurrence chains.

### 3.4 Human review and calibration
1. Uncertain verdicts are found with JQL `ghostlineStatus = uncertain`, which is the review queue.
2. A reviewer approves or rejects in the Audit page. `submitReview` sets `override_pass`/`override_fail`, posts a comment, and records a `ReviewDecision` in SQL.
3. **Calibration loop**, per project:
   - `agreementRate` is the share of reviewed model pass/fail calls the reviewer agreed with. Approving a model pass and rejecting a model fail both count as agreement. Reviews of uncertain verdicts are counted separately.
   - `threshold = clamp(70 + (0.8 − agreementRate) × 50 + (0.5 − uncertainApprovedShare) × 20, 55, 90)`, over the last 50 decisions. It stays at 70 until there are at least 3 decisions, and each term is used only once it has at least 3 decisions of its own. When the model is often wrong, the bar for an automatic pass rises. When the model is reliable, it falls (`src/store/sql.js` `computeCalibration`).
   - The most recent corrections, `{defectLabel, modelVerdict, decision, note}`, are injected as few-shot exemplars into the crop-compare prompt. The system learns site-specific judgement, such as "a temporary patch is not a fix here", without any fine-tuning.

## 4. Why localize → crop → compare

Vision-language models are good at describing a scene and weak at noticing **small changes** between two whole images. In the DiffSpot benchmark (2026), the best of 13 VLMs found only **40.7%** of fine-grained changes when given whole image pairs. <!-- TODO(human): add a link to the DiffSpot source, or drop this figure; it is not checked anywhere in the repo. --> Maintenance defects are exactly this kind of change: a hairline crack, a drip under a pump, a missing bolt. They often take up 1 to 5% of the frame.

Ghostline therefore never asks "is it fixed?" about two whole photos:
1. **Localize.** At baseline, the model boxes the defect described in the ticket. At verify time, it boxes the matching region in the AFTER photo. Viewpoints differ, so this is a semantic correspondence, not a pixel offset.
2. **Crop.** Both regions are cropped with context padding and upscaled to the same size. The defect now fills the frame, and the model compares like with like.
3. **Compare.** The model judges the crops and returns any remaining defect box, which we map back and draw on the evidence image.

We chose this over hosted segmentation (e.g. SAM) for two reasons. Segmentation would add a third external service, and it needs public image URLs, which Jira attachments don't have. The crops double as the "highlighted defect" evidence shown to humans.

## 5. Deterministic photo checks

Every check below (`src/pipeline/forensics.js`) runs before any model call, works without an API key, and gives the same answer every time:

| Check | Flag | Hard |
|---|---|---|
| dHash(after, before) ≤ 4 | `after_identical_to_before` | yes |
| dHash(after, any other work item's photo) ≤ 4 | `after_reused_from_other_issue` | yes |
| dHash(after, any other work item's photo) 5 to 8 | `after_similar_to_other_issue` | no |
| EXIF capture time > 1 h before the work item was created (+14 h slack when the camera recorded no UTC offset) | `after_captured_before_ticket` | yes |
| AFTER captured before BEFORE (14 h slack if only one photo records its UTC offset) | `after_captured_before_before` | yes |
| GPS distance > 75 m | `gps_mismatch` | no |
| No EXIF on AFTER | `no_exif` | no |
| Panel ghost-overlay alignment score < 0.35 (NCC, sent with the capture) | `low_alignment` | no |

dHash is a 64-bit difference hash: 9×8 grayscale, comparing adjacent pixels. It survives recompression and resizing, and it is cheap enough to index every photo in KVS. Hard flags stop the pipeline and save model cost. A verdict needs at most one soft flag to pass.

## 6. Forge limits and how the design respects them

| Limit | Value | Design response |
|---|---|---|
| UI resolver timeout | 25 s | Resolvers only read state, upload, and enqueue, plus the panel's one root-cause work item on a confirmed click (one create and a few links). No AI work runs in a resolver. |
| Rovo/MCP action timeout | 55 s | `verify-fix` enqueues, then polls the property for up to 40 s and returns whatever is current. `run-fix-audit` returns a run id at once. |
| Queue consumer timeout | up to 900 s (`timeoutSeconds`) | baseline 300 s, verify 600 s, audit 900 s, with one work item per audit event. |
| Workflow validator | undocumented (treated as 25 s) | Reads the issue property, its KVS seal and settings (plus the issue history when the exempt label is used). No model call. |
| Browser `invoke` payload | 500 KB request | The browser downscales captures until the base64 JPEG is 350 KB or less. |
| Invoke response | 5 MB | Images are returned one at a time as data URLs at ≤1024 px. |
| Queue event | 100 KB (long-timeout consumers) | Payloads carry IDs only (`issueKey`, `attachmentId`, `auditRunId`), never image bytes. |
| Function memory | 1024 MB | jimp (pure JS) on images normalised to ≤1568 px. No native modules. |
| Forge SQL SELECT | 5 s | Paginated queries and indexed by run id and project. |
| Event lag | up to ~3 min | The panel is the primary path. Triggers are a backup. |
| Binary via browser `requestJira` | unreliable | Uploads and downloads go through backend resolvers (multipart POST, data-URL display). |

## 7. Security and privacy

- **Single egress.** The only external host is `api.anthropic.com` (`permissions.external.fetch.backend`). Photos are sent only to the Anthropic Messages API, and only for verification. No image hosting, no analytics and no third-party storage.
- **Secret handling.** The Anthropic key lives in the encrypted Forge variable `ANTHROPIC_API_KEY`, set per environment. It is never sent to the browser, logged or stored in Jira. Without a key the app still runs forensics and routes work items to review.
- **User-level authorization for agents.** Rovo and MCP actions check access as the calling user (`getIssueAsUser`, project browse) before they read or trigger anything. An agent can't reach work items its user can't see. MCP tools are off until a site admin enables them.
- **Data at rest** stays inside the customer's Atlassian site and Forge storage: issue properties, attachments, Forge KVS and Forge SQL.
- **Audits are read-only.** Retroactive audits never post comments or change workflow state on historical work items.
- **Sealed gate state.** Anyone with Edit Issues can write the `ghostline` issue property, so the Done gate does not trust it alone. Every app write also records the status and the verified after photo id in Forge KVS, which only the app can write. The gate allows a passing status only when the property still matches that seal; a hand-edited property blocks Done (`src/security/stateSeal.js`).
- **Human override.** Every automated FAIL or UNCERTAIN can be overridden by a reviewer (a project admin or Jira admin). The assignee and whoever took the after photo can't review their own fix. The panel uploads an after photo as the app, so who captured it is kept in app-only KVS (`src/security/capturer.js`); the Done gate reads the same record, so that person can't add the exempt label to their own fix either. Each decision is logged in Forge SQL with the reviewer's account id, note and timestamp; the work item itself shows the decision and note, not who made it.
- **Restricted work items.** What Ghostline writes on a work item (the stored result, its comments, the evidence card, the Teamwork Graph text) is read by everyone who can see that work item. A matched work item behind an issue security level the current one doesn't share is therefore written as "another work item", and every read path (panel, audit, gadget, Rovo, MCP) hides its key from a user who can't see it (`src/security/restricted.js`, `src/security/access.js`). A match whose security level could not be read (a Jira error) is stored as unchecked and treated the same way until a later baseline or verification reads it. Known limits: comments posted before this rule are not rewritten; the key stays in the `ghostline` issue property for the per-user read paths; and a work item that gets a security level after it was matched is still named by evidence cards and graph text written later.
- **Data minimisation.** Anyone who can see a work item can read its `ghostline` property, so it keeps no account IDs and no GPS coordinates: the location check stores only the distance between the two photos (`src/privacy/minimize.js`). Panel uploads never carry a GPS position.
- **Personal data reporting.** A weekly scheduled trigger reports the stored account IDs to Atlassian's personal data reporting API and erases closed accounts (`src/privacy/personalData.js`; uses the `report:personal-data` scope). Deleting a work item removes what Ghostline kept about it in KVS, SQL and Teamwork Graph (`src/triggers/issueDeleted.js`).

## 8. Operations

**Timing logs.** Every baseline and verify job writes one `[ghostline] baseline` or `[ghostline] verify` line to `forge logs` when it ends, whether it worked or failed. The line has the queue wait, total time, time per stage, outcome, memory and, for verify, the confidence (`src/jobs/timing.js`). Audit items run through the same verify job, so their lines carry `mode=audit`. The Claude client adds one `[ghostline] claude` line per HTTP attempt, with model, status, time and token counts (`src/pipeline/claude.js`). These lines hold only ids, timings and verdicts, never the API key, prompt text or image bytes.

**Live check.** After each `forge deploy`, `npm run live:check` (`tools/live-check/live-check.mjs`) runs an end-to-end check on the real Jira site, using only the public Jira REST API. It creates two throwaway work items with sample photos, waits for the baseline and the verdict, tries the Done transition, and checks the evidence comment, the evidence PNG and the `ghostlineStatus` JQL alias. It prints a PASS / WARN / FAIL table. Its work items carry the `ghostline-livecheck` label: Ghostline verifies and gates them like any other work item, but keeps them out of audits, the gadget, recurrence matches and other views people browse (`src/pipeline/livecheck.js`). Steps and options are in `tools/live-check/README.md`.
