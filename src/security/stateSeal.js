// App-only seal of the `ghostline` issue property (security review).
//
// The issue property is readable AND writable by any user with Edit Issues (PUT
// /rest/api/3/issue/{key}/properties/ghostline), so it cannot be the source of truth for the Done gate.
// Every app write (pipeline/jira.js setState) also records the gate-relevant fields in Forge KVS,
// which only the app can write. The gate only trusts a passing status when the property still
// matches this seal; a forged or hand-edited property fails closed.
//
//   seal:<issueKey> -> { status, afterId, graphDigest, at }
//
// `graphDigest` covers the text the Teamwork Graph evidence document quotes from the record, so the
// backfill (src/graph/backfill.js) never publishes words someone typed into the property by hand.
import { createHash } from 'node:crypto';
import { kvs } from '@forge/kvs';

const sealKey = (issueKey) => `seal:${String(issueKey).toUpperCase()}`;

/** The gate-relevant projection of a state. */
export function sealOf(state) {
  return {
    status: state?.status ?? null,
    afterId: state?.verdict?.after?.attachmentId != null ? String(state.verdict.after.attachmentId) : null,
  };
}

/** JSON with object keys sorted at every level, so the same record always gives the same text. */
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map((v) => canonical(v ?? null)).join(',')}]`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

const pick = (obj, keys) => (obj && typeof obj === 'object' ? Object.fromEntries(keys.map((k) => [k, obj[k] ?? null])) : null);

/** Digest of what the Teamwork Graph evidence document quotes from a state (src/graph/publish.js buildEvidenceText). */
export function graphDigestOf(state) {
  const text = canonical({
    b: pick(state?.baseline, ['defectLabel', 'defectDescription', 'sceneDescription', 'createdAt']),
    v: pick(state?.verdict, [
      'verdict', 'confidence', 'reasons', 'flags', 'resolutionComment', 'samePlace', 'defectResolved', 'claimSupported', 'model', 'createdAt', 'evidenceAttachmentId',
    ]),
    r: pick(state?.review, ['decision', 'note', 'at']),
    c: state?.confidence ?? null,
    rec: Array.isArray(state?.recurrenceOf) ? state.recurrenceOf.map((x) => x?.issueKey ?? null) : null,
  });
  return createHash('sha256').update(text).digest('hex');
}

/** Records the seal for a state the app just wrote. */
export async function writeStateSeal(issueKey, state) {
  await kvs.set(sealKey(issueKey), { ...sealOf(state), graphDigest: graphDigestOf(state), at: new Date().toISOString() });
}

export async function readStateSeal(issueKey) {
  return (await kvs.get(sealKey(issueKey))) ?? null;
}

/** Pure: true when the property's status and verified AFTER photo match what the app last wrote. */
export function sealMatches(state, seal) {
  if (!state || !seal) return false;
  const s = sealOf(state);
  return seal.status === s.status && (seal.afterId ?? null) === s.afterId;
}

/**
 * Pure: sealMatches, and the text the evidence document quotes is what the app last wrote. A seal written
 * before the digest was recorded never matches: such a record is published again once Ghostline next writes it.
 */
export function graphSealMatches(state, seal) {
  return sealMatches(state, seal) && typeof seal?.graphDigest === 'string' && seal.graphDigest === graphDigestOf(state);
}

/**
 * Pure: whether a record may be reviewed (and shown in the review queue). The reviewer reads its reasons,
 * checks and defect label, the review stores its verdict and confidence as the calibration row, and the
 * review re-seals and publishes it, so the text has to be what the app last wrote too (graphSealMatches).
 * A seal written before the digest was recorded falls back to the status and after photo (sealMatches).
 */
export function reviewSealMatches(state, seal) {
  return typeof seal?.graphDigest === 'string' ? graphSealMatches(state, seal) : sealMatches(state, seal);
}
