// Panel: the Done gate note says "blocked" only where Jira blocks Done, in the settings page's terms
// (static/admin/src/lib/gateCopy.js): checked but never blocked, not blocking yet, allowed on an unsure check.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { gateNote, gateOffReason, GATE_TEXT, GATE_FIX } from '../static/panel/src/lib/gateNote.js';
import { projectGate, unsureCell } from '../static/admin/src/lib/gateCopy.js';

const on = { on: true, projectKey: 'FAC', enforced: true, uncertainPolicy: 'block' };

describe('gateOffReason', () => {
  it('names why nothing blocks Done here, settings first', () => {
    expect(gateOffReason({ ...on, on: false, enforced: false })).toBe('notEnforced');
    expect(gateOffReason({ ...on, on: false })).toBe('noRule');
    expect(gateOffReason(on)).toBe(null);
    expect(gateOffReason({ ...on, on: null })).toBe(null);
  });

  it('reads an older backend (no enforced, no policy) or no gate at all as the usual wording', () => {
    expect(gateOffReason({ on: true, projectKey: 'FAC' })).toBe(null);
    expect(gateOffReason({ on: false, projectKey: 'FAC' })).toBe('noRule');
    expect(gateOffReason(null)).toBe(null);
    expect(gateOffReason(undefined)).toBe(null);
  });
});

