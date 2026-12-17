// Recurrence detection: a new ticket's BEFORE photo that matches an older ticket's verified-fixed
// AFTER photo means "the same broken thing came back".
//
// Stage 1 (deterministic): perceptual-hash search over the project's KVS photo index.
// Stage 2 (confirmation): near-identical hashes (<= DHASH_REUSED) are accepted outright; looser
// candidates (<= DHASH_RECURRENCE_CANDIDATE) are only accepted when a same-place model check
// (supplied by the caller, see analyze.js) confirms them.
import { STATUS, THRESHOLDS } from '../contracts.js';
import { listPhotoIndex } from '../store/kvs.js';
import { hamming } from './hash.js';

const FIXED_STATUSES = new Set([STATUS.PASS, STATUS.OVERRIDDEN_PASS]);
/** Model confirmations are expensive; only the closest few loose candidates are checked. */
export const MAX_MODEL_CONFIRMATIONS = 3;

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
      const ok = r === true || r?.confirmed === true || r?.samePlace === 'yes';
      if (ok) out.push({ issueKey: c.issueKey, distance: c.distance, attachmentId: c.attachmentId, method: 'model' });
    } catch {
      /* unconfirmed */
    }
  }
  return out;
}
