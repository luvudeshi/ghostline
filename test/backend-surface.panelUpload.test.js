// Panel uploadAfterPhoto idempotency (uploadId): repeat, in-flight, different id, filename dedupe.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => ({
  requestJira: vi.fn(),
  kv: new Map(),
  jira: {
    getIssue: vi.fn(),
    getState: vi.fn(),
    setState: vi.fn(async (k, p) => p),
    transitionToDone: vi.fn(),
  },
  att: { uploadAttachment: vi.fn() },
  store: { getJob: vi.fn(), setJob: vi.fn() },
  enqueue: { enqueueBaseline: vi.fn(), enqueueVerify: vi.fn() },
}));

vi.mock('@forge/api', () => {
  const route = (strings, ...vals) => ({
    value: strings.reduce((acc, s, i) => acc + s + (i < vals.length ? (vals[i] instanceof URLSearchParams ? vals[i].toString() : encodeURIComponent(vals[i])) : ''), ''),
  });
  const api = { asUser: () => ({ requestJira: m.requestJira }), asApp: () => ({ requestJira: m.requestJira }) };
  return { default: api, route, asUser: api.asUser, asApp: api.asApp };
});
vi.mock('@forge/kvs', () => {
  const kvs = {
    get: async (k) => (m.kv.has(k) ? JSON.parse(m.kv.get(k)) : undefined),
    set: async (k, v) => void m.kv.set(k, JSON.stringify(v)),
    delete: async (k) => void m.kv.delete(k),
  };
  return { kvs, default: { kvs }, WhereConditions: {} };
});
vi.mock('../src/pipeline/jira.js', () => m.jira);
vi.mock('../src/pipeline/attachments.js', async (importOriginal) => ({ ...(await importOriginal()), ...m.att }));
vi.mock('../src/store/kvs.js', () => m.store);
vi.mock('../src/jobs/enqueue.js', () => m.enqueue);

const { panelResolver } = await import('../src/resolvers/panel.js');
const { UPLOAD_PENDING_MS, MAX_UPLOAD_RECORDS, getUploadRecord, putUploadRecord } = await import('../src/store/uploads.js');

const call = (functionKey, payload, issueKey = 'FAC-7') =>
  panelResolver(
    { call: { functionKey, payload }, context: { extension: { issue: { key: issueKey, id: '10007' } } } },
    { principal: { accountId: 'acc-me' } },
  );

const ID_A = '6f1c2b9e-1d2a-4c3b-9e8f-0a1b2c3d4e5f';
const ID_B = '0b7d1e2f-3a4b-4c5d-8e9f-a0b1c2d3e4f5';
const b64 = Buffer.from('fake-jpeg-bytes').toString('base64');
const upload = (uploadId, extra = {}) =>
  call('uploadAfterPhoto', { base64: b64, mimeType: 'image/jpeg', alignmentScore: 0.8, source: 'camera', uploadId, ...extra });
const jsonRes = (body, status = 200) => ({ ok: status < 300, status, json: async () => body });

let nextId;
beforeEach(() => {
  vi.clearAllMocks();
  m.kv.clear();
  nextId = 100;
  m.store.getJob.mockResolvedValue(null);
  m.jira.getState.mockResolvedValue(null);
  m.jira.getIssue.mockResolvedValue({ key: 'FAC-7', fields: { attachment: [] } });
  m.att.uploadAttachment.mockImplementation(async (_k, filename) => ({ id: String(nextId++), filename }));
  m.requestJira.mockImplementation(async (r) => {
    const perms = new URLSearchParams(r.value.split('?')[1]).get('permissions').split(',');
    return jsonRes({ permissions: Object.fromEntries(perms.map((p) => [p, { havePermission: true }])) });
  });
});

