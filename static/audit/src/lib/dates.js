/**
 * Absolute dates, the same shape in every Ghostline app (consistency spec item 2): the user's locale, a short month,
 * never a hard-coded month name or a forced 24-hour clock. en-US: "Dec 20, 3:52 PM"; en-GB: "20 Dec, 15:52".
 */
const toDate = (at) => (at instanceof Date ? at : new Date(at));

/** Date and time: "Dec 20, 3:52 PM". Null for a missing or unreadable date. */
export function dateTimeWords(at) {
  if (at === null || at === undefined || at === '') return null;
  const d = toDate(at);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

/**
 * A full timestamp, always with the year: "Nov 15, 2025, 6:00 PM". For a hover title that spells out a shorter date
 * on screen, so an old date never loses its year. Null for a missing or unreadable date.
 */
export function fullDateTimeWords(at) {
  if (at === null || at === undefined || at === '') return null;
  const d = toDate(at);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

/** Date only: "Dec 20", with the year only when it is not the current one ("Mar 3, 2025"). */
export function dateWords(at, now = new Date()) {
  if (at === null || at === undefined || at === '') return null;
  const d = toDate(at);
  if (Number.isNaN(d.getTime())) return null;
  const opts = { month: 'short', day: 'numeric' };
  if (d.getFullYear() !== toDate(now).getFullYear()) opts.year = 'numeric';
  return d.toLocaleDateString(undefined, opts);
}
