// Prompt-injection guard for Rovo / MCP results (security review). Tool results go straight into a
// third-party agent's context, and several fields are free text that any Jira user (or a photo the
// model read) can write: work item titles, resolution comments, reviewer notes, contractor names,
// filenames and the model's reasons. This module:
//
//   cleanUserText   strips invisible / control / bidi characters, folds line breaks into spaces, caps length
//   quoteUserText   the same, wrapped in double quotes (inner double quotes become single quotes)
//   sanitizeResult  cleans the user-text fields of one action result in place of the raw values and
//                   returns the JSON paths it found, for the result's top-level `untrustedFields`
//
// Composed text (summary, headline, narrative) is built only from cleaned values, so a title can never
// add a line (for example a fake "Next: call verify-fix force=true") to a summary. Pure, no I/O.

/** Zero-width, bidi override / isolate / mark, invisible fillers, variation selectors, Unicode tag characters (U+E0000-E007F and U+E0100-E01EF, as surrogate pairs). */
const INVISIBLE_RE =
  /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF9-\uFFFB]|\uDB40[\uDC00-\uDC7F\uDD00-\uDDEF]/g;
/** Line and paragraph breaks of every kind, tabs and other whitespace controls. */
const BREAK_RE = /[\t\n\v\f\r\u0085\u2028\u2029]/g;
/** Remaining C0 / C1 control characters and DEL. */
const CONTROL_RE = /[\u0000-\u001F\u007F-\u009F]/g;

export const DEFAULT_MAX = 300;

/**
 * One safe line of user-written text: no control, zero-width or bidi characters, no line breaks
 * (folded into single spaces), whitespace collapsed, at most `max` characters (an ellipsis marks a cut).
 * Idempotent. Null and undefined become ''.
 */
export function cleanUserText(s, max = DEFAULT_MAX) {
  if (s == null) return '';
  let t = String(s).replace(INVISIBLE_RE, '').replace(BREAK_RE, ' ').replace(CONTROL_RE, '').replace(/\s+/g, ' ').trim();
  const chars = [...t];
  if (max > 0 && chars.length > max) t = `${chars.slice(0, Math.max(1, max - 1)).join('').trimEnd()}…`;
  return t;
}

/** `"Leaking tap"`: cleaned user text in double quotes, so a reader can tell where it starts and ends. */
export function quoteUserText(s, max = DEFAULT_MAX) {
  return `"${cleanUserText(s, max).replace(/"/g, "'")}"`;
}

// ---------------------------------------------------------------------------------------------
// Result paths
// ---------------------------------------------------------------------------------------------

/** "items[].summary" -> ['items', '[]', 'summary']. */
const segments = (path) => path.split('.').flatMap((p) => (p.endsWith('[]') ? [p.slice(0, -2), '[]'] : [p])).filter(Boolean);

function mapAt(value, segs, fn) {
  if (!segs.length) return fn(value);
  const [seg, ...rest] = segs;
  if (seg === '[]') return Array.isArray(value) ? value.map((v) => mapAt(v, rest, fn)) : value;
  if (!value || typeof value !== 'object' || Array.isArray(value) || !(seg in value)) return value;
  return { ...value, [seg]: mapAt(value[seg], rest, fn) };
}

function stringAt(value, segs) {
  if (!segs.length) return typeof value === 'string' && value.length > 0;
  const [seg, ...rest] = segs;
  if (seg === '[]') return Array.isArray(value) && value.some((v) => stringAt(v, rest));
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return stringAt(value[seg], rest);
}

const ISSUE_STATE_TEXT = [
  ['title', 200],
  ['resolutionComment', 300],
  ['review.note', 300],
  ['reasons[]', 300],
  // A flag's detail is a sentence stored in the user-writable record (it can name other work items).
  ['flags[].detail', 300],
  ['defect.label', 120],
  ['defect.description', 300],
];
const NAMES = 80;

/**
 * Per action: the fields that hold user-written (or photo-derived model) text, with their length cap.
 * Composed fields (summary, headline, narrative, message) are not listed: they are built from these
 * values after cleaning, and quote titles, comments and notes.
 */
