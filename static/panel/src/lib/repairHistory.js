/**
 * Repair history: pure helpers for the visit ledger under the "Came back" strip
 * (components/RepairHistory.jsx). The resolver's answer (getRepairHistory, src/resolvers/panelHistory.js) is
 * `{ visits, hiddenCount, truncated, current, spanDays }`: `visits` are the earlier work items at this spot
 * that this user may see, oldest first, each with the technician's own words (`claim`, already cleaned and
 * quoted by the resolver) and how long that repair held (`heldDays`).
 */

/** The earlier visits this user may see, oldest first. Never throws on a malformed answer. */
export function visitsOf(history) {
  return (Array.isArray(history?.visits) ? history.visits : []).filter((v) => v && typeof v.issueKey === 'string' && v.issueKey);
}

/** Earlier visits the resolver counted but could not show to this user. */
export function hiddenCountOf(history) {
  const n = Number(history?.hiddenCount);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** Which visit to this spot this work item is: every earlier one (shown or hidden) plus this one. */
export function visitNumber(history) {
  return visitsOf(history).length + hiddenCountOf(history) + 1;
}

/**
 * The headline: "Visit 3 to this spot in 47 days." The days run from the first report to this one and are
 * left out when unknown or under a day; a chain too long to walk says "or more".
 */
export function headline(history) {
  const n = visitNumber(history);
  const span = Number(history?.spanDays);
  const within = Number.isFinite(span) && span >= 1 && history?.spanDays != null ? ` in ${span} ${span === 1 ? 'day' : 'days'}` : '';
  return `Visit ${n}${history?.truncated ? ' or more' : ''} to this spot${within}.`;
}

/** "Held 6 days", "Held 1 day", "Held under a day"; null when the repair's dates are unknown. */
export function heldText(days) {
  if (days == null || !Number.isFinite(Number(days)) || Number(days) < 0) return null;
  const d = Math.floor(Number(days));
  if (d === 0) return 'Held under a day';
  return `Held ${d} ${d === 1 ? 'day' : 'days'}`;
}

/**
 * The technician's words on a visit, without the resolver's straight quotes (the panel sets its own
 * curly ones around them); null when there were none. The text inside is used as it came: the resolver
 * has already folded it to one clean line.
 */
export function claimOf(visit) {
  const s = typeof visit?.claim === 'string' ? visit.claim.trim() : '';
  const inner = s.length >= 2 && s.startsWith('"') && s.endsWith('"') ? s.slice(1, -1).trim() : s;
  // Nothing but quote marks is nothing said.
  return /[^\s"']/.test(inner) ? inner : null;
}

/**
 * The ledger (a numbered row per visit, then this work item) is worth its room from the second earlier
 * visit on. With one, the strip above already names it; only its quote is added.
 */
export function showsLedger(history) {
  return visitsOf(history).length >= 2;
}

/** "1 earlier repair is on a work item you can't see." / "2 earlier repairs are on work items you can't see." */
export function hiddenText(history) {
  const n = hiddenCountOf(history);
  if (!n) return null;
  return n === 1 ? "1 earlier repair is on a work item you can't see." : `${n} earlier repairs are on work items you can't see.`;
}

/** True when the section has anything to draw. */
export function hasHistory(history) {
  return Boolean(history && !history.error && (visitsOf(history).length || hiddenCountOf(history)));
}

/** One key for a set of earlier work items, whatever their order: the lookup is repeated when it changes. */
export function historyKey(items) {
  return keysOf(items).sort().join('|');
}

/** The keys in `state.recurrenceOf` (objects or bare keys), one each. */
export function keysOf(items) {
  const out = [];
  for (const r of Array.isArray(items) ? items : []) {
    const k = String((typeof r === 'string' ? r : r?.issueKey) ?? '').trim();
    if (k && !out.includes(k)) out.push(k);
  }
  return out;
}

/**
 * The room to keep while the history loads, from what the panel already knows (the keys this work item
 * repeats): `{ ledger: true, rows }` for two or more (a row each, plus this work item's), else
 * `{ ledger: false, issueKey }` for the one-line form. The chain can turn out longer; it is rarely shorter.
 */
export function loadingShape(items) {
  const keys = keysOf(items);
  if (!keys.length) return null;
  return keys.length >= 2 ? { ledger: true, rows: Math.min(keys.length, 6) + 1 } : { ledger: false, issueKey: keys[0] };
}
