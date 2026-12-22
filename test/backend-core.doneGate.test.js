import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/pipeline/jira.js', () => ({
  getIssue: vi.fn(),
  getState: vi.fn(),
  requestJiraRaw: vi.fn(),
  route: (strings, ...values) => strings.reduce((out, str, i) => out + str + (i < values.length ? values[i] : ''), ''),
}));
vi.mock('../src/store/kvs.js', () => ({
  getJob: vi.fn(),
}));
vi.mock('../src/security/stateSeal.js', async (importOriginal) => ({ ...(await importOriginal()), readStateSeal: vi.fn() }));
// Who captured an after photo in the panel (#338); nobody unless a test says otherwise.
vi.mock('../src/security/capturer.js', async (importOriginal) => ({ ...(await importOriginal()), capturerOf: vi.fn(async () => null) }));

import { decideGate, doneGate, lozengeFor, statusLozenge, issueRefOf, sealUnderPreviousKeys, EXEMPT_LABEL, GATE_DEADLINE_MS } from '../src/validator/doneGate.js';
import { getIssue, getState, requestJiraRaw } from '../src/pipeline/jira.js';
import { getJob } from '../src/store/kvs.js';
import { readStateSeal } from '../src/security/stateSeal.js';
import { capturerOf } from '../src/security/capturer.js';
import { STATUS } from '../src/contracts.js';

const VERIFYING_MSG = 'Ghostline: Done is blocked while Ghostline verifies the fix, which usually takes under a minute. Try again shortly.';
const STALLED_MSG = "Ghostline: Done is blocked because the last verification didn't finish. Open the Ghostline panel and select Verify fix to try again.";
const verdict = (over = {}) => ({ verdict: 'pass', confidence: 91, reasons: ['Leak no longer visible'], after: { attachmentId: '200' }, ...over });

