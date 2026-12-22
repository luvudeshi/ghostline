import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => ({
  requestJira: vi.fn(),
  jira: {
    getIssue: vi.fn(),
    getIssueAsUser: vi.fn(),
    getState: vi.fn(),
    searchJql: vi.fn(),
    setState: vi.fn(async (k, p) => p),
    transitionToDone: vi.fn(),
  },
  att: { downloadAttachment: vi.fn(), uploadAttachment: vi.fn() },
  image: { normalize: vi.fn(), toDataUrl: vi.fn() },
  kvs: { getJob: vi.fn(), setJob: vi.fn() },
  enqueue: { enqueueBaseline: vi.fn(), enqueueVerify: vi.fn() },
  gate: { gateOn: vi.fn() },
  settings: { getSettings: vi.fn() },
  capturer: { recordCapturer: vi.fn(async () => true) },
}));

vi.mock('@forge/api', () => {
  const route = (strings, ...vals) => ({
    value: strings.reduce((acc, s, i) => acc + s + (i < vals.length ? (vals[i] instanceof URLSearchParams ? vals[i].toString() : encodeURIComponent(vals[i])) : ''), ''),
  });
  const api = { asUser: () => ({ requestJira: m.requestJira }), asApp: () => ({ requestJira: m.requestJira }) };
  return { default: api, route, asUser: api.asUser, asApp: api.asApp };
});
vi.mock('../src/pipeline/jira.js', () => m.jira);
vi.mock('../src/pipeline/attachments.js', async (importOriginal) => ({ ...(await importOriginal()), ...m.att }));
vi.mock('../src/pipeline/image.js', () => m.image);
vi.mock('../src/store/kvs.js', () => m.kvs);
vi.mock('../src/jobs/enqueue.js', () => m.enqueue);
vi.mock('../src/pipeline/gateStatus.js', () => m.gate);
vi.mock('../src/settings.js', async (importOriginal) => ({ ...(await importOriginal()), getSettings: m.settings.getSettings }));
vi.mock('../src/security/capturer.js', async (importOriginal) => ({ ...(await importOriginal()), recordCapturer: m.capturer.recordCapturer }));

const { panelResolver, decodeUpload, MAX_UPLOAD_BYTES } = await import('../src/resolvers/panel.js');

const call = (functionKey, payload, issueKey = 'FAC-7') =>
  panelResolver(
    { call: { functionKey, payload }, context: { extension: { issue: { key: issueKey, id: '10007' } } } },
    { principal: { accountId: 'acc-me' } },
  );

const jsonRes = (body, status = 200) => ({ ok: status < 300, status, json: async () => body });
const att = (id, filename, created, author = 'rep') => ({
  id,
  filename,
  mimeType: 'image/jpeg',
  size: 1000,
  created,
  author: { accountId: author },
});
const issueWith = (attachments) => ({
  key: 'FAC-7',
  fields: { reporter: { accountId: 'rep' }, created: '2026-12-01T10:00:00.000Z', attachment: attachments, summary: 'Leak' },
});
const permsRes = (granted) => jsonRes({ permissions: Object.fromEntries(granted.map((p) => [p, { havePermission: true }])) });

beforeEach(() => {
  vi.clearAllMocks();
  m.kvs.getJob.mockResolvedValue(null);
  m.jira.getState.mockResolvedValue(null);
  m.gate.gateOn.mockResolvedValue(null);
  m.settings.getSettings.mockResolvedValue(null);
  m.requestJira.mockImplementation(async (r) => {
    if (r.value.startsWith('/rest/api/3/mypermissions')) {
      const perms = new URLSearchParams(r.value.split('?')[1]).get('permissions').split(',');
      return permsRes(perms);
    }
    if (r.value.startsWith('/rest/api/3/attachment/')) return jsonRes({ id: 1 });
    return jsonRes({}, 404);
  });
});

