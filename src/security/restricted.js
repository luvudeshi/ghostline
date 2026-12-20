// Which matched work items may be named on another work item (#448, the write side).
//
// Ghostline's record of a work item, its comments and its evidence card are written once, for everyone
// who can see that work item. A work item behind an issue security level is seen by fewer people, so
// naming it on a work item outside that level tells those people it exists. What is written therefore
// says "another work item" for such a match. The key itself is kept only in the structured lists the
// read side redacts per viewer (`flags[].sources`, `recurrenceOf`), never in text.
//
//   restrictedKeys        which of these keys sit behind a security level this work item doesn't share
//   unnameKeys            a copy of a value with those keys taken out of its text
//   unnameRestrictedMatches  the two together, for a verdict's reused-photo and similar-photo flags
//   matchLevels           the same, with the keys whose lookup failed kept apart
//   markRestricted        `recurrenceOf` entries, the restricted ones carrying `restricted: true`
//   unnamedNow            the keys a comment written right now leaves unnamed
//   nameable              what a writer may say about a `recurrenceOf` list: the keys to name, and how
//                         many entries go unnamed
//
// `restricted: true` is set when the match is stored, from the levels as they are then. Writers that
// run later (the evidence card, the Teamwork Graph text) read the mark and make no lookup of their own.
//
// The levels are read as the app, because the job that writes has no user. Three answers per match:
//   named       no level, or the level this work item is on too
//   restricted  a level this work item is not confirmed to share, or a work item the app can't read at all
//               (Jira answers 404: deleted, or behind a level the app is outside)
//   unsure      the lookup failed. It is left unnamed in what is written right then (the safe side), but
//               nothing is stored about it: a passing Jira error must not mark a work item for good (#457).
import { getIssue } from '../pipeline/jira.js';
import { FLAGS } from '../contracts.js';
import { AFTER_SIMILAR_TO_OTHER_ISSUE } from '../pipeline/forensics.js';

/** What is written in place of the key of a work item that can't be named. */
export const UNNAMED_WORK_ITEM = 'another work item';

const KEY_IN_TEXT_RE = /\b[A-Z][A-Z0-9_]+-\d+\b/g;
const upper = (k) => String(k ?? '').trim().toUpperCase();

/** The app can't read the work item at all (Jira answered 404). */
const MISSING = Symbol('missing');
/** The lookup failed (an error, a 5xx, a 429 that outlasted the retries): nothing is known. */
const FAILED = Symbol('failed');

async function readLevel(issueKey) {
  const issue = await getIssue(issueKey, ['security']);
  if (!issue) return MISSING;
  const sec = issue.fields?.security;
  if (sec == null) return null;
  return String(sec.id ?? sec.name ?? sec);
}

/** A work item's security level id, null when it has none, MISSING or FAILED (after one more try). Never throws. */
async function levelOf(issueKey) {
  try {
    return await readLevel(issueKey);
  } catch {
    return readLevel(issueKey).catch(() => FAILED);
  }
}

/**
 * How each of `keys` stands to `issueKey` (see the top of this file): `restricted` and `unsure` hold the
 * upper-cased keys that are not to be named; a key in neither is named. Never throws.
 * @returns {Promise<{restricted:Set<string>, unsure:Set<string>}>}
 */
export async function matchLevels(issueKey, keys) {
  const restricted = new Set();
  const unsure = new Set();
  const own = upper(issueKey);
  const wanted = [...new Set((keys ?? []).map(upper))].filter((k) => k && k !== own);
  if (!wanted.length) return { restricted, unsure };
  const [mine, ...theirs] = await Promise.all([levelOf(own), ...wanted.map(levelOf)]);
  wanted.forEach((k, i) => {
    const level = theirs[i];
    if (level === FAILED) unsure.add(k);
    // A level this work item is not confirmed to be on as well (its own lookup may have failed: still the safe side).
    else if (level === MISSING || (level !== null && level !== mine)) restricted.add(k);
  });
  return { restricted, unsure };
}

/**
 * The keys among `keys` that are not to be named on `issueKey` in what is written right now: behind an
 * issue security level `issueKey` does not share, unreadable, or not checked because the lookup failed.
 * Never throws.
 * @returns {Promise<Set<string>>} upper-cased keys
 */
export async function restrictedKeys(issueKey, keys) {
  const { restricted, unsure } = await matchLevels(issueKey, keys);
  return new Set([...restricted, ...unsure]);
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Stand-ins while a string is rewritten (private-use characters): one unnamed work item, and a run of them said once. */
const ONE = '\uE000';
const RUN = '\uE001';
const RUN_OF_ONES = new RegExp(`${ONE}(?:,? (?:and )?${ONE})+`, 'g');

/**
 * Deep copy of `value` with every key in `restricted` replaced in its strings. The first one in a string
 * reads "another work item"; a run of them ("FAC-2, FAC-3") reads "other work items"; one that comes
 * later in the same string reads "one more work item", so a sentence never says "another work item"
 * twice for two different work items.
 * Entries under the `keep` property names are left as they are: `sources` holds the keys on purpose,
 * `resolutionComment` is the technician's own words, and `after` is the photo's own record (its file name
 * is the uploader's, and Jira shows it on the attachment anyway).
 */
export function unnameKeys(value, restricted, { keep = ['sources', 'resolutionComment', 'after'] } = {}) {
  const keys = [...(restricted ?? [])].map(upper).filter(Boolean);
  if (!keys.length) return value;
  // A key, not the start of something longer: "FAC-2" is left alone inside "FAC-21" and inside a tag "FAC-2-A".
  const re = new RegExp(`(?<![A-Za-z0-9_-])(?:${keys.map(escapeRe).join('|')})(?![A-Za-z0-9_]|-[A-Za-z0-9])`, 'g');
  const kept = new Set(keep);
  const text = (v) => {
    let said = 0;
    return v
      .replace(re, ONE)
      .replace(RUN_OF_ONES, RUN)
      .replace(/[\uE000\uE001]/g, (mark) => (mark === RUN ? 'other work items' : said++ ? 'one more work item' : UNNAMED_WORK_ITEM));
  };
  const fix = (v) => {
    if (typeof v === 'string') return text(v);
    if (Array.isArray(v)) return v.map(fix);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, kept.has(k) ? x : fix(x)]));
    return v;
  };
  return fix(value);
}

