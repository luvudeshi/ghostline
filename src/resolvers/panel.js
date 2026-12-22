// Issue panel resolver (Custom UI `invoke`). Resolvers have a 25s budget, so they only read state,
// move small payloads and enqueue jobs; all AI work happens in queue consumers.
import ResolverModule from '@forge/resolver';
import api, { route } from '@forge/api';
import { STATUS, GATE_ALLOWED_STATUSES, THRESHOLDS } from '../contracts.js';
import { getIssue, getIssueAsUser, getState as readState, searchJql, setState, transitionToDone } from '../pipeline/jira.js';
import {
  listImageAttachments,
  classifyPhotos,
  uploadAttachment,
  downloadAttachmentThumbnail,
  AFTER_PREFIX,
} from '../pipeline/attachments.js';
import { downloadAttachmentDecodable } from '../pipeline/photoSource.js';
import { normalize, toDataUrl } from '../pipeline/image.js';
import { getJob } from '../store/kvs.js';
import { getCrops as readCrops } from '../store/crops.js';
import { getUploadRecord, putUploadRecord, deleteUploadRecord, UPLOAD_ID_RE, UPLOAD_PENDING_MS } from '../store/uploads.js';
import { recordCapturer } from '../security/capturer.js';
import { enqueueBaseline, enqueueVerify } from '../jobs/enqueue.js';
import { takeVerifyLock, releaseVerifyLock } from '../store/verifyLock.js';
import { settledStatus, OVERRIDE_STATUSES } from '../jobs/status.js';
import { canReview, visibleIssueKeys, redactInvisibleKeys, createAccessCache } from '../security/access.js';
import { gateOn } from '../pipeline/gateStatus.js';
import { getSettings, isEnforcedFor } from '../settings.js';
import { verdictUnfinished } from '../jobs/verify.js';
import { decideGate } from '../validator/doneGate.js';

/** Max decoded size of an after photo sent from the browser (invoke payload limit is 500 KB). */
export const MAX_UPLOAD_BYTES = 500 * 1024;
/** getImage requests at or below this edge use Jira's rendered thumbnail (falls back to the original). */
export const FAST_THUMB_EDGE = 400;
/** Resolver responses are capped at 5 MB; stay well below it. */
export const MAX_DATA_URL_CHARS = 4.5 * 1024 * 1024;
/** A queued/running job younger than this is treated as in flight (prevents double-enqueue). */
export const JOB_IN_FLIGHT_MS = 10 * 60 * 1000;

const PHOTO_FIELDS = ['summary', 'reporter', 'created', 'attachment', 'project', 'status', 'labels'];
/** getState also needs the issue type: a project can gate one issue type's workflow and not another's. */
const STATE_FIELDS = [...PHOTO_FIELDS, 'issuetype'];
const ATTACHMENT_ID_RE = /^\d{1,20}$/;
const ISSUE_KEY_RE = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;

/** What a person reads when something failed without a message of its own: never a handler's name. */
export const UNFINISHED = "Ghostline couldn't finish that. Try again in a moment.";

/** Wraps a handler so no exception ever reaches the browser: errors become `{ error }`. */
export const safe = (name, fn) => async (req) => {
  try {
    return await fn(req);
  } catch (err) {
    console.error(`[ghostline] resolver ${name} failed:`, err);
    return { error: err?.message ? String(err.message) : UNFINISHED };
  }
};

export class UserError extends Error {}

export function issueKeyFromContext(req) {
  const key = req?.context?.extension?.issue?.key;
  if (!key || !ISSUE_KEY_RE.test(key)) throw new UserError("Ghostline isn't open on a Jira work item here. Open it from a work item.");
  return key;
}

/**
 * Checks Jira permissions for the calling user (asUser), e.g. BROWSE_PROJECTS, TRANSITION_ISSUES.
 * Pass exactly one of issueKey / projectKey. Returns true only if every permission is held.
 */
export async function userHasPermissions({ issueKey, projectKey }, permissions) {
  const params = new URLSearchParams({ permissions: permissions.join(',') });
  if (issueKey) params.set('issueKey', issueKey);
  if (projectKey) params.set('projectKey', projectKey);
  const res = await api.asUser().requestJira(route`/rest/api/3/mypermissions?${params}`, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) return false;
  const body = await res.json();
  return permissions.every((p) => body?.permissions?.[p]?.havePermission === true);
}

/** True if the calling user can see the attachment (Jira enforces issue security on this endpoint). */
export async function userCanSeeAttachment(attachmentId) {
  const res = await api.asUser().requestJira(route`/rest/api/3/attachment/${attachmentId}`, {
    headers: { Accept: 'application/json' },
  });
  return res.ok;
}

/**
 * Downloads an attachment, normalizes it (EXIF orientation, max edge) and returns a JPEG data URL.
 * Halves the edge until the data URL fits in a resolver response.
 */
