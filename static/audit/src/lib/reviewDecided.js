// Work items decided in this session, kept out of a review queue load that may have been read before the decision
// was saved. The queue reloads whenever its tab opens (#156), so a load can be in flight while the reviewer approves
// or rejects; without this, its answer would put the decided item back on screen.
//
// `decided` maps issueKey -> the load counter when the decision was saved (Infinity while it is still being saved).
// A load numbered above that started after the save, so its rows are the server's truth and the key is forgotten.

/** The decision is being saved: hide the item from every load until it is. */
export function markDeciding(decided, issueKey) {
  decided.set(issueKey, Infinity);
}

/** The decision was saved; loads started from now on (numbered above `req`) see it on the server. */
export function markSaved(decided, issueKey, req) {
  decided.set(issueKey, req);
}

/** The decision was not saved: the item goes back in the queue. */
export function forgetDecision(decided, issueKey) {
  decided.delete(issueKey);
}

/**
 * The rows of load number `req`, without items decided after that load started. Forgets each decision this load
 * already reflects. `keyOf` reads the issue key of a raw resolver row.
 */
export function dropDecided(rows, decided, req, keyOf = (r) => r?.issueKey) {
  if (!decided.size) return rows;
  for (const [key, savedAt] of decided) if (req > savedAt) decided.delete(key);
  if (!decided.size) return rows;
  return rows.filter((r) => !decided.has(keyOf(r)));
}
