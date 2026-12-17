// Recurrence detection: a new ticket's BEFORE photo that matches the AFTER photo of an older ticket
// that was closed as Done means "the same broken thing came back".
//
// Stage 1 (deterministic): perceptual-hash search over the project's KVS photo index. AFTER photos
// get there from live verifications (pass/fail/uncertain), audits (the audit verdict), the Done
// transition (status 'closed', see jobs/recurrenceSweep.js) and the sample-data installer. A ticket
// closed as Done is a recurrence source whatever its verdict; for verdicts that do not imply Done
// (fail/uncertain/override_fail) the earlier ticket's status category is checked in Jira.
// Stage 2 (confirmation): near-identical hashes (<= DHASH_REUSED) are accepted outright; looser
// candidates (<= DHASH_RECURRENCE_CANDIDATE) are only accepted when a Claude same-place check
// (pairPrompt: new BEFORE vs the earlier verified AFTER) says "yes" with enough confidence.
import { STATUS, THRESHOLDS, ANSWER } from '../contracts.js';
import { listPhotoIndex } from '../store/kvs.js';
import { hamming } from './hash.js';
import { downloadAttachmentDecodable } from './photoSource.js';
import { normalize, toBase64 } from './image.js';
import { pairPrompt } from './prompts.js';
import { callClaude, hasApiKey, resolveModel } from './claude.js';
import { getIssue } from './jira.js';

/** KVS photo-index status of a photo indexed when its work item was closed as Done (no verdict). */
export const INDEX_STATUS_CLOSED = 'closed';
/** Index statuses whose work item is known to have been closed as Done (or verified fixed). */
const DONE_STATUSES = new Set([STATUS.PASS, STATUS.OVERRIDDEN_PASS, INDEX_STATUS_CLOSED]);
/** Verdict statuses an AFTER photo of a Done ticket can carry; Done-ness is checked in Jira. */
const VERDICT_STATUSES = new Set([STATUS.FAIL, STATUS.UNCERTAIN, STATUS.OVERRIDDEN_FAIL]);
/** AFTER-photo index statuses that can be the earlier half of a recurrence. */
export const RECURRENCE_SOURCE_STATUSES = new Set([...DONE_STATUSES, ...VERDICT_STATUSES]);
/** At most this many candidates get a Jira status lookup per search. */
export const MAX_DONE_LOOKUPS = 10;
/** Model confirmations are expensive; only the closest few loose candidates are checked. */
export const MAX_MODEL_CONFIRMATIONS = 3;
/** Minimum same-place confidence for a model-confirmed recurrence. */
export const RECURRENCE_MIN_CONFIDENCE = 70;

/**
 * AFTER photos of earlier work items closed as Done that resemble `beforeHash`.
 * @param {{projectKey:string, beforeHash:string, excludeIssueKey?:string, maxDistance?:number, index?:object[],
 *          requireDone?:boolean, reportedAt?:string|number|null}} args  `index` skips the KVS scan (a
 *          sweep reuses one scan); `requireDone: false` skips the Jira Done check of fail/uncertain
 *          candidates; `reportedAt` (when the new work item was reported) drops AFTER photos uploaded
 *          later, which cannot be a fix that "didn't hold" (looked up from excludeIssueKey if omitted).
 * @returns {Promise<{issueKey:string, attachmentId:string, distance:number, status:string}[]>} closest
 *          first, at most one entry (the closest photo) per earlier issue.
 */
export async function findRecurrenceCandidates({ projectKey, beforeHash, excludeIssueKey, maxDistance = THRESHOLDS.DHASH_RECURRENCE_CANDIDATE, index, requireDone = true, reportedAt }) {
  if (!projectKey || !beforeHash) return [];
  const photos = index ?? (await listPhotoIndex(projectKey));
  let ranked = rankCandidates(photos, { beforeHash, excludeIssueKey, maxDistance });
  if (!ranked.length) return [];
  if (reportedAt === undefined && excludeIssueKey) {
    reportedAt = await getIssue(excludeIssueKey, ['created'])
      .then((i) => i?.fields?.created ?? null)
      .catch(() => null);
  }
  if (reportedAt) ranked = rankCandidates(photos, { beforeHash, excludeIssueKey, maxDistance, reportedAt });
  return requireDone ? keepDone(ranked) : ranked;
}

/**
 * Drops candidates whose verdict status does not imply Done unless Jira says the work item is in the
 * Done status category (an open ticket's failed AFTER photo is not a "fix that didn't hold").
 * Lookups that fail drop the candidate. `lookup` is injectable for tests.
 */