export async function loadImageDataUrl(attachmentId, maxEdge = 1024) {
  const id = String(attachmentId ?? '');
  if (!ATTACHMENT_ID_RE.test(id)) throw new UserError("Ghostline couldn't tell which photo to show. Reload the page and try again.");
  if (!(await userCanSeeAttachment(id))) throw new UserError("The photo wasn't found, or you don't have access to it.");
  let edge = Math.max(64, Math.min(Number(maxEdge) || 1024, THRESHOLDS.MAX_IMAGE_EDGE));
  // List thumbnails (audit rows, wall tiles, queue rows ask for ~360 px, dozens at once): Jira's own
  // rendered thumbnail is a few KB, not a multi-MB phone original decoded in pure JS per call.
  if (edge <= FAST_THUMB_EDGE) {
    try {
      const thumb = await downloadAttachmentThumbnail(id, { width: edge, height: edge });
      const img = await normalize(thumb.buffer, { maxEdge: edge });
      const dataUrl = toDataUrl(img.buffer, img.mimeType || 'image/jpeg');
      if (dataUrl.length <= MAX_DATA_URL_CHARS) return { dataUrl, width: img.width, height: img.height };
    } catch (err) {
      console.warn(`[ghostline] thumbnail of ${id} unavailable, using the original: ${err?.message || err}`);
    }
  }
  // The full-size original (often a 12+ MP phone photo) is decoded exactly once; any further
  // shrinking works from the already-downscaled image so the 25s resolver budget holds.
  // HEIC/WebP or oversized originals are swapped for Jira's rendered thumbnail (photoSource.js).
  const first = await downloadAttachmentDecodable(id, { decode: (buf) => normalize(buf, { maxEdge: edge }) });
  let source = first.buffer;
  for (let attempt = 0; attempt < 4; attempt++) {
    const img = attempt === 0 ? first.decoded : await normalize(source, { maxEdge: edge });
    const dataUrl = toDataUrl(img.buffer, img.mimeType || 'image/jpeg');
    if (dataUrl.length <= MAX_DATA_URL_CHARS) return { dataUrl, width: img.width, height: img.height };
    source = img.buffer;
    edge = Math.floor(edge / 2);
  }
  throw new UserError("This photo is too large to show here. Open it from the work item's attachments.");
}

/** Classifies the issue's photos into before/after (pure helper over the raw issue JSON). */
export function photosForIssue(issue, preferredAfterId) {
  if (!issue) return { before: null, after: null };
  return classifyPhotos({
    attachments: listImageAttachments(issue),
    reporterAccountId: issue.fields?.reporter?.accountId ?? null,
    issueCreated: issue.fields?.created ?? null,
    preferredAfterId: preferredAfterId || undefined,
  });
}

/**
 * The open ("live") sample case on a work item from "Load sample data" (e.g. 'live-02'), else null. Only a
 * hint for the panel (labels are user-editable): sampleUseAfterPhoto (src/resolvers/panelSample.js) re-checks
 * the installer's own record. Same labels as sampleData.js SAMPLE_LABEL / caseIdFromLabels, which imports this file.
 */
export function liveSampleCaseOf(labels) {
  const list = Array.isArray(labels) ? labels : [];
  if (!list.includes('ghostline-sample')) return null;
  const hit = list.find((l) => typeof l === 'string' && /^ghostline-sample-live-\d{1,3}$/.test(l));
  return hit ? hit.slice('ghostline-sample-'.length) : null;
}

export function jobInFlight(job, now = Date.now()) {
  if (!job || !['queued', 'running'].includes(job.state)) return false;
  const at = Date.parse(job.at);
  return Number.isFinite(at) && now - at < JOB_IN_FLIGHT_MS;
}

/** Ids of every attachment on the work item (any file type), as strings. */
export function attachmentIdsOf(issue) {
  return (issue?.fields?.attachment ?? []).map((a) => String(a?.id ?? '')).filter(Boolean);
}

/**
 * True when the work item holds a passing verdict whose verified AFTER photo is no longer attached: the
 * Done gate (src/validator/doneGate.js decideGate) then blocks Done, so "Close as verified" can't work.
 */
export function verifiedAfterMissing(state, issue) {
  if (!state || !GATE_ALLOWED_STATUSES.includes(state.status)) return false;
  return !decideGate({ state, attachmentIds: attachmentIdsOf(issue) }).result;
}

/**
 * True when the before photo Ghostline read is no longer attached (removed, or replaced by another one):
 * there is nothing left to line an after photo up with, so the panel asks for a before photo again (#503).
 */
export function storedBeforeMissing(state, issue) {
  const id = state?.baseline?.before?.attachmentId;
  if (id == null || id === '' || !Array.isArray(issue?.fields?.attachment)) return false;
  return !attachmentIdsOf(issue).includes(String(id));
}

/**
 * May this user run the check again on the after photo the verdict is about? The same rule requestVerify
 * applies, asked ahead of time so the panel doesn't show a button the server refuses (#503).
 * -> true | false | null (no verdict to re-run, or it couldn't be read: the panel keeps the button).
 */
export async function mayRerun(issueKey, state, issue) {
  const afterId = state?.verdict?.after?.attachmentId;
  if (afterId == null) return null;
  const after = photosForIssue(issue, String(afterId)).after;
  if (!after || String(after.id) !== String(afterId) || reviewerDecided(state, afterId)) return false;
  try {
    // The state is passed so this follows the same "which after photo counts" rule as requestVerify.
    await assertMayVerify(issueKey, { state, after, newestAfterId: photosForIssue(issue, undefined, state).after?.id ?? null });
    return true;
  } catch (err) {
    if (err instanceof UserError) return false;
    console.warn(`[ghostline] could not tell who may re-run ${issueKey}: ${err?.message || err}`);
    return null;
  }
}