describe('decideGate', () => {
  it('allows PASS when the verified after photo is still attached', () => {
    expect(decideGate({ state: { status: STATUS.PASS, verdict: verdict() }, attachmentIds: ['100', '200'] })).toEqual({ result: true });
  });

  it('blocks PASS when the verified after photo was deleted', () => {
    const r = decideGate({ state: { status: STATUS.PASS, verdict: verdict() }, attachmentIds: ['100'] });
    expect(r.result).toBe(false);
    expect(r.errorMessage).toBe(
      'Ghostline: Done is blocked because the verified after photo was removed from this work item. Open the Ghostline panel to capture a new after photo.',
    );
  });

  it('allows a reviewer override pass while the reviewed after photo is attached', () => {
    expect(decideGate({ state: { status: STATUS.OVERRIDDEN_PASS, verdict: verdict({ verdict: 'uncertain' }) }, attachmentIds: ['200'] }).result).toBe(true);
    // An override with no recorded after photo stands on its own.
    expect(decideGate({ state: { status: STATUS.OVERRIDDEN_PASS, verdict: { verdict: 'uncertain' } }, attachmentIds: [] }).result).toBe(true);
  });

  it('security: blocks a reviewer override pass once the reviewed after photo was removed', () => {
    const r = decideGate({ state: { status: STATUS.OVERRIDDEN_PASS, verdict: verdict({ verdict: 'fail' }) }, attachmentIds: ['100'] });
    expect(r.result).toBe(false);
    expect(r.errorMessage).toMatch(/after photo was removed/);
  });

  it('blocks with no state and explains how to add photos', () => {
    const r = decideGate({ state: null });
    expect(r.result).toBe(false);
    expect(r.errorMessage).toBe(
      'Ghostline: Done is blocked because there is no before photo yet. Attach a photo of the problem, then capture an after photo of the repair in the Ghostline panel.',
    );
  });

  it('blocks a baselined issue asking for an after photo, or to verify one already attached', () => {
    // True whether or not an after photo was added with Jira's attach button and not verified yet.
    for (const attachmentIds of [[], ['100', '300']]) {
      const r = decideGate({ state: { status: STATUS.BASELINED, baseline: { before: { attachmentId: '100' } } }, attachmentIds });
      expect(r.result).toBe(false);
      expect(r.errorMessage).toBe(
        'Ghostline: Done is blocked because no after photo has been verified yet. Open the Ghostline panel to capture an after photo of the repair, or to verify one that is already attached.',
      );
    }
  });

  it('a queued baseline job says the before photo is being checked, not the fix', () => {
    const now = Date.now();
    const job = { kind: 'baseline', state: 'running', at: new Date(now - 1000).toISOString() };
    expect(decideGate({ state: null, job, now }).errorMessage).toBe(
      'Ghostline: Done is blocked while Ghostline checks the before photo, which usually takes under a minute. Try again shortly.',
    );
    // A verify job, or one that only reports its baseline stage, still says it verifies the fix.
    expect(decideGate({ state: { status: STATUS.BASELINED }, job: { ...job, kind: 'verify', stage: 'baseline' }, now }).errorMessage).toBe(VERIFYING_MSG);
    expect(decideGate({ state: { status: STATUS.VERIFYING }, job, now }).errorMessage).toBe(VERIFYING_MSG);
  });

  it('blocks while verifying (status or fresh job)', () => {
    expect(decideGate({ state: { status: STATUS.VERIFYING } }).errorMessage).toBe(VERIFYING_MSG);
    const now = Date.now();
    const job = { state: 'queued', at: new Date(now - 1000).toISOString() };
    expect(decideGate({ state: { status: STATUS.BASELINED }, job, now }).errorMessage).toBe(VERIFYING_MSG);
  });

  it('ignores a stale queued job', () => {
    const now = Date.now();
    const job = { state: 'running', at: new Date(now - 60 * 60 * 1000).toISOString() };
    expect(decideGate({ state: { status: STATUS.BASELINED }, job, now }).errorMessage).not.toBe(VERIFYING_MSG);
  });

  it('a verifying status whose job died is reported as stalled, not still verifying', () => {
    const now = Date.parse('2026-12-17T12:00:00.000Z');
    const iso = (msAgo) => new Date(now - msAgo).toISOString();
    // Consumer killed: job still says running but is 20 min old, status 20 min old.
    const killed = decideGate({ state: { status: STATUS.VERIFYING, updatedAt: iso(20 * 60e3) }, job: { state: 'running', at: iso(20 * 60e3) }, now });
    expect(killed.result).toBe(false);
    expect(killed.errorMessage).toBe(STALLED_MSG);
    // Job ended (error) after the status was set: stuck immediately.
    const errored = decideGate({ state: { status: STATUS.VERIFYING, updatedAt: iso(60e3) }, job: { state: 'error', at: iso(30e3) }, now });
    expect(errored.errorMessage).toBe(STALLED_MSG);
    // A fresh verifying status with its job queued is still in flight.
    const fresh = decideGate({ state: { status: STATUS.VERIFYING, updatedAt: iso(5e3) }, job: { state: 'queued', at: iso(4e3) }, now });
    expect(fresh.errorMessage).toBe(VERIFYING_MSG);
    // An old error from a previous job does not make a brand-new verification stale.
    const newer = decideGate({ state: { status: STATUS.VERIFYING, updatedAt: iso(1e3) }, job: { state: 'error', at: iso(60e3) }, now });
    expect(newer.errorMessage).toBe(VERIFYING_MSG);
  });

  it('the lozenge shows a stalled verification', () => {
    const now = Date.parse('2026-12-17T12:00:00.000Z');
    const state = { status: STATUS.VERIFYING, updatedAt: new Date(now - 30 * 60e3).toISOString() };
    expect(lozengeFor(state, null, now)).toEqual({ label: 'Verification stalled', type: 'moved' });
    expect(lozengeFor({ ...state, updatedAt: new Date(now - 1000).toISOString() }, null, now).type).toBe('inprogress');
  });

  it('blocks FAIL with the top reason', () => {
    const r = decideGate({ state: { status: STATUS.FAIL, verdict: verdict({ verdict: 'fail', confidence: 88, reasons: ['Oil stain still visible under pump 3', 'x'] }) } });
    expect(r.result).toBe(false);
    expect(r.errorMessage).toBe(
      "Ghostline: Done is blocked because the after photo doesn't show the fix yet. Oil stain still visible under pump 3. Open the Ghostline panel to capture a new after photo.",
    );
  });

  it('a long reason or reviewer note is cut, never the next step (#503)', () => {
    const fail = decideGate({ state: { status: STATUS.FAIL, verdict: verdict({ verdict: 'fail', reasons: ['The leak is still there '.repeat(12)] }) } }).errorMessage;
    expect(fail.length).toBeLessThanOrEqual(300);
    expect(fail).toContain('The leak is still there');
    expect(fail).toMatch(/… Open the Ghostline panel to capture a new after photo\.$/);
    const rejected = decideGate({ state: { status: STATUS.OVERRIDDEN_FAIL, review: { note: 'Wrong pump, see the tag. '.repeat(40) } } }).errorMessage;
    expect(rejected.length).toBeLessThanOrEqual(300);
    expect(rejected).toMatch(/rejected the fix: "Wrong pump.*…"\. Once the repair is done, open the Ghostline panel to capture a new after photo\.$/);
  });

  it('privacy: a reused-photo refusal never names the other work item (#503)', () => {
    for (const reason of ['The after photo is already attached to SEC-12.', 'The after photo is already attached to SEC-12. It also looks like photos on SEC-9, FAC-3.', 'The after photo is already attached to another work item (matches SEC-3)']) {
      expect(decideGate({ state: { status: STATUS.FAIL, verdict: verdict({ verdict: 'fail', reasons: [reason] }) } }).errorMessage).toBe(
        "Ghostline: Done is blocked because the after photo doesn't show the fix yet. The after photo is already attached to another work item. Open the Ghostline panel to capture a new after photo.",
      );
    }
  });

  it('blocks UNCERTAIN awaiting review', () => {
    const r = decideGate({ state: { status: STATUS.UNCERTAIN, verdict: verdict({ verdict: 'uncertain', confidence: 55 }) } });
    expect(r.result).toBe(false);
    expect(r.errorMessage).toBe(
      'Ghostline: Done is blocked because the fix is waiting for a reviewer. It is in the review queue on the Ghostline audit page.',
    );
  });

  it('blocks a reviewer rejection quoting the note', () => {
    const r = decideGate({ state: { status: STATUS.OVERRIDDEN_FAIL, review: { note: 'wrong pump' } } });
    expect(r.result).toBe(false);
    expect(r.errorMessage).toBe(
      'Ghostline: Done is blocked because a reviewer rejected the fix: "wrong pump". Once the repair is done, open the Ghostline panel to capture a new after photo.',
    );
  });

  it('allows anything with the exempt label', () => {
    expect(decideGate({ state: { status: STATUS.FAIL }, labels: [EXEMPT_LABEL] })).toEqual({ result: true });
  });

  it('keeps messages short', () => {
    const r = decideGate({ state: { status: STATUS.FAIL, verdict: verdict({ verdict: 'fail', reasons: ['x'.repeat(1000)] }) } });
    expect(r.errorMessage.length).toBeLessThanOrEqual(300);
  });
});

