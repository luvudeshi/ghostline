// Recurrence detection: a new ticket's BEFORE photo that matches the AFTER photo of an older ticket
// that was closed as Done means "the same broken thing came back".
//
// Stage 1 (deterministic): perceptual-hash search over the project's KVS photo index. AFTER photos
// get there from live verifications (pass/fail/uncertain), audits (the audit verdict), the Done
// transition (status 'closed', see jobs/recurrenceSweep.js) and the sample-data installer. A ticket
// closed as Done is a recurrence source whatever its verdict, but the index status is never proof of
// that (a 'closed' or 'pass' ticket can be reopened): every candidate's status category and
// resolution date are checked in Jira, and it must have been resolved before the new ticket was
// reported. One rule for every caller (baseline, audit, Rovo, sweep).
// Stage 2 (confirmation): close hashes (DHASH_IDENTICAL < d <= DHASH_REUSED) are accepted outright;
// looser candidates (<= DHASH_RECURRENCE_CANDIDATE) are only accepted when a Claude same-place check
// (pairPrompt: new BEFORE vs the earlier verified AFTER) says "yes" with enough confidence. A new
// BEFORE ("broken") photo that is the same picture on the hash (<= DHASH_IDENTICAL) as an earlier
// AFTER ("fixed") photo may be a recycled photo: it is never linked on the hash alone, only when the
// baseline found the defect in the new BEFORE photo AND the model confirms the same place (a thin
// crack barely moves the 64-bit hash); otherwise callers raise a warning (see recycledBeforeMatches).
import { STATUS, THRESHOLDS, ANSWER } from '../contracts.js';
import { listPhotoIndex } from '../store/kvs.js';
import { hamming } from './hash.js';
import { downloadAttachmentDecodable } from './photoSource.js';
import { normalize, toBase64 } from './image.js';
import { pairPrompt } from './prompts.js';
import { callClaude, hasApiKey, resolveModel } from './claude.js';
import { getIssue } from './jira.js';
import { isLivecheckIssue } from './livecheck.js';
import { modelForMode } from '../settings.js';

/** KVS photo-index status of a photo indexed when its work item was closed as Done (no verdict). */
export const INDEX_STATUS_CLOSED = 'closed';
/** Index statuses whose work item was closed as Done (or verified fixed) when it was indexed. */
const DONE_STATUSES = new Set([STATUS.PASS, STATUS.OVERRIDDEN_PASS, INDEX_STATUS_CLOSED]);
/** Verdict statuses an AFTER photo of a Done ticket can carry. */
const VERDICT_STATUSES = new Set([STATUS.FAIL, STATUS.UNCERTAIN, STATUS.OVERRIDDEN_FAIL]);
/** AFTER-photo index statuses that can be the earlier half of a recurrence (Done-ness is checked in Jira). */
export const RECURRENCE_SOURCE_STATUSES = new Set([...DONE_STATUSES, ...VERDICT_STATUSES]);
/** At most this many candidates (closest first) get a Jira status lookup per search. */
export const MAX_DONE_LOOKUPS = 10;
/** Model confirmations are expensive; only the closest few loose candidates are checked. */
export const MAX_MODEL_CONFIRMATIONS = 3;
/** Minimum same-place confidence for a model-confirmed recurrence. */
export const RECURRENCE_MIN_CONFIDENCE = 70;

/**
 * AFTER photos of earlier work items closed as Done that resemble `beforeHash`.
 * @param {{projectKey:string, beforeHash:string, excludeIssueKey?:string, maxDistance?:number, index?:object[],
 *          requireDone?:boolean, reportedAt?:string|number|null, lookup?:(issueKey:string)=>Promise<object|null>}} args
 *          `index` skips the KVS scan (callers that already hold one); `requireDone: false` skips the
 *          Jira Done check (tests, ranking only); `reportedAt` (when the new work item was reported,
 *          pass `issue.fields.created`) drops AFTER photos uploaded later and earlier work items
 *          resolved later, which cannot be a fix that "didn't hold" (looked up from excludeIssueKey
 *          if omitted); `lookup` replaces the Jira status lookup (a sweep caches it).
 * @returns {Promise<{issueKey:string, attachmentId:string, distance:number, status:string, resolved?:string|null}[]>}
 *          closest first, at most one entry (the closest photo) per earlier issue.
 */
export async function findRecurrenceCandidates({ projectKey, beforeHash, excludeIssueKey, maxDistance = THRESHOLDS.DHASH_RECURRENCE_CANDIDATE, index, requireDone = true, reportedAt, lookup }) {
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
  return requireDone ? keepDone(ranked, { reportedAt, ...(lookup ? { lookup } : {}) }) : ranked;
}