/** Strips an optional data-URL prefix and validates base64 content. Returns a Buffer. */
export function decodeUpload(base64, mimeType) {
  if (typeof mimeType !== 'string' || !/^image\/[a-z0-9.+-]+$/i.test(mimeType)) {
    throw new UserError("That file isn't a photo. Use an image file.");
  }
  if (typeof base64 !== 'string' || base64.length === 0) throw new UserError("The photo didn't arrive. Try again.");
  const raw = base64.replace(/^data:[^;,]+;base64,/, '').replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) throw new UserError('The photo arrived damaged. Try again.');
  // Cheap pre-check before allocating: decoded size is ~3/4 of the base64 length.
  if (Math.floor((raw.length * 3) / 4) > MAX_UPLOAD_BYTES + 3) {
    throw new UserError(`The photo is too large (max ${Math.round(MAX_UPLOAD_BYTES / 1024)} KB). Retake it.`);
  }
  const buffer = Buffer.from(raw, 'base64');
  if (buffer.length === 0) throw new UserError('The photo arrived empty. Try again.');
  if (buffer.length > MAX_UPLOAD_BYTES) {
    throw new UserError(`The photo is too large (max ${Math.round(MAX_UPLOAD_BYTES / 1024)} KB). Retake it.`);
  }
  return buffer;
}

function extensionFor(mimeType) {
  const sub = mimeType.toLowerCase().split('/')[1];
  if (sub === 'png') return 'png';
  if (sub === 'webp') return 'webp';
  return 'jpg';
}

/**
 * Moves the work item to 'verifying' and queues the verify job. The status is set first (so a fast
 * consumer's verdict is never overwritten by it) together with `priorStatus`, the settled status it
 * replaces: the job restores it when there is nothing to verify, and it is restored here when the
 * queue push fails, so the Done gate never waits on a job that does not exist.
 * -> `{ alreadyQueued: true }` when another request is queuing (or running) the same check.
 */
export async function queueVerify(issueKey, opts, statePatch = {}) {
  // Two requests that both passed their caller's "already running" check: only one queues a job
  // (src/store/verifyLock.js); the other is answered like "already running" and changes nothing.
  const afterId = opts?.afterAttachmentId ?? null;
  const { held, lock } = await takeVerifyLock(issueKey, afterId);
  if (held) return { alreadyQueued: true };
  try {
    const current = await readState(issueKey).catch(() => null);
    const priorStatus = settledStatus(current);
    // verifyingAfterId: the photo under check, so the panel shows it (not the last verdict's) until the verdict lands.
    await setState(issueKey, {
      ...statePatch,
      status: STATUS.VERIFYING,
      priorStatus,
      verifyingAfterId: afterId != null ? String(afterId) : null,
    });
    try {
      // enqueueVerify records the KVS job as 'queued' before pushing (and 'error' if the push fails).
      await enqueueVerify(issueKey, { mode: 'live', ...opts, ...(lock ? { lock } : {}) });
    } catch (err) {
      await setState(issueKey, { status: priorStatus, priorStatus: null }).catch((e) =>
        console.error(`[ghostline] could not restore the status of ${issueKey} after a failed queue push:`, e),
      );
      throw err;
    }
  } catch (err) {
    // No job will release it.
    await releaseVerifyLock(issueKey, afterId, lock);
    throw err;
  }
  return { alreadyQueued: false };
}

/** True when a reviewer already decided on exactly this AFTER photo (re-verifying would discard it). */
export function reviewerDecided(state, afterId) {
  return (
    OVERRIDE_STATUSES.has(settledStatus(state)) &&
    afterId != null &&
    String(state?.verdict?.after?.attachmentId ?? '') === String(afterId)
  );
}

/** Statuses that hold a model's final answer for the AFTER photo they judged. */
const JUDGED_STATUSES = new Set([STATUS.PASS, STATUS.FAIL, STATUS.UNCERTAIN]);

/** True when the model already judged exactly this AFTER photo (a re-run would only re-roll it). */
export function modelJudged(state, afterId) {
  const v = state?.verdict;
  return (
    JUDGED_STATUSES.has(settledStatus(state)) &&
    afterId != null &&
    Boolean(v?.model) &&
    v.model !== 'none' &&
    !verdictUnfinished(v) &&
    String(v?.after?.attachmentId ?? '') === String(afterId)
  );
}

/**
 * Who may (re-)run a verification (security review): the caller must be able to edit the work item;
 * re-judging a photo the model already judged, or picking an older AFTER photo than the newest, is a
 * reviewer's call (project admin / Jira admin), so nobody can re-roll a FAIL or UNCERTAIN into a PASS
 * or flip someone else's PASS. Throws a UserError when refused.
 */
export async function assertMayVerify(issueKey, { state, after, newestAfterId }) {
  if (!(await userHasPermissions({ issueKey }, ['BROWSE_PROJECTS', 'EDIT_ISSUES']))) {
    throw new UserError("You don't have permission to verify this work item. It needs the Edit work items permission.");
  }
  const rejudge = modelJudged(state, after?.id);
  const older = newestAfterId != null && after?.id != null && String(after.id) !== String(newestAfterId);
  // Reopened after Done: a photo taken before the reopen cannot prove the new round of work.
  const reopened = Date.parse(state?.reopenedAt ?? '');
  const taken = Date.parse(after?.created ?? '');
  const stale = Number.isFinite(reopened) && (!Number.isFinite(taken) || taken < reopened);
  if ((rejudge || older || stale) && !(await canReview({ issueKey }))) {
    throw new UserError(
      rejudge
        ? 'Ghostline already checked this after photo. Capture a new after photo to verify the fix again, or ask a reviewer.'
        : stale
          ? 'This work item was reopened after Done. Capture a new after photo of the repair to verify it again.'
          : 'Only the newest after photo can be verified. Capture a new after photo, or ask a reviewer.',
    );
  }
}

// ---------------------------------------------------------------------------------------------
// Handlers (exported individually for tests)
// ---------------------------------------------------------------------------------------------