describe('doneGate handler', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    // By default the app sealed exactly the state the property holds.
    readStateSeal.mockImplementation(async () => ({ status: STATUS.PASS, afterId: '200' }));
  });

  it('reads issue, state and job, then decides', async () => {
    getIssue.mockResolvedValue({ fields: { labels: [], attachment: [{ id: 200 }] } });
    getState.mockResolvedValue({ status: STATUS.PASS, verdict: verdict() });
    getJob.mockResolvedValue(null);
    const r = await doneGate({ issue: { id: '10001', key: 'FAC-1' }, transition: { from: { id: '1' }, to: { id: '3' } } });
    expect(r).toEqual({ result: true });
    expect(getIssue).toHaveBeenCalledWith('FAC-1', ['labels', 'attachment', 'assignee', 'creator']);
  });

  it('an attached before photo nobody has read yet is not called missing (#503)', async () => {
    getState.mockResolvedValue(null);
    getJob.mockResolvedValue(null);
    const refusal = async (attachment) => {
      getIssue.mockResolvedValue({ fields: { labels: [], attachment } });
      return (await doneGate({ issue: { key: 'FAC-1' } })).errorMessage;
    };
    expect(await refusal([{ id: 1, filename: 'leak.jpg', mimeType: 'image/jpeg' }])).toBe(
      "Ghostline: Done is blocked because Ghostline hasn't read the before photo yet. Open the Ghostline panel to read it, then capture an after photo of the repair.",
    );
    // A document, Ghostline's own evidence card and a photo taken as an after photo are not a before photo.
    expect(
      await refusal([
        { id: 2, filename: 'quote.pdf', mimeType: 'application/pdf' },
        { id: 3, filename: 'ghostline-evidence-FAC-1.png', mimeType: 'image/png' },
        { id: 4, filename: 'ghostline-after-1.jpg', mimeType: 'image/jpeg' },
      ]),
    ).toMatch(/there is no before photo yet/);
  });

  it('fails closed on internal errors', async () => {
    getIssue.mockRejectedValue(new Error('boom'));
    getState.mockResolvedValue(null);
    getJob.mockResolvedValue(null);
    const r = await doneGate({ issue: { key: 'FAC-1' } });
    expect(r.result).toBe(false);
    expect(r.errorMessage).toBe(
      `Ghostline: Done is blocked because Ghostline couldn't check the after photo right now. Try again in a moment. In an emergency, a Jira admin can add the label "${EXEMPT_LABEL}" to skip the check.`,
    );
    expect(r.errorMessage).not.toContain('boom'); // the raw error goes to the log, never into Jira's dialog
  });

  it('fails closed when the issue cannot be read', async () => {
    getIssue.mockResolvedValue(null);
    getState.mockResolvedValue(null);
    getJob.mockResolvedValue(null);
    expect((await doneGate({ issue: { key: 'FAC-1' } })).result).toBe(false);
  });

  it('security: a hand-written ghostline property (no app seal) does not open the gate', async () => {
    getIssue.mockResolvedValue({ key: 'FAC-1', fields: { labels: [], attachment: [{ id: '200' }] } });
    getJob.mockResolvedValue(null);
    // PUT /rest/api/3/issue/FAC-1/properties/ghostline by a user with Edit Issues:
    getState.mockResolvedValue({ status: STATUS.OVERRIDDEN_PASS });
    readStateSeal.mockResolvedValue({ status: STATUS.FAIL, afterId: '200' });
    let r = await doneGate({ issue: { key: 'FAC-1' } });
    expect(r.result).toBe(false);
    expect(r.errorMessage).toBe(
      "Ghostline: Done is blocked because Ghostline couldn't confirm this work item's verification record. Open the Ghostline panel and verify the fix again.",
    );
    getState.mockResolvedValue({ status: STATUS.PASS, verdict: verdict() });
    readStateSeal.mockResolvedValue(null);
    r = await doneGate({ issue: { key: 'FAC-1' } });
    expect(r.result).toBe(false);
    // The app's own state (seal matches) still passes.
    readStateSeal.mockResolvedValue({ status: STATUS.PASS, afterId: '200' });
    expect((await doneGate({ issue: { key: 'FAC-1' } })).result).toBe(true);
    expect(readStateSeal).toHaveBeenCalledWith('FAC-1');
  });

  it('a work item moved to another project keeps its verified pass (seal written under the old key)', async () => {
    // Moving FAC-1 to OPS makes it OPS-7: the ghostline property moves with it, the app's seal stays under seal:FAC-1.
    getIssue.mockResolvedValue({ key: 'OPS-7', fields: { labels: [], attachment: [{ id: '200' }] } });
    getState.mockResolvedValue({ status: STATUS.PASS, verdict: verdict() });
    getJob.mockResolvedValue(null);
    readStateSeal.mockImplementation(async (k) => (k === 'FAC-1' ? { status: STATUS.PASS, afterId: '200' } : null));
    requestJiraRaw.mockResolvedValue({
      ok: true,
      json: async () => ({
        startAt: 0,
        total: 1,
        values: [{ items: [{ field: 'project', fromString: 'Facilities', toString: 'Operations' }, { field: 'Key', fieldtype: 'jira', fromString: 'FAC-1', toString: 'OPS-7' }] }],
      }),
    });
    expect(await doneGate({ issue: { key: 'OPS-7' } })).toEqual({ result: true });
    expect(readStateSeal).toHaveBeenCalledWith('OPS-7');
    expect(readStateSeal).toHaveBeenCalledWith('FAC-1');
    expect(requestJiraRaw.mock.calls[0][0]).toBe('/rest/api/3/issue/OPS-7/changelog?startAt=0&maxResults=100');
  });

  it('security: an old key seal for a different state still blocks a moved work item', async () => {
    getIssue.mockResolvedValue({ key: 'OPS-7', fields: { labels: [], attachment: [{ id: '200' }] } });
    getState.mockResolvedValue({ status: STATUS.PASS, verdict: verdict() });
    getJob.mockResolvedValue(null);
    readStateSeal.mockImplementation(async (k) => (k === 'FAC-1' ? { status: STATUS.FAIL, afterId: '200' } : null));
    requestJiraRaw.mockResolvedValue({ ok: true, json: async () => ({ startAt: 0, total: 1, values: [{ items: [{ field: 'Key', fromString: 'FAC-1', toString: 'OPS-7' }] }] }) });
    const r = await doneGate({ issue: { key: 'OPS-7' } });
    expect(r.result).toBe(false);
    expect(r.errorMessage).toMatch(/couldn't confirm this work item's verification record/);
  });

  it('security: a custom field named "Key" in the history never lends another work item\'s seal', async () => {
    // ATK-1 has no seal; OTHER-5 holds a reviewer-override seal with no after photo, which a forged
    // property {status: overridden_pass} would match. A user-editable custom field called "Key"
    // changed from "OTHER-5" must not be read as a move.
    getIssue.mockResolvedValue({ key: 'ATK-1', fields: { labels: [], attachment: [] } });
    getState.mockResolvedValue({ status: STATUS.OVERRIDDEN_PASS });
    getJob.mockResolvedValue(null);
    readStateSeal.mockImplementation(async (k) => (k === 'OTHER-5' ? { status: STATUS.OVERRIDDEN_PASS, afterId: null } : null));
    requestJiraRaw.mockResolvedValue({
      ok: true,
      json: async () => ({
        total: 2,
        values: [
          { items: [{ field: 'Key', fieldtype: 'custom', fieldId: 'customfield_10050', fromString: 'OTHER-5', toString: 'x' }] },
          { items: [{ field: 'key', fromString: 'OTHER-5', toString: 'y' }] },
        ],
      }),
    });
    const r = await doneGate({ issue: { key: 'ATK-1' } });
    expect(r.result).toBe(false);
    expect(r.errorMessage).toMatch(/couldn't confirm this work item's verification record/);
    expect(readStateSeal).not.toHaveBeenCalledWith('OTHER-5');
  });

  it('a move recorded with fieldId issuekey is followed too', async () => {
    getIssue.mockResolvedValue({ key: 'OPS-7', fields: { labels: [], attachment: [{ id: '200' }] } });
    getState.mockResolvedValue({ status: STATUS.PASS, verdict: verdict() });
    getJob.mockResolvedValue(null);
    readStateSeal.mockImplementation(async (k) => (k === 'FAC-1' ? { status: STATUS.PASS, afterId: '200' } : null));
    requestJiraRaw.mockResolvedValue({ ok: true, json: async () => ({ total: 1, values: [{ items: [{ field: 'Key', fieldId: 'issuekey', fromString: 'FAC-1', toString: 'OPS-7' }] }] }) });
    expect(await doneGate({ issue: { key: 'OPS-7' } })).toEqual({ result: true });
  });

  it('reads the seals of at most the 5 most recent old keys', async () => {
    getIssue.mockResolvedValue({ key: 'Z-1', fields: { labels: [], attachment: [{ id: '200' }] } });
    getState.mockResolvedValue({ status: STATUS.PASS, verdict: verdict() });
    getJob.mockResolvedValue(null);
    readStateSeal.mockResolvedValue(null);
    const values = Array.from({ length: 20 }, (_, n) => ({ items: [{ field: 'Key', fieldtype: 'jira', fromString: `P${n}-1`, toString: `P${n + 1}-1` }] }));
    requestJiraRaw.mockResolvedValue({ ok: true, json: async () => ({ total: 20, values }) });
    expect((await doneGate({ issue: { key: 'Z-1' } })).result).toBe(false);
    expect(readStateSeal.mock.calls.map((c) => c[0])).toEqual(['Z-1', 'P19-1', 'P18-1', 'P17-1', 'P16-1', 'P15-1']);
  });

  it('a moved work item keeps its pass when the seal of a newer earlier key can\'t be read (unchanged by #357)', async () => {
    // HR-3 was OPS-7 and, before that, FAC-1, where the app sealed it. The read of seal:OPS-7 fails.
    getIssue.mockResolvedValue({ key: 'HR-3', fields: { labels: [], attachment: [{ id: '200' }] } });
    getState.mockResolvedValue({ status: STATUS.PASS, verdict: verdict() });
    getJob.mockResolvedValue(null);
    readStateSeal.mockImplementation(async (k) => {
      if (k === 'OPS-7') throw new Error('KVS unavailable');
      return k === 'FAC-1' ? { status: STATUS.PASS, afterId: '200' } : null;
    });
    const move = (from, to) => ({ items: [{ field: 'Key', fieldtype: 'jira', fromString: from, toString: to }] });
    requestJiraRaw.mockResolvedValue({ ok: true, json: async () => ({ total: 2, values: [move('FAC-1', 'OPS-7'), move('OPS-7', 'HR-3')] }) });
    expect(await doneGate({ issue: { key: 'HR-3' } })).toEqual({ result: true });
  });

  it('a history that can\'t be read blocks a work item with no seal under its current key (unchanged by #357)', async () => {
    getIssue.mockResolvedValue({ key: 'OPS-7', fields: { labels: [], attachment: [{ id: '200' }] } });
    getState.mockResolvedValue({ status: STATUS.PASS, verdict: verdict() });
    getJob.mockResolvedValue(null);
    readStateSeal.mockImplementation(async (k) => (k === 'FAC-1' ? { status: STATUS.PASS, afterId: '200' } : null));
    requestJiraRaw.mockRejectedValue(new Error('socket hang up'));
    const r = await doneGate({ issue: { key: 'OPS-7' } });
    expect(r.result).toBe(false);
    expect(r.errorMessage).toMatch(/couldn't confirm this work item's verification record/);
  });

  describe('sealUnderPreviousKeys: the lookup the gate shares with the Rovo and MCP answers (#357)', () => {
    const move = (from, to) => ({ items: [{ field: 'Key', fieldtype: 'jira', fieldId: 'issuekey', fromString: from, toString: to }] });
    const history = (...moves) => ({ ok: true, json: async () => ({ total: moves.length, values: moves }) });
    const SEAL = { status: STATUS.PASS, afterId: '200' };

    it('answers with the seal of the newest earlier key that holds one', async () => {
      requestJiraRaw.mockResolvedValue(history(move('FAC-1', 'OPS-7'), move('OPS-7', 'HR-3')));
      readStateSeal.mockImplementation(async (k) => ({ 'FAC-1': SEAL, 'OPS-7': { status: STATUS.FAIL, afterId: '200' } })[k] ?? null);
      expect(await sealUnderPreviousKeys('HR-3')).toEqual({ seal: { status: STATUS.FAIL, afterId: '200' }, unread: false });
      // The current key is the caller's read, not this lookup's.
      expect(readStateSeal.mock.calls.map((c) => c[0])).toEqual(['OPS-7', 'FAC-1']);
    });

    it('no move, or no seal under any earlier key, is a settled "no seal"', async () => {
      readStateSeal.mockResolvedValue(null);
      requestJiraRaw.mockResolvedValue(history());
      expect(await sealUnderPreviousKeys('FAC-1')).toEqual({ seal: null, unread: false });
      requestJiraRaw.mockResolvedValue(history(move('FAC-1', 'OPS-7')));
      expect(await sealUnderPreviousKeys('OPS-7')).toEqual({ seal: null, unread: false });
    });

    it('a history that can\'t be read is "unread", and never a throw', async () => {
      readStateSeal.mockResolvedValue(SEAL);
      requestJiraRaw.mockRejectedValue(new Error('socket hang up'));
      await expect(sealUnderPreviousKeys('OPS-7')).resolves.toEqual({ seal: null, unread: true });
      requestJiraRaw.mockResolvedValue({ ok: false, status: 503 });
      expect(await sealUnderPreviousKeys('OPS-7')).toEqual({ seal: null, unread: true });
      expect(readStateSeal).not.toHaveBeenCalled();
    });

    it('a long history whose newest page fails: the first page still answers, marked "unread"', async () => {
      const first = { ok: true, json: async () => ({ total: 150, values: [move('FAC-1', 'OPS-7'), ...Array.from({ length: 99 }, () => ({ items: [] }))] }) };
      requestJiraRaw.mockResolvedValueOnce(first).mockResolvedValueOnce({ ok: false, status: 429 });
      readStateSeal.mockImplementation(async (k) => (k === 'FAC-1' ? SEAL : null));
      expect(await sealUnderPreviousKeys('OPS-7')).toEqual({ seal: SEAL, unread: true });
      expect(requestJiraRaw.mock.calls.map((c) => c[0])).toEqual([
        '/rest/api/3/issue/OPS-7/changelog?startAt=0&maxResults=100',
        '/rest/api/3/issue/OPS-7/changelog?startAt=50&maxResults=100',
      ]);
    });

    it('a failed seal read of a newer earlier key marks the answer "unread"; one of an older key does not', async () => {
      requestJiraRaw.mockResolvedValue(history(move('FAC-1', 'OPS-7'), move('OPS-7', 'HR-3')));
      readStateSeal.mockImplementation(async (k) => {
        if (k === 'OPS-7') throw new Error('KVS unavailable');
        return k === 'FAC-1' ? SEAL : null;
      });
      expect(await sealUnderPreviousKeys('HR-3')).toEqual({ seal: SEAL, unread: true });
      readStateSeal.mockImplementation(async (k) => {
        if (k === 'FAC-1') throw new Error('KVS unavailable');
        return k === 'OPS-7' ? SEAL : null;
      });
      expect(await sealUnderPreviousKeys('HR-3')).toEqual({ seal: SEAL, unread: false });
      // No seal found and one read failed: not settled.
      readStateSeal.mockImplementation(async (k) => {
        if (k === 'FAC-1') throw new Error('KVS unavailable');
        return null;
      });
      expect(await sealUnderPreviousKeys('HR-3')).toEqual({ seal: null, unread: true });
    });
  });

  it('blocks with a clear message when the check runs past its deadline (e.g. Jira rate limiting)', async () => {
    vi.useFakeTimers();
    try {
      getIssue.mockReturnValue(new Promise(() => {}));
      getState.mockResolvedValue({ status: STATUS.PASS, verdict: verdict() });
      getJob.mockResolvedValue(null);
      const pending = doneGate({ issue: { key: 'FAC-1' } });
      await vi.advanceTimersByTimeAsync(GATE_DEADLINE_MS + 1);
      const r = await pending;
      expect(r.result).toBe(false);
      expect(r.errorMessage).toMatch(/Jira is busy/);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a job-record KVS failure does not block an otherwise valid PASS', async () => {
    getIssue.mockResolvedValue({ fields: { labels: [], attachment: [{ id: '200' }] } });
    getState.mockResolvedValue({ status: STATUS.PASS, verdict: verdict() });
    getJob.mockRejectedValue(new Error('kvs down'));
    expect((await doneGate({ issue: { key: 'FAC-1' } })).result).toBe(true);
  });

  it('rejects a payload without an issue', async () => {
    expect((await doneGate({})).result).toBe(false);
  });
});