describe('gateNote', () => {
  it('gate on and the project enforced: Done is blocked, until a fix is shown or a reviewer approves', () => {
    expect(gateNote({ gate: on, outcome: 'fail' })).toEqual({ tone: 'blocked', icon: 'lock', text: GATE_TEXT.blockedFail, fix: null, bypass: false });
    const unsure = gateNote({ gate: on, outcome: 'uncertain' });
    expect(unsure).toMatchObject({ tone: 'held', icon: 'lock', bypass: true });
    expect(unsure.text).toBe('Sent to the review queue. Done stays blocked until a reviewer approves.');
    expect(gateNote({ gate: on, outcome: 'baseline' })).toBe(null);
  });

  it('project not enforced: "Checked, never blocked", as on the settings page, with the settings link', () => {
    const gate = { ...on, on: false, enforced: false };
    const fail = gateNote({ gate, outcome: 'fail' });
    expect(fail).toMatchObject({ tone: 'off', icon: 'unlock', fix: GATE_FIX.notEnforced, bypass: false });
    expect(fail.text).toMatch(/^Checked, never blocked/);
    expect(projectGate({ on: false, ruleOn: true, allProjects: false }).text).toBe('Checked, never blocked');
    expect(gateNote({ gate, outcome: 'uncertain' }).text).toBe(`Sent to the review queue. ${GATE_TEXT.notEnforced}`);
    // Said before the after photo too, so nobody expects a block this project won't give.
    expect(gateNote({ gate, outcome: 'baseline' })).toMatchObject({ tone: 'off', text: GATE_TEXT.notEnforced });
    // Whatever the rule says: an enforced:false project is never blocked.
    expect(gateNote({ gate: { ...gate, on: null }, outcome: 'fail' }).tone).toBe('off');
  });

  it('no workflow has the rule: nothing is blocked, with the setup checklist link', () => {
    const gate = { ...on, on: false };
    const fail = gateNote({ gate, outcome: 'fail' });
    expect(fail).toMatchObject({ tone: 'off', icon: 'unlock', text: GATE_TEXT.noRule, fix: GATE_FIX.noRule, bypass: false });
    expect(fail.text).toMatch(/^Not blocking yet/);
    expect(fail.text).not.toMatch(/is blocked|stays blocked/);
    expect(gateNote({ gate, outcome: 'uncertain' }).text).toBe(`Sent to the review queue. ${GATE_TEXT.noRule}`);
    expect(gateNote({ gate, outcome: 'baseline' })).toMatchObject({ tone: 'off', text: GATE_TEXT.noRule });
  });

  it('unsure policy "allow": an unsure check is queued but Done is allowed, and no bypass hint is needed', () => {
    const gate = { ...on, uncertainPolicy: 'allow' };
    const unsure = gateNote({ gate, outcome: 'uncertain' });
    expect(unsure).toMatchObject({ tone: 'held', icon: 'unlock', fix: null, bypass: false });
    expect(unsure.text).toMatch(/^Sent to the review queue\. Done is allowed/);
    expect(unsureCell({ uncertainPolicy: 'allow' }, true).value).toBe('Done allowed');
    // The policy is about unsure checks only: a fail is still blocked.
    expect(gateNote({ gate, outcome: 'fail' }).tone).toBe('blocked');
    // Gate status unknown: the policy is a setting the validator always applies, so it still holds.
    expect(gateNote({ gate: { ...gate, on: null }, outcome: 'uncertain' }).icon).toBe('unlock');
  });

  it('never says "blocked" when nothing will block Done', () => {
    const offGates = [
      { ...on, on: false },
      { ...on, on: false, enforced: false },
      { ...on, enforced: false },
    ];
    for (const gate of offGates) {
      for (const outcome of ['fail', 'uncertain', 'baseline']) {
        const note = gateNote({ gate, outcome });
        expect(note.text).not.toMatch(/Done is blocked|stays blocked/);
        expect(note.bypass).toBe(false);
      }
    }
    expect(gateNote({ gate: { ...on, uncertainPolicy: 'allow' }, outcome: 'uncertain' }).text).not.toMatch(/blocked until/);
  });

  it('unknown gate status keeps the usual wording', () => {
    expect(gateNote({ gate: { on: null, projectKey: 'FAC' }, outcome: 'fail' }).text).toBe(GATE_TEXT.blockedFail);
    expect(gateNote({ gate: null, outcome: 'uncertain' }).bypass).toBe(true);
    expect(gateNote({ gate: null, outcome: 'baseline' })).toBe(null);
  });

  it('a pass is always allowed, and says so once the work item is closed', () => {
    for (const gate of [on, { ...on, on: false }, { ...on, enforced: false }, null]) {
      expect(gateNote({ gate, outcome: 'pass' })).toEqual({ tone: 'open', icon: 'unlock', text: GATE_TEXT.allowed, fix: null, bypass: false });
    }
    expect(gateNote({ gate: on, outcome: 'pass', alreadyDone: true }).text).toBe(GATE_TEXT.closed);
  });

  it('already Done (audited, from the review queue): no block left, no emergency hint, the review comment’s words', () => {
    for (const gate of [on, { ...on, on: false }, { ...on, enforced: false }, null]) {
      expect(gateNote({ gate, outcome: 'uncertain', alreadyDone: true })).toEqual({
        tone: 'off', icon: 'unlock', text: GATE_TEXT.closedUnsure, fix: null, bypass: false,
      });
      expect(gateNote({ gate, outcome: 'fail', alreadyDone: true })).toEqual({
        tone: 'off', icon: 'unlock', text: GATE_TEXT.closedFail, fix: null, bypass: false,
      });
    }
    expect(GATE_TEXT.closedUnsure).toBe('Sent to the review queue. This work item is already closed.');
    expect(GATE_TEXT.closedFail).toBe('This work item is already closed: reopen it so the work is redone.');
    // Before any after photo, and on a pass, nothing changes.
    expect(gateNote({ gate: on, outcome: 'baseline', alreadyDone: true })).toBe(null);
    expect(gateNote({ gate: on, outcome: 'pass', alreadyDone: true }).text).toBe(GATE_TEXT.closed);
  });

  it('a reviewer approval on a closed work item never claims Ghostline verified it or posted an evidence comment', () => {
    for (const gate of [on, { ...on, on: false }, { ...on, enforced: false }, null]) {
      expect(gateNote({ gate, outcome: 'pass', alreadyDone: true, reviewed: true })).toEqual({
        tone: 'open', icon: 'unlock', text: GATE_TEXT.closedApproved, fix: null, bypass: false,
      });
    }
    expect(GATE_TEXT.closedApproved).toBe('Approved by a reviewer. This work item is already closed.');
    expect(GATE_TEXT.closedApproved).not.toMatch(/verified|evidence comment/);
    // Still open: Done is allowed, as for any pass. A Ghostline pass that was closed keeps its wording.
    expect(gateNote({ gate: on, outcome: 'pass', reviewed: true }).text).toBe(GATE_TEXT.allowed);
    expect(gateNote({ gate: on, outcome: 'pass', alreadyDone: true, reviewed: false }).text).toBe(GATE_TEXT.closed);
  });

  it('the verdict screen marks a reviewer approval as reviewed for the gate note', () => {
    const card = readFileSync(new URL('../static/panel/src/components/VerdictCard.jsx', import.meta.url), 'utf8');
    expect(card).toMatch(/<GateNote[^>]*reviewed=\{status === STATUS\.OVERRIDDEN_PASS\}/);
    const comp = readFileSync(new URL('../static/panel/src/components/GateNote.jsx', import.meta.url), 'utf8');
    expect(comp).toContain('gateNote({ gate, outcome, alreadyDone, reviewed })');
  });
});