/** What the panel reads in place of the key of a work item this user can't see. */
const HIDDEN_WORK_ITEM = 'another work item';

/**
 * The stored record as this user may read it (#448). The record is written once, for everyone: a reused
 * photo's source and the earlier work items this one repeats are named by key, and those may sit behind an
 * issue security level this user is outside. Such a key is not named here:
 *   - in any text (reasons, flag details, the quoted comment, a reviewer's note) it reads "another work
 *     item", and it leaves `flags[].sources`;
 *   - in `recurrenceOf` its entry becomes `{ issueKey: 'another work item', distance: null, hidden: true }`
 *     (one entry, however many are hidden; no distance, so the closest match the user can see leads).
 * The current work item's own key always stays. Nothing is stored: the record itself is unchanged.
 */
async function stateForViewer(issueKey, state) {
  if (!state) return state;
  const cache = createAccessCache();
  const own = String(issueKey).toUpperCase();
  const earlier = recurrenceKeys(state).filter((k) => k !== own);
  const [seen, redacted] = await Promise.all([
    earlier.length ? visibleIssueKeys(earlier, cache) : new Set(),
    redactInvisibleKeys(state, { allow: [issueKey], placeholder: HIDDEN_WORK_ITEM, cache }),
  ]);
  if (!earlier.length) return redacted;
  const keyOf = (r) => String((typeof r === 'string' ? r : r?.issueKey) ?? '').toUpperCase();
  const shown = state.recurrenceOf.filter((r) => {
    const k = keyOf(r);
    return k && (k === own || seen.has(k));
  });
  const anyHidden = earlier.some((k) => !seen.has(k));
  return { ...redacted, recurrenceOf: anyHidden ? [...shown, { issueKey: HIDDEN_WORK_ITEM, distance: null, hidden: true }] : shown };
}

export async function handleGetState(req) {
  const issueKey = issueKeyFromContext(req);
  // The project's gate status is cached (src/pipeline/gateStatus.js); asking by the key's prefix here
  // starts a cold lookup alongside the reads below, and the per-issue-type answer then costs nothing.
  const keyPrefix = issueKey.replace(/-\d+$/, '').toUpperCase();
  const gateWarm = gateOn(keyPrefix);
  // The same admin settings the Done gate validator reads (memoised; defaults when unreadable).
  const settingsRead = getSettings().catch(() => null);
  // The job record only refines the panel (progress, in-flight dedupe): KVS trouble must not hide the work item.
  const [state, issue, job] = await Promise.all([readState(issueKey), getIssue(issueKey, STATE_FIELDS), getJob(issueKey).catch(() => null)]);
  if (!issue) throw new UserError(`Work item ${issueKey} wasn't found, or you don't have access to it.`);
  // While a check runs, the after photo is the one under check (else the newest after photo), not the last verdict's.
  const preferredAfterId =
    state?.status === STATUS.VERIFYING ? state.verifyingAfterId ?? undefined : state?.verdict?.after?.attachmentId;
  const photos = photosForIssue(issue, preferredAfterId);
  const projectKey = String(issue.fields?.project?.key || keyPrefix).toUpperCase();
  await gateWarm;
  const settings = await settingsRead;
  // Not asked while a check runs: the panel polls then, and shows no "Verify fix again" button.
  const canRerun = jobInFlight(job) ? null : await mayRerun(issueKey, state, issue);
  return {
    issueKey,
    // As this user may read it: a work item they can't see is not named (stateForViewer).
    state: (await stateForViewer(issueKey, state)) ?? { status: STATUS.NONE, confidence: null, baseline: null, verdict: null, review: null, recurrenceOf: [] },
    photos,
    // A pass whose verified after photo was removed: Done stays blocked until a new after photo is checked.
    afterMissing: verifiedAfterMissing(state, issue),
    // The before photo that was read is gone: the panel reads the new one, or asks for one.
    beforeMissing: storedBeforeMissing(state, issue),
    // The newest after photo, which can be newer than the one the verdict is about (`photos.after`).
    newestAfter: photosForIssue(issue, undefined, state).after,
    // Whether this user may re-run the check on the verdict's after photo: true | false | null (unknown).
    canRerun,
    job: job ?? null,
    hasApiKey: Boolean(process.env.ANTHROPIC_API_KEY),
    issueStatusCategory: issue.fields?.status?.statusCategory?.key ?? null,
    sampleCase: liveSampleCaseOf(issue.fields?.labels),
    // Whether Jira really blocks Done here: true | false | null (unknown, the panel keeps its usual wording).
    // enforced: the admin setting checks this project and blocks (false = "Checked, never blocked").
    // uncertainPolicy: 'allow' lets Done through on an unsure check (it stays in the review queue).
    gate: {
      on: await gateOn(projectKey, { issueTypeId: issue.fields?.issuetype?.id ?? null }),
      projectKey,
      enforced: settings ? isEnforcedFor(settings, projectKey) : null,
      uncertainPolicy: settings?.enforcement?.uncertainPolicy ?? null,
    },
  };
}

export async function handleGetImage(req) {
  const { attachmentId, maxEdge = 1024 } = req.payload ?? {};
  return loadImageDataUrl(attachmentId, maxEdge);
}

const RECURRENCE_FIELDS = ['summary', 'assignee', 'resolutiondate', 'statuscategorychangedate', 'status', 'reporter', 'created', 'attachment'];