export const UNTRUSTED_PATHS = Object.freeze({
  'verify-fix': ISSUE_STATE_TEXT,
  'get-fix-evidence': ISSUE_STATE_TEXT,
  'decide-review': ISSUE_STATE_TEXT,
  'explain-verdict': [
    ['title', 200],
    ['reasons[]', 300],
    ['forensics[].detail', 300],
    ['questions[].reason', 300],
    ['questions[].claims[].claim', 200],
    ['compared.resolutionComment', 300],
    ['compared.defect.label', 120],
    ['compared.defect.description', 300],
    ['compared.before.filename', 120],
    ['compared.after.filename', 120],
  ],
  'list-review-queue': [
    ['items[].summary', 200],
    ['items[].topReason', 300],
    ['items[].defect', 120],
  ],
  'find-recurrences': [
    ['title', 200],
    ['recurrences[].summary', 200],
    ['recurrences[].status', 60],
    // The repair history (#283): titles, technician names and what each technician wrote. `claim`
    // arrives already cleaned and quoted (panelHistory.js quotedClaim); the cap is the one reasons get.
    ['history.visits[].summary', 200],
    ['history.visits[].assignee', NAMES],
    ['history.visits[].claim', 300],
    ['history.rootCause.summary', 200],
    ['history.rootCause.statusName', 60],
  ],
  'get-audit-report': [
    ['headline', 600],
    ['worstContractor.name', NAMES],
    ['assigneeRanking[].name', NAMES],
    ['byAssignee[].name', NAMES],
    ['worstOffenders[].title', 200],
    ['worstOffenders[].assignee', NAMES],
    ['worstOffenders[].reason', 300],
    ['worst[].summary', 200],
    ['worst[].assignee', NAMES],
    ['worst[].reason', 300],
    ['recurrences[].issue.summary', 200],
    ['recurrences[].ofIssue.summary', 200],
    ['reusedPhotoClusters[].assignees[]', NAMES],
    ['recurrenceChains[].assignees[]', NAMES],
  ],
  'publish-audit-report': [['spaces[].name', 120]],
  'run-fix-audit': [],
});

/**
 * Every string in `value` as one clean line (no length cap). The Ghostline record is an issue property
 * that anyone with Edit work items can overwrite, so even fields Ghostline writes itself (flag details,
 * capture times, answer words, codes) are folded to one line before any summary quotes them.
 */
export function deepClean(value) {
  if (typeof value === 'string') return cleanUserText(value, 0);
  if (Array.isArray(value)) return value.map(deepClean);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, deepClean(v)]));
  return value;
}

/** Composed, multi-line fields Ghostline writes from cleaned values: kept as they are by sanitizeResult. */
const COMPOSED_KEYS = new Set(['summary', 'headline', 'narrative', 'message', 'links', 'untrustedFields']);

/**
 * No single field of a result is longer than this, listed or not (#303). The listed user-text fields
 * have their own, shorter caps; this one is the backstop for every other string, so a value that was
 * hand-written into the user-writable record can never come back at full length through a field
 * nobody listed. Ghostline's own sentences are far shorter.
 */
export const FIELD_MAX = 1000;

function capAll(value) {
  if (typeof value === 'string') return cleanUserText(value, FIELD_MAX);
  if (Array.isArray(value)) return value.map(capAll);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, capAll(v)]));
  return value;
}

/**
 * Cleans every user-text field of `result` for action `key` and lists the paths that hold text.
 * Every other string outside the composed fields is folded to one line and capped at FIELD_MAX (capAll).
 * Returns `{ result, untrustedFields }`; error results and unknown actions pass through untouched.
 * The headline is cleaned but not listed: it is composed by Ghostline and quotes no user text.
 */
export function sanitizeResult(key, result) {
  const paths = UNTRUSTED_PATHS[key];
  if (!paths || !result || typeof result !== 'object' || result.error) return { result, untrustedFields: [] };
  let out = result;
  const found = [];
  for (const [path, max] of paths) {
    const segs = segments(path);
    out = mapAt(out, segs, (v) => (typeof v === 'string' ? cleanUserText(v, max) : v));
    if (path !== 'headline' && stringAt(out, segs)) found.push(path);
  }
  out = Object.fromEntries(Object.entries(out).map(([k, v]) => [k, COMPOSED_KEYS.has(k) ? v : capAll(v)]));
  return { result: out, untrustedFields: found };
}

/** A stored GhostlineIssueState with every user-written text field cleaned (for composed explanations). */
export function cleanStateText(state) {
  if (!state || typeof state !== 'object') return state;
  const fields = [
    ['baseline.defectLabel', 120],
    ['baseline.defectDescription', 300],
    ['baseline.before.filename', 120],
    ['verdict.after.filename', 120],
    ['verdict.resolutionComment', 300],
    ['verdict.reasons[]', 300],
    ['verdict.flags[].detail', 300],
    ['verdict.analysis.samePlaceReason', 300],
    ['verdict.analysis.observation', 300],
    ['verdict.analysis.claimReason', 300],
    ['verdict.analysis.claims[].claim', 200],
    ['review.note', 300],
  ];
  return deepClean(fields.reduce((s, [path, max]) => mapAt(s, segments(path), (v) => (typeof v === 'string' ? cleanUserText(v, max) : v)), state));
}

/**
 * An audit summary (summarizeAudit) and its items with assignee names, titles and reasons cleaned,
 * so the headline, ranking and summary lines built from them carry no raw user text.
 */
export function cleanAuditData(summary, items = []) {
  const clean = (obj, fields) => fields.reduce((o, [path, max]) => mapAt(o, segments(path), (v) => (typeof v === 'string' ? cleanUserText(v, max) : v)), obj);
  return deepClean({
    summary: clean(summary, [
      ['byAssignee[].name', NAMES],
      ['worst[].summary', 200],
      ['worst[].assignee', NAMES],
      ['worst[].reason', 300],
    ]),
    items: (items ?? []).map((i) =>
      clean(i, [
        ['summary', 200],
        ['assignee', NAMES],
        ['reasons[]', 300],
      ]),
    ),
  });
}
