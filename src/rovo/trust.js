// Which parts of the `ghostline` issue property a Rovo / MCP answer may report (#303).
//
// The property is user-writable: anyone with Edit work items can PUT it. Two rules follow.
//
//   1. A record is reported only when Ghostline's own app-only seal (src/security/stateSeal.js, the
//      record the Done gate trusts) agrees with it: recordProblem(). A record that fails is not
//      reported at all: the action answers with status `none`, a flag (`recordChanged` or
//      `recordUnchecked`) and a short reason, never with the stored status or verdict.
//   2. The seal covers the status and the verified AFTER photo, not the rest of the record, so a sealed
//      record can still hold hand-edited fields. storedState() keeps each field that is a word from a
//      fixed list, a number, a date or an id only when it is one; anything else becomes null. Free text
//      (reasons, defect label, resolution comment, flag details, reviewer note) stays text and is
//      cleaned, capped and listed in `untrustedFields` by src/rovo/untrusted.js.
//
// One KVS read per work item (recordProblem). The seal is stored under the key the work item had when
// Ghostline last wrote its record, so a work item with no seal under its current key is looked up under
// the keys it had before it was moved to another project, the lookup the Done gate uses
// (sealUnderPreviousKeys, #357): one Jira history read, only then. storedState() is pure.
import { ANSWER, STATUS, VERDICT } from '../contracts.js';
import { readStateSeal, sealMatches } from '../security/stateSeal.js';
import { sealUnderPreviousKeys } from '../validator/doneGate.js';

export const KNOWN_STATUSES = new Set(Object.values(STATUS));
const VERDICTS = new Set(Object.values(VERDICT));
const ANSWERS = new Set(Object.values(ANSWER));
const DECISIONS = new Set(['approve', 'reject']);

/** Why a stored record is left out of an answer. */
export const RECORD = Object.freeze({
  /** The property does not match what Ghostline last wrote (or Ghostline never wrote it). */
  CHANGED: 'changed',
  /** The seal could not be read just now, so the record could not be checked either way. */
  UNCHECKED: 'unchecked',
});

/**
 * How many moved-work-item lookups (one Jira history read each) an answer that checks many work items
 * may make. A row past the allowance is "unchecked", never "changed".
 */
export const MOVE_LOOKUPS_MAX = 20;

/** A shared allowance of moved-work-item lookups for one answer (list-review-queue checks up to 50 rows). */
export const moveLookups = (max = MOVE_LOOKUPS_MAX) => ({ left: max });

/**
 * Ghostline's seal for a work item: `{ seal, unread }`. A work item verified as FAC-12 and then moved to
 * another project (now OPS-7) keeps its record, and its seal stays under FAC-12: when the current key
 * holds no seal, the newest earlier key that holds one answers (sealUnderPreviousKeys). `unread` is true
 * when the seal is not known either way: a read failed, or `lookups` (moveLookups) is spent.
 * One KVS read; only when the current key has no seal, one Jira history read and one KVS read per
 * earlier key (at most five). Never throws.
 */
async function sealOfWorkItem(issueKey, lookups = null) {
  let seal;
  try {
    seal = await readStateSeal(issueKey);
  } catch (err) {
    console.warn(`[ghostline] could not read the seal of ${issueKey}:`, err?.message ?? err);
    return { seal: null, unread: true };
  }
  if (seal) return { seal, unread: false };
  if (lookups && lookups.left-- <= 0) return { seal: null, unread: true };
  return sealUnderPreviousKeys(issueKey);
}

/**
 * Null when Ghostline's seal agrees with the stored record (or nothing is stored), else why the record
 * can't be reported (RECORD). Fails closed and never throws: an unknown status and a missing or
 * different seal leave the record unreported as changed; a seal, or the history of a work item with no
 * seal under its current key, that could not be read leaves it unreported as unchecked.
 * `lookups` (moveLookups) bounds the history reads of an answer that checks many work items. `matches`
 * compares the record with the seal (graphSealMatches also checks the text the Teamwork Graph quotes).
 */
export async function recordProblem(issueKey, state, lookups = null, matches = sealMatches) {
  if (state == null) return null;
  if (typeof state !== 'object' || typeof state.status !== 'string' || !KNOWN_STATUSES.has(state.status)) return RECORD.CHANGED;
  const { seal, unread } = await sealOfWorkItem(issueKey, lookups);
  if (unread) return RECORD.UNCHECKED;
  return matches(state, seal) ? null : RECORD.CHANGED;
}