describe('doneGate handler: who added the exempt label', () => {
  const TECH = 'acc-tech';
  const OTHER = 'acc-other';
  const MANAGER = 'acc-manager';
  const REVIEWER = 'acc-reviewer';
  const assign = (author, from, to) => ({ author: { accountId: author }, items: [{ field: 'assignee', fieldId: 'assignee', from, to }] });
  const addExempt = (author) => ({ author: { accountId: author }, items: [{ field: 'labels', fieldId: 'labels', fromString: '', toString: EXEMPT_LABEL }] });
  /** Issue history, oldest first, as GET /rest/api/3/issue/{key}/changelog returns it. */
  const history = (...values) => requestJiraRaw.mockResolvedValue({ ok: true, json: async () => ({ startAt: 0, total: values.length, values }) });
  const exemptIssue = (assignee) => ({ key: 'FAC-1', fields: { labels: [EXEMPT_LABEL], attachment: [{ id: '100' }], assignee: assignee ? { accountId: assignee } : null } });
  const SELF_EXEMPT = /added by the person whose fix is being checked/;

  beforeEach(() => {
    vi.resetAllMocks();
    getState.mockResolvedValue({ status: STATUS.BASELINED });
    getJob.mockResolvedValue(null);
  });

  it('blocks the assignee who added the label themselves', async () => {
    getIssue.mockResolvedValue(exemptIssue(TECH));
    history(assign(MANAGER, null, TECH), addExempt(TECH));
    const r = await doneGate({ issue: { key: 'FAC-1' } });
    expect(r.result).toBe(false);
    expect(r.errorMessage).toMatch(SELF_EXEMPT);
  });

  it('security: unassigning yourself, then adding the label, is still blocked', async () => {
    getIssue.mockResolvedValue(exemptIssue(null));
    history(assign(MANAGER, null, TECH), assign(TECH, TECH, null), addExempt(TECH));
    const r = await doneGate({ issue: { key: 'FAC-1' } });
    expect(r.result).toBe(false);
    expect(r.errorMessage).toMatch(SELF_EXEMPT);
    expect(requestJiraRaw).toHaveBeenCalledTimes(1); // one history read
    expect(requestJiraRaw.mock.calls[0][0]).toBe('/rest/api/3/issue/FAC-1/changelog?startAt=0&maxResults=100');
  });

  it('security: reassigning to someone else, then adding the label, is still blocked', async () => {
    getIssue.mockResolvedValue(exemptIssue(OTHER));
    history(assign(MANAGER, null, TECH), assign(TECH, TECH, OTHER), addExempt(TECH));
    const r = await doneGate({ issue: { key: 'FAC-1' } });
    expect(r.result).toBe(false);
    expect(r.errorMessage).toMatch(SELF_EXEMPT);
    expect(requestJiraRaw).toHaveBeenCalledTimes(1);
  });

  it('a third person adding the label still lets the work item through', async () => {
    getIssue.mockResolvedValue(exemptIssue(OTHER));
    history(assign(MANAGER, null, TECH), assign(TECH, TECH, OTHER), addExempt(REVIEWER));
    expect(await doneGate({ issue: { key: 'FAC-1' } })).toEqual({ result: true });
    // Never assigned: the label works on an unassigned work item too.
    getIssue.mockResolvedValue(exemptIssue(null));
    history(addExempt(REVIEWER));
    expect(await doneGate({ issue: { key: 'FAC-1' } })).toEqual({ result: true });
  });

  describe('an after photo captured in the panel, which Jira files under the app (#338)', () => {
    /** Not fixed, judged on after photo 200; nobody was ever assigned; Jira names the app as the photo's author. */
    const capturedIssue = () => ({
      id: '10001',
      key: 'FAC-1',
      fields: {
        labels: [EXEMPT_LABEL],
        assignee: null,
        attachment: [{ id: '100', filename: 'leak.jpg', author: { accountId: 'rep' } }, { id: '200', filename: 'ghostline-after-1.jpg', author: { accountId: 'app' } }],
      },
    });
    beforeEach(() => {
      getState.mockResolvedValue({ status: STATUS.FAIL, verdict: verdict({ verdict: 'fail' }) });
      getIssue.mockResolvedValue(capturedIssue());
    });

    it('blocks whoever captured it from adding the label themselves, though they were never the assignee', async () => {
      capturerOf.mockResolvedValue(TECH);
      history(addExempt(TECH));
      const r = await doneGate({ issue: { key: 'FAC-1' } });
      expect(r.result).toBe(false);
      expect(r.errorMessage).toMatch(SELF_EXEMPT);
      // Looked up by the work item's id and the judged photo's file name.
      expect(capturerOf).toHaveBeenCalledWith('10001', 'ghostline-after-1.jpg');
    });

    it('someone else adding the label still lets it through', async () => {
      capturerOf.mockResolvedValue(TECH);
      history(addExempt(REVIEWER));
      expect(await doneGate({ issue: { key: 'FAC-1' } })).toEqual({ result: true });
    });

    it('a capture record that cannot be read never blocks the escape hatch', async () => {
      capturerOf.mockRejectedValue(new Error('KVS unavailable'));
      history(addExempt(TECH));
      expect(await doneGate({ issue: { key: 'FAC-1' } })).toEqual({ result: true });
    });
  });
});

