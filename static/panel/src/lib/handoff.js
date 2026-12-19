/**
 * The verdict hand-off (issue #94): the verifying screen remembers which punch rows it already answered, so
 * when the verdict arrives a row with the same answer does not spin again; only its words cross-fade.
 * Pure module state, keyed by work item + row label, with a 2-minute TTL so a later visit inks in fresh.
 * Unit-tested from test/ui-panel.handoff.test.js.
 */

export const HANDOFF_TTL_MS = 2 * 60 * 1000;

const shown = new Map();
const verifiedAt = new Map();
let scope = '';

const keyOf = (issueKey, label) => `${issueKey || ''}\u0000${label}`;

/** The work item this panel shows (Forge context), so rows of different work items never mix. */
export function setHandoffScope(issueKey) {
  scope = issueKey || '';
}

export function handoffScope() {
  return scope;
}

/** The verifying screen showed `label` answered as `state`. */
export function rememberRow(issueKey, label, state, now = Date.now()) {
  shown.set(keyOf(issueKey, label), { state, at: now });
  verifiedAt.set(issueKey || '', now);
}

/** True when this work item's verifying screen was on show in the last 2 minutes: the verdict is a hand-off. */
export function recentlyVerified(issueKey, now = Date.now()) {
  const at = verifiedAt.get(issueKey || '');
  return at != null && now - at <= HANDOFF_TTL_MS;
}

/** True when the verifying screen showed this row with this same answer in the last 2 minutes. */
export function wasShown(issueKey, label, state, now = Date.now()) {
  const seen = shown.get(keyOf(issueKey, label));
  return Boolean(seen) && seen.state === state && now - seen.at <= HANDOFF_TTL_MS;
}
