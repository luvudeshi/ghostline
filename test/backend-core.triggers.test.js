import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/pipeline/jira.js', () => ({
  getIssue: vi.fn(),
  getState: vi.fn(),
  setState: vi.fn(async () => ({})),
  removeLabels: vi.fn(async () => {}),
  requestJiraRaw: vi.fn(),
  route: (strings, ...vals) => strings.reduce((a, s, i) => a + s + (i < vals.length ? vals[i] : ''), ''),
}));
vi.mock('../src/graph/publish.js', () => ({ retractEvidence: vi.fn(async () => true) }));
vi.mock('../src/store/kvs.js', () => ({ getJob: vi.fn() }));
vi.mock('../src/jobs/enqueue.js', () => ({ enqueueBaseline: vi.fn(async () => ({ queued: true })), enqueueVerify: vi.fn(async () => ({ queued: true })) }));
vi.mock('../src/jobs/recurrenceSweep.js', () => ({ indexClosedIssueWithin: vi.fn(async (ms, { issueKey }) => ({ issueKey, indexed: [] })) }));

import { onIssueCreated, issueRefFromEvent, jobInFlight } from '../src/triggers/issueCreated.js';
import { onIssueUpdated, statusChange, VERIFIED_LABEL } from '../src/triggers/issueUpdated.js';
import { getIssue, getState, setState, removeLabels, requestJiraRaw } from '../src/pipeline/jira.js';
import { retractEvidence } from '../src/graph/publish.js';
import { getJob } from '../src/store/kvs.js';
import { enqueueBaseline, enqueueVerify } from '../src/jobs/enqueue.js';
import { indexClosedIssueWithin } from '../src/jobs/recurrenceSweep.js';

const att = (id, filename, created, accountId = 'r') => ({ id, filename, mimeType: 'image/jpeg', created, author: { accountId } });
const issue = (attachments, category = 'indeterminate') => ({
  key: 'FAC-1',
  fields: {
    attachment: attachments,
    reporter: { accountId: 'r' },
    created: '2026-12-01T09:00:00Z',
    status: { statusCategory: { key: category } },
  },
});

beforeEach(() => {
  vi.clearAllMocks();
  getState.mockResolvedValue(null);
  getJob.mockResolvedValue(null);
});

describe('onIssueCreated', () => {
  it('enqueues a baseline for a new issue with a photo', async () => {
    getIssue.mockResolvedValue(issue([att(1, 'leak.jpg', '2026-12-01T09:00:10Z')]));
    expect(await onIssueCreated({ issue: { key: 'FAC-1' } })).toEqual({ enqueued: true, reason: 'baseline-queued', issueKey: 'FAC-1' });
    expect(enqueueBaseline).toHaveBeenCalledWith('FAC-1');
  });

  it('handles attachment events by issue id', async () => {
    getIssue.mockResolvedValue(issue([att(1, 'leak.jpg', '2026-12-01T09:00:10Z')]));
    await onIssueCreated({ attachment: { id: 1, fileName: 'leak.jpg', mimeType: 'image/jpeg', issueId: '10001' } });
    expect(getIssue).toHaveBeenCalledWith('10001', expect.any(Array));
    expect(enqueueBaseline).toHaveBeenCalledWith('FAC-1');
  });

  it('ignores Ghostline uploads, non-images, photo-less issues, existing baselines and in-flight jobs', async () => {
    expect((await onIssueCreated({ attachment: { fileName: 'ghostline-evidence-1.png', issueId: '1' } })).reason).toBe('own-upload');
    expect((await onIssueCreated({ attachment: { fileName: 'invoice.pdf', mimeType: 'application/pdf', issueId: '1' } })).reason).toBe('not-an-image');
    getIssue.mockResolvedValue(issue([]));
    expect((await onIssueCreated({ issue: { key: 'FAC-1' } })).reason).toBe('no-images');
    getIssue.mockResolvedValue(issue([att(1, 'a.jpg', '2026-12-01T09:00:10Z')]));
    getState.mockResolvedValueOnce({ baseline: { before: { attachmentId: '1' } } });
    expect((await onIssueCreated({ issue: { key: 'FAC-1' } })).reason).toBe('already-baselined');
    getJob.mockResolvedValueOnce({ state: 'running', at: new Date().toISOString() });
    expect((await onIssueCreated({ issue: { key: 'FAC-1' } })).reason).toBe('job-in-flight');
    expect(enqueueBaseline).not.toHaveBeenCalled();
  });

  it('never throws', async () => {
    getIssue.mockRejectedValue(new Error('500'));
    expect((await onIssueCreated({ issue: { key: 'FAC-1' } })).reason).toMatch(/error: 500/);
  });

  it('helpers', () => {
    expect(issueRefFromEvent({ attachment: { issueId: 5 } })).toBe(5);
    expect(jobInFlight({ state: 'queued', at: new Date(Date.now() - 11 * 60 * 1000).toISOString() })).toBe(false);
  });
});