/** Keys of the earlier work items in `state.recurrenceOf` (entries are `{ issueKey, distance }`, or a bare key in old states). */
export function recurrenceKeys(state) {
  return (Array.isArray(state?.recurrenceOf) ? state.recurrenceOf : [])
    .map((r) => String((typeof r === 'string' ? r : r?.issueKey) ?? '').toUpperCase())
    .filter(Boolean);
}

/**
 * "Came back": what the panel shows about an earlier work item this one repeats, for the two-print strip.
 * { earlierKey } -> { issueKey, summary, resolvedAt, assignee, verdictStatus, reportedAt, afterAttachmentId, afterThumb }
 *                 | { hidden: true }   the caller can't browse the earlier item (or it is gone)
 * Only a key recorded in this work item's `state.recurrenceOf` is answered: this is not a general
 * "read any work item" resolver. The earlier item and its photo are both checked as the user.
 * `afterThumb` is `{ dataUrl, width, height }` (Jira's small thumbnail, FAST_THUMB_EDGE) or null.
 */
export async function handleGetRecurrence(req) {
  const issueKey = issueKeyFromContext(req);
  const earlierKey = String(req.payload?.earlierKey ?? '').trim().toUpperCase();
  // The entry getState gives in place of an earlier work item this user can't see (stateForViewer).
  if (earlierKey === HIDDEN_WORK_ITEM.toUpperCase()) return { hidden: true };
  if (!ISSUE_KEY_RE.test(earlierKey)) throw new UserError("That isn't a work item key.");
  const state = await readState(issueKey);
  if (!recurrenceKeys(state).includes(earlierKey)) {
    throw new UserError(`${earlierKey} isn't recorded as an earlier fix of this work item.`);
  }
  // Authorization: the earlier work item may sit behind issue security or in a project this user can't browse.
  if (!(await getIssueAsUser(earlierKey))) return { hidden: true };

  const [earlier, earlierState, current] = await Promise.all([
    getIssue(earlierKey, RECURRENCE_FIELDS),
    readState(earlierKey).catch(() => null),
    getIssue(issueKey, ['created']).catch(() => null),
  ]);
  if (!earlier) return { hidden: true };

  // The photo that closed it: the one Ghostline verified, else the item's after photo by the usual
  // classification (work items closed before Ghostline checked them have no verdict).
  const verifiedId = earlierState?.verdict?.after?.attachmentId;
  const afterId = String(verifiedId ?? photosForIssue(earlier).after?.id ?? '');
  let afterThumb = null;
  if (ATTACHMENT_ID_RE.test(afterId)) {
    try {
      afterThumb = await loadImageDataUrl(afterId, FAST_THUMB_EDGE);
    } catch (err) {
      console.warn(`[ghostline] came back: after photo of ${earlierKey} unavailable: ${err?.message || err}`);
    }
  }
  const f = earlier.fields ?? {};
  const done = f.status?.statusCategory?.key === 'done';
  return {
    issueKey: earlierKey,
    summary: typeof f.summary === 'string' ? f.summary : '',
    resolvedAt: f.resolutiondate ?? (done ? f.statuscategorychangedate ?? null : null),
    assignee: f.assignee?.displayName ?? null,
    verdictStatus: earlierState?.status && earlierState.status !== STATUS.NONE ? earlierState.status : null,
    reportedAt: current?.fields?.created ?? null,
    afterAttachmentId: afterThumb ? afterId : null,
    afterThumb,
  };
}

/** Most sample sets are 24 work items; the cap only bounds a project someone labelled by hand. */
const SAMPLE_SIBLINGS_MAX = 200;

/**
 * The open ("live") sample work items of this work item's project, for the panel's sample tour
 * (static/panel/src/lib/sampleTour.js): – -> { projectKey, samples: [{ caseId, issueKey }] }.
 * One JQL search on the sample label; the first work item created for a case wins. Keys and case ids only:
 * the tour's words live in the panel. Someone who can't browse this work item gets an empty list.
 */
export async function handleSampleSiblings(req) {
  const issueKey = issueKeyFromContext(req);
  const projectKey = issueKey.replace(/-\d+$/, '').toUpperCase();
  if (!(await userHasPermissions({ issueKey }, ['BROWSE_PROJECTS']))) return { projectKey, samples: [] };
  const found = await searchJql(`project = "${projectKey}" AND labels = ghostline-sample ORDER BY created ASC`, ['labels'], SAMPLE_SIBLINGS_MAX);
  // Searched as the app: only the work items this person can see (issue security).
  const visible = await visibleIssueKeys((found ?? []).map((it) => it?.key));
  const issues = (found ?? []).filter((it) => visible.has(String(it?.key ?? '').toUpperCase()));
  const byCase = new Map();
  for (const it of issues) {
    const caseId = liveSampleCaseOf(it?.fields?.labels);
    if (caseId && it?.key && !byCase.has(caseId)) byCase.set(caseId, String(it.key));
  }
  return { projectKey, samples: [...byCase].map(([caseId, key]) => ({ caseId, issueKey: key })) };
}

/** A box in analysed-image pixels as fractions (0..1) of `region`, the crop's source rectangle. */
export function boxInRegion(box, region) {
  if (!box || !region) return null;
  const w = region.x2 - region.x1;
  const h = region.y2 - region.y1;
  if (!(w > 0 && h > 0)) return null;
  const f = (v, o, d) => Math.max(0, Math.min(1, (v - o) / d));
  const out = { x1: f(box.x1, region.x1, w), y1: f(box.y1, region.y1, h), x2: f(box.x2, region.x1, w), y2: f(box.y2, region.y1, h) };
  return out.x2 - out.x1 > 0.005 && out.y2 - out.y1 > 0.005 ? out : null;
}

