// Recurrence detection: a new ticket's BEFORE photo that matches an older ticket's verified-fixed
// AFTER photo means "the same broken thing came back".
//
// Stage 1 (deterministic): perceptual-hash search over the project's KVS photo index.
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

const FIXED_STATUSES = new Set([STATUS.PASS, STATUS.OVERRIDDEN_PASS]);
/** Model confirmations are expensive; only the closest few loose candidates are checked. */
export const MAX_MODEL_CONFIRMATIONS = 3;
/** Minimum same-place confidence for a model-confirmed recurrence. */
export const RECURRENCE_MIN_CONFIDENCE = 70;

/**
 * @returns {Promise<{issueKey:string, attachmentId:string, distance:number}[]>} closest first,
 *          at most one entry (the closest photo) per earlier issue.
 */
export async function findRecurrenceCandidates({ projectKey, beforeHash, excludeIssueKey, maxDistance = THRESHOLDS.DHASH_RECURRENCE_CANDIDATE }) {
  if (!projectKey || !beforeHash) return [];
  const index = await listPhotoIndex(projectKey);
  return rankCandidates(index, { beforeHash, excludeIssueKey, maxDistance });
}

/** Pure ranking step of findRecurrenceCandidates (exported for tests). */
export function rankCandidates(index, { beforeHash, excludeIssueKey, maxDistance = THRESHOLDS.DHASH_RECURRENCE_CANDIDATE }) {
  const best = new Map();
  for (const p of index || []) {
    if (!p || p.role !== 'after' || !FIXED_STATUSES.has(p.status) || !p.dhash) continue;
    if (excludeIssueKey && p.issueKey === excludeIssueKey) continue;
    let distance;
    try {
      distance = hamming(beforeHash, p.dhash);
    } catch {
      continue; // malformed hash in the index
    }
    if (!Number.isFinite(distance) || distance > maxDistance) continue;
    const prev = best.get(p.issueKey);
    if (!prev || distance < prev.distance) best.set(p.issueKey, { issueKey: p.issueKey, attachmentId: String(p.attachmentId), distance });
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