describe('onIssueUpdated', () => {
  const doneEvent = { issue: { key: 'FAC-1', fields: { status: { statusCategory: { key: 'done' } } } }, changelog: { items: [{ field: 'status', fromString: 'In Progress', toString: 'Done' }] } };
  const pair = [att(1, 'leak.jpg', '2026-12-01T09:00:10Z'), att(2, 'fixed.jpg', '2026-12-03T09:00:00Z', 'tech')];

  it('enqueues a live verify when an issue reaches Done without a pass', async () => {
    getIssue.mockResolvedValue(issue(pair, 'done'));
    getState.mockResolvedValue({ status: 'baselined' });
    expect((await onIssueUpdated(doneEvent)).enqueued).toBe(true);
    expect(enqueueVerify).toHaveBeenCalledWith('FAC-1', { mode: 'live', afterAttachmentId: '2' });
    // The verify job indexes the photos itself.
    expect(indexClosedIssueWithin).not.toHaveBeenCalled();
  });

  it('indexes the closed work item\'s photos (no AI) when no verification is queued', async () => {
    const closed = issue(pair, 'done');
    getIssue.mockResolvedValue(closed);
    getState.mockResolvedValueOnce({ status: 'pass' });
    const r = await onIssueUpdated(doneEvent);
    expect(r).toMatchObject({ enqueued: false, reason: 'already-decided', index: { issueKey: 'FAC-1' } });
    expect(indexClosedIssueWithin).toHaveBeenCalledWith(expect.any(Number), { issueKey: 'FAC-1', issue: closed, state: { status: 'pass' } });
    getState.mockResolvedValueOnce({ status: 'fail', verdict: { after: { attachmentId: '2' } } });
    expect((await onIssueUpdated(doneEvent)).reason).toBe('already-verified-this-photo');
    expect(indexClosedIssueWithin).toHaveBeenCalledTimes(2);
    // Not done, no pair or a job in flight: nothing to index (or the job will).
    getState.mockResolvedValueOnce({ status: 'verifying' });
    await onIssueUpdated(doneEvent);
    getIssue.mockResolvedValueOnce(issue([pair[0]], 'done'));
    await onIssueUpdated(doneEvent);
    expect(indexClosedIssueWithin).toHaveBeenCalledTimes(2);
  });

  it('indexes a Done work item that has only an AFTER photo (no pair to verify, still a recurrence source)', async () => {
    const onlyAfter = issue([att(2, 'ghostline-after-1.jpg', '2026-12-03T09:00:00Z', 'tech')], 'done');
    getIssue.mockResolvedValue(onlyAfter);
    getState.mockResolvedValueOnce(null);
    const r = await onIssueUpdated(doneEvent);
    expect(r).toMatchObject({ enqueued: false, reason: 'no-photo-pair', index: { issueKey: 'FAC-1' } });
    expect(indexClosedIssueWithin).toHaveBeenCalledTimes(1);
    expect(indexClosedIssueWithin.mock.calls[0][0]).toBeLessThanOrEqual(20000);
    expect(enqueueVerify).not.toHaveBeenCalled();
  });

  it('a failing index never fails the trigger', async () => {
    getIssue.mockResolvedValue(issue(pair, 'done'));
    getState.mockResolvedValueOnce({ status: 'pass' });
    indexClosedIssueWithin.mockResolvedValueOnce({ issueKey: 'FAC-1', indexed: [], skipped: 'timeout' });
    expect(await onIssueUpdated(doneEvent)).toMatchObject({ reason: 'already-decided', index: { skipped: 'timeout' } });
  });

  it('ignores non-status changes and non-done categories', async () => {
    expect((await onIssueUpdated({ issue: { key: 'FAC-1' }, changelog: { items: [{ field: 'labels' }] } })).reason).toBe('no-status-change');
    const ev = { ...doneEvent, issue: { key: 'FAC-1', fields: { status: { statusCategory: { key: 'indeterminate' } } } } };
    expect((await onIssueUpdated(ev)).reason).toBe('not-done');
    expect(getIssue).not.toHaveBeenCalled();
  });

  it('skips already-passed, verifying, photo-less and already-judged issues', async () => {
    getIssue.mockResolvedValue(issue(pair, 'done'));
    getState.mockResolvedValueOnce({ status: 'pass' });
    expect((await onIssueUpdated(doneEvent)).reason).toBe('already-decided');
    getState.mockResolvedValueOnce({ status: 'verifying' });
    expect((await onIssueUpdated(doneEvent)).reason).toBe('job-in-flight');
    getState.mockResolvedValueOnce({ status: 'fail', verdict: { after: { attachmentId: '2' } } });
    expect((await onIssueUpdated(doneEvent)).reason).toBe('already-verified-this-photo');
    getIssue.mockResolvedValueOnce(issue([pair[0]], 'done'));
    expect((await onIssueUpdated(doneEvent)).reason).toBe('no-photo-pair');
    expect(enqueueVerify).not.toHaveBeenCalled();
  });

  it('a reopen out of Done resets the pass and removes the Teamwork Graph evidence by the numeric id', async () => {
    const reopenEvent = {
      issue: { id: '10001', key: 'FAC-1', fields: { status: { statusCategory: { key: 'new' } } } },
      changelog: { items: [{ field: 'status', from: '10002', fromString: 'Done', to: '10000', toString: 'To Do' }] },
    };
    getState.mockResolvedValue({ status: 'pass', baseline: { before: { attachmentId: '1' } } });
    requestJiraRaw.mockResolvedValue({ ok: true, json: async () => ({ statusCategory: { key: 'done' } }) });
    expect(await onIssueUpdated(reopenEvent)).toEqual({ enqueued: false, reason: 'reopened', issueKey: 'FAC-1' });
    expect(setState).toHaveBeenCalledWith('FAC-1', expect.objectContaining({ status: 'baselined', reopenedAt: expect.any(String) }));
    expect(retractEvidence).toHaveBeenCalledWith({ id: '10001', key: 'FAC-1' });
    // #470: the label would otherwise keep saying "verified" for a result that no longer counts.
    expect(removeLabels).toHaveBeenCalledWith('FAC-1', ['ghostline-verified']);
    // Not a reopen of a passed work item: nothing is removed.
    retractEvidence.mockClear();
    removeLabels.mockClear();
    getState.mockResolvedValue({ status: 'fail' });
    expect((await onIssueUpdated(reopenEvent)).reason).toBe('not-done');
    expect(retractEvidence).not.toHaveBeenCalled();
    expect(removeLabels).not.toHaveBeenCalled();
  });

  it('a reopen still resets the pass and removes the graph evidence when the label edit fails (#470)', async () => {
    const reopenEvent = {
      issue: { id: '10001', key: 'FAC-1', fields: { status: { statusCategory: { key: 'new' } } } },
      changelog: { items: [{ field: 'status', from: '10002', fromString: 'Done', to: '10000', toString: 'To Do' }] },
    };
    getState.mockResolvedValue({ status: 'override_pass', baseline: { before: { attachmentId: '1' } } });
    requestJiraRaw.mockResolvedValue({ ok: true, json: async () => ({ statusCategory: { key: 'done' } }) });
    removeLabels.mockRejectedValueOnce(new Error('403'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(await onIssueUpdated(reopenEvent)).toEqual({ enqueued: false, reason: 'reopened', issueKey: 'FAC-1' });
      expect(setState).toHaveBeenCalledWith('FAC-1', expect.objectContaining({ status: 'baselined' }));
      expect(retractEvidence).toHaveBeenCalledWith({ id: '10001', key: 'FAC-1' });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not remove ghostline-verified from FAC-1'));
    } finally {
      warn.mockRestore();
    }
  });

  it('the trigger names the same label the verify effects add', async () => {
    const { LABELS } = await vi.importActual('../src/jobs/effects.js');
    expect(VERIFIED_LABEL).toBe(LABELS.VERIFIED);
  });

  it('a rejected fix is verified again when it is closed with a new after photo (#503)', async () => {
    getIssue.mockResolvedValue(issue([...pair, att(3, 'fixed-again.jpg', '2026-12-05T09:00:00Z', 'tech')], 'done'));
    getState.mockResolvedValue({ status: 'override_fail', verdict: { after: { attachmentId: '2' } } });
    expect(await onIssueUpdated(doneEvent)).toMatchObject({ enqueued: true, reason: 'verify-queued' });
    expect(enqueueVerify).toHaveBeenCalledWith('FAC-1', { mode: 'live', afterAttachmentId: '3' });
  });

  it('a redo added in Jira is verified on close after a Not fixed panel capture, not after a Verified one (#503)', async () => {
    const photos = [att('1', 'leak.jpg', '2026-12-01T09:01:00Z'), att('2', 'ghostline-after-1.jpg', '2026-12-04T10:00:00Z', 'tech'), att('3', 'IMG_9.jpg', '2026-12-05T10:00:00Z', 'tech')];
    getIssue.mockResolvedValue(issue(photos, 'done'));
    getState.mockResolvedValue({ status: 'fail', verdict: { after: { attachmentId: '2' } } });
    expect((await onIssueUpdated(doneEvent)).enqueued).toBe(true);
    expect(enqueueVerify).toHaveBeenCalledWith('FAC-1', expect.objectContaining({ afterAttachmentId: '3' }));
    enqueueVerify.mockClear();
    for (const status of ['pass', 'uncertain']) {
      getState.mockResolvedValue({ status, verdict: { after: { attachmentId: '2' } } });
      expect((await onIssueUpdated(doneEvent)).enqueued).toBe(false);
    }
    expect(enqueueVerify).not.toHaveBeenCalled();
  });

  it('a rejected fix closed with the photo the reviewer judged keeps the decision, and its photos are indexed', async () => {
    getIssue.mockResolvedValue(issue(pair, 'done'));
    getState.mockResolvedValue({ status: 'override_fail', verdict: { after: { attachmentId: '2' } } });
    expect(await onIssueUpdated(doneEvent)).toMatchObject({ enqueued: false, reason: 'already-verified-this-photo', index: { issueKey: 'FAC-1' } });
    expect(enqueueVerify).not.toHaveBeenCalled();
  });

  it('statusChange finds the status item', () => {
    expect(statusChange(doneEvent)).toMatchObject({ field: 'status' });
    expect(statusChange({})).toBeNull();
  });
});
