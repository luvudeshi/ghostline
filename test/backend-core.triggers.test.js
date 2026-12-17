import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/pipeline/jira.js', () => ({ getIssue: vi.fn(), getState: vi.fn() }));
vi.mock('../src/store/kvs.js', () => ({ getJob: vi.fn() }));
vi.mock('../src/jobs/enqueue.js', () => ({ enqueueBaseline: vi.fn(async () => ({ queued: true })), enqueueVerify: vi.fn(async () => ({ queued: true })) }));

import { onIssueCreated, issueRefFromEvent, jobInFlight } from '../src/triggers/issueCreated.js';
import { onIssueUpdated, statusChange } from '../src/triggers/issueUpdated.js';
import { getIssue, getState } from '../src/pipeline/jira.js';
import { getJob } from '../src/store/kvs.js';
import { enqueueBaseline, enqueueVerify } from '../src/jobs/enqueue.js';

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

  it('statusChange finds the status item', () => {
    expect(statusChange(doneEvent)).toMatchObject({ field: 'status' });
    expect(statusChange({})).toBeNull();
  });
});