/** Jira fields keepDone reads (`labels`: live-check work items are never a recurrence source). */
export const DONE_LOOKUP_FIELDS = ['status', 'resolutiondate', 'labels'];

/**
 * Keeps candidates whose work item Jira says is in the Done status category now, and (with
 * `reportedAt`) was resolved before the new work item was reported. The index status is never
 * trusted on its own: a ticket indexed as 'closed' or 'pass' may have been reopened since (its fix
 * did not hold, so it is still the open ticket for that fault, not an earlier fix).
 * At most MAX_DONE_LOOKUPS candidates (closest first) are looked up; lookups that fail drop the
 * candidate, and so do live-check work items (tools/live-check). `lookup` is injectable (tests, a
 * sweep's cache).
 */
export async function keepDone(candidates = [], { lookup = (k) => getIssue(k, DONE_LOOKUP_FIELDS), reportedAt = null } = {}) {
  const reported = reportedAt == null ? NaN : typeof reportedAt === 'number' ? reportedAt : Date.parse(reportedAt);
  const out = [];
  let lookups = 0;
  for (const c of candidates) {
    if (lookups >= MAX_DONE_LOOKUPS) break;
    lookups++;
    const issue = await Promise.resolve()
      .then(() => lookup(c.issueKey))
      .catch(() => null);
    if (issue?.fields?.status?.statusCategory?.key !== 'done') continue;
    // A live-check work item (tools/live-check) indexed before it was labelled, or by an older version.
    if (isLivecheckIssue(issue)) continue;
    const resolvedAt = issue.fields.resolutiondate ?? null;
    const resolved = Date.parse(resolvedAt ?? '');
    if (Number.isFinite(reported) && Number.isFinite(resolved) && resolved > reported) continue;
    out.push({ ...c, resolved: resolvedAt });
  }
  return out;
}

/**
 * Candidates whose AFTER ("fixed") photo is the same picture on the hash (<= DHASH_IDENTICAL) as the
 * new BEFORE ("broken") photo, minus those `confirmed` as recurrences: possibly a recycled photo, not
 * a new report of the same fault. Callers raise a warning for a reviewer.
 */
export function recycledBeforeMatches(candidates = [], confirmed = []) {
  const ok = new Set((confirmed || []).map((c) => c?.issueKey));
  return candidates.filter((c) => Number.isFinite(c?.distance) && c.distance <= THRESHOLDS.DHASH_IDENTICAL && !ok.has(c.issueKey));
}

/** True when the baseline (a model analysis) pinned a visible defect on the BEFORE photo. */
export function baselineShowsDefect(baseline) {
  return Boolean(baseline?.defectBox) && baseline?.model !== 'none';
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
 * @param {{deadline?:number, defectPresent?:boolean}} [opts] no model check is started after
 *        `deadline` (epoch ms); the result then carries `incomplete: true` (a non-enumerable flag) so a
 *        caller can retry later. `defectPresent` (see baselineShowsDefect): the new BEFORE photo shows
 *        the defect, so a same-picture hash match may still be a recurrence if the model confirms it.
 * @returns {Promise<{issueKey:string, distance:number, attachmentId:string, method:'hash'|'model'}[]>}
 *          Same-picture matches (<= DHASH_IDENTICAL) are never accepted on the hash alone.
 */
export async function confirmRecurrences(candidates = [], confirm, { deadline = Infinity, defectPresent = false } = {}) {
  const out = [];
  let modelChecks = 0;
  for (const c of candidates) {
    if (!Number.isFinite(c?.distance)) continue;
    // The same picture as an earlier "fixed" photo: a recycled photo unless the defect is visible in
    // the new BEFORE photo and the model confirms the place (falls through to the model check).
    if (c.distance <= THRESHOLDS.DHASH_IDENTICAL && !defectPresent) continue;
    if (c.distance > THRESHOLDS.DHASH_IDENTICAL && c.distance <= THRESHOLDS.DHASH_REUSED) {
      out.push({ issueKey: c.issueKey, distance: c.distance, attachmentId: c.attachmentId, method: 'hash' });
      continue;
    }
    if (typeof confirm !== 'function' || modelChecks >= MAX_MODEL_CONFIRMATIONS) continue;
    if (Date.now() > deadline) {
      Object.defineProperty(out, 'incomplete', { value: true });
      continue;
    }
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
  // The admin's model for this mode first, as every other model call (admin setting > Forge variable > default).
  let modelP = null;
  const beforeB64 = toBase64(beforeImage.buffer);
  return async (candidate) => {
    const earlier = (await downloadAttachmentDecodable(candidate.attachmentId, { decode: (buf) => normalize(buf) })).decoded;
    modelP ??= modelForMode(mode, resolveModel);
    const out = await callClaude({
      model: await modelP,
      label: 'recurrence',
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
