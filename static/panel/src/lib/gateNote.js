/**
 * What the panel says about the Done gate, in the same terms as the settings page
 * (static/admin/src/lib/gateCopy.js). The panel must only promise a block Jira will enforce.
 *
 * `gate` comes with getState (src/resolvers/panel.js handleGetState):
 *   on               true | false | null   the Ghostline rule is on the workflow this work item uses
 *                                          (null: unknown, keep the usual wording)
 *   enforced         true | false | null   the admin setting checks and blocks this project
 *                                          (false: "Checked, never blocked")
 *   uncertainPolicy  'block' | 'allow' | null   what an unsure check does to Done
 * An older backend sends only `{ on, projectKey }`, or no gate at all: that reads as the usual wording.
 *
 * The cases, most specific first:
 *   already Done, pass             closed as verified, or (a reviewer's approval) approved and already closed
 *   already Done, unsure or fail   already closed: nothing left to block, no emergency hint
 *   project not enforced           checked, never blocked
 *   no workflow has the rule here  not blocking yet: nothing stops Done
 *   unsure and policy 'allow'      sent to the review queue, Done is allowed
 *   otherwise                      Done is blocked (until a fix is shown, or a reviewer approves)
 */

export const GATE_TEXT = {
  closed: 'Closed as verified. The evidence comment is on the work item.',
  // A reviewer's approval on a closed work item (an audit item from the review queue, or one closed after
  // the approval): Ghostline never verified it, and an audit item has no evidence comment.
  closedApproved: 'Approved by a reviewer. This work item is already closed.',
  // Already Done (an audited work item from the review queue): there is no Done left to block.
  // Same words as the review comment (src/resolvers/audit.js).
  closedUnsure: 'Sent to the review queue. This work item is already closed.',
  closedFail: 'This work item is already closed: reopen it so the work is redone.',
  allowed: 'Done is allowed.',
  blockedFail: 'Done is blocked until an after photo shows the fix.',
  queued: 'Sent to the review queue.',
  blockedUnsure: 'Done stays blocked until a reviewer approves.',
  allowedUnsure: 'Done is allowed while it waits: Ghostline’s settings let unsure checks through.',
  notEnforced: 'Checked, never blocked: Ghostline’s settings check this project but don’t block Done on it.',
  noRule: 'Not blocking yet: the Done gate rule isn’t on this project’s workflow, so nothing stops Done here.',
};

/** Where a Jira admin changes it: the settings page holds both the project list and the setup checklist. */
export const GATE_FIX = {
  notEnforced: { before: 'A Jira admin can choose this project in ', label: 'Ghostline settings' },
  noRule: { before: 'A Jira admin can add it from the ', label: 'setup checklist' },
};

/** Why Done is not blocked here at all (whatever the verdict), or null when the gate applies or is unknown. */
export function gateOffReason(gate) {
  if (gate?.enforced === false) return 'notEnforced';
  if (gate?.on === false) return 'noRule';
  return null;
}

/**
 * The gate note for one screen.
 * @param {{ gate?: object|null, outcome: 'pass'|'fail'|'uncertain'|'baseline', alreadyDone?: boolean, reviewed?: boolean }} p
 *   outcome 'baseline': before any after photo; the note shows only when nothing will block Done here.
 *   reviewed: the pass is a reviewer's approval (overridden_pass), not a Ghostline verification.
 * @returns {null | { tone: 'open'|'held'|'blocked'|'off', icon: 'lock'|'unlock', text: string,
 *   fix: { before: string, label: string } | null, bypass: boolean }}
 *   bypass: add the emergency hint (the exempt label), only where Done is really held.
 */
export function gateNote({ gate = null, outcome, alreadyDone = false, reviewed = false }) {
  if (outcome === 'pass') {
    const closedText = reviewed ? GATE_TEXT.closedApproved : GATE_TEXT.closed;
    return { tone: 'open', icon: 'unlock', text: alreadyDone ? closedText : GATE_TEXT.allowed, fix: null, bypass: false };
  }
  const unsure = outcome === 'uncertain';
  if (alreadyDone && (unsure || outcome === 'fail')) {
    return { tone: 'off', icon: 'unlock', text: unsure ? GATE_TEXT.closedUnsure : GATE_TEXT.closedFail, fix: null, bypass: false };
  }
  const off = gateOffReason(gate);
  if (off) {
    const text = unsure ? `${GATE_TEXT.queued} ${GATE_TEXT[off]}` : GATE_TEXT[off];
    return { tone: 'off', icon: 'unlock', text, fix: GATE_FIX[off], bypass: false };
  }
  if (outcome === 'baseline') return null;
  if (unsure && gate?.uncertainPolicy === 'allow') {
    return { tone: 'held', icon: 'unlock', text: `${GATE_TEXT.queued} ${GATE_TEXT.allowedUnsure}`, fix: null, bypass: false };
  }
  if (unsure) return { tone: 'held', icon: 'lock', text: `${GATE_TEXT.queued} ${GATE_TEXT.blockedUnsure}`, fix: null, bypass: true };
  return { tone: 'blocked', icon: 'lock', text: GATE_TEXT.blockedFail, fix: null, bypass: false };
}