describe('panel resolver', () => {
  it('getState returns state, classified photos, job and key flag', async () => {
    m.jira.getIssue.mockResolvedValue(
      issueWith([att('1', 'leak.jpg', '2026-12-01T10:01:00Z'), att('2', 'ghostline-after-1.jpg', '2026-12-03T10:00:00Z', 'tech')]),
    );
    m.jira.getState.mockResolvedValue({ status: 'baselined', baseline: { defectLabel: 'leak' } });
    m.kvs.getJob.mockResolvedValue({ kind: 'baseline', state: 'done', at: 'x' });
    const res = await call('getState');
    expect(res.issueKey).toBe('FAC-7');
    expect(res.state.status).toBe('baselined');
    expect(res.photos.before.id).toBe('1');
    expect(res.photos.after.id).toBe('2');
    expect(res.job.state).toBe('done');
    expect(typeof res.hasApiKey).toBe('boolean');
    expect(res.issueStatusCategory).toBeNull();
  });

  it('getState reports the issue status category so the panel can hide close-as-verified on Done items', async () => {
    const issue = issueWith([att('1', 'leak.jpg', '2026-12-01T10:01:00Z')]);
    issue.fields.status = { name: 'Done', statusCategory: { key: 'done' } };
    m.jira.getIssue.mockResolvedValue(issue);
    const res = await call('getState');
    expect(res.issueStatusCategory).toBe('done');
  });

  it('getState says whether the Done gate is on for the work item\'s project and issue type', async () => {
    const issue = issueWith([att('1', 'leak.jpg', '2026-12-01T10:01:00Z')]);
    issue.fields.project = { key: 'FAC' };
    issue.fields.issuetype = { id: '10004', name: 'Task' };
    m.jira.getIssue.mockResolvedValue(issue);

    m.gate.gateOn.mockResolvedValue(true);
    expect((await call('getState')).gate).toEqual({ on: true, projectKey: 'FAC', enforced: null, uncertainPolicy: null });
    expect(m.gate.gateOn).toHaveBeenLastCalledWith('FAC', { issueTypeId: '10004' });
    // The issue type is asked for with the issue, so no second read is needed.
    expect(m.jira.getIssue.mock.calls[0][1]).toContain('issuetype');

    m.gate.gateOn.mockResolvedValue(false);
    expect((await call('getState')).gate).toEqual({ on: false, projectKey: 'FAC', enforced: null, uncertainPolicy: null });
  });

  it('getState says whether the admin setting enforces the project and what an unsure check does', async () => {
    const issue = issueWith([]);
    issue.fields.project = { key: 'FAC' };
    m.jira.getIssue.mockResolvedValue(issue);
    m.gate.gateOn.mockResolvedValue(true);

    // Defaults: every project, unsure checks blocked.
    m.settings.getSettings.mockResolvedValue({ enforcement: { allProjects: true, projects: [], uncertainPolicy: 'block' } });
    expect((await call('getState')).gate).toEqual({ on: true, projectKey: 'FAC', enforced: true, uncertainPolicy: 'block' });

    // Chosen projects without FAC: checked, never blocked (gateOn answers false for it too).
    m.gate.gateOn.mockResolvedValue(false);
    m.settings.getSettings.mockResolvedValue({ enforcement: { allProjects: false, projects: ['OPS'], uncertainPolicy: 'allow' } });
    expect((await call('getState')).gate).toEqual({ on: false, projectKey: 'FAC', enforced: false, uncertainPolicy: 'allow' });

    // FAC chosen, unsure checks let through.
    m.gate.gateOn.mockResolvedValue(true);
    m.settings.getSettings.mockResolvedValue({ enforcement: { allProjects: false, projects: ['FAC'], uncertainPolicy: 'allow' } });
    expect((await call('getState')).gate).toEqual({ on: true, projectKey: 'FAC', enforced: true, uncertainPolicy: 'allow' });
  });

  it('getState still answers when the settings read fails: enforcement and policy are then unknown', async () => {
    m.jira.getIssue.mockResolvedValue(issueWith([]));
    m.settings.getSettings.mockRejectedValue(new Error('KVS down'));
    const res = await call('getState');
    expect(res.issueKey).toBe('FAC-7');
    expect(res.gate).toEqual({ on: null, projectKey: 'FAC', enforced: null, uncertainPolicy: null });
  });

  it('getState keeps gate.on null when the gate status is unknown, and falls back to the key prefix for the project', async () => {
    m.jira.getIssue.mockResolvedValue(issueWith([]));
    const res = await call('getState', undefined, 'fac-7');
    expect(res.gate).toEqual({ on: null, projectKey: 'FAC', enforced: null, uncertainPolicy: null });
    expect(m.gate.gateOn).toHaveBeenLastCalledWith('FAC', { issueTypeId: null });
  });

  it('getState still answers when the job record cannot be read (KVS trouble only loses progress)', async () => {
    m.jira.getIssue.mockResolvedValue(issueWith([att('1', 'leak.jpg', '2026-12-01T10:01:00Z')]));
    m.jira.getState.mockResolvedValue({ status: 'baselined' });
    m.kvs.getJob.mockRejectedValue(new Error('KVS down'));
    const res = await call('getState');
    expect(res.error).toBeUndefined();
    expect(res.state.status).toBe('baselined');
    expect(res.job).toBeNull();
  });

  it('getState says when the verified after photo of a pass was removed (afterMissing)', async () => {
    const pass = { status: 'pass', verdict: { verdict: 'pass', model: 'claude-x', after: { attachmentId: '2' } } };
    m.jira.getState.mockResolvedValue(pass);
    m.jira.getIssue.mockResolvedValue(
      issueWith([att('1', 'leak.jpg', '2026-12-01T10:01:00Z'), att('2', 'ghostline-after-1.jpg', '2026-12-03T10:00:00Z', 'tech')]),
    );
    expect((await call('getState')).afterMissing).toBe(false);

    m.jira.getIssue.mockResolvedValue(issueWith([att('1', 'leak.jpg', '2026-12-01T10:01:00Z')]));
    expect((await call('getState')).afterMissing).toBe(true);

    // Not a pass, or a reviewer approval with no recorded photo: nothing to close, nothing missing.
    m.jira.getState.mockResolvedValue({ ...pass, status: 'fail' });
    expect((await call('getState')).afterMissing).toBe(false);
    m.jira.getState.mockResolvedValue({ status: 'override_pass', verdict: null });
    expect((await call('getState')).afterMissing).toBe(false);
  });

  it('getState shows the after photo under check while verifying, not the last verdict\'s after photo', async () => {
    const issue = issueWith([
      att('1', 'leak.jpg', '2026-12-01T10:01:00Z'),
      att('2', 'ghostline-after-1.jpg', '2026-12-03T10:00:00Z', 'tech'),
      att('3', 'ghostline-after-2.jpg', '2026-12-04T10:00:00Z', 'tech'),
      att('4', 'ghostline-after-3.jpg', '2026-12-05T10:00:00Z', 'tech'),
    ]);
    m.jira.getIssue.mockResolvedValue(issue);
    const failed = { status: 'fail', verdict: { verdict: 'fail', model: 'claude-x', after: { attachmentId: '2' } } };
    // Settled: the verdict's own after photo, even with newer ones attached.
    m.jira.getState.mockResolvedValue(failed);
    expect((await call('getState')).photos.after.id).toBe('2');
    // Checking a new photo: the one recorded when the check was queued.
    m.jira.getState.mockResolvedValue({ ...failed, status: 'verifying', priorStatus: 'fail', verifyingAfterId: '3' });
    expect((await call('getState')).photos.after.id).toBe('3');
    // Checking with no recorded photo (an older state): the newest after photo, never the old verdict's.
    m.jira.getState.mockResolvedValue({ ...failed, status: 'verifying', priorStatus: 'fail' });
    expect((await call('getState')).photos.after.id).toBe('4');
  });

  it('getState without issue context returns an error object, never throws', async () => {
    const res = await panelResolver({ call: { functionKey: 'getState' }, context: {} });
    expect(res.error).toBe("Ghostline isn't open on a Jira work item here. Open it from a work item.");
  });

  it('getImage checks user access, normalizes and returns a data URL', async () => {
    m.att.downloadAttachment.mockResolvedValue(Buffer.from('raw'));
    m.image.normalize.mockResolvedValue({ buffer: Buffer.from('jpg'), width: 800, height: 600, mimeType: 'image/jpeg' });
    m.image.toDataUrl.mockReturnValue('data:image/jpeg;base64,AAAA');
    const res = await call('getImage', { attachmentId: '55', maxEdge: 800 });
    expect(res).toEqual({ dataUrl: 'data:image/jpeg;base64,AAAA', width: 800, height: 600 });
    expect(m.image.normalize).toHaveBeenCalledWith(expect.any(Buffer), { maxEdge: 800 });
  });

  it('getImage shrinks until the data URL fits in a resolver response', async () => {
    m.att.downloadAttachment.mockResolvedValue(Buffer.from('raw'));
    m.image.normalize.mockImplementation(async (_b, { maxEdge }) => ({ buffer: Buffer.alloc(1), width: maxEdge, height: maxEdge, mimeType: 'image/jpeg' }));
    m.image.toDataUrl.mockReturnValueOnce('x'.repeat(5 * 1024 * 1024)).mockReturnValueOnce('data:ok');
    const res = await call('getImage', { attachmentId: '55', maxEdge: 1024 });
    expect(res.width).toBe(512);
  });

  it('getImage refuses attachments the user cannot see and bad ids', async () => {
    m.requestJira.mockResolvedValue(jsonRes({}, 403));
    expect((await call('getImage', { attachmentId: '55' })).error).toBe("The photo wasn't found, or you don't have access to it.");
    expect((await call('getImage', { attachmentId: '../x' })).error).toBe("Ghostline couldn't tell which photo to show. Reload the page and try again.");
    expect(m.att.downloadAttachment).not.toHaveBeenCalled();
  });

  it('requestBaseline enqueues when a before photo exists, dedupes in-flight jobs', async () => {
    m.jira.getIssue.mockResolvedValue(issueWith([att('1', 'leak.jpg', '2026-12-01T10:01:00Z')]));
    expect(await call('requestBaseline')).toEqual({ queued: true });
    expect(m.enqueue.enqueueBaseline).toHaveBeenCalledWith('FAC-7');

    m.kvs.getJob.mockResolvedValue({ kind: 'baseline', state: 'running', at: new Date().toISOString() });
    expect(await call('requestBaseline')).toEqual({ queued: true, alreadyQueued: true });
    expect(m.enqueue.enqueueBaseline).toHaveBeenCalledTimes(1);
  });

  it('requestBaseline still queues when the job record cannot be read', async () => {
    m.jira.getIssue.mockResolvedValue(issueWith([att('1', 'leak.jpg', '2026-12-01T10:01:00Z')]));
    m.kvs.getJob.mockRejectedValue(new Error('KVS down'));
    expect(await call('requestBaseline')).toEqual({ queued: true });
    expect(m.enqueue.enqueueBaseline).toHaveBeenCalledWith('FAC-7');
  });

  it('requestBaseline without photos returns an error', async () => {
    m.jira.getIssue.mockResolvedValue(issueWith([]));
    expect((await call('requestBaseline')).error).toBe('Attach a before photo of the problem first.');
  });

  it('uploadAfterPhoto validates, uploads as ghostline-after-<ts>, sets verifying and enqueues verify', async () => {
    m.att.uploadAttachment.mockResolvedValue({ id: '99', filename: 'ghostline-after-1.jpg' });
    const b64 = Buffer.from('fake-jpeg-bytes').toString('base64');
    const res = await call('uploadAfterPhoto', { base64: `data:image/jpeg;base64,${b64}`, mimeType: 'image/jpeg', alignmentScore: 0.83, source: 'camera' });
    expect(res).toEqual({ attachmentId: '99', queued: true });
    const [key, filename, buf, mime] = m.att.uploadAttachment.mock.calls[0];
    expect(key).toBe('FAC-7');
    expect(filename).toMatch(/^ghostline-after-\d+\.jpg$/);
    expect(buf.toString()).toBe('fake-jpeg-bytes');
    expect(mime).toBe('image/jpeg');
    expect(m.jira.setState).toHaveBeenCalledWith('FAC-7', {
      status: 'verifying',
      priorStatus: 'none',
      verifyingAfterId: '99',
      capture: { attachmentId: '99', alignmentScore: 0.83, source: 'camera', at: expect.any(String) },
    });
    expect(m.enqueue.enqueueVerify).toHaveBeenCalledWith('FAC-7', {
      mode: 'live',
      afterAttachmentId: '99',
      alignmentScore: 0.83,
      captureSource: 'camera',
    });
  });

  it('uploadAfterPhoto records who is capturing, under the work item id and the same file name, before the photo is attached (#338)', async () => {
    m.att.uploadAttachment.mockResolvedValue({ id: '99', filename: 'ghostline-after-1.jpg' });
    await call('uploadAfterPhoto', { base64: Buffer.from('fake-jpeg-bytes').toString('base64'), mimeType: 'image/jpeg', source: 'camera' });
    const filename = m.att.uploadAttachment.mock.calls[0][1];
    expect(m.capturer.recordCapturer).toHaveBeenCalledTimes(1);
    expect(m.capturer.recordCapturer).toHaveBeenCalledWith('10007', filename, 'acc-me');
    expect(m.capturer.recordCapturer.mock.invocationCallOrder[0]).toBeLessThan(m.att.uploadAttachment.mock.invocationCallOrder[0]);
  });

  it('uploadAfterPhoto attaches nothing when the capture record cannot be kept (#338)', async () => {
    m.capturer.recordCapturer.mockRejectedValueOnce(new Error('KVS is down'));
    const res = await call('uploadAfterPhoto', { base64: Buffer.from('fake-jpeg-bytes').toString('base64'), mimeType: 'image/jpeg', source: 'camera' });
    expect(res).toEqual({ error: "Ghostline couldn't record who is taking this photo, so it was not attached. Try again in a moment." });
    expect(m.att.uploadAttachment).not.toHaveBeenCalled();
    expect(m.jira.setState).not.toHaveBeenCalled();
    expect(m.enqueue.enqueueVerify).not.toHaveBeenCalled();
  });

  it('uploadAfterPhoto attaches but does not start the check for someone who cannot edit the work item', async () => {
    m.att.uploadAttachment.mockResolvedValue({ id: '99', filename: 'ghostline-after-1.jpg' });
    m.requestJira.mockImplementation(async (r) => {
      if (r.value.startsWith('/rest/api/3/mypermissions')) {
        const perms = new URLSearchParams(r.value.split('?')[1]).get('permissions').split(',');
        return permsRes(perms.filter((p) => p !== 'EDIT_ISSUES'));
      }
      return jsonRes({}, 404);
    });
    const b64 = Buffer.from('fake-jpeg-bytes').toString('base64');
    const res = await call('uploadAfterPhoto', { base64: b64, mimeType: 'image/jpeg', source: 'camera' });
    expect(res).toEqual({
      attachmentId: '99',
      queued: false,
      queueError: 'Photo attached. Someone who can edit this work item needs to run the check.',
      needsEditor: true,
    });
    expect(m.att.uploadAttachment).toHaveBeenCalledTimes(1);
    expect(m.enqueue.enqueueVerify).not.toHaveBeenCalled();
    expect(m.jira.setState).not.toHaveBeenCalled();
  });

  it('uploadAfterPhoto rejects non-images, oversized and malformed payloads', async () => {
    expect((await call('uploadAfterPhoto', { base64: 'AAAA', mimeType: 'application/pdf' })).error).toMatch(/image/);
    const big = Buffer.alloc(MAX_UPLOAD_BYTES + 10).toString('base64');
    expect((await call('uploadAfterPhoto', { base64: big, mimeType: 'image/jpeg' })).error).toMatch(/too large/);
    expect((await call('uploadAfterPhoto', { base64: '@@@', mimeType: 'image/jpeg' })).error).toBe('The photo arrived damaged. Try again.');
    expect(m.att.uploadAttachment).not.toHaveBeenCalled();
  });

  it('uploadAfterPhoto requires attachment permission', async () => {
    m.requestJira.mockResolvedValue(jsonRes({ permissions: { CREATE_ATTACHMENTS: { havePermission: false } } }));
    const res = await call('uploadAfterPhoto', { base64: 'AAAA', mimeType: 'image/jpeg' });
    expect(res.error).toMatch(/permission/);
  });

  it('decodeUpload accepts exactly the limit', () => {
    expect(decodeUpload(Buffer.alloc(MAX_UPLOAD_BYTES).toString('base64'), 'image/jpeg').length).toBe(MAX_UPLOAD_BYTES);
  });

  it('requestVerify picks the after photo and enqueues', async () => {
    m.jira.getIssue.mockResolvedValue(
      issueWith([att('1', 'leak.jpg', '2026-12-01T10:01:00Z'), att('2', 'fixed.jpg', '2026-12-04T10:00:00Z', 'tech')]),
    );
    expect(await call('requestVerify', {})).toEqual({ queued: true });
    expect(m.enqueue.enqueueVerify).toHaveBeenCalledWith('FAC-7', { mode: 'live', afterAttachmentId: '2' });
  });

  it('requestVerify errors without an after photo or with a foreign attachment id', async () => {
    m.jira.getIssue.mockResolvedValue(issueWith([att('1', 'leak.jpg', '2026-12-01T10:01:00Z')]));
    expect((await call('requestVerify', {})).error).toBe('There is no after photo yet. Select Capture after photo first.');
    m.jira.getIssue.mockResolvedValue(
      issueWith([att('1', 'leak.jpg', '2026-12-01T10:01:00Z'), att('2', 'fixed.jpg', '2026-12-04T10:00:00Z', 'tech')]),
    );
    // Attached, but not an image: refused, never swapped for another photo.
    const pdf = { ...att('3', 'invoice.pdf', '2026-12-04T11:00:00Z', 'tech'), mimeType: 'application/pdf' };
    m.jira.getIssue.mockResolvedValue(
      issueWith([att('1', 'leak.jpg', '2026-12-01T10:01:00Z'), att('2', 'fixed.jpg', '2026-12-04T10:00:00Z', 'tech'), pdf]),
    );
    expect((await call('requestVerify', { afterAttachmentId: '3' })).error).toBe("That file isn't a photo on this work item.");
    expect(m.enqueue.enqueueVerify).not.toHaveBeenCalled();
  });

  it('requestVerify refuses an after photo that is no longer attached instead of checking another one', async () => {
    m.jira.getIssue.mockResolvedValue(
      issueWith([att('1', 'leak.jpg', '2026-12-01T10:01:00Z'), att('2', 'fixed.jpg', '2026-12-04T10:00:00Z', 'tech')]),
    );
    expect((await call('requestVerify', { afterAttachmentId: '777' })).error).toBe(
      'The after photo Ghostline checked is no longer attached. Capture a new after photo.',
    );
    expect(m.enqueue.enqueueVerify).not.toHaveBeenCalled();
    expect(m.jira.setState).not.toHaveBeenCalled();
  });

  it('requestVerify still queues when the job record cannot be read', async () => {
    m.jira.getIssue.mockResolvedValue(
      issueWith([att('1', 'leak.jpg', '2026-12-01T10:01:00Z'), att('2', 'fixed.jpg', '2026-12-04T10:00:00Z', 'tech')]),
    );
    m.kvs.getJob.mockRejectedValue(new Error('KVS down'));
    expect(await call('requestVerify', {})).toEqual({ queued: true });
    expect(m.enqueue.enqueueVerify).toHaveBeenCalledWith('FAC-7', { mode: 'live', afterAttachmentId: '2' });
  });

  it('requestVerify lets anyone who can edit re-check a photo whose check an outage left unfinished', async () => {
    m.jira.getIssue.mockResolvedValue(
      issueWith([att('1', 'leak.jpg', '2026-12-01T10:01:00Z'), att('2', 'fixed.jpg', '2026-12-04T10:00:00Z', 'tech')]),
    );
    // samePlace was answered (so the verdict names a model), then the model became unreachable.
    m.jira.getState.mockResolvedValue({
      status: 'uncertain',
      verdict: {
        verdict: 'uncertain',
        model: 'claude-x',
        after: { attachmentId: '2' },
        analysis: { unanswered: { defectResolved: 'model-unavailable', claimSupported: 'model-unavailable' } },
      },
    });
    // No reviewer rights: only BROWSE_PROJECTS / EDIT_ISSUES (and attachment access) are granted.
    m.requestJira.mockImplementation(async (r) => {
      if (r.value.startsWith('/rest/api/3/mypermissions')) {
        const perms = new URLSearchParams(r.value.split('?')[1]).get('permissions').split(',');
        return permsRes(perms.filter((p) => ['BROWSE_PROJECTS', 'EDIT_ISSUES'].includes(p)));
      }
      return jsonRes({}, 404);
    });
    expect(await call('requestVerify', {})).toEqual({ queued: true });
    expect(m.enqueue.enqueueVerify).toHaveBeenCalledWith('FAC-7', { mode: 'live', afterAttachmentId: '2' });
  });

  it('requestVerify restores the previous status when the queue push fails', async () => {
    m.jira.getIssue.mockResolvedValue(
      issueWith([att('1', 'leak.jpg', '2026-12-01T10:01:00Z'), att('2', 'fixed.jpg', '2026-12-04T10:00:00Z', 'tech')]),
    );
    m.jira.getState.mockResolvedValue({ status: 'baselined', baseline: { before: { attachmentId: '1' } } });
    m.enqueue.enqueueVerify.mockRejectedValueOnce(Object.assign(new Error('rate limited'), { name: 'RateLimitError' }));
    const res = await call('requestVerify', {});
    expect(res.error).toMatch(/rate limited/);
    const statuses = m.jira.setState.mock.calls.map(([, p]) => p.status);
    expect(statuses).toEqual(['verifying', 'baselined']);
    expect(m.jira.setState.mock.calls[0][1].priorStatus).toBe('baselined');
  });

  it('requestVerify refuses to discard a reviewer decision on the same AFTER photo', async () => {
    m.jira.getIssue.mockResolvedValue(
      issueWith([att('1', 'leak.jpg', '2026-12-01T10:01:00Z'), att('2', 'fixed.jpg', '2026-12-04T10:00:00Z', 'tech')]),
    );
    m.jira.getState.mockResolvedValue({ status: 'override_pass', verdict: { verdict: 'uncertain', after: { attachmentId: '2' } } });
    const res = await call('requestVerify', {});
    expect(res.error).toMatch(/reviewer already decided/);
    expect(m.enqueue.enqueueVerify).not.toHaveBeenCalled();
    expect(m.jira.setState).not.toHaveBeenCalled();
  });

  it('getImage decodes the original only once even when it has to shrink', async () => {
    m.att.downloadAttachment.mockResolvedValue(Buffer.from('original'));
    m.image.normalize.mockImplementation(async (buf, { maxEdge }) => ({ buffer: Buffer.from(`n${maxEdge}`), width: maxEdge, height: maxEdge, mimeType: 'image/jpeg' }));
    m.image.toDataUrl.mockImplementation((buf) => (String(buf) === 'n1024' ? 'x'.repeat(5 * 1024 * 1024) : 'data:image/jpeg;base64,AA'));
    const res = await call('getImage', { attachmentId: '5' });
    expect(res.width).toBe(512);
    expect(m.image.normalize.mock.calls[0][0].toString()).toBe('original');
    expect(m.image.normalize.mock.calls[1][0].toString()).toBe('n1024');
  });

  describe('getRecurrence ("came back")', () => {
    /** FAC-7 (the panel's item) repeats GHST-4, which was closed as fixed on 12 Dec. */
    const earlier = (over = {}) => ({
      key: 'GHST-4',
      fields: {
        summary: 'Chilled water pipe leaking at the joint',
        assignee: { accountId: 'tech-1', displayName: 'Dana Okafor' },
        resolutiondate: '2026-12-12T15:30:00.000+0000',
        status: { statusCategory: { key: 'done' } },
        reporter: { accountId: 'rep' },
        created: '2026-12-10T09:00:00.000+0000',
        attachment: [att('40', 'leak.jpg', '2026-12-10T09:01:00Z'), att('41', 'ghostline-after-1.jpg', '2026-12-12T15:00:00Z', 'tech-1')],
        ...over,
      },
    });
    const arrange = ({ earlierIssue = earlier(), earlierState = { status: 'pass', verdict: { after: { attachmentId: '41' } } }, canBrowse = true } = {}) => {
      m.jira.getState.mockImplementation(async (key) =>
        key === 'FAC-7' ? { status: 'baselined', recurrenceOf: [{ issueKey: 'GHST-4', distance: 6 }, 'GHST-9'] } : key === 'GHST-4' ? earlierState : null,
      );
      m.jira.getIssueAsUser.mockResolvedValue(canBrowse ? { key: 'GHST-4' } : null);
      m.jira.getIssue.mockImplementation(async (key) => (key === 'GHST-4' ? earlierIssue : key === 'FAC-7' ? { key, fields: { created: '2026-12-17T08:00:00.000+0000' } } : null));
      m.att.downloadAttachment.mockResolvedValue(Buffer.from('raw'));
      m.image.normalize.mockResolvedValue({ buffer: Buffer.from('jpg'), width: 400, height: 300, mimeType: 'image/jpeg' });
      m.image.toDataUrl.mockReturnValue('data:image/jpeg;base64,THUMB');
    };

    it('returns the earlier work item with the after photo that closed it', async () => {
      arrange();
      const res = await call('getRecurrence', { earlierKey: 'ghst-4' });
      expect(res).toEqual({
        issueKey: 'GHST-4',
        summary: 'Chilled water pipe leaking at the joint',
        resolvedAt: '2026-12-12T15:30:00.000+0000',
        assignee: 'Dana Okafor',
        verdictStatus: 'pass',
        reportedAt: '2026-12-17T08:00:00.000+0000',
        afterAttachmentId: '41',
        afterThumb: { dataUrl: 'data:image/jpeg;base64,THUMB', width: 400, height: 300 },
      });
      // Both the work item and its photo were checked as the user.
      expect(m.jira.getIssueAsUser).toHaveBeenCalledWith('GHST-4');
      expect(m.requestJira.mock.calls.some(([r]) => r.value === '/rest/api/3/attachment/41')).toBe(true);
    });

    it('refuses a key that is not in this work item\'s recurrenceOf, before reading anything about it', async () => {
      arrange();
      for (const earlierKey of ['GHST-5', 'FAC-7', 'HR-1']) {
        expect((await call('getRecurrence', { earlierKey })).error).toMatch(/isn't recorded as an earlier fix/);
      }
      for (const earlierKey of [undefined, '', '../x', 'GHST-4; DROP', 41]) {
        expect((await call('getRecurrence', { earlierKey })).error).toBe("That isn't a work item key.");
      }
      expect(m.jira.getIssueAsUser).not.toHaveBeenCalled();
      expect(m.jira.getIssue).not.toHaveBeenCalled();
      expect(m.att.downloadAttachment).not.toHaveBeenCalled();
    });

    it('hides an earlier work item the user cannot browse: no summary, no photo', async () => {
      arrange({ canBrowse: false });
      expect(await call('getRecurrence', { earlierKey: 'GHST-4' })).toEqual({ hidden: true });
      expect(m.jira.getIssue).not.toHaveBeenCalled();
      expect(m.att.downloadAttachment).not.toHaveBeenCalled();
      expect(m.requestJira.mock.calls.some(([r]) => r.value.startsWith('/rest/api/3/attachment/'))).toBe(false);
    });

    it('answers hidden when the earlier work item is gone', async () => {
      arrange({ earlierIssue: null });
      expect(await call('getRecurrence', { earlierKey: 'GHST-4' })).toEqual({ hidden: true });
    });

    it('falls back to the classified after photo when the earlier item was closed before Ghostline checked it', async () => {
      arrange({ earlierState: null });
      const res = await call('getRecurrence', { earlierKey: 'GHST-4' });
      expect(res.verdictStatus).toBeNull();
      expect(res.afterAttachmentId).toBe('41');
      expect(res.afterThumb?.dataUrl).toBe('data:image/jpeg;base64,THUMB');
    });

    it('still answers, without a photo, when the photo is not visible to the user or cannot be read', async () => {
      arrange();
      m.requestJira.mockImplementation(async (r) => (r.value.startsWith('/rest/api/3/attachment/') ? jsonRes({}, 403) : jsonRes({}, 404)));
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const res = await call('getRecurrence', { earlierKey: 'GHST-4' });
      expect(res).toMatchObject({ issueKey: 'GHST-4', assignee: 'Dana Okafor', afterAttachmentId: null, afterThumb: null });
      expect(m.att.downloadAttachment).not.toHaveBeenCalled();
    });

    it('uses the day the item reached a done status when Jira has no resolution date', async () => {
      arrange({ earlierIssue: earlier({ resolutiondate: null, statuscategorychangedate: '2026-12-12T16:00:00.000+0000' }) });
      expect((await call('getRecurrence', { earlierKey: 'GHST-4' })).resolvedAt).toBe('2026-12-12T16:00:00.000+0000');
      arrange({ earlierIssue: earlier({ resolutiondate: null, statuscategorychangedate: '2026-12-12T16:00:00.000+0000', status: { statusCategory: { key: 'indeterminate' } } }) });
      expect((await call('getRecurrence', { earlierKey: 'GHST-4' })).resolvedAt).toBeNull();
    });
  });

  describe('sampleSiblings (sample tour)', () => {
    const sample = (key, ...labels) => ({ key, fields: { labels: ['ghostline-sample', ...labels] } });

    it('lists the open sample work items of this project by case, keys only', async () => {
      m.jira.searchJql.mockResolvedValue([
        sample('GHST-4', 'ghostline-sample-history-04'),
        sample('GHST-17', 'ghostline-sample-live-01'),
        sample('GHST-18', 'ghostline-sample-live-02'),
        sample('GHST-22', 'ghostline-sample-live-06'),
      ]);
      const res = await call('sampleSiblings', undefined, 'GHST-18');
      expect(res).toEqual({
        projectKey: 'GHST',
        samples: [
          { caseId: 'live-01', issueKey: 'GHST-17' },
          { caseId: 'live-02', issueKey: 'GHST-18' },
          { caseId: 'live-06', issueKey: 'GHST-22' },
        ],
      });
      // One search, on the sample label, in this work item's project, reading labels only.
      expect(m.jira.searchJql).toHaveBeenCalledTimes(1);
      const [jql, fields] = m.jira.searchJql.mock.calls[0];
      expect(jql).toBe('project = "GHST" AND labels = ghostline-sample ORDER BY created ASC');
      expect(fields).toEqual(['labels']);
    });

    it('keeps the first work item created for a case and ignores items without a live case label', async () => {
      m.jira.searchJql.mockResolvedValue([
        sample('GHST-18', 'ghostline-sample-live-02'),
        sample('GHST-31', 'ghostline-sample-live-02'), // loaded a second time
        sample('GHST-40'), // the sample label alone
        { key: 'GHST-41', fields: { labels: ['ghostline-sample-live-03'] } }, // a case label without the sample label
        { key: 'GHST-42', fields: {} },
        null,
      ]);
      const res = await call('sampleSiblings', undefined, 'GHST-18');
      expect(res.samples).toEqual([{ caseId: 'live-02', issueKey: 'GHST-18' }]);
    });

    it('answers with an empty list, without searching, for someone who cannot browse the work item', async () => {
      m.requestJira.mockImplementation(async () => permsRes([]));
      const res = await call('sampleSiblings', undefined, 'GHST-18');
      expect(res).toEqual({ projectKey: 'GHST', samples: [] });
      expect(m.jira.searchJql).not.toHaveBeenCalled();
    });

    it('takes the project from the work item on screen, never from the payload', async () => {
      m.jira.searchJql.mockResolvedValue([]);
      const res = await call('sampleSiblings', { projectKey: 'SECRET', issueKey: 'SECRET-1' }, 'fac-7');
      expect(res).toEqual({ projectKey: 'FAC', samples: [] });
      expect(m.jira.searchJql.mock.calls[0][0]).toContain('project = "FAC"');
    });
  });

  it('closeAsVerified only transitions verified issues', async () => {
    m.jira.getIssue.mockResolvedValue(
      issueWith([att('1', 'leak.jpg', '2026-12-01T10:01:00Z'), att('2', 'fixed.jpg', '2026-12-04T10:00:00Z', 'tech')]),
    );
    m.jira.getState.mockResolvedValue({ status: 'uncertain' });
    expect(await call('closeAsVerified')).toMatchObject({ ok: false });
    expect(m.jira.transitionToDone).not.toHaveBeenCalled();

    m.jira.getState.mockResolvedValue({ status: 'override_pass' });
    m.jira.transitionToDone.mockResolvedValue({ ok: true });
    expect(await call('closeAsVerified')).toEqual({ ok: true });

    m.jira.getState.mockResolvedValue({ status: 'pass', verdict: { verdict: 'pass', after: { attachmentId: '2' } } });
    m.jira.transitionToDone.mockResolvedValue({ ok: false, error: 'no done transition' });
    expect(await call('closeAsVerified')).toEqual({ ok: false, error: 'no done transition' });
  });

  it('closeAsVerified on a work item someone already closed answers ok instead of a transition error', async () => {
    const issue = issueWith([att('1', 'leak.jpg', '2026-12-01T10:01:00Z'), att('2', 'fixed.jpg', '2026-12-04T10:00:00Z', 'tech')]);
    issue.fields.status = { statusCategory: { key: 'done' } };
    m.jira.getIssue.mockResolvedValue(issue);
    m.jira.getState.mockResolvedValue({ status: 'pass', verdict: { verdict: 'pass', after: { attachmentId: '2' } } });
    m.jira.transitionToDone.mockResolvedValue({ ok: false, error: 'No transition to a Done status is available from the current status' });
    expect(await call('closeAsVerified')).toEqual({ ok: true, alreadyDone: true });
    expect(m.jira.transitionToDone).not.toHaveBeenCalled();

    // Already Done does not skip the evidence rule: a removed verified photo is still refused.
    m.jira.getState.mockResolvedValue({ status: 'pass', verdict: { verdict: 'pass', after: { attachmentId: '9' } } });
    expect((await call('closeAsVerified')).ok).toBe(false);
  });

  it('closeAsVerified refuses when the verified after photo was removed, as the Done gate does', async () => {
    m.jira.getIssue.mockResolvedValue(issueWith([att('1', 'leak.jpg', '2026-12-01T10:01:00Z')]));
    m.jira.transitionToDone.mockResolvedValue({ ok: true });
    for (const status of ['pass', 'override_pass']) {
      m.jira.getState.mockResolvedValue({ status, verdict: { verdict: 'pass', after: { attachmentId: '2' } } });
      const res = await call('closeAsVerified');
      expect(res.ok).toBe(false);
      expect(res.error).toMatch(/verified after photo was removed/);
    }
    expect(m.jira.getIssue).toHaveBeenCalledWith('FAC-7', ['attachment', 'status']);
    expect(m.jira.transitionToDone).not.toHaveBeenCalled();

    // Still attached: it closes.
    m.jira.getIssue.mockResolvedValue(
      issueWith([att('1', 'leak.jpg', '2026-12-01T10:01:00Z'), att('2', 'fixed.jpg', '2026-12-04T10:00:00Z', 'tech')]),
    );
    expect(await call('closeAsVerified')).toEqual({ ok: true });
    expect(m.jira.transitionToDone).toHaveBeenCalledTimes(1);
  });
});

describe('getState: what the panel may offer (#503)', () => {
  const before = att('1', 'leak.jpg', '2026-12-01T10:01:00Z');
  const after = att('2', 'ghostline-after-1.jpg', '2026-12-04T10:00:00Z', 'tech');
  const newer = att('3', 'ghostline-after-2.jpg', '2026-12-05T10:00:00Z', 'tech');
  const state = (status, extra = {}) => ({
    status,
    baseline: { before: { attachmentId: '1' } },
    verdict: { verdict: 'fail', model: 'claude-x', after: { attachmentId: '2' } },
    ...extra,
  });
  const grantOnly = (allowed) =>
    m.requestJira.mockImplementation(async (r) => {
      const perms = new URLSearchParams(r.value.split('?')[1]).get('permissions')?.split(',') ?? [];
      return permsRes(perms.filter((p) => allowed.includes(p)));
    });

  it('beforeMissing: the before photo that was read is gone, replaced or not', async () => {
    m.jira.getState.mockResolvedValue({ status: 'baselined', baseline: { before: { attachmentId: '1' } } });
    m.jira.getIssue.mockResolvedValue(issueWith([before]));
    expect((await call('getState')).beforeMissing).toBe(false);
    m.jira.getIssue.mockResolvedValue(issueWith([att('9', 'leak-again.jpg', '2026-12-02T10:00:00Z')]));
    const res = await call('getState');
    expect(res.beforeMissing).toBe(true);
    expect(res.photos.before.id).toBe('9');
  });

  it('canRerun answers what requestVerify would: a reviewer may re-run a judged photo, a technician may not', async () => {
    m.jira.getState.mockResolvedValue(state('fail'));
    m.jira.getIssue.mockResolvedValue(issueWith([before, after]));
    grantOnly(['BROWSE_PROJECTS', 'EDIT_ISSUES']);
    expect((await call('getState')).canRerun).toBe(false);
    expect((await call('requestVerify', { afterAttachmentId: '2' })).error).toMatch(/already checked/);
    grantOnly(['BROWSE_PROJECTS', 'EDIT_ISSUES', 'ADMINISTER_PROJECTS']);
    expect((await call('getState')).canRerun).toBe(true);
  });

  it('canRerun: a technician may re-run a check that never judged the photo; nobody re-runs a reviewer decision', async () => {
    m.jira.getIssue.mockResolvedValue(issueWith([before, after]));
    grantOnly(['BROWSE_PROJECTS', 'EDIT_ISSUES']);
    m.jira.getState.mockResolvedValue(state('uncertain', { verdict: { verdict: 'uncertain', model: 'none', after: { attachmentId: '2' } } }));
    expect((await call('getState')).canRerun).toBe(true);
    grantOnly(['BROWSE_PROJECTS', 'EDIT_ISSUES', 'ADMINISTER_PROJECTS']);
    m.jira.getState.mockResolvedValue(state('override_fail'));
    expect((await call('getState')).canRerun).toBe(false);
  });

  it('newestAfter is the newest after photo, while photos.after stays the one the verdict is about', async () => {
    m.jira.getState.mockResolvedValue(state('fail'));
    m.jira.getIssue.mockResolvedValue(issueWith([before, after, newer]));
    const res = await call('getState');
    expect(res.photos.after.id).toBe('2');
    expect(res.newestAfter.id).toBe('3');
  });
});

describe('requestVerify refusals', () => {
  const twoPhotos = () => issueWith([att('1', 'leak.jpg', '2026-12-01T10:01:00Z'), att('2', 'fixed.jpg', '2026-12-04T10:00:00Z', 'tech')]);
  const grantOnly = (allowed) =>
    m.requestJira.mockImplementation(async (r) => {
      if (r.value.startsWith('/rest/api/3/mypermissions')) {
        const perms = new URLSearchParams(r.value.split('?')[1]).get('permissions').split(',');
        return permsRes(perms.filter((p) => allowed.includes(p)));
      }
      return jsonRes({}, 404);
    });

  it('rejects a malformed afterAttachmentId before reading anything', async () => {
    for (const bad of ['../2', '2 OR 1=1', 'abc', '']) {
      expect((await call('requestVerify', { afterAttachmentId: bad })).error, bad).toBe("Ghostline couldn't tell which after photo you mean. Reload the page and try again.");
    }
    expect(m.jira.getIssue).not.toHaveBeenCalled();
    expect(m.jira.setState).not.toHaveBeenCalled();
  });

  it('someone who can browse but not edit the work item cannot start a check', async () => {
    m.jira.getIssue.mockResolvedValue(twoPhotos());
    grantOnly(['BROWSE_PROJECTS']);
    expect((await call('requestVerify', {})).error).toBe("You don't have permission to verify this work item. It needs the Edit work items permission.");
    expect(m.enqueue.enqueueVerify).not.toHaveBeenCalled();
    expect(m.jira.setState).not.toHaveBeenCalled();
  });

  it('a verify job in flight is answered "already queued" without touching the state; a baseline job is not', async () => {
    m.jira.getIssue.mockResolvedValue(twoPhotos());
    m.kvs.getJob.mockResolvedValue({ kind: 'verify', state: 'running', at: new Date().toISOString() });
    expect(await call('requestVerify', {})).toEqual({ queued: true, alreadyQueued: true });
    expect(m.jira.getState).not.toHaveBeenCalled();
    expect(m.jira.setState).not.toHaveBeenCalled();
    expect(m.enqueue.enqueueVerify).not.toHaveBeenCalled();

    m.kvs.getJob.mockResolvedValue({ kind: 'baseline', state: 'running', at: new Date().toISOString() });
    expect(await call('requestVerify', {})).toEqual({ queued: true });
    expect(m.enqueue.enqueueVerify).toHaveBeenCalledTimes(1);
  });

  it('security: re-judging a photo the model already judged, or an older photo, needs a reviewer', async () => {
    const judged = { status: 'fail', verdict: { verdict: 'fail', model: 'claude-x', after: { attachmentId: '2' } } };
    m.jira.getIssue.mockResolvedValue(twoPhotos());
    m.jira.getState.mockResolvedValue(judged);
    grantOnly(['BROWSE_PROJECTS', 'EDIT_ISSUES']);
    expect((await call('requestVerify', {})).error).toMatch(/already checked this after photo/);
    // An older AFTER photo than the newest one.
    m.jira.getIssue.mockResolvedValue(issueWith([att('1', 'leak.jpg', '2026-12-01T10:01:00Z'), att('2', 'fixed.jpg', '2026-12-04T10:00:00Z', 'tech'), att('3', 'fixed2.jpg', '2026-12-05T10:00:00Z', 'tech')]));
    m.jira.getState.mockResolvedValue({ status: 'baselined' });
    expect((await call('requestVerify', { afterAttachmentId: '2' })).error).toMatch(/Only the newest after photo/);
    expect(m.enqueue.enqueueVerify).not.toHaveBeenCalled();
    expect(m.jira.setState).not.toHaveBeenCalled();

    // A reviewer (project admin) may do both.
    grantOnly(['BROWSE_PROJECTS', 'EDIT_ISSUES', 'ADMINISTER_PROJECTS']);
    expect(await call('requestVerify', { afterAttachmentId: '2' })).toEqual({ queued: true });
    m.jira.getIssue.mockResolvedValue(twoPhotos());
    m.jira.getState.mockResolvedValue(judged);
    expect(await call('requestVerify', {})).toEqual({ queued: true });
  });

  it('security: after a reopen, a photo taken before it cannot be verified by the technician', async () => {
    m.jira.getState.mockResolvedValue({ status: 'baselined', reopenedAt: '2026-12-10T00:00:00.000Z' });
    grantOnly(['BROWSE_PROJECTS', 'EDIT_ISSUES']);
    m.jira.getIssue.mockResolvedValue(twoPhotos());
    expect((await call('requestVerify', {})).error).toBe('This work item was reopened after Done. Capture a new after photo of the repair to verify it again.');
    expect(m.enqueue.enqueueVerify).not.toHaveBeenCalled();
    expect(m.jira.setState).not.toHaveBeenCalled();
    m.jira.getIssue.mockResolvedValue(issueWith([att('1', 'leak.jpg', '2026-12-01T10:01:00Z'), att('2', 'fixed.jpg', '2026-12-11T10:00:00Z', 'tech')]));
    expect(await call('requestVerify', {})).toEqual({ queued: true });
  });

  it('"Close as verified" without Transition work items, or on a work item that is gone, never transitions', async () => {
    m.jira.getState.mockResolvedValue({ status: 'pass', verdict: { verdict: 'pass', after: { attachmentId: '2' } } });
    m.jira.getIssue.mockResolvedValue(twoPhotos());
    grantOnly(['BROWSE_PROJECTS', 'EDIT_ISSUES']);
    expect(await call('closeAsVerified')).toEqual({ ok: false, error: "You don't have permission to move this work item to Done. It needs the Transition work items permission." });
    grantOnly(['TRANSITION_ISSUES']);
    m.jira.getIssue.mockResolvedValue(null);
    expect(await call('closeAsVerified')).toEqual({ ok: false, error: "Work item FAC-7 wasn't found, or you don't have access to it." });
    expect(m.jira.transitionToDone).not.toHaveBeenCalled();
  });
});