export async function keepDone(candidates = [], { lookup = (k) => getIssue(k, ['status', 'resolutiondate']) } = {}) {
  const out = [];
  let lookups = 0;
  for (const c of candidates) {
    if (DONE_STATUSES.has(c.status)) {
      out.push(c);
      continue;
    }
    if (lookups >= MAX_DONE_LOOKUPS) continue;
    lookups++;
    const issue = await Promise.resolve()
      .then(() => lookup(c.issueKey))
      .catch(() => null);
    if (issue?.fields?.status?.statusCategory?.key === 'done') out.push({ ...c, resolved: issue.fields.resolutiondate ?? null });
  }
  return out;
}

/** Pure ranking step of findRecurrenceCandidates (exported for tests). */
export function rankCandidates(index, { beforeHash, excludeIssueKey, maxDistance = THRESHOLDS.DHASH_RECURRENCE_CANDIDATE, reportedAt = null }) {
  const reported = reportedAt == null ? NaN : typeof reportedAt === 'number' ? reportedAt : Date.parse(reportedAt);
  const best = new Map();
  for (const p of index || []) {
    if (!p || p.role !== 'after' || !RECURRENCE_SOURCE_STATUSES.has(p.status) || !p.dhash) continue;
    if (excludeIssueKey && p.issueKey === excludeIssueKey) continue;
    // A "fix" photographed after this problem was reported is not an earlier fix that came back.
    if (Number.isFinite(reported) && p.created && Date.parse(p.created) > reported) continue;
    let distance;
    try {
      distance = hamming(beforeHash, p.dhash);
    } catch {
      continue; // malformed hash in the index
    }
    if (!Number.isFinite(distance) || distance > maxDistance) continue;
    const prev = best.get(p.issueKey);
    if (!prev || distance < prev.distance) best.set(p.issueKey, { issueKey: p.issueKey, attachmentId: String(p.attachmentId), distance, status: p.status });
  }
  return [...best.values()].sort((a, b) => a.distance - b.distance || a.issueKey.localeCompare(b.issueKey));
}

/**
 * Decide which candidates are real recurrences.
 * @param {{issueKey:string, attachmentId:string, distance:number}[]} candidates
 * @param {(candidate) => Promise<boolean|{samePlace?:string, confirmed?:boolean}>} [confirm]
 *        optional same-place check for loose candidates; errors count as "not confirmed".
 * @returns {Promise<{issueKey:string, distance:number, attachmentId:string, method:'hash'|'model'}[]>}
 */
export async function confirmRecurrences(candidates = [], confirm) {
  const out = [];
  let modelChecks = 0;
  for (const c of candidates) {
    if (c.distance <= THRESHOLDS.DHASH_REUSED) {
      out.push({ issueKey: c.issueKey, distance: c.distance, attachmentId: c.attachmentId, method: 'hash' });
      continue;
    }
    if (typeof confirm !== 'function' || modelChecks >= MAX_MODEL_CONFIRMATIONS) continue;
    modelChecks++;
    try {
      const r = await confirm(c);
      const ok = r === true || (r && typeof r === 'object' && ('confirmed' in r ? r.confirmed === true : r.samePlace === ANSWER.YES));
      if (ok) out.push({ issueKey: c.issueKey, distance: c.distance, attachmentId: c.attachmentId, method: 'model' });
    } catch {
      /* unconfirmed */
    }
  }
  return out;
}

/**
 * Build a confirm() for confirmRecurrences that asks Claude whether the earlier verified AFTER
 * photo shows the same physical asset/place as this ticket's BEFORE photo. Returns undefined when
 * no API key is configured (only hash-level recurrences are recorded then).
 * @param {{issue:object, baseline:object, beforeImage:{buffer:Buffer,width:number,height:number}, mode?:'live'|'audit'}} args
 */
export function modelSamePlaceConfirmer({ issue, baseline, beforeImage, mode = 'live' }) {
  if (!hasApiKey() || !beforeImage?.buffer) return undefined;
  const model = resolveModel(mode);
  const beforeB64 = toBase64(beforeImage.buffer);
  return async (candidate) => {
    const earlier = (await downloadAttachmentDecodable(candidate.attachmentId, { decode: (buf) => normalize(buf) })).decoded;
    const out = await callClaude({
      model,
      ...pairPrompt({
        beforeB64,
        afterB64: toBase64(earlier.buffer),
        beforeSize: { width: beforeImage.width, height: beforeImage.height },
        afterSize: { width: earlier.width, height: earlier.height },
        baseline,
        summary: issue?.fields?.summary || '',
      }),
      effort: 'medium',
      maxTokens: 3000,
    });
    const conf = Number(out?.samePlaceConfidence);
    return { samePlace: out?.samePlace, confirmed: out?.samePlace === ANSWER.YES && Number.isFinite(conf) && conf >= RECURRENCE_MIN_CONFIDENCE };
  };
}
