# Internal API: function-level contracts between modules

Code against these signatures exactly. Data shapes (`Baseline`, `Verdict`, `GhostlineIssueState`, `STATUS`, `FLAGS`, `THRESHOLDS`, `MODELS`, `QUEUES`) live in `src/contracts.js`. All modules are ESM (`"type": "module"`). Backend code runs on Forge `nodejs24.x` with 1024 MB of memory. Use `Buffer` for image bytes.

Rules for every module:
- **Unit tests:** pure modules must be unit-testable without network. Modules that touch the network take their dependencies via imports from `src/pipeline/jira.js` or `src/pipeline/claude.js`, so tests can `vi.mock` them.
- **Errors:** never let an exception reach the user from a resolver or action. Return `{ error: string }` instead.

---

## src/pipeline/jira.js — thin Jira REST helpers (all `api.asApp()` unless noted)
```js
getIssue(issueKey, fields = ['summary','description','reporter','assignee','created','resolutiondate','status','project','labels','attachment','comment'])
  -> Promise<object|null>   // raw Jira issue JSON (v3), null on 404
getIssueAsUser(issueKey) -> Promise<object|null> // api.asUser(); null if the user can't see it (authorization check for Rovo actions)
getState(issueKey) -> Promise<GhostlineIssueState|null>          // GET issue property 'ghostline'
setState(issueKey, patch) -> Promise<GhostlineIssueState>        // read-merge-write, sets updatedAt
addComment(issueKey, adfDoc, { internal = false } = {}) -> Promise<{id}>  // internal: true adds the comment property sd.public.comment {internal:true}: an internal note on a Jira Service Management request, no effect on software and business projects
addLabels(issueKey, labels[]) / removeLabels(issueKey, labels[])
transitionToDone(issueKey) -> Promise<{ok:boolean, error?:string}>  // finds the transition whose to.statusCategory.key === 'done'
searchJql(jql, fields[], maxResults=100) -> Promise<object[]>       // POST /rest/api/3/search/jql, follows nextPageToken, caps at 1000
linkIssues(inwardKey, outwardKey, typeName='Relates') -> Promise<void>
adfText(paragraphs: string[]) -> object                              // helper building a simple ADF doc
```

## src/pipeline/attachments.js
```js
isImage(att) -> boolean                         // image/jpeg|png|heic|heif|webp (or octet-stream + matching extension), not ghostline-evidence-*
toMeta(jiraAttachment) -> AttachmentMeta        // {id, filename, mimeType, size, created, authorAccountId}
listImageAttachments(issue) -> AttachmentMeta[] // from issue.fields.attachment (pure)
downloadAttachment(id, { maxBytes? }) -> Promise<Buffer>  // GET /rest/api/3/attachment/content/{id}?redirect=false; Content-Length > maxBytes throws AttachmentTooLargeError (code 'TOO_LARGE') unread
downloadAttachmentThumbnail(id, { width=1600, height=1600 }) -> Promise<{buffer, mimeType}>
                                                // GET /rest/api/3/attachment/thumbnail/{id}?redirect=false&fallbackToDefault=false&width&height (Jira-rendered JPEG/PNG; no EXIF; 404 instead of a generic icon)
downloadAttachmentHead(id, bytes=512KB) -> Promise<Buffer>  // Range: bytes=0-N of the original (EXIF of oversized files)
uploadAttachment(issueKey, filename, buffer, mimeType) -> Promise<AttachmentMeta>
classifyPhotos({ attachments, reporterAccountId, issueCreated, preferredAfterId? })
  -> { before: AttachmentMeta|null, after: AttachmentMeta|null }   // pure
```
`classifyPhotos` rules:
- **Excluded:** `ghostline-evidence-*` files.
- **Filename hints:** names containing `before` or `after` win.
- **before:** the earliest image by the reporter, or the earliest image within 15 min of issue creation. Otherwise, the earliest image. Images pasted into the description (Jira names them `image-YYYYMMDD-HHMMSS.png`) are skipped unless no other image is left.
- **after:**
  - `preferredAfterId` if given;
  - else the latest image whose name starts with `ghostline-after-`;
  - else the latest image created after `before` that is not `before`.

## src/pipeline/photoSource.js — decodable pixels for real phone photos
```js
downloadAttachmentDecodable(metaOrId, { decode?, maxOriginalBytes = 15 MB, thumbnailEdge = 1600 })
  -> Promise<{ buffer, mimeType, source:'original'|'thumbnail', exifBytes: Buffer|null, decoded?, reason? }>
sniffImageFormat(buf) -> 'jpeg'|'png'|'gif'|'bmp'|'tiff'|'heic'|'avif'|'webp'|null ; isThumbnailOnlyFormat(meta) -> boolean
```
- Uses Jira's rendered thumbnail when the attachment is HEIC / HEIF / WebP (declared MIME/extension or sniffed bytes), larger than 15 MB (`meta.size` or Content-Length; the original is then never read whole), or when `decode` (e.g. `image.normalize`) throws on the original.
- `exifBytes` is always from the ORIGINAL (whole file, or its first 512 KB for oversized files): pass it to `readExif`, never the thumbnail. If Jira has no thumbnail the original is used as before (decode errors keep their message).
- Every caller that needs pixels uses it: `analyze.loadPhoto`, `baseline.buildPhotoRef`, panel/audit `getImage`, the evidence card (`effects.uploadEvidence`) and the recurrence confirmer. `analysedSize` is the size of whichever bytes were decoded, so boxes stay consistent across the panel and audit overlays.

## src/pipeline/exif.js
```js
readExif(buffer) -> Promise<{ capturedAt: string|null, gps: {lat,lon}|null, make: string|null, model: string|null }>
distanceMeters(a, b) -> number   // haversine
```

## src/pipeline/hash.js
```js
dhash(buffer) -> Promise<string>   // 64-bit difference hash, 16 hex chars, 9x8 grayscale
hamming(hexA, hexB) -> number
```

## src/pipeline/image.js (jimp, pure JS — no sharp/native modules)
```js
normalize(buffer, { maxEdge = THRESHOLDS.MAX_IMAGE_EDGE } = {}) -> Promise<{ buffer, width, height, mimeType: 'image/jpeg' }>  // applies EXIF orientation
crop(buffer, box, { pad = 0.2, size = 768 } = {}) -> Promise<{ buffer, width, height, offset:{x,y}, scale:number }>  // box in buffer pixel space; returns mapping to convert crop coords back
annotate(buffer, boxes: {box, color:'red'|'green'|'amber', label?}[]) -> Promise<Buffer>  // PNG with drawn rectangles
sideBySide({ before, after, beforeBoxes = [], afterBoxes = [], verdict }) -> Promise<Buffer>  // PNG evidence card, verdict-colored header bar
toBase64(buffer) -> string
toDataUrl(buffer, mimeType) -> string
```