/**
 * "What Ghostline compared": the two crops the model judged for an AFTER photo (default: the one the
 * current verdict is about), as small JPEG data URLs. On a settled fail, `remainingDefectBox` is the
 * remaining defect in fractions (0..1) of the AFTER crop; `reportedBox` is the baseline defect in
 * fractions of the BEFORE crop. `{ crops: null }` when none are stored.
 */
export async function handleGetCrops(req) {
  const issueKey = issueKeyFromContext(req);
  const { afterAttachmentId } = req.payload ?? {};
  if (afterAttachmentId != null && !ATTACHMENT_ID_RE.test(String(afterAttachmentId))) {
    throw new UserError("Ghostline couldn't tell which after photo you mean. Reload the page and try again.");
  }
  const state = await readState(issueKey);
  const verdict = state?.verdict || null;
  const afterId = afterAttachmentId != null ? String(afterAttachmentId) : verdict?.after?.attachmentId ? String(verdict.after.attachmentId) : null;
  if (!afterId) return { crops: null };
  const c = await readCrops(issueKey, afterId);
  if (!c) return { crops: null };
  const sameVerdict = String(verdict?.after?.attachmentId ?? '') === afterId;
  // Crops are keyed by AFTER photo only: a later run on the same photo that compared nothing (hard
  // forensic flag, a different place, the model unavailable) must not show the earlier run's crops.
  if (sameVerdict && verdict?.analysis && typeof verdict.analysis === 'object' && !verdict.analysis.afterCropRegion) {
    return { crops: null };
  }
  // The job's own failure verdict (model 'none', often no `after` yet) or an unreadable photo
  // (analysis null) compared nothing: stored crops for that photo are from an earlier run.
  const failedRun = verdict && (verdict.model === 'none' || verdict.analysis === null);
  if (failedRun && (sameVerdict || !verdict.after?.attachmentId)) return { crops: null };
  // "What is still wrong" only on a settled fail; a reviewer approval or an uncertain verdict never
  // shows a red fail mark.
  const failed = [STATUS.FAIL, STATUS.OVERRIDDEN_FAIL].includes(settledStatus(state));
  const image = (x) => ({ dataUrl: `data:image/jpeg;base64,${x.b64}`, width: x.width, height: x.height });
  return {
    crops: {
      afterAttachmentId: afterId,
      before: image(c.before),
      after: image(c.after),
      remainingDefectBox: sameVerdict && failed ? boxInRegion(verdict.remainingDefectBox, c.after.region) : null,
      // Stored with the crops in the crop region's own pixel space; older crops fall back to the baseline box.
      reportedBox: boxInRegion(c.before.defectBox || state?.baseline?.defectBox, c.before.region),
      createdAt: c.createdAt || null,
    },
  };
}

export async function handleRequestBaseline(req) {
  const issueKey = issueKeyFromContext(req);
  const [issue, job] = await Promise.all([getIssue(issueKey, PHOTO_FIELDS), getJob(issueKey).catch(() => null)]);
  if (!issue) throw new UserError(`Work item ${issueKey} wasn't found, or you don't have access to it.`);
  const { before } = photosForIssue(issue);
  if (!before) throw new UserError('Attach a before photo of the problem first.');
  if (!(await userHasPermissions({ issueKey }, ['BROWSE_PROJECTS', 'EDIT_ISSUES']))) {
    throw new UserError("You don't have permission to start Ghostline on this work item. It needs the Edit work items permission.");
  }
  if (jobInFlight(job)) return { queued: true, alreadyQueued: true };
  await enqueueBaseline(issueKey);
  return { queued: true };
}

/** What the panel says when the photo is attached but the check did not start (the panel adds the next step). */
export const COULD_NOT_START = "The photo is attached, but Ghostline couldn't start the check.";

/** What the panel says when the photo was attached by someone who may not start the check. */
export const NEEDS_EDITOR_TO_VERIFY = 'Photo attached. Someone who can edit this work item needs to run the check.';

/**
 * Queues verify for a freshly attached after photo. A queue failure is reported, never thrown.
 * Attaching needs only Create attachments, but starting a check changes the work item (status, labels,
 * comment) like every other way to verify, so it needs Edit work items.
 */
async function queueAfterPhotoVerify(issueKey, attachmentId, { alignmentScore, captureSource }) {
  // The capture record lets a later re-run (or an audit) still apply the LOW_ALIGNMENT check.
  const capture = { attachmentId, alignmentScore, source: captureSource, at: new Date().toISOString() };
  try {
    if (!(await userHasPermissions({ issueKey }, ['EDIT_ISSUES']))) {
      return { attachmentId, queued: false, queueError: NEEDS_EDITOR_TO_VERIFY, needsEditor: true };
    }
    await queueVerify(
      issueKey,
      {
        afterAttachmentId: attachmentId,
        ...(alignmentScore != null ? { alignmentScore } : {}),
        ...(captureSource ? { captureSource } : {}),
      },
      { capture },
    );
  } catch (err) {
    // The photo is already attached: report it (not `{ error }`, which the panel would answer by
    // uploading the same bytes again) and let the panel ask for the verification separately.
    console.error(`[ghostline] after photo ${attachmentId} on ${issueKey} uploaded but not queued:`, err);
    return {
      attachmentId,
      queued: false,
      // Only a message written for people is passed on; the panel adds how to try again.
      queueError: err instanceof UserError && err.message ? err.message : COULD_NOT_START,
    };
  }
  return { attachmentId, queued: true };
}

