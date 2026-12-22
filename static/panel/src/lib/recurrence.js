/**
 * "Came back": pure helpers for the two-print strip (components/RecurrenceNote.jsx).
 * `state.recurrenceOf` is `{ issueKey, distance }[]` (src/contracts.js): earlier work items, closed as fixed,
 * whose photo matches this item's before photo. `distance` is the photo-hash distance (smaller = closer).
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** The earlier work items, closest photo match first, one entry per key (old states hold bare keys). */
export function closestFirst(recurrenceOf) {
  const seen = new Set();
  const items = [];
  for (const r of Array.isArray(recurrenceOf) ? recurrenceOf : []) {
    const issueKey = String((typeof r === 'string' ? r : r?.issueKey) ?? '').trim();
    if (!issueKey || seen.has(issueKey)) continue;
    seen.add(issueKey);
    const distance = typeof r === 'object' && Number.isFinite(Number(r?.distance)) && r?.distance != null ? Number(r.distance) : null;
    // getState's stand-in for a work item the user can't see (#448) keeps its flag: it is named in words only.
    items.push(typeof r === 'object' && r?.hidden === true ? { issueKey, distance, hidden: true } : { issueKey, distance });
  }
  // Stable: entries without a distance keep their order, after the measured ones.
  return items
    .map((item, i) => ({ item, i }))
    .sort((a, b) => (a.item.distance ?? Infinity) - (b.item.distance ?? Infinity) || a.i - b.i)
    .map(({ item }) => item);
}

/**
 * Whole days from the earlier fix to this report, or null when either date is missing or the order is
 * wrong (the earlier item was closed after this one was reported).
 */
export function daysBetween(resolvedAt, reportedAt) {
  const from = Date.parse(resolvedAt ?? '');
  const to = Date.parse(reportedAt ?? '');
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return null;
  return Math.floor((to - from) / DAY_MS);
}

/** "came back 5 days after the earlier work item was closed" (it may not have been a successful fix), "came back the same day" (under 24 hours), or just "came back". */
export function cameBackText(resolvedAt, reportedAt) {
  const days = daysBetween(resolvedAt, reportedAt);
  if (days == null) return 'came back';
  if (days === 0) return 'came back the same day';
  return `came back ${days} ${days === 1 ? 'day' : 'days'} after the earlier work item was closed`;
}

/** Role rule for the earlier after photo: how that fix was left (Ghostline's status on the earlier item). */
export function earlierRule(verdictStatus) {
  if (verdictStatus === 'pass' || verdictStatus === 'override_pass') return 'pass';
  if (verdictStatus === 'fail' || verdictStatus === 'override_fail') return 'fail';
  if (verdictStatus === 'uncertain') return 'uncertain';
  return null;
}

/**
 * True when the resolver's answer has what the strip needs: a visible earlier item with its after photo.
 * Anything else (hidden, an error, no photo) keeps the plain text note.
 */
export function canShowStrip(info) {
  return Boolean(info && !info.hidden && !info.error && info.issueKey && info.afterThumb?.dataUrl);
}