## src/pipeline/forensics.js (pure)
```js
runForensics({ before: PhotoRef, after: PhotoRef, issueCreated: string, otherPhotos: {issueKey, attachmentId, dhash, created?, recurrence?}[], thresholds?, alignmentScore?, captureSource? })
  -> { code, hard, detail }[]     // codes from FLAGS
```
Rules:
- Hamming(before, after) ≤ `DHASH_IDENTICAL` → `AFTER_IDENTICAL_TO_BEFORE`.
- After within `DHASH_IDENTICAL` of another work item's photo → `AFTER_REUSED_FROM_OTHER_ISSUE` (hard), with the issueKey in the detail. Further away but within `DHASH_REUSED` → `after_similar_to_other_issue` (soft; `AFTER_SIMILAR_TO_OTHER_ISSUE` is exported from forensics.js, not part of `FLAGS`). Photos uploaded to the other work item after this after photo are ignored, and a photo of an earlier work item this one is a recurrence of (`recurrence: true`) is flagged only when it is near-identical.
- Restricted matches (#448, `src/security/restricted.js`): what Ghostline writes on a work item is read by everyone who can see it, so a matched work item behind an issue security level this one doesn't share is not named there. The verify job passes the verdict through `unnameRestrictedMatches` before it is stored: the reasons and flag details say "another work item", and the key stays only in the flag's `sources` (a similar-photo flag gets a `sources` list for it). The evidence comment, the evidence card and the Teamwork Graph text are built from that record. A recurrence is stored as `{ issueKey, distance, restricted: true }` (`markRestricted`, in `baseline.js` and the sweep): it is still linked as Relates, which Jira hides from anyone who can't see the other end, and the "came back" comment, the "before photo was used before" comment, the card's history note and the graph text count it instead of naming it. The levels are read as the app when the match is stored (`matchLevels`). A work item the app can't read at all (Jira answers 404) counts as restricted. A lookup that fails (an error, a 5xx, a 429 that outlasts the retries) is tried once more; if it still fails, the match is stored as `{ issueKey, distance, unchecked: true }` (#457). An unchecked match is left unnamed by every writer, like a restricted one (`nameable` counts both), and the comment says it "may be restricted". It is never stored as restricted, so a passing Jira error doesn't mark a work item for good, and it is never stored unmarked, so the card and graph writes that follow don't name it. Two more rules keep a failed lookup from losing what is known: a match the record already holds as restricted stays restricted (`markRestricted(issueKey, entries, previous)`), and when this work item's own level can't be read, a match that has a level is unchecked, not restricted. An unchecked match is read again whenever the work item is baselined again; until then it stays unnamed. Known limit: the mark reflects the levels at that moment, so a work item that gets a security level after the match was stored is still named by later evidence card and graph writes. `getState` and the other read paths then redact `sources` and `recurrenceOf` per viewer (`redactInvisibleKeys`).
- After capturedAt earlier than issueCreated by more than 1h → `AFTER_CAPTURED_BEFORE_TICKET`.
- After capturedAt earlier than before.capturedAt → `AFTER_CAPTURED_BEFORE_BEFORE`.
- GPS distance > `GPS_MAX_METERS` → `GPS_MISMATCH`.
- After has neither a capture time nor a GPS position → `NO_EXIF`.
- Time zones: `readExif` also returns `capturedAtZoned` (true when the camera recorded `OffsetTimeOriginal`), copied onto the PhotoRef. A zone-less time is the camera's wall clock read as UTC, so the ticket check allows 1h + 14h for it, and the before/after check allows 14h when exactly one side is zoned. A time-zone gap can never cause a false hard flag.
- Optional `alignmentScore` (panel ghost-overlay NCC, 0..1) below `MIN_ALIGNMENT_SCORE` (0.35, exported from forensics.js) → `LOW_ALIGNMENT` (soft). `captureSource: 'camera'|'file'` only changes the wording.

## src/pipeline/claude.js
```js
class ClaudeUnavailableError extends Error {}
hasApiKey() -> boolean                       // process.env.ANTHROPIC_API_KEY
callClaude({ model, system, content, schema, effort = 'high', maxTokens = 4000 }) -> Promise<object>
```
- `content` is an Anthropic content-block array: text and image blocks (base64).
- Uses `fetch` from `@forge/api` with `POST https://api.anthropic.com/v1/messages`.
- Headers: `x-api-key`, `anthropic-version: 2023-06-01`, and `content-type`.
- Structured output via `output_config: { format: { type: 'json_schema', schema } , effort }`. Parse the first text block as JSON.
- Retries 429/5xx/overloaded 2× with backoff, then falls back once to `MODELS.FALLBACK`.
- Throws `ClaudeUnavailableError` when there is no key, on a refusal (`stop_reason === 'refusal'`), or when retries are exhausted.

## src/pipeline/prompts.js (pure: returns {system, content, schema})
```js
baselinePrompt({ imageB64, width, height, summary, description })
  -> schema { defectLabel, defectDescription, defectVisible: 'yes'|'no'|'uncertain', defectBox: {x1,y1,x2,y2}|null, sceneDescription }
pairPrompt({ beforeB64, afterB64, beforeSize, afterSize, baseline, summary })
  -> schema { samePlace, samePlaceConfidence (0-100 int), samePlaceReason, afterRegionBox|null, viewpointChange: 'small'|'moderate'|'large' }
cropComparePrompt({ beforeCropB64, afterCropB64, cropSize, defectLabel, exemplars = [] })
  -> schema { defectResolved, resolvedConfidence, observation, remainingDefectBox|null (crop coords) }
claimPrompt({ resolutionComment, defectLabel, observation, samePlaceReason })
  -> schema { claimSupported, claimConfidence, claimReason }
```
- Every image is preceded by a text label: "Image 1 — BEFORE (reporter)".
- Boxes are absolute pixel coordinates in the image *as sent*. Width and height are stated in the prompt.
- `exemplars` are recent reviewer corrections, as `{defectLabel, modelVerdict, decision, note}`, rendered as text.

## src/pipeline/verdict.js (pure)
```js
combine({ flags, samePlace, samePlaceConfidence, defectResolved, resolvedConfidence, claimSupported, claimConfidence, threshold = THRESHOLDS.PASS_MIN_CONFIDENCE, modelAvailable = true })
  -> { verdict: 'pass'|'fail'|'uncertain', confidence: number, reasons: string[] }
```
1. Any hard flag → fail (confidence 95).
2. If `!modelAvailable` → uncertain.
3. If `samePlace === 'no'` (conf ≥ 60) → fail.
4. If `defectResolved === 'no'` (conf ≥ 60) → fail.
5. If all three are 'yes' and min(confidences) ≥ threshold, with no soft flags or at most one → pass.
6. Otherwise → uncertain.

`claimSupported === 'no'` with all other answers 'yes' → uncertain, with the reason "The after photo doesn't match the comment".

## src/pipeline/analyze.js — orchestration (network via jira/claude modules)
```js
analyzeBaseline({ issue, beforeMeta }) -> Promise<Baseline>
verifyFix({ issue, baseline, beforeMeta, afterMeta, resolutionComment, otherPhotos, calibration: {threshold, exemplars}, model })
  -> Promise<Verdict>   // runs forensics; if hard flag -> skip model; else pairPrompt -> crop both (before: baseline.defectBox, after: afterRegionBox) -> cropComparePrompt -> claimPrompt -> combine
                        // maps remainingDefectBox from crop coords back to after-image coords
```
Both functions degrade without a key or when Claude fails. `verifyFix` returns `uncertain` whose first reason is `VISUAL_CHECK_UNAVAILABLE` from verdict.js ("The visual check is unavailable right now, so a reviewer will decide"); a hard flag still fails first. `analyzeBaseline` returns a baseline whose `analysisError` starts with `AI_UNAVAILABLE` ("AI analysis unavailable").

Backward-compatible additions (implemented):
- `analyzeBaseline` / `verifyFix` accept precomputed `beforeRef`/`beforeImage`/`afterRef`/`afterImage` so jobs don't download twice; `analyzeBaseline` takes `model` (jobs pass `resolveModel(mode)` from claude.js, which honours `GHOSTLINE_MODEL_LIVE`/`GHOSTLINE_MODEL_AUDIT`).
- `verifyFix` accepts `alignmentScore` and `captureSource` (forwarded to forensics).
- `combine()` takes optional `claimApplicable = true`; verifyFix passes `false` when there is no resolution comment, so rule 5 needs only the two photo answers.
- `claimPrompt` takes optional `images[]` (the two crops). `observation: null` with images = the crop comparison runs concurrently; the model reads the crops itself.
- Live speed: the same-place step sends both photos downsized to `PAIR_EDGE` (1024; its boxes are mapped back to the analysed size), and the claim check runs **concurrently** with the crop comparison (both get the same crops; the verdict combines only after both settle). Reasoning effort per step lives in one table, `EFFORT = { baseline:'high', pair:'high', compare:'high', claim:'medium' }` (same-place stays 'high': it is the decisive check against a photo taken elsewhere; lowering it needs a live before/after comparison of the sample cases).
- `verifyFix` accepts `onProgress(stage, partial)`: `stage` ∈ `VERIFY_STAGES` = `'forensics'|'baseline'|'same-place'|'fixed'|'claim'|'deciding'`; `partial` = answers known so far `{ forensics:{flags,hard,codes}, samePlace, samePlaceConfidence, samePlaceReason, defectResolved, resolvedConfidence, observation, claimSupported ('skipped' without a resolution comment), claimReason }` (reason snippets ≤160 chars). Fire-and-forget, errors swallowed.
- `verifyFix` accepts `onCrops({ before, after })` (each `{ buffer, width, height, region }`, region in analysed-image pixels), called once when the two compared crops exist.
- `Verdict.analysis` (extra): per-question confidences and reasoning, `claims[]`, `beforeBox` (before-image pixels, use it for the evidence card), `beforeCropRegion`, `afterCropRegion`, `models`, `threshold`. `Baseline` gains `defectVisible` and `analysisError`.
- `Verdict.analysis.unanswered` (`{ [samePlace|defectResolved|claimSupported]: reason }`, `{}` when every question was asked): a question the model never answered keeps the `'uncertain'` placeholder in its answer field, so readers must check this before showing "Unsure". Reasons (`UNANSWERED` in analyze.js): `'photo-check-failed'` (a hard flag decided the verdict first), `'model-unavailable'` (no API key / Claude unreachable), `'check-failed'` (the visual check errored part-way), `'different-place'` (clearly elsewhere, so Fixed?/Matches? were skipped), `'no-comment'` (no resolution comment). The panel reads it through `static/panel/src/lib/status.js` `verdictAnswer()` / `notAskedReason()` (which also derives it for older verdicts: hard flags, `model:'none'`, `analysis:null`, empty `models`, no comment). Hard-flag fails and "different place" fails carry no `afterRegionBox` / `remainingDefectBox`: the UI draws no "Still visible" mark then.

## src/pipeline/recurrence.js
```js
findRecurrenceCandidates({ projectKey, beforeHash, excludeIssueKey, maxDistance?, index?, requireDone? = true, reportedAt? })
  -> Promise<{issueKey, attachmentId, distance, status, resolved?}[]>  // KVS index, role 'after', distance <= maxDistance
```
- Sources (`RECURRENCE_SOURCE_STATUSES`): AFTER photos of work items closed as Done whatever the verdict: `pass`, `override_pass`, `closed` (indexed on close, no verdict) count as Done; `fail`, `uncertain`, `override_fail` only when Jira says the earlier work item is in the Done category (`keepDone`, ≤ `MAX_DONE_LOOKUPS` lookups). AFTER photos uploaded after the new work item was reported (`reportedAt`, looked up from `excludeIssueKey` when omitted) are skipped.
- `confirmRecurrences(candidates, confirm?)`: distance ≤ `DHASH_REUSED` counts outright (`method:'hash'`); looser ones only with a Claude same-place "yes" (`modelSamePlaceConfirmer`, ≥70 confidence, ≤3 checks; `method:'model'`).

## src/jobs/recurrenceSweep.js
```js
indexClosedIssue({ issueKey, issue?, state? }) -> { issueKey, indexed:[{role, attachmentId, status}], skipped?, errors? }   // never throws
indexClosedIssueWithin(ms, args)                                                                                         // same, time-boxed
sweepRecurrences({ projectKey, deadline?, announce? = true }) -> { projectKey, checked, linked:[{issueKey, of, distance, method}], truncated?, error? }
```
- Index on close: download + dHash only. Called by the issue-updated trigger when a Done transition queues no verification (already decided / photo already judged) and by `sampleClose` (the app's own transition never reaches the trigger). Photos already in the index keep their status; a new AFTER entry gets the live verdict status when that verdict judged this photo, else `closed`.
- Sweep: run once per finished audit run (`runAuditBatch`, KVS marker `once:recsweep:<runId>`). OPEN work items with an indexed BEFORE photo and a baseline are re-checked against the index; new recurrences (earlier work item Done and resolved before this one was created; confirmed as above) are appended to `recurrenceOf`, linked 'Relates' (unless a Jira link exists), announced once in a comment, and logged with the existing ones in `reclinks:<projectKey>`; `getAuditReport` merges that log into `summary.recurrences` (`source:'sweep'`).

## src/store/kvs.js (@forge/kvs)
```js
indexPhoto({ projectKey, issueKey, attachmentId, role: 'before'|'after', dhash, status }) -> Promise<void>  // key: hash:<project>:<issue>:<attId>
listPhotoIndex(projectKey) -> Promise<{issueKey, attachmentId, role, dhash, status}[]>
getIndexedPhoto(projectKey, issueKey, attachmentId) -> entry | null
listRecurrenceLinks(projectKey) / recordRecurrenceLinks(projectKey, [{issueKey, of, distance, method}])   // key: reclinks:<project>
claimOnce(name) -> boolean   // key: once:<name>; false when already claimed
setJob(issueKey, { kind, state: 'queued'|'running'|'done'|'error', error?, at, stage?, partial?, startedAt? }) / getJob(issueKey)
```
- Live verify jobs write `stage` + `partial` (see `verifyFix` `onProgress`) as each step finishes, and `startedAt`; writes are chained and any stage update after `done`/`error` is dropped, so the final state is always last. `done` is written as soon as the verdict is stored (`setState`), before the visible effects (evidence card, comment, labels, Teamwork Graph), so the panel shows the verdict without waiting for them; usage `latencyMs` is time to the stored verdict. An inline baseline (`runBaseline({ ..., recordJob: false })`) keeps the job record `{ kind:'verify', stage:'baseline' }`.

## src/store/guide.js (@forge/kvs): the audit guide's live verdicts
```js
recordLiveVerdict({ projectKey, issueKey, verdict, at }) -> entry | null   // key: guide:liveverdict:<project> -> { items: [{ issueKey, verdict, at }] } (newest last, 20 kept)
latestLiveVerdict(projectKey) -> { issueKey, verdict: 'pass'|'fail'|'uncertain', at } | null
forgetLiveVerdict(projectKey, issueKey) -> boolean
```
Only the live verify job records here, once the verdict is stored (not on its error path, not in audit mode, not for live-check work items). `sampleStatus` returns `liveVerdict` (the newest, or null; left out with `indexOnly`), and the audit page's getting-started guide marks "Verify a fix live" done only with one: an after photo alone is not a verification. A sample reset and `onIssueDeleted` forget the work item's entry. None of these throw.

## src/store/crops.js (@forge/kvs) — "what the AI saw"
```js
saveCrops(issueKey, afterAttachmentId, { before, after }) -> stored value   // key: crops:<issueKey>:<afterAttachmentId>
getCrops(issueKey, afterAttachmentId) -> { before:{b64,width,height,region}, after:{...}, createdAt } | null
encodeCrops(crops, { maxEdge=384, quality=70, maxBytes=MAX_CROPS_BYTES })  // JPEG thumbnails, downsized until the JSON value < 232 KiB (KVS cap 240 KiB)
```
The live verify job stores the crops once both model calls succeeded (before the verdict lands), with `before.defectBox` (the reported defect, same pixel space as `before.region`); audit runs store none. `getCrops` returns no crops for a verdict whose `analysis.afterCropRegion` is empty (nothing was compared, e.g. a re-run on the same photo that stopped at a hard flag), and `remainingDefectBox` only when the settled status is `fail`/`override_fail`.

## src/store/sql.js (@forge/sql)
```js
ensureSchema() -> Promise<void>    // idempotent CREATE TABLE IF NOT EXISTS (memoised per invocation)
recordReview(ReviewDecision) ; recentReviews(projectKey, n=6) ; calibration(projectKey) -> { threshold, agreementRate, total, decided, uncertainReviewed, uncertainApproved }
createAuditRun({projectKey, days}) -> AuditRun ; updateAuditRun(id, patch) ; getLatestAuditRun(projectKey)
addAuditItem({ runId, issueKey, summary, assignee, verdict, confidence, flags, reasons, beforeId, afterId, recurrenceOf, evidence? })
                                   // evidence: AuditItemEvidence -> upsert, null -> cleared, omitted -> untouched
setAuditItemEvidence(runId, issueKey, evidence|null) ; getAuditItem(runId, issueKey) -> item|null
listAuditItems(runId)              // items carry `evidence: AuditItemEvidence|null` (second keyset-paged query, listAuditEvidence(runId) -> Map)
```
Table `audit_item_evidence (run_id, issue_key, evidence TEXT, PRIMARY KEY(run_id, issue_key))`: a separate table (plain `CREATE TABLE IF NOT EXISTS`, no `ALTER`) so the migration is additive and idempotent. Items written before it existed have `evidence: null`.

`AuditItemEvidence` (built by the pure `buildItemEvidence({ verdict, baseline })` in src/jobs/audit.js):
```js
{ v: 1,
  answers:     { samePlace, defectResolved, claimSupported },      // 'yes'|'no'|'uncertain'|null
  confidences: { samePlace, defectResolved, claimSupported },      // 0..100 | null (null when the stored verdict has no analysis)
  defectLabel: string|null,
  claim: string|null,                                             // optional: the technician's resolution comment (verdict.resolutionComment), whitespace collapsed, ≤280 chars; null = none. Absent in rows written before it was stored and in the shrunk fallback past the 16 KB cap
  unanswered: { claimSupported: string|null }|null,                // optional: why "Matches the comment?" was never asked (verdict.analysis.unanswered, e.g. 'photo-check-failed', 'different-place'); null = asked, or an older verdict
  before: { attachmentId, analysedSize:{width,height}|null, defectBox: BBox|null },
  after:  { attachmentId, analysedSize:{width,height}|null, afterRegionBox: BBox|null, remainingDefectBox: BBox|null },
  reasons: string[≤3], flags: [{code, hard, detail}] (≤8), model, verdictAt }
```
Boxes are integer pixels `{x1,y1,x2,y2}` in that photo's `analysedSize` space: to overlay on a `getImage` data URL scale x by `width / analysedSize.width` and y by `height / analysedSize.height`.
Calibration rule (`computeCalibration`, last 50 decisions):
- `threshold = clamp(70 + A + U, 55, 90)`.
- `A = (0.8 - agreementRate) * 50`, used once ≥3 decisions were on a model PASS / FAIL call. `agreementRate` is measured over those calls only. Agreement means the reviewer approved a model pass, or rejected a model fail. It is `null` while there are none.
- `U = (0.5 - approvedShare) * 20`, used once ≥3 UNCERTAIN verdicts were reviewed (the review queue). Approving them means the model was too cautious, so the bar drops. Rejecting them means the caution was right, so the bar rises. They are never counted as disagreements.
- With fewer than 3 decisions in total, use 70.
- Audit items store a reviewer's decision as `override_pass` / `override_fail`. `listAuditItems` returns these as `verdict: 'pass' | 'fail'` with `override: true`.

## src/privacy (#128)
```
minimizeState(state) -> state            // pure; applied by setState to every write of the `ghostline` property:
                                         // photo records lose authorAccountId + gps, review loses reviewerAccountId,
                                         // verdict.gpsDistanceMeters (whole metres | null) replaces the coordinates
gpsDistance(a, b) -> number|null         // haversine, whole metres
reportPersonalData({ now?, force?, report? }) -> { accounts, reported, closed, updated, erased, partial, error } | { skipped }
                                         // weekly scheduledTrigger `personalDataReport`; reports review_decisions.reviewer_account_id,
                                         // settings:v1.updatedBy, calibrationReset:*.by; `closed` -> erased (set to null). Needs scope
                                         // report:personal-data. Skips a run inside the 7-day cycle (KVS privacy:report).
```
`onIssueDeleted` (trigger `avi:jira:deleted:issue`, `src/triggers/issueDeleted.js`) removes the work item's KVS `hash:*`, `crops:*`, `job`, `seal`, `upload` keys, recurrence links and its entry in `guide:liveverdict:<project>`, its `review_decisions` / `audit_items` / `audit_item_evidence` rows (its audit runs drop it from `total` / `eligible` and are recounted) and its Teamwork Graph object.

## src/jobs/*.js (queue consumers; handler signature `async (event) => {}`; payload in `event.body`)
```js
baseline.js  runBaseline({ issueKey })                     // QUEUES.BASELINE
verify.js    runVerify({ issueKey, afterAttachmentId?, mode: 'live'|'audit', auditRunId? })  // QUEUES.VERIFY
audit.js     startAudit({ projectKey, days }) -> AuditRun  (called from resolver/action; enqueues one event per work item, or hands the scan to the queue when it takes over START_SCAN_BUDGET_MS = 12 s)
             runAuditBatch({ auditRunId, issueKeys[] })     // QUEUES.AUDIT, AUDIT_BATCH_SIZE = 1 key per event; also takes { auditRunId, scan } and { auditRunId, sweep }
effects.js   applyVerdictEffects(issueKey, state)           // comments, evidence PNG, labels (live mode only)
             isServiceRequest(issueKey) -> Promise<true|false|null>  // re-exported from pipeline/teamComment.js; project type 'service_desk'? null when it can't be read; never throws
             buildRequesterReply(baseline) -> ADF                    // the one public sentence a requester gets on PASS
             requesterSafeLabel(label) -> string                     // the defect label as the reply may quote it, '' when it must not be quoted
             repliesToRequester(state) -> boolean                    // only a fresh PASS; never FAIL, Needs review or a reviewer's decision
enqueue.js   enqueueBaseline(issueKey) ; enqueueVerify(issueKey, opts) ; enqueueAuditBatches(runId, keys)
             enqueueAuditScan(runId, projectKey, days) ; enqueueAuditSweep(runId, onlyIssueKeys, round = 1)   // both on QUEUES.AUDIT
```
- `enqueueVerify` opts: `{ afterAttachmentId?, mode?, auditRunId?, alignmentScore?, captureSource? }`; the verify event body carries the same fields.
- `runVerify` also reads `state.capture = {attachmentId, alignmentScore, source, at}` (written by panel `uploadAfterPhoto`) when the event has no score, so re-runs and audits keep the alignment check.
- `applyVerdictEffects` on a Jira Service Management request (`fields.project.projectTypeKey === 'service_desk'`): the evidence comment is posted as an internal note, and a PASS also posts one short public reply (action `public-reply`; a refused reply is listed in `errors` and stops nothing else). FAIL, UNCERTAIN and reviewer decisions post no public reply. The reply quotes the baseline's defect label only when the untrusted-text guard (`src/rovo/untrusted.js`) would leave it unchanged and it holds no link, address, mention, markup, work item key or long number; otherwise it says "the after photo shows the fix". When the project type can't be read, the evidence comment is still marked internal and no reply is sent.
- `addTeamComment(issueKey, adfDoc, { issue? })` (`src/pipeline/teamComment.js`) posts every other comment Ghostline writes: "came back" and "this before photo was used before" (`baseline.js`), "came back" from the sweep (`recurrenceSweep.js`), the review decision (`resolvers/audit.js`) and the sample reset note (`resolvers/sampleReset.js`). Same rule as the evidence comment: an unchanged `addComment(issueKey, adfDoc)` on software and business projects, an internal note on a service project or when the project type can't be read. It takes the type from `issue.fields.project.projectTypeKey` when the caller passes the issue it already holds, and reads the project field once otherwise. The only comment a requester reads is the public reply on a PASS.
- `runAuditBatch` records `verdict: 'skipped'` for items `runVerify` could not judge (`ok:false`); they are excluded from rates.
- Audit concurrency: every event of one run shares the concurrency key `audit-<runId>` with limit `auditConcurrencyLimit()` (src/jobs/enqueue.js): the Forge variable `GHOSTLINE_AUDIT_CONCURRENCY` (whole number, clamped to 1..8; default `AUDIT_CONCURRENCY` = 4). A low-tier Anthropic key can set 1 or 2 (`forge variables set GHOSTLINE_AUDIT_CONCURRENCY 2`, then redeploy).
- Audit rate limits (#79): when `verifyFix` could not ask the model because Anthropic answered 429 (rate limit) or 529 (overloaded), the verdict carries `analysis.rateLimit = { status, retryAfterSec }`. In audit mode `auditOne` then writes no `audit_items` row and no issue property (no review-queue entry): `auditJob` returns `new InvocationError({ retryAfter, retryReason: InvocationErrorCode.FUNCTION_RETRY_REQUEST })` (`retryAfter` = the API's retry-after, 1..900 s, else 30-60 s with jitter), so Forge redelivers the event. Work items of the event already recorded for the run are not verified again. On the delivery with `event.retryContext.retryCount` = `MAX_RATE_LIMIT_RETRIES` (3) the item is recorded `skipped` with the reason "Skipped: rate limited", never `uncertain`. Each decision logs one line: `[ghostline] audit <runId> <KEY>: Anthropic HTTP 429 (rate limited), retry n/3 in Ns` (or `retries used up, recorded as skipped`). Other model failures keep the uncertain row and review-queue entry.
- Live mode keeps the uncertain verdict for a rate limit; for a 429 its first reason is `RATE_LIMITED_REASON` ("Anthropic is rate limiting this key, try again in a minute", src/pipeline/analyze.js), followed by the usual "The visual check is unavailable right now…" line.

## Resolver API (Custom UI `invoke(name, payload)`)
The issue key comes from `req.context.extension.issue.key`.

Panel (`panelResolver`):
| name | payload | returns |
|---|---|---|
| `getState` | – | `{ issueKey, state, photos:{before, after}, job, hasApiKey, issueStatusCategory, sampleCase, gate:{ on, projectKey, enforced, uncertainPolicy } }`. `state` is the stored record as this user may read it: the key of a work item they can't see (issue security) reads "another work item" in any text and leaves `flags[].sources`, and the hidden entries of `recurrenceOf` become one `{ issueKey: 'another work item', distance: null, hidden: true }`, last. Nothing is stored |
| `getImage` | `{ attachmentId, maxEdge? = 1024 }` | `{ dataUrl, width, height }`; `maxEdge <= 400` (`FAST_THUMB_EDGE`) uses Jira's rendered thumbnail instead of decoding the original (falls back to the original) |
| `getRecurrence` | `{ earlierKey }` | "Came back": the earlier work item behind one entry of this item's `state.recurrenceOf`. `{ issueKey, summary, resolvedAt, assignee, verdictStatus, reportedAt, afterAttachmentId, afterThumb: { dataUrl, width, height } \| null }`, or `{ hidden: true }` when the user can't browse the earlier item (or it is gone); `{ error }` for a key that is not in `recurrenceOf` (nothing is read for it) |
| `getRepairHistory` | – | Repair history of a spot that came back, read-only: `{ visits: [{ issueKey, summary, reportedAt, resolvedAt, assignee, verdictStatus, claim, heldDays }], hiddenCount, truncated, current: { issueKey, reportedAt }, spanDays }`. `visits` are the earlier work items behind `state.recurrenceOf` and behind theirs that this user can browse, oldest first; empty for a work item that repeats nothing |
| `getRootCause` | – | The root-cause work item linked to this one: `{ rootCause: { issueKey, summary, statusName, done } \| { hidden: true } \| null, canCreate }`. `canCreate` is true when this work item repeats an earlier one, no root-cause item is linked yet and the user has `CREATE_ISSUES` in the project. Writes nothing |
| `openRootCause` | `{ confirmed: true }` | Opens one root-cause work item for the spot, as the user: `{ issueKey, created: true, issueType, linked, warnings? }`, or `{ issueKey, created: false }` when one is already linked (`{ hidden: true, created: false }` if the user can't browse it). `{ error }` without `confirmed: true`, when no earlier visit is visible to the user, when they may not create work items in the project, or when Jira refuses the create |
| `getCrops` | `{ afterAttachmentId? }` (default: the verdict's after photo) | `{ crops: null \| { afterAttachmentId, before:{dataUrl,width,height}, after:{dataUrl,width,height}, remainingDefectBox: {x1,y1,x2,y2} in 0..1 of the after crop \| null, reportedBox: baseline defect in 0..1 of the before crop \| null, createdAt } }` |
| `sampleSiblings` | – | Sample tour: `{ projectKey, samples: [{ caseId, issueKey }] }`, the open ("live") sample work items of this work item's project, from one JQL search on the `ghostline-sample` label (first work item created per case). Keys and case ids only. `samples: []` for someone who can't browse the work item |
| `requestBaseline` | – | `{ queued: true }` |
| `uploadAfterPhoto` | `{ base64, mimeType, alignmentScore, source?: 'camera'\|'file', uploadId?: string }` | `{ attachmentId, queued: true, uploadId? }`; `{ attachmentId, queued: false, queueError }` when attached but not queued; with `uploadId` also `{ ..., duplicate: true }` (repeat) or `{ pending: true, uploadId, retryAfterMs }` (first send still running) |
| `requestVerify` | `{ afterAttachmentId? }` | `{ queued: true }`; `{ error }` for an after photo a reviewer already decided (status `override_*`: the panel hides "Verify fix again" then) |
| `closeAsVerified` | – | `{ ok, error? }` |

`getState.job` carries the live verify progress (`stage`, `partial`, `startedAt`) while `state.status === 'verifying'`.

`getRecurrence` reads the earlier item as the user first (`getIssueAsUser`), so a work item the viewer has no permission for is never described: the panel then keeps its one-line note. `resolvedAt` is the earlier item's `resolutiondate`, or `statuscategorychangedate` when it sits in a done status without one; `reportedAt` is this item's `created`; `verdictStatus` is Ghostline's status on the earlier item (`null` if it was never checked). The photo is the earlier verdict's after photo (`verdict.after.attachmentId`), else the after photo found by filename, at `FAST_THUMB_EDGE`; a photo that can't be loaded gives `afterThumb: null`, not an error.

`getRepairHistory` (`src/resolvers/panelHistory.js`) writes nothing. It walks the chain breadth-first: this item's `recurrenceOf`, then each earlier item's own, `MAX_DEPTH` (3) steps and `MAX_LOOKUPS` (12) reads at most; the latest `MAX_VISITS` (6) are returned and `truncated` says more exist. Every earlier item is read as the user first. One they can't browse only adds to `hiddenCount`: its key is never returned, its state is not read, and the walk does not go on through it. `claim` is what the technician wrote: the comment the check was run against (`verdict.resolutionComment`), else the one `pickResolutionComment` would pick now, returned through `quoteUserText` (one clean line in straight quotes, 200 characters at most) or `null` when nothing was written. `heldDays` is whole days from `resolvedAt` to the next visit's report (this item's for the latest); `spanDays` from the first report to this one.

`getRootCause` and `openRootCause` (`src/resolvers/panelRootCause.js`) are the only panel calls that create a work item, so `openRootCause` refuses a call without `confirmed: true`: the panel asks first, and says where the item goes and what it is linked to. The root-cause item is found through this work item's links and the label `ghostline-root-cause` (the oldest wins, `MAX_LINKS` 25 links are looked at), so a second click, another tab or another person gets the existing item back; search is never used, because its index can miss an item created seconds ago. The create runs as the user (`asUser`), so Jira's create permission, required fields and screens apply and the user is the reporter; the links are made as the user too (`linkAsUser`, not the shared `linkIssues`, which runs as the app), so Jira's Link issues permission applies on every work item it is linked to. Work type: Problem when the project has one, else this item's own type, else the type `pickIssueType` picks. Summary `Repeat failure: <this item's summary>`; the description is a table of every visit the user can see (closed on, how long it held, what the technician wrote) and this work item. Nothing is copied out of a work item that has an issue security level or sits in another project, because everyone who can browse the project reads the new item: such a visit is linked, and its row reads `A restricted work item` with no key, date or quote (the key is only on the link, which Jira shows to those allowed to see it). When this work item itself has a security level, its row is written the same way and the summary is the generic `Repeat failure at a spot that keeps coming back`. Labels `ghostline-root-cause` and `ghostline-exempt` (it has no photo, so the Done gate must not ask it for one); when the project's create screen has no Labels field the create is retried without them and the app adds them (`warnings: ['labels']` if that fails too). It is linked (`Relates`) to this work item first, then to each visit (`warnings: ['links']` if Jira refuses a link, for example when the user lacks Link issues in a visit's project; the app never links in their place. If the link to this work item is the one refused, the new key is kept in KVS under `rootcause:<KEY>` so a second click still finds it). A 400 or 403 from Jira comes back as `{ error }` in a sentence (`createRefusal`). A KVS lock `lock:rootcause:<KEY>` stops two creates at once and is deleted when the create finishes; one older than `CREATE_LOCK_MS` (60 s) is treated as abandoned. Once the lock is held the links and the kept key are read again before anything is created, so a tab that looked before another tab had linked its item gets that item back instead of making a second one.

`getState.gate.on` says whether Jira really blocks Done for this work item: `true` (the validator is on the workflow its project and issue type use), `false` (it is not, or the admin setting does not enforce the project: the panel then never says "Done is blocked") or `null` (unknown: the panel keeps its usual wording). It comes from `gateOn(projectKey, { issueTypeId?, fresh? })` in `src/pipeline/gateStatus.js`, which never throws, gives up after 4 s, and caches per project in KVS `gate:<KEY>` (5 min for a known answer, 1 min for an unknown one). Other callers (the audit guide, the admin page) can import `gateOn` as it is; pass `{ fresh: true }` right after changing a workflow, or behind a "Re-check" button, to skip the cache and store the new answer. `getState.gate.enforced` is the admin setting for the project (`isEnforcedFor`, `false` = "Checked, never blocked", `null` when the settings could not be read) and `getState.gate.uncertainPolicy` is `'block'` or `'allow'` (an unsure check lets Done through, the fix staying in the review queue); the panel words the Done gate note from all three (`static/panel/src/lib/gateNote.js`, the same cases as the settings page's `static/admin/src/lib/gateCopy.js`).
`state.review` belongs to the verdict it overrode: every new verdict the verify job writes (live verdict, no-before-photo, job failure) sets `review: null`; the panel shows a review only while the status is `override_pass`/`override_fail` (`currentReview()`).
`getCrops` also returns `{ crops: null }` when the current verdict is the job's failure verdict (`model: 'none'`) or an unreadable photo (`analysis: null`): crops stored for that photo are from an earlier run.
`uploadAfterPhoto` stores the photo as `ghostline-after-<ts>.jpg`, writes `state.capture`, and enqueues verify.
- Idempotency (`uploadId`, optional, `[A-Za-z0-9-]{8,64}`, the panel sends `crypto.randomUUID()` once per captured photo and reuses it on "Try again"): the file is named `ghostline-after-<ts>-<uploadId>.jpg` and the result is stored in KVS `upload:<issueKey>` (`src/store/uploads.js`: `{ entries: [{ id, state: 'pending'|'done', attachmentId?, queued?, queueError?, at }] }`, newest 20, done records kept 1 h) before the reply. A repeat `uploadId` returns the stored result with `duplicate: true` (no second attachment, no second verify); a repeat within 25 s of a still-running first call returns `{ pending: true }` and the panel polls `getState` until `state.capture.attachmentId` shows the photo; with no record, an existing `ghostline-after-*` attachment whose filename embeds the `uploadId` counts as done (verify is queued for it only if the first call never did). Without `uploadId` the behaviour is unchanged.
The panel writes a minimal EXIF block into captures (DateTimeOriginal in UTC with `OffsetTimeOriginal +00:00`; picked files keep their own date (their `OffsetTimeOriginal` when present, an unset `0000:00:00` clock is no date), never their GPS position, #128), so panel uploads with a capture time are not flagged `NO_EXIF`.

Audit page (`auditResolver`):
| name | payload | returns |
|---|---|---|
| `listProjects` | `{ withTruncated? }` | `[{key, name}]`, at most 500; with `withTruncated: true` `{ projects, truncated }` (`truncated`: the user can see more projects than that) |
| `findProject` | `{ projectKey }` | `{key, name}` read as the user, for a project past the end of the list; `{error}` when it doesn't exist or can't be browsed |
| `startAudit` | `{ projectKey, days = 180 }` | `{ run }` (run also carries `batches`). A run that is still active is the answer instead of a second run (`activeRun`: running and started or last recorded a work item under 20 min ago, or queued under 5 min); the page keeps the results on screen when it is the run already shown |
| `getAuditReport` | `{ projectKey }` | `{ run, items, summary:{ stillBrokenRate, byAssignee:[{name, total, fail}], reusedClusters:[[issueKey]], recurrences:[{issueKey, of}] } }`; each item also has `evidence: AuditItemEvidence\|null`, `claim: string\|null` (= `evidence.claim`; null for older rows) and `resolvedAt` (Jira resolution date ISO \| null; one cached JQL per run, best effort). A running run older than 20 min also carries `run.lastItemAt` (ISO: when it last recorded a work item; also on `startAudit`'s answer), so the page's stalled rule (`isRunStalled`) and `activeRun` go by the same time: "Run the audit again" is only offered once it would start a new run |
| `getAuditItem` | `{ projectKey, issueKey, runId? }` (default: latest run) | `{ run, item }`: one item with `evidence` for the drill-down (`item: null` if not in the run) |
| `listReviewQueue` | `{ projectKey? }` | `[{ issueKey, summary, projectKey, verdict, confidence, reasons, flags, beforeId, afterId }]` (via JQL `ghostlineStatus = uncertain`; includes UNCERTAIN audit items: `auditOne` writes the issue property `{status:'uncertain', verdict, baseline}` for a work item with no live verdict of its own) |
| `submitReview` | `{ issueKey, decision:'approve'|'reject', note }` | `{ ok, status }`, plus `doneBlocked` on a rejection (false where Jira does not block Done, so the page and the comment make no blocking claim); also marks the work item's row in the project's latest audit `override_pass`/`override_fail` (reason "Reviewer approved/rejected this fix…") and recounts the run |
| `getCalibration` | `{ projectKey }` | `{ threshold, agreementRate, total, decided, uncertainReviewed, uncertainApproved, passMinConfidence, calibrated, resetAt, recent }`: `passMinConfidence` is the admin PASS minimum the threshold starts from (calibration shifts it), `calibrated` whether reviewer decisions move it yet, `resetAt` the last admin reset; `recent` lists only decisions after the reset. `{error}` when the reviewer history cannot be read |
| `getConfluenceStatus` | – | `{ enabled: boolean, reason? }`: `false` when Forge cannot reach Confluence (status 0) or it answers 401/403, i.e. the Jira-only install; the audit page renders no "Publish to Confluence" then |
| `getImage` | (same as panel) | |
| `listConfluenceSpaces` | – | `{ spaces:[{id, key, name, type, canCreatePage}], defaultSpaceKey, site }` (src/resolvers/confluence.js; spaces the user can create pages in) |
| `publishReport` | `{ projectKey, spaceKey?, parentId? }` | `{ url, pageId, title, spaceKey, spaceName, created, version }`: creates (or updates in place, version+1) today's "Ghostline fix quality report: KEY, YYYY-MM-DD" page via Confluence REST v2 as the user (src/confluence/publish.js; body from the pure src/confluence/report.js `buildReportStorage`) |

`submitReview` sets `override_pass` or `override_fail`, records the review, and adds a comment.
`summary.recurrences` entries with `source:'sweep'` (links the recurrence sweep recorded, usually to OPEN work items that are not audit items) carry `issue` (the newer key) and/or `ofIssue` (the older key) when that key is not an audit item: `{ issueKey, summary, beforeId, afterId, status, open }` (at most `MAX_RECURRENCE_STUBS` = 20 lookups). The sweep runs after a run is marked `done`, so the audit page reloads quietly 6 s and 20 s after a watched run finishes.
Audit items' `assignee` is "closed by": a `ghostline-contractor-<slug>` label wins (sample work items carry one, see `src/pipeline/contractor.js`), else the Jira assignee, else `'Unassigned'`.
`summary.stillBrokenRate` / `stillBrokenUpperBound` are fractions 0..1; the summary also has `counts`, `judged`, `reusedPhotos`, `flagCounts`, `worst[]`, and `byAssignee` rows include `uncertain` and `failRate`. `getCalibration.agreementRate` is `null` with no decisions (show "n/a"). Resolver failures return `{error}`, including for `listReviewQueue`.
The Done gate also lets through work items labelled `ghostline-exempt` (emergency bypass).

Dashboard gadget (`gadgetResolver`, src/resolvers/gadget.js):
| name | payload | returns |
|---|---|---|
| `getFixRate` | `{ projectKey, days? = 90 }` (days snapped to 1..365) | `{ projectKey, days, reported:{done, active, rate}, verified:{rate, passShare, judged, coverage, fromLive, fromAudit}, gapPts, breakdown:{verified, broken, review, unverified}, trend[], offenders[], worst[], auditRun, lastCompletedAudit, generatedAt }` |
| `getWorstThumb` | `{ projectKey, issueKey }` | `{ thumb: null \| { dataUrl, width, height, box: {x1,y1,x2,y2} in 0..1 of the thumb \| null, mark: 'still-visible'\|'reported-area'\|null } }`: ~240 px JPEG crop of the item's after photo around the marked box |
| `listProjects`, `findProject` | as on the audit page | as on the audit page (shared handlers) |

- Each Done work item counts once: its live `ghostlineStatus` (issue property) wins over the audit verdict.
- Audit verdicts come from the newest run with `state:'done'`, overlaid with a newer run's items (a re-audit still running, or one that ended in `error`); a newer `skipped` never hides an older real verdict. `auditRun` is the newest run in any state (`queued|running|done|error`, the UI says "audit running" / "stopped early"), `lastCompletedAudit` (`{id, startedAt, finishedAt}` \| null) the newest finished one: "last audit <date>".
- `worst` (≤ 3, `WORST_LIMIT`; highest certainty, then most recently closed; only work items the caller can browse): `{ issueKey, summary, assignee, confidence, reason, detail, resolvedAt, doneDaysAgo, hasPhoto }`. Candidates are audit FAILs whose live status (if any) is still broken, **plus** live FAIL / `override_fail` work items with no audit FAIL row (read from their issue property, at most `LIVE_WORST_LOOKUPS` = 6), so the tiles agree with `breakdown.broken`.
- `getWorstThumb` reads the item server-side (never from the client): the newest run's row, else the newest finished run's, else the work item's live verdict when its status is `fail`/`override_fail`. `{ thumb: null }` when none of those is a FAIL with an after photo.

## Rovo actions (`rovoActions(payload, context)`)
- Dispatch on `context.moduleKey`, which is one of the 9 action keys (`ACTION_KEYS`). Each returns compact JSON plus `summary` (2-5 human lines: verdict/headline, key evidence, `Next:` step), `untrustedFields` (JSON paths holding user-written text, cleaned by src/rovo/untrusted.js) and `links` (work item key → Jira browse URL; site from the Rovo context URL, a non-gateway issue `self`, or cached `/serverInfo`; `{}` when unknown). Formatting lives in the pure-ish `src/rovo/format.js`.
- `get-audit-report` adds `worstContractor`, `assigneeRanking` (real fix rate = verified/audited, worst first, `lowSample` < 3 items last), `worstOffenders` (reason, hard flags explained), `reusedPhotoClusters` (with assignees), `recurrenceChains` (oldest → newest); `headline` names the worst contractor and partial runs. `list-review-queue` orders quickest decisions first.
- `explain-verdict` (`issueKey`, GET): `{ narrative[], forensics[{check,result:'passed'|'flagged'|'not checkable',detail}], questions[{key,question,answer,confidence,reason,claims?,asked}], compared, decisionRule, reviewerChecklist[], reasons, gateOpen }`.
- Authorize with `getIssueAsUser` / project browse as the user.
- `publish-audit-report` (`projectKey`, `spaceKey?`) is handled in src/rovo/publishReport.js and returns `{ projectKey, url, pageId, title, spaceKey, action:'created'|'updated', version, message }`.
- `get-fix-evidence` / `explain-verdict` on a work item with no live verdict (and no check running) answer from the latest audit row: `source:'audit'`, `auditRunId`, `auditDays`, `gateOpen:null`.
- `decide-review` (`issueKey`, `decision` approve|reject, `note?`; actionVerb UPDATE): reviewer = `context.principal.accountId` ?? `context.accountId` (refused when absent), `canReview`, state seal must match, only `uncertain` items, then `applyReview({ strictSeparation:true })` (assignee / after-photo uploader refused, Jira admins included). Same decision again → `alreadyDecided:true`, nothing written; a different one → `{error}`.
- `verify-fix` enqueues and waits up to 40s by polling state, then returns the current state. `run-fix-audit` returns a runId immediately.

## Reading the logs (#78)

The backend writes one-line timing records to `forge logs`. They hold only ids, counts, timings and verdicts: never the API key, photo bytes, prompts or comment text.

| Line | When | Fields |
|---|---|---|
| `[ghostline] claude model=… attempt=… status=… ms=… in=… out=… retryAfter=… reason=… stage=…` | every HTTP attempt to the Anthropic API (`src/pipeline/claude.js`) | `status` is the HTTP code, `timeout` or `network`; `stage` is `baseline`, `pair`, `compare`, `claim` or `recurrence` |
| `[ghostline] claude fallback from=… to=… reason=… stage=…` | the primary model failed and the fallback model is tried | `reason` is the failure reason or HTTP code |
| `[ghostline] verify analysis unavailable reason=… status=…` | the vision analysis gave up (`ClaudeUnavailableError`) | the same `reason` as the error |
| `[ghostline] verify issue=… mode=… queueWaitMs=… totalMs=… stages=… verdict=… conf=… rssMB=…` | end of every verification, success or failure (`src/jobs/verify.js`) | `queueWaitMs` comes from the queued job record (live only); `stages` is `name:ms,…`; `verdict` is the verdict, `SKIPPED:<why>` or `ERROR` |
| `[ghostline] baseline issue=… …` | end of every queued baseline job (`src/jobs/baseline.js`) | same shape; `verdict` is `BASELINED`, `SKIPPED:<why>` or `ERROR`. A baseline run inside a verification is the `baseline` stage of its verify line instead |
| `[ghostline] audit item run=… issue=… verdict=… ms=…` | each audited work item (`src/jobs/audit.js`) | `verdict` includes `skipped` |

```bash
forge logs -e development --since 30m | grep "\[ghostline\] claude"     # every model call, 429s and timeouts
forge logs -e development --since 30m | grep "\[ghostline\] verify"     # queue wait and stage timings per verification
forge logs -e development --since 2h  | grep "\[ghostline\] audit item" # per-item audit timings
```

"The visual check is unavailable right now" on a work item (older verdicts say "AI analysis unavailable"): find its `verify` line, then the `claude` lines just before it. A run of `status=429` means rate limits (see #79), `status=timeout` a slow or hung request, and a `fallback` line means the primary model failed first.