/** Idempotency bookkeeping must never fail the upload itself: KVS trouble only loses the dedupe. */
async function uploadBookkeeping(what, fn) {
  try {
    return await fn();
  } catch (err) {
    console.error(`[ghostline] uploadAfterPhoto ${what} failed (continuing without dedupe):`, err);
    return null;
  }
}

/**
 * An earlier call with this uploadId attached the photo (its filename embeds the id) but left no
 * finished record, e.g. it ran out of time. Queue verify for it unless that call already did.
 */
async function finishLandedUpload(issueKey, attachmentId, capture) {
  const [state, job] = await Promise.all([readState(issueKey).catch(() => null), getJob(issueKey).catch(() => null)]);
  const captured = state?.capture?.attachmentId != null && String(state.capture.attachmentId) === attachmentId;
  const capturedAt = Date.parse(state?.capture?.at ?? '');
  const jobAt = Date.parse(job?.at ?? '');
  const queuedAlready =
    captured &&
    job?.kind === 'verify' &&
    job.state !== 'error' &&
    Number.isFinite(jobAt) &&
    (!Number.isFinite(capturedAt) || jobAt >= capturedAt - 1000);
  if (queuedAlready) return { attachmentId, queued: true };
  return queueAfterPhotoVerify(issueKey, attachmentId, capture);
}

/**
 * Attaches the panel's after photo and queues verify. Idempotent per `uploadId` (one per captured
 * photo, reused by the panel's "Try again"): a repeat returns the stored result, a repeat while the
 * first call is still running returns `{ pending: true }` (the panel then polls getState), and a
 * photo whose filename already embeds the id is never attached again.
 */
export async function handleUploadAfterPhoto(req) {
  const issueKey = issueKeyFromContext(req);
  const { base64, mimeType, alignmentScore, source, uploadId: rawUploadId } = req.payload ?? {};
  const uploadId = rawUploadId == null || rawUploadId === '' ? null : String(rawUploadId).toLowerCase();
  if (uploadId != null && !UPLOAD_ID_RE.test(uploadId)) throw new UserError("Ghostline couldn't tell which upload this is. Reload the page and try again.");
  const buffer = decodeUpload(base64, mimeType);
  if (!(await userHasPermissions({ issueKey }, ['CREATE_ATTACHMENTS']))) {
    throw new UserError("You don't have permission to attach photos to this work item. It needs the Create attachments permission.");
  }
  const score = alignmentScore == null || alignmentScore === '' ? NaN : Number(alignmentScore);
  const clamped = Number.isFinite(score) ? Math.max(0, Math.min(1, score)) : null;
  const captureSource = source === 'camera' || source === 'file' ? source : null;
  const capture = { alignmentScore: clamped, captureSource };

  let token = null;
  if (uploadId) {
    const prior = await uploadBookkeeping('read', () => getUploadRecord(issueKey, uploadId));
    if (prior?.state === 'done' && prior.attachmentId) {
      return {
        attachmentId: String(prior.attachmentId),
        queued: prior.queued !== false,
        ...(prior.queued === false && prior.queueError ? { queueError: prior.queueError } : {}),
        ...(prior.queued === false && prior.needsEditor ? { needsEditor: true } : {}),
        uploadId,
        duplicate: true,
      };
    }
    if (prior?.state === 'pending') return { pending: true, uploadId, retryAfterMs: UPLOAD_PENDING_MS };
    // No (live) record: the photo may still have landed, e.g. the first call ran out of time.
    const issue = await getIssue(issueKey, ['attachment']);
    const landed = (issue?.fields?.attachment ?? []).find((a) =>
      String(a?.filename ?? '').toLowerCase().startsWith(AFTER_PREFIX) && String(a.filename).toLowerCase().includes(uploadId),
    );
    if (landed?.id != null) {
      const result = await finishLandedUpload(issueKey, String(landed.id), capture);
      await uploadBookkeeping('record', () => putUploadRecord(issueKey, uploadId, { state: 'done', ...result }));
      return { ...result, uploadId, duplicate: true };
    }
    token = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    await uploadBookkeeping('claim', () => putUploadRecord(issueKey, uploadId, { state: 'pending', token }));
    // Two calls that both found no record: the last writer owns the upload, the other one waits.
    const owner = await uploadBookkeeping('claim check', () => getUploadRecord(issueKey, uploadId));
    if (owner?.state === 'done' && owner.attachmentId) {
      return { attachmentId: String(owner.attachmentId), queued: owner.queued !== false, uploadId, duplicate: true };
    }
    if (owner?.state === 'pending' && owner.token && owner.token !== token) {
      return { pending: true, uploadId, retryAfterMs: UPLOAD_PENDING_MS };
    }
  }

  // The uploadId in the filename lets a retry find this photo even if no record survives.
  const filename = `ghostline-after-${Date.now()}${uploadId ? `-${uploadId}` : ''}.${extensionFor(mimeType)}`;
  let meta;
  try {
    // The app uploads the photo, so Jira's attachment author is the app. Who is capturing is kept in
    // KVS first (security/capturer.js): that person can't review this fix later (#338). Unlike the
    // dedupe bookkeeping above, a failure here stops the upload: no photo lands without its record.
    try {
      await recordCapturer(req.context?.extension?.issue?.id, filename, req.context?.accountId);
    } catch (err) {
      console.error('[ghostline] uploadAfterPhoto capture record failed (nothing uploaded):', err);
      throw new UserError("Ghostline couldn't record who is taking this photo, so it was not attached. Try again in a moment.");
    }
    meta = await uploadAttachment(issueKey, filename, buffer, mimeType.toLowerCase());
    if (!meta?.id) throw new UserError("Jira didn't accept the photo. Try again in a moment.");
  } catch (err) {
    // Let the panel's "Try again" start at once (the filename check still catches a photo that landed).
    if (uploadId) await uploadBookkeeping('release', () => deleteUploadRecord(issueKey, uploadId));
    throw err;
  }
  const result = await queueAfterPhotoVerify(issueKey, String(meta.id), capture);
  if (uploadId) {
    // Recorded BEFORE replying: if this reply is lost, the retry gets exactly this result.
    await uploadBookkeeping('record', () => putUploadRecord(issueKey, uploadId, { state: 'done', ...result }));
    return { ...result, uploadId };
  }
  return result;
}

