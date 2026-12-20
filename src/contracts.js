/**
 * Ghostline shared contracts.
 * Any change to a shape in this file needs a GitHub issue labelled `area:contracts`
 * and an ack comment from both agents (see AGENTS.md). Keep it plain JS + JSDoc.
 */

/** Issue property key holding the Ghostline state for a work item (indexed for JQL as ghostlineStatus). */
export const ISSUE_PROPERTY_KEY = 'ghostline';

/** Queue keys (must match manifest.yml `consumer.queue`). Payloads carry IDs only, never image bytes. */
export const QUEUES = {
  BASELINE: 'ghostline-baseline',
  VERIFY: 'ghostline-verify',
  AUDIT: 'ghostline-audit',
};

/** Overall status stored in the issue property `status` field. */
export const STATUS = {
  NONE: 'none', // no photos yet
  BASELINED: 'baselined', // before photo analysed, waiting for an after photo
  VERIFYING: 'verifying', // verify job queued/running
  PASS: 'pass',
  FAIL: 'fail',
  UNCERTAIN: 'uncertain', // routed to human review
  OVERRIDDEN_PASS: 'override_pass', // reviewer approved an uncertain/failed verdict
  OVERRIDDEN_FAIL: 'override_fail', // reviewer rejected
};

/**
 * Label the post-deploy live check (tools/live-check) puts on its throwaway work items. Those items
 * still get a baseline, a verdict and the Done gate like any other, but they are kept out of
 * everything people browse: review queue, audits, the dashboard gadget, the recurrence photo index
 * and links, Teamwork Graph evidence, usage numbers and calibration (see src/pipeline/livecheck.js).
 */
export const LIVECHECK_LABEL = 'ghostline-livecheck';

/**
 * JQL clause that drops live-check work items. `labels NOT IN (x)` alone would also drop every work
 * item with no labels at all (Jira never matches an EMPTY multi-value field with != / NOT IN).
 */
export const NOT_LIVECHECK_JQL = `(labels IS EMPTY OR labels NOT IN ("${LIVECHECK_LABEL}"))`;

/** Statuses that let the Done transition through the workflow validator. */
export const GATE_ALLOWED_STATUSES = [STATUS.PASS, STATUS.OVERRIDDEN_PASS];

export const VERDICT = { PASS: 'pass', FAIL: 'fail', UNCERTAIN: 'uncertain' };

/** Tri-state answer used for the three verification questions. */
export const ANSWER = { YES: 'yes', NO: 'no', UNCERTAIN: 'uncertain' };

/** Deterministic forensic flag codes. `hard: true` flags force FAIL without calling the model. */
export const FLAGS = {
  AFTER_IDENTICAL_TO_BEFORE: { code: 'after_identical_to_before', hard: true },
  AFTER_REUSED_FROM_OTHER_ISSUE: { code: 'after_reused_from_other_issue', hard: true },
  AFTER_CAPTURED_BEFORE_TICKET: { code: 'after_captured_before_ticket', hard: true },
  AFTER_CAPTURED_BEFORE_BEFORE: { code: 'after_captured_before_before', hard: true },
  GPS_MISMATCH: { code: 'gps_mismatch', hard: false },
  NO_EXIF: { code: 'no_exif', hard: false },
  LOW_ALIGNMENT: { code: 'low_alignment', hard: false },
};

/**
 * @typedef {Object} BBox  Absolute pixel box in the analysed (resized) image space.
 * @property {number} x1 @property {number} y1 @property {number} x2 @property {number} y2
 */

/**
 * @typedef {Object} PhotoRef
 * @property {string} attachmentId
 * @property {string} filename
 * @property {string} mimeType
 * @property {string} created        ISO timestamp of the Jira attachment
 * @property {string} [authorAccountId]   in memory only: never stored in the issue property (#128)
 * @property {string|null} capturedAt ISO from EXIF DateTimeOriginal, null if absent
 * @property {{lat:number, lon:number}|null} [gps]  in memory only: never stored (see Verdict.gpsDistanceMeters)
 * @property {string} dhash          16-char hex 64-bit difference hash
 * @property {{width:number, height:number}} analysedSize  size of the image sent to the model
 */