/** Codes of the photo-check flags that name another work item. */
const CROSS_ITEM_FLAGS = new Set([FLAGS.AFTER_REUSED_FROM_OTHER_ISSUE.code, AFTER_SIMILAR_TO_OTHER_ISSUE.code]);

/**
 * A verdict whose reused-photo or similar-photo flag matched a restricted work item, with that work item
 * no longer named in its text (reasons, flag details, anything the model echoed). The flag keeps the keys
 * in `sources`; a similar-photo flag, which has no such list, gets one holding the keys taken out of its
 * detail. `matchedKeys` are the keys Ghostline compared against (the project's photo index): only those
 * count, so an equipment tag in a reason is never touched. Returns the verdict itself when nothing is
 * restricted. Never throws.
 */
export async function unnameRestrictedMatches(issueKey, verdict, matchedKeys) {
  const flags = Array.isArray(verdict?.flags) ? verdict.flags : [];
  const crossItem = (f) => Boolean(f && typeof f === 'object' && CROSS_ITEM_FLAGS.has(f.code));
  const known = new Set([...(matchedKeys ?? [])].map(upper));
  const named = new Set();
  for (const f of flags.filter(crossItem)) {
    for (const k of Array.isArray(f.sources) ? f.sources : []) if (typeof k === 'string') named.add(upper(k));
    for (const k of String(f.detail ?? '').match(KEY_IN_TEXT_RE) ?? []) if (known.has(k)) named.add(k);
  }
  if (!named.size) return verdict;
  const restricted = await restrictedKeys(issueKey, [...named]);
  if (!restricted.size) return verdict;
  const withSources = {
    ...verdict,
    flags: flags.map((f) => {
      if (!crossItem(f) || Array.isArray(f.sources)) return f;
      const taken = [...new Set((String(f.detail ?? '').match(KEY_IN_TEXT_RE) ?? []).filter((k) => restricted.has(k)))];
      return taken.length ? { ...f, sources: taken } : f;
    }),
  };
  return unnameKeys(withSources, restricted);
}

/**
 * `entries` ({issueKey, distance} matches about to be stored in `recurrenceOf`), the restricted ones
 * carrying `restricted: true` (`entries` itself when none is). `unsure` are the upper-cased keys whose
 * lookup failed: they get no mark, and the caller leaves them unnamed in what it writes right then.
 * Never throws.
 * @returns {Promise<{entries:object[], unsure:Set<string>}>}
 */
export async function markRestricted(issueKey, entries) {
  const list = Array.isArray(entries) ? entries : [];
  if (!list.length) return { entries: list, unsure: new Set() };
  const { restricted, unsure } = await matchLevels(issueKey, list.map((r) => r?.issueKey));
  return { entries: restricted.size ? list.map((r) => (r && restricted.has(upper(r.issueKey)) ? { ...r, restricted: true } : r)) : list, unsure };
}

/**
 * The keys of `entries` a comment written right now leaves unnamed: the ones stored as restricted, and
 * the ones in `unsure` (markRestricted). `unchecked` says whether any of them is only unsure.
 * @returns {{unnamed:string[], unchecked:boolean}}
 */
export function unnamedNow(entries, unsure) {
  const marked = nameable(entries);
  const notChecked = marked.keys.filter((k) => unsure?.has(upper(k)));
  return { unnamed: [...marked.unnamed, ...notChecked], unchecked: notChecked.length > 0 };
}

/** "another work item" for one unnamed work item, "3 other work items" for more. */
export const unnamedPhrase = (n) => (n === 1 ? UNNAMED_WORK_ITEM : `${n} other work items`);

/**
 * What may be written about a stored `recurrenceOf` list: `keys` are the earlier work items to name
 * (deduped, in order), `unnamed` the keys marked `restricted: true`, which are counted and never named.
 * Legacy string entries carry no mark and are named, as before.
 * @returns {{keys:string[], unnamed:string[]}}
 */
export function nameable(recurrenceOf) {
  const keys = [];
  const unnamed = [];
  const seen = new Set();
  for (const r of Array.isArray(recurrenceOf) ? recurrenceOf : []) {
    const k = typeof r === 'string' ? r : r?.issueKey;
    if (typeof k !== 'string' || !k || seen.has(upper(k))) continue;
    seen.add(upper(k));
    (typeof r === 'object' && r.restricted === true ? unnamed : keys).push(k);
  }
  return { keys, unnamed };
}