/** The fields that mark an answer whose stored record was left out. */
export function recordMarks(problem) {
  if (!problem) return {};
  return problem === RECORD.UNCHECKED ? { recordUnchecked: true } : { recordChanged: true };
}

/** One sentence saying why the stored record is not reported. */
export function recordMessage(issueKey, problem) {
  return problem === RECORD.UNCHECKED
    ? `Ghostline could not check its own record of ${issueKey} just now, so its result is not reported.`
    : `The Ghostline record on ${issueKey} was changed outside Ghostline, so its result is not reported.`;
}

/**
 * The status Ghostline's own seal holds for a work item, or null (no seal, or it could not be read).
 * Only the app writes the seal, so this says what the app last recorded whatever the user-writable
 * record shows now, also for a work item that was moved to another project since (sealOfWorkItem).
 * One KVS read, plus one Jira history read when the current key has no seal; never throws.
 */
export async function sealedStatus(issueKey) {
  const { seal, unread } = await sealOfWorkItem(issueKey);
  return !unread && typeof seal?.status === 'string' && KNOWN_STATUSES.has(seal.status) ? seal.status : null;
}

/**
 * How Ghostline judged another work item, or null. For a caller that holds only a status (an earlier
 * visit in a repair history, #283): it counts when it is one of Ghostline's own statuses and the seal
 * holds the same status for that work item. The reads are sealedStatus's, or none when the caller
 * already holds the sealed status (`sealed`, from sealedStatus); never throws.
 */
export async function trustedVerdictStatus(visit, sealed = undefined) {
  const status = visit?.verdictStatus;
  if (typeof status !== 'string' || !KNOWN_STATUSES.has(status)) return null;
  return (sealed === undefined ? await sealedStatus(visit.issueKey) : sealed) === status ? status : null;
}

// ---------------------------------------------------------------------------------------------
// Field checks (pure)
// ---------------------------------------------------------------------------------------------

const KEY_RE = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;
const CODE_RE = /^[a-z0-9_]{1,60}$/;
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/ -]{0,79}$/;
const WORD_RE = /^[A-Za-z][A-Za-z _-]{0,39}$/;
const HASH_RE = /^[0-9a-f]{1,64}$/i;

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const list = (v) => (Array.isArray(v) ? v : []);
const oneOf = (set, v) => (typeof v === 'string' && set.has(v) ? v : null);
const text = (v) => (typeof v === 'string' && v ? v : null);
const match = (re, v) => (typeof v === 'string' && re.test(v) ? v : null);
const number = (v, lo, hi) => (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : null);
const percent = (v) => number(v, 0, 100);
/** An ISO-like timestamp: short and parseable. */
const date = (v) => (typeof v === 'string' && v.length <= 40 && Number.isFinite(Date.parse(v)) ? v : null);
/** A Jira attachment id, kept as stored (string or number). */
const id = (v) => ((typeof v === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(v)) || (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) ? v : null);

function photo(p) {
  if (!isObject(p)) return null;
  const gps = isObject(p.gps) && number(p.gps.lat, -90, 90) != null && number(p.gps.lon, -180, 180) != null ? { lat: p.gps.lat, lon: p.gps.lon } : null;
  return { ...p, attachmentId: id(p.attachmentId), filename: text(p.filename), capturedAt: date(p.capturedAt), created: date(p.created), dhash: match(HASH_RE, p.dhash), gps };
}

/** A forensic flag as Ghostline writes it: a code word, whether it is hard, and a detail sentence (text). */
export function storedFlag(f) {
  if (typeof f === 'string') return match(CODE_RE, f) ? { code: f, hard: false, detail: '' } : null;
  if (!isObject(f) || !match(CODE_RE, f.code)) return null;
  return { code: f.code, hard: f.hard === true, detail: typeof f.detail === 'string' ? f.detail : '' };
}

export const storedFlags = (flags) => list(flags).map(storedFlag).filter(Boolean).slice(0, 12);
export const storedReasons = (reasons) => list(reasons).filter((r) => typeof r === 'string' && r).slice(0, 12);
export const storedPercent = percent;

/**
 * The audit report's short description of a work item outside the audit ("Came back" rows,
 * withRecurrenceStubs in resolvers/audit.js). Its status and photo ids are read from that work item's own
 * record, which its editors can rewrite. The status and the after photo are kept only when the seal holds
 * the same two; the before photo, which the seal does not cover, only when it has the shape of an id.
 * The title and the open flag come from Jira and stay. The reads are recordProblem's (one KVS read, and
 * one Jira history read when the current key holds no seal), and none when the stub has no status (no
 * record was read for the work item) or text in its place; never throws.
 */