describe('status lozenge', () => {
  beforeEach(() => vi.resetAllMocks());

  it('maps every status to a lozenge appearance', () => {
    expect(lozengeFor({ status: STATUS.PASS, confidence: 92 })).toEqual({ label: 'Verified', type: 'success' });
    expect(lozengeFor({ status: STATUS.OVERRIDDEN_PASS })).toEqual({ label: 'Approved', type: 'success' });
    expect(lozengeFor({ status: STATUS.FAIL })).toEqual({ label: 'Not fixed', type: 'removed' });
    expect(lozengeFor({ status: STATUS.OVERRIDDEN_FAIL })).toEqual({ label: 'Rejected', type: 'removed' });
    expect(lozengeFor({ status: STATUS.UNCERTAIN })).toEqual({ label: 'Needs review', type: 'moved' });
    expect(lozengeFor({ status: STATUS.VERIFYING })).toEqual({ label: 'Verifying', type: 'inprogress' });
    expect(lozengeFor({ status: STATUS.BASELINED })).toEqual({ label: 'Ready for after photo', type: 'new' });
    expect(lozengeFor(null)).toEqual({ label: 'No before photo', type: 'default' });
  });

  it('returns the dynamicProperties shape', async () => {
    getState.mockResolvedValue({ status: STATUS.FAIL });
    const r = await statusLozenge({ extension: { issue: { key: 'FAC-2' } } });
    expect(r).toEqual({ status: { type: 'lozenge', value: { label: 'Not fixed', type: 'removed' } } });
    expect(getState).toHaveBeenCalledWith('FAC-2');
  });

  it('security: a pass whose verified after photo was removed no longer shows Verified', async () => {
    getState.mockResolvedValue({ status: STATUS.PASS, verdict: verdict() });
    getIssue.mockResolvedValue({ fields: { attachment: [{ id: '100' }] } });
    let r = await statusLozenge({ extension: { issue: { key: 'FAC-2' } } });
    expect(r.status.value).toEqual({ label: 'After photo removed', type: 'removed' });
    expect(getIssue).toHaveBeenCalledWith('FAC-2', ['attachment']);
    getState.mockResolvedValue({ status: STATUS.OVERRIDDEN_PASS, verdict: verdict() });
    r = await statusLozenge({ extension: { issue: { key: 'FAC-2' } } });
    expect(r.status.value).toEqual({ label: 'After photo removed', type: 'removed' });
    // Still attached: Verified / Approved as before.
    getIssue.mockResolvedValue({ fields: { attachment: [{ id: 200 }] } });
    expect((await statusLozenge({ extension: { issue: { key: 'FAC-2' } } })).status.value).toEqual({ label: 'Approved', type: 'success' });
    getState.mockResolvedValue({ status: STATUS.PASS, verdict: verdict() });
    expect((await statusLozenge({ extension: { issue: { key: 'FAC-2' } } })).status.value).toEqual({ label: 'Verified', type: 'success' });
  });

  it('keeps the status-only lozenge when the attachment read fails, and skips it for other statuses', async () => {
    getState.mockResolvedValue({ status: STATUS.PASS, verdict: verdict() });
    getIssue.mockRejectedValue(new Error('x'));
    expect((await statusLozenge({ extension: { issue: { key: 'FAC-2' } } })).status.value).toEqual({ label: 'Verified', type: 'success' });
    getIssue.mockResolvedValue(null);
    expect((await statusLozenge({ extension: { issue: { key: 'FAC-2' } } })).status.value).toEqual({ label: 'Verified', type: 'success' });
    getIssue.mockClear();
    getState.mockResolvedValue({ status: STATUS.FAIL });
    await statusLozenge({ extension: { issue: { key: 'FAC-2' } } });
    expect(getIssue).not.toHaveBeenCalled();
  });

  it('an untouched work item with a photo says it is not read yet, not that it is missing (#503)', async () => {
    getState.mockResolvedValue(null);
    const label = async () => (await statusLozenge({ extension: { issue: { key: 'FAC-2' } } })).status.value;
    getIssue.mockResolvedValue({ fields: { attachment: [{ id: '100', filename: 'leak.jpg', mimeType: 'image/jpeg' }] } });
    expect(await label()).toEqual({ label: 'Before photo not read yet', type: 'default' });
    getIssue.mockResolvedValue({ fields: { attachment: [] } });
    expect(await label()).toEqual({ label: 'No before photo', type: 'default' });
    getIssue.mockRejectedValue(new Error('x'));
    expect(await label()).toEqual({ label: 'No before photo', type: 'default' });
  });

  it('degrades when the property read fails', async () => {
    getState.mockRejectedValue(new Error('x'));
    const r = await statusLozenge({ context: { extension: { issue: { key: 'FAC-2' } } } });
    expect(r.status.value.label).toBe('Unavailable');
  });

  it('extracts issue refs from several payload shapes', () => {
    expect(issueRefOf({ issue: { key: 'A-1' } })).toBe('A-1');
    expect(issueRefOf({ issue: { id: 10 } })).toBe('10');
    expect(issueRefOf({ context: { extension: { issue: { key: 'B-2' } } } })).toBe('B-2');
    expect(issueRefOf(null)).toBe(null);
  });
});