describe('uploadAfterPhoto idempotency (uploadId)', () => {
  it('a repeat uploadId returns the stored result without attaching or queuing again', async () => {
    const first = await upload(ID_A);
    expect(first).toEqual({ attachmentId: '100', queued: true, uploadId: ID_A });
    const filename = m.att.uploadAttachment.mock.calls[0][1];
    expect(filename).toMatch(new RegExp(`^ghostline-after-\\d+-${ID_A}\\.jpg$`));
    expect(await getUploadRecord('FAC-7', ID_A)).toMatchObject({ state: 'done', attachmentId: '100', queued: true });

    const again = await upload(ID_A.toUpperCase());
    expect(again).toEqual({ attachmentId: '100', queued: true, uploadId: ID_A, duplicate: true });
    expect(m.att.uploadAttachment).toHaveBeenCalledTimes(1);
    expect(m.enqueue.enqueueVerify).toHaveBeenCalledTimes(1);
  });

  it('a repeat while the first call is still in flight returns { pending: true }', async () => {
    let release;
    m.att.uploadAttachment.mockImplementationOnce(
      (_k, filename) => new Promise((resolve) => (release = () => resolve({ id: '100', filename }))),
    );
    const first = upload(ID_A);
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    expect(await getUploadRecord('FAC-7', ID_A)).toMatchObject({ state: 'pending' });

    expect(await upload(ID_A)).toEqual({ pending: true, uploadId: ID_A, retryAfterMs: UPLOAD_PENDING_MS });
    release();
    expect(await first).toEqual({ attachmentId: '100', queued: true, uploadId: ID_A });
    expect(await upload(ID_A)).toMatchObject({ attachmentId: '100', duplicate: true });
    expect(m.att.uploadAttachment).toHaveBeenCalledTimes(1);
    expect(m.enqueue.enqueueVerify).toHaveBeenCalledTimes(1);
  });

  it('a different uploadId (a new photo) attaches and queues again', async () => {
    expect((await upload(ID_A)).attachmentId).toBe('100');
    expect((await upload(ID_B)).attachmentId).toBe('101');
    expect(m.att.uploadAttachment).toHaveBeenCalledTimes(2);
    expect(m.enqueue.enqueueVerify).toHaveBeenCalledTimes(2);
  });

  it('without an uploadId it behaves as before (no record, no dedupe)', async () => {
    const res = await call('uploadAfterPhoto', { base64: b64, mimeType: 'image/jpeg' });
    expect(res).toEqual({ attachmentId: '100', queued: true });
    const filename = m.att.uploadAttachment.mock.calls[0][1];
    expect(filename).toMatch(/^ghostline-after-\d+\.jpg$/);
    // No upload record. What is kept: who captured this photo (#338) and the verify enqueue lock
    // (released by the verify job, which is mocked here).
    expect([...m.kv.keys()].sort()).toEqual([`capturer:10007:${filename}`, 'lock:verify:FAC-7:100']);
  });

  it('rejects a malformed uploadId before uploading', async () => {
    expect((await upload('../../x')).error).toMatch(/couldn't tell which upload this is/);
    expect(m.att.uploadAttachment).not.toHaveBeenCalled();
  });

  it('a stale pending marker (first call died) does not block the retry', async () => {
    await putUploadRecord('FAC-7', ID_A, { state: 'pending', token: 'old', at: new Date(Date.now() - UPLOAD_PENDING_MS - 1000).toISOString() });
    expect(await upload(ID_A)).toEqual({ attachmentId: '100', queued: true, uploadId: ID_A });
  });

  it('dedupes by filename: a photo that landed without a record is not attached again', async () => {
    const at = new Date(Date.now() - 5000).toISOString();
    m.jira.getIssue.mockResolvedValue({ key: 'FAC-7', fields: { attachment: [{ id: '77', filename: `ghostline-after-1-${ID_A}.jpg` }] } });
    // The first call got as far as queuing verify.
    m.jira.getState.mockResolvedValue({ status: 'verifying', capture: { attachmentId: '77', at } });
    m.store.getJob.mockResolvedValue({ kind: 'verify', state: 'queued', at: new Date().toISOString() });
    expect(await upload(ID_A)).toEqual({ attachmentId: '77', queued: true, uploadId: ID_A, duplicate: true });
    expect(m.att.uploadAttachment).not.toHaveBeenCalled();
    expect(m.enqueue.enqueueVerify).not.toHaveBeenCalled();
    expect(await upload(ID_A)).toMatchObject({ attachmentId: '77', duplicate: true });
    expect(m.jira.getIssue).toHaveBeenCalledTimes(1); // the second repeat is answered from the record
  });

  it('dedupes by filename and queues verify once when the first call never queued it', async () => {
    m.jira.getIssue.mockResolvedValue({ key: 'FAC-7', fields: { attachment: [{ id: '77', filename: `ghostline-after-1-${ID_A}.jpg` }] } });
    expect(await upload(ID_A)).toEqual({ attachmentId: '77', queued: true, uploadId: ID_A, duplicate: true });
    expect(m.att.uploadAttachment).not.toHaveBeenCalled();
    expect(m.enqueue.enqueueVerify).toHaveBeenCalledTimes(1);
    expect(m.enqueue.enqueueVerify).toHaveBeenCalledWith('FAC-7', {
      mode: 'live',
      afterAttachmentId: '77',
      alignmentScore: 0.8,
      captureSource: 'camera',
      lock: expect.objectContaining({ token: expect.any(String) }),
    });
  });

  it('without Edit work items, neither a new photo nor one that landed earlier starts a check', async () => {
    const NEEDS_EDITOR = 'Photo attached. Someone who can edit this work item needs to run the check.';
    m.requestJira.mockImplementation(async (r) => {
      const perms = new URLSearchParams(r.value.split('?')[1]).get('permissions').split(',');
      return jsonRes({ permissions: Object.fromEntries(perms.filter((p) => p !== 'EDIT_ISSUES').map((p) => [p, { havePermission: true }])) });
    });
    expect(await upload(ID_A)).toEqual({ attachmentId: '100', queued: false, queueError: NEEDS_EDITOR, needsEditor: true, uploadId: ID_A });
    // The repeat answers from the record: no second photo, still no check.
    expect(await upload(ID_A)).toEqual({ attachmentId: '100', queued: false, queueError: NEEDS_EDITOR, needsEditor: true, uploadId: ID_A, duplicate: true });

    // A photo that landed without a record (the first call ran out of time).
    m.jira.getIssue.mockResolvedValue({ key: 'FAC-7', fields: { attachment: [{ id: '77', filename: `ghostline-after-1-${ID_B}.jpg` }] } });
    expect(await upload(ID_B)).toEqual({ attachmentId: '77', queued: false, queueError: NEEDS_EDITOR, needsEditor: true, uploadId: ID_B, duplicate: true });

    expect(m.att.uploadAttachment).toHaveBeenCalledTimes(1);
    expect(m.enqueue.enqueueVerify).not.toHaveBeenCalled();
    expect(m.jira.setState).not.toHaveBeenCalled();
  });

  it('a failed upload releases the pending marker so "Try again" uploads at once', async () => {
    m.att.uploadAttachment.mockRejectedValueOnce(new Error('Jira 503'));
    expect((await upload(ID_A)).error).toMatch(/503/);
    expect(await getUploadRecord('FAC-7', ID_A)).toBeNull();
    expect(await upload(ID_A)).toEqual({ attachmentId: '100', queued: true, uploadId: ID_A });
  });

  it('a queue failure is remembered: the repeat reports queued:false and does not re-queue', async () => {
    m.enqueue.enqueueVerify.mockRejectedValueOnce(new Error('queue down'));
    expect(await upload(ID_A)).toEqual({ attachmentId: '100', queued: false, queueError: "The photo is attached, but Ghostline couldn't start the check.", uploadId: ID_A });
    expect(await upload(ID_A)).toEqual({ attachmentId: '100', queued: false, queueError: "The photo is attached, but Ghostline couldn't start the check.", uploadId: ID_A, duplicate: true });
    expect(m.att.uploadAttachment).toHaveBeenCalledTimes(1);
    expect(m.enqueue.enqueueVerify).toHaveBeenCalledTimes(1);
  });

  it('keeps at most MAX_UPLOAD_RECORDS records per work item', async () => {
    for (let i = 0; i < MAX_UPLOAD_RECORDS + 5; i++) await putUploadRecord('FAC-7', `upload-${String(i).padStart(4, '0')}`, { state: 'done', attachmentId: String(i) });
    expect(JSON.parse(m.kv.get('upload:FAC-7')).entries).toHaveLength(MAX_UPLOAD_RECORDS);
    expect(await getUploadRecord('FAC-7', 'upload-0000')).toBeNull();
    expect(await getUploadRecord('FAC-7', `upload-${String(MAX_UPLOAD_RECORDS + 4).padStart(4, '0')}`)).toMatchObject({ attachmentId: String(MAX_UPLOAD_RECORDS + 4) });
  });
});