export async function sealedStub(stub) {
  if (!isObject(stub)) return null;
  const out = {
    issueKey: stub.issueKey,
    summary: typeof stub.summary === 'string' ? stub.summary : '',
    beforeId: null,
    afterId: null,
    status: null,
    open: typeof stub.open === 'boolean' ? stub.open : null,
  };
  const problem = await recordProblem(stub.issueKey, { status: stub.status, verdict: { after: { attachmentId: stub.afterId ?? null } } });
  return problem ? out : { ...out, beforeId: id(stub.beforeId), afterId: id(stub.afterId), status: stub.status };
}

function analysis(a) {
  if (!isObject(a)) return null;
  const threshold = percent(a.threshold);
  const { threshold: _dropped, ...rest } = a;
  return {
    ...rest,
    ...(threshold != null ? { threshold } : {}),
    samePlaceConfidence: percent(a.samePlaceConfidence),
    resolvedConfidence: percent(a.resolvedConfidence),
    claimConfidence: percent(a.claimConfidence),
    samePlaceReason: text(a.samePlaceReason),
    observation: text(a.observation),
    claimReason: text(a.claimReason),
    claims: list(a.claims)
      .filter((c) => isObject(c) && typeof c.claim === 'string')
      .slice(0, 8)
      .map((c) => ({ claim: c.claim, assessment: match(WORD_RE, c.assessment) })),
    models: list(a.models).filter((m) => match(MODEL_RE, m)).slice(0, 4),
  };
}

function verdict(v) {
  if (!isObject(v)) return null;
  const { source: _dropped, ...rest } = v;
  return {
    ...rest,
    verdict: oneOf(VERDICTS, v.verdict),
    confidence: percent(v.confidence),
    samePlace: oneOf(ANSWERS, v.samePlace),
    defectResolved: oneOf(ANSWERS, v.defectResolved),
    claimSupported: oneOf(ANSWERS, v.claimSupported),
    reasons: storedReasons(v.reasons),
    flags: storedFlags(v.flags),
    after: photo(v.after),
    gpsDistanceMeters: number(v.gpsDistanceMeters, 0, 5e7),
    resolutionComment: text(v.resolutionComment),
    model: match(MODEL_RE, v.model),
    createdAt: date(v.createdAt),
    evidenceAttachmentId: id(v.evidenceAttachmentId),
    analysis: analysis(v.analysis),
  };
}

function baseline(b) {
  if (!isObject(b)) return null;
  return { ...b, before: photo(b.before), defectLabel: text(b.defectLabel), defectDescription: text(b.defectDescription) };
}

/** Earlier work items a record names: real work item keys only, with a numeric distance or none. */
export function storedRecurrences(recurrenceOf) {
  return list(recurrenceOf)
    .map((r) => (typeof r === 'string' ? { issueKey: r } : isObject(r) ? r : null))
    .filter((r) => r && match(KEY_RE, r.issueKey))
    .slice(0, 20)
    .map((r) => ({ issueKey: r.issueKey.toUpperCase(), distance: number(r.distance, 0, 1e6) }));
}

/**
 * A stored GhostlineIssueState (src/contracts.js) with every non-text field held to its type: status,
 * verdict and answer words from their lists, confidences 0-100, ISO dates, attachment ids, flag codes,
 * model names and work item keys. A value of the wrong kind becomes null (or is dropped from its list),
 * so text can't ride in a field that an answer prints as a word or a number. `source` (the mark of an
 * audit answer) is dropped: where a record came from is known from the code path, never from the record.
 * Text fields are kept as text for src/rovo/untrusted.js to clean and cap. Pure; returns a new object.
 */
export function storedState(state) {
  if (!isObject(state)) return null;
  const { source: _source, audit: _audit, ...rest } = state;
  const review = isObject(state.review) ? { decision: oneOf(DECISIONS, state.review.decision), note: typeof state.review.note === 'string' ? state.review.note : '', at: date(state.review.at) } : null;
  const capture = isObject(state.capture) ? { ...state.capture, attachmentId: id(state.capture.attachmentId), alignmentScore: number(state.capture.alignmentScore, 0, 1) } : null;
  return {
    ...rest,
    status: oneOf(KNOWN_STATUSES, state.status) ?? STATUS.NONE,
    confidence: percent(state.confidence),
    baseline: baseline(state.baseline),
    verdict: verdict(state.verdict),
    review,
    recurrenceOf: storedRecurrences(state.recurrenceOf),
    updatedAt: date(state.updatedAt),
    ...(capture ? { capture } : {}),
  };
}