export async function handleRequestVerify(req) {
  const issueKey = issueKeyFromContext(req);
  const { afterAttachmentId } = req.payload ?? {};
  if (afterAttachmentId != null && !ATTACHMENT_ID_RE.test(String(afterAttachmentId))) {
    throw new UserError("Ghostline couldn't tell which after photo you mean. Reload the page and try again.");
  }
  const [issue, job] = await Promise.all([getIssue(issueKey, PHOTO_FIELDS), getJob(issueKey).catch(() => null)]);
  if (!issue) throw new UserError(`Work item ${issueKey} wasn't found, or you don't have access to it.`);
  // A removed photo is never silently swapped for another one (photosForIssue would fall back to the newest).
  if (afterAttachmentId != null && !attachmentIdsOf(issue).includes(String(afterAttachmentId))) {
    throw new UserError('The after photo Ghostline checked is no longer attached. Capture a new after photo.');
  }
  const { before, after } = photosForIssue(issue, afterAttachmentId ? String(afterAttachmentId) : undefined);
  if (!before) throw new UserError('This work item has no before photo yet. Attach a photo of the problem first.');
  if (!after) throw new UserError('There is no after photo yet. Select Capture after photo first.');
  if (afterAttachmentId && String(after.id) !== String(afterAttachmentId)) {
    throw new UserError("That file isn't a photo on this work item.");
  }
  if (jobInFlight(job) && job.kind === 'verify') return { queued: true, alreadyQueued: true };
  const state = await readState(issueKey);
  if (reviewerDecided(state, after.id)) {
    throw new UserError('A reviewer already decided on this after photo. Capture a new after photo to verify the fix again.');
  }
  await assertMayVerify(issueKey, { state, after, newestAfterId: photosForIssue(issue).after?.id ?? null });
  const { alreadyQueued } = await queueVerify(issueKey, { afterAttachmentId: String(after.id) });
  return alreadyQueued ? { queued: true, alreadyQueued: true } : { queued: true };
}

export async function handleCloseAsVerified(req) {
  const issueKey = issueKeyFromContext(req);
  const state = await readState(issueKey);
  if (!state || !GATE_ALLOWED_STATUSES.includes(state.status)) {
    return { ok: false, error: "This fix hasn't been verified yet, so it can't be closed as verified." };
  }
  if (!(await userHasPermissions({ issueKey }, ['TRANSITION_ISSUES']))) {
    return { ok: false, error: "You don't have permission to move this work item to Done. It needs the Transition work items permission." };
  }
  // The verified after photo must still be attached, as the Done gate requires: never close on a pass
  // whose evidence was removed.
  const issue = await getIssue(issueKey, ['attachment', 'status']);
  if (!issue) return { ok: false, error: `Work item ${issueKey} wasn't found, or you don't have access to it.` };
  const decision = decideGate({ state, attachmentIds: attachmentIdsOf(issue) });
  if (!decision.result) return { ok: false, error: decision.errorMessage };
  // Someone already closed it (another panel, a second tab, Jira's own status menu): Done has no
  // transition to Done, so answer what the caller wanted instead of a transition error.
  if (issue.fields?.status?.statusCategory?.key === 'done') return { ok: true, alreadyDone: true };
  // As the user: Jira decides whether this person may run the Done transition and set its resolution.
  const result = await transitionToDone(issueKey, { asUser: true });
  return result?.ok ? { ok: true } : { ok: false, error: result?.error || "This work item can't move to Done from its current status. Move it in Jira." };
}

// @forge/resolver is CommonJS: native Node ESM sees `{ default: Resolver }`, bundlers see the class.
const Resolver = ResolverModule.default ?? ResolverModule;
const resolver = new Resolver();
resolver.define('getState', safe('getState', handleGetState));
resolver.define('getImage', safe('getImage', handleGetImage));
resolver.define('getCrops', safe('getCrops', handleGetCrops));
resolver.define('getRecurrence', safe('getRecurrence', handleGetRecurrence));
resolver.define('sampleSiblings', safe('sampleSiblings', handleSampleSiblings));
resolver.define('requestBaseline', safe('requestBaseline', handleRequestBaseline));
resolver.define('uploadAfterPhoto', safe('uploadAfterPhoto', handleUploadAfterPhoto));
resolver.define('requestVerify', safe('requestVerify', handleRequestVerify));
resolver.define('closeAsVerified', safe('closeAsVerified', handleCloseAsVerified));

/**
 * Adds a resolver to this panel from a module this file can't import because it imports this file
 * (src/resolvers/panelSample.js, registered from src/index.js). Dispatch looks the name up per call.
 */
export function definePanelResolver(name, fn) {
  resolver.define(name, safe(name, fn));
}

export const panelResolver = resolver.getDefinitions();