/**
 * @typedef {Object} Baseline   Result of analysing the BEFORE photo.
 * @property {PhotoRef} before
 * @property {string} defectLabel        short noun phrase, e.g. "cracked floor tile"
 * @property {string} defectDescription  one sentence
 * @property {BBox|null} defectBox       on the before image
 * @property {string} sceneDescription   what/where the asset is, for same-place matching
 * @property {string} model
 * @property {string} createdAt
 */

/**
 * @typedef {Object} Verdict   Result of verifying an AFTER photo against the Baseline.
 * @property {'pass'|'fail'|'uncertain'} verdict
 * @property {number} confidence            0-100
 * @property {'yes'|'no'|'uncertain'} samePlace
 * @property {'yes'|'no'|'uncertain'} defectResolved
 * @property {'yes'|'no'|'uncertain'} claimSupported
 * @property {string[]} reasons             human-readable, shown in comments/panel
 * @property {{code:string, hard:boolean, detail:string}[]} flags
 * @property {BBox|null} afterRegionBox     region in AFTER matching the baseline defect
 * @property {BBox|null} remainingDefectBox defect still visible in AFTER (FAIL evidence)
 * @property {PhotoRef} after
 * @property {number|null} [gpsDistanceMeters]  metres between the before and after photo's GPS; null = one has none
 * @property {string|null} resolutionComment
 * @property {string} model
 * @property {string} createdAt
 * @property {string|null} evidenceAttachmentId  annotated PNG uploaded to the issue
 */

/**
 * @typedef {Object} GhostlineIssueState   Value of the `ghostline` issue property.
 * @property {string} status               one of STATUS
 * @property {number|null} confidence
 * @property {Baseline|null} baseline
 * @property {Verdict|null} verdict
 * @property {{decision:'approve'|'reject', note:string, at:string}|null} review  (who reviewed stays in SQL only)
 * @property {{issueKey:string, distance:number, restricted?:true, unchecked?:true}[]} recurrenceOf   earlier Done issues this one repeats;
 *           `restricted: true` when the earlier one sat behind an issue security level this one doesn't share
 *           at the time it was matched: it is linked, and nothing written on this work item names it (#448).
 *           `unchecked: true` when its level could not be read then: unnamed the same way until a later
 *           baseline or verification reads it (#457). An entry carries at most one of the two
 * @property {string} updatedAt
 */

/**
 * @typedef {Object} ReviewDecision   Row in SQL table review_decisions; also used as few-shot calibration.
 * @property {string} issueKey
 * @property {string} projectKey
 * @property {'pass'|'fail'|'uncertain'} modelVerdict
 * @property {number} modelConfidence
 * @property {'approve'|'reject'} decision
 * @property {string} note
 * @property {string} defectLabel
 * @property {string} reviewerAccountId
 * @property {string} at
 */

/**
 * @typedef {Object} AuditRun
 * @property {string} id
 * @property {string} projectKey
 * @property {number} days
 * @property {'queued'|'running'|'done'|'error'} state
 * @property {number} total        issues found by JQL
 * @property {number} eligible     issues with a usable before+after pair
 * @property {number} processed
 * @property {{pass:number, fail:number, uncertain:number, skipped:number}} counts
 * @property {number} reusedPhotos
 * @property {number} recurrences
 * @property {string} startedAt
 * @property {string|null} finishedAt
 * @property {string} [lastItemAt]  when a long running run last recorded a work item (getAuditReport and
 *   startAudit only): the Audit page tells a stalled run from it
 */

/** Default models (overridable via Forge variables GHOSTLINE_MODEL_LIVE / GHOSTLINE_MODEL_AUDIT). */
export const MODELS = {
  LIVE: 'claude-opus-5-5',
  AUDIT: 'claude-sonnet-5-5',
  FALLBACK: 'claude-sonnet-5-5',
};

/** Thresholds (tuned by calibration per project; these are the defaults). */
export const THRESHOLDS = {
  DHASH_IDENTICAL: 4, // hamming distance <= this => same image
  DHASH_REUSED: 8, // after photo vs any other issue's photo
  DHASH_RECURRENCE_CANDIDATE: 18, // candidate for same-asset recurrence (then model-confirmed)
  PASS_MIN_CONFIDENCE: 70,
  GPS_MAX_METERS: 75,
  MAX_IMAGE_EDGE: 1568,
};
