// Panel "Use the sample after photo" (src/resolvers/panelSample.js): sample-only, open cases only, the
// installer's KVS record required, uploads as the app, posts the comment as the user, then queues verify.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => ({
  user: vi.fn(),
  app: vi.fn(),
  perm: vi.fn(async () => true),
  jira: {
    getIssue: vi.fn(),
    getState: vi.fn(async () => null),
    setState: vi.fn(async (k, p) => p),
    searchJql: vi.fn(async () => []),
    addLabels: vi.fn(async () => {}),
    removeLabels: vi.fn(async () => {}),
    transitionToDone: vi.fn(async () => ({ ok: true })),
    adfText: (paras) => ({ type: 'doc', version: 1, content: paras }),
  },
  upload: vi.fn(async (key, filename) => ({ id: '900', filename })),
  store: { getJob: vi.fn(async () => null), setJob: vi.fn() },
  enqueue: { enqueueBaseline: vi.fn(), enqueueVerify: vi.fn(async () => {}) },
  kv: new Map(),
}));

vi.mock('@forge/kvs', () => {
  const kvs = {
    get: async (k) => m.kv.get(k),
    set: async (k, v) => void m.kv.set(k, JSON.parse(JSON.stringify(v))),
    delete: async (k) => void m.kv.delete(k),
    query: () => {
      let prefix = '';
      const q = {
        where: (_f, cond) => ((prefix = cond.prefix), q),
        limit: () => q,
        cursor: () => q,
        getMany: async () => ({ results: [...m.kv.entries()].filter(([k]) => k.startsWith(prefix)).map(([key, value]) => ({ key, value })) }),
      };
      return q;
    },
  };
  return { kvs, default: kvs, WhereConditions: { beginsWith: (prefix) => ({ prefix }) } };
});
vi.mock('@forge/api', () => {
  const route = (strings, ...vals) => ({ value: strings.reduce((a, s, i) => a + s + (i < vals.length ? encodeURIComponent(vals[i]) : ''), '') });
  const api = { asUser: () => ({ requestJira: m.user }), asApp: () => ({ requestJira: m.app }) };
  return { default: api, route, asUser: api.asUser, asApp: api.asApp };
});
vi.mock('../src/pipeline/jira.js', () => m.jira);
vi.mock('../src/pipeline/attachments.js', async (importOriginal) => ({
  ...(await importOriginal()),
  uploadAttachment: m.upload,
  toMeta: (a) => ({ id: String(a.id), filename: a.filename }),
}));
vi.mock('../src/store/kvs.js', () => m.store);
vi.mock('../src/jobs/enqueue.js', () => m.enqueue);
vi.mock('../src/jobs/recurrenceSweep.js', () => ({ indexClosedIssueWithin: vi.fn(async () => ({})) }));
vi.mock('../src/resolvers/panel.js', async (importOriginal) => ({ ...(await importOriginal()), userHasPermissions: m.perm }));

const ps = await import('../src/resolvers/panelSample.js');
const { liveSampleCaseOf, panelResolver } = await import('../src/resolvers/panel.js');
const { SAMPLE_LABEL, caseIdFromLabels } = await import('../src/resolvers/sampleData.js');

const small = Buffer.from('jpeg-bytes').toString('base64');
const res = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body ?? '') });
const liveIssue = (over = {}) => ({
  key: 'GHST-20',
  fields: {
    labels: ['ghostline-sample', 'ghostline-sample-live-02'],
    project: { key: 'GHST' },
    status: { name: 'To Do', statusCategory: { key: 'new' } },
    attachment: [{ id: 10, filename: 'before-live-02.jpg' }],
    comment: { comments: [] },
    ...over,
  },
});
const call = (payload, issueKey = 'GHST-20') =>
  panelResolver({ call: { functionKey: 'sampleUseAfterPhoto', payload }, context: { extension: { issue: { key: issueKey } } } }, { principal: { accountId: 'acc-me' } });

beforeEach(() => {
  vi.clearAllMocks();
  m.kv.clear();
  m.kv.set('sample:GHST:live-02', { issueKey: 'GHST-20', id: '20', at: 1 });
  m.perm.mockResolvedValue(true);
  m.store.getJob.mockResolvedValue(null);
  m.jira.getState.mockResolvedValue(null);
  m.jira.getIssue.mockImplementation(async () => liveIssue());
  m.user.mockImplementation(async () => res(201, { id: 'c-1' }));
});

describe('liveSampleCaseOf (panel getState hint)', () => {
  it('matches the installer labels for open cases only', () => {
    expect(liveSampleCaseOf(['ghostline-sample', 'ghostline-sample-live-02'])).toBe('live-02');
    expect(liveSampleCaseOf(['ghostline-sample', 'ghostline-sample-history-03'])).toBeNull();
    expect(liveSampleCaseOf(['ghostline-sample-live-02'])).toBeNull();
    expect(liveSampleCaseOf(undefined)).toBeNull();
    // Kept in step with sampleData.js (which imports panel.js, so panel.js can't import it).
    expect(SAMPLE_LABEL).toBe('ghostline-sample');
    expect(caseIdFromLabels(['ghostline-sample', 'ghostline-sample-live-02'])).toBe(liveSampleCaseOf(['ghostline-sample', 'ghostline-sample-live-02']));
  });
});

describe('sampleUseAfterPhoto', () => {
  it('is registered on the panel resolver and names the file like the installer', () => {
    expect(ps.sampleAfterFilename('live-02')).toBe('after-live-02.jpg');
    expect(ps.sampleAfterFilename('live-02', 'image/png')).toBe('after-live-02.png');
  });

  it('uploads as the app, posts the comment as the user, then queues verify of that photo', async () => {
    const r = await call({ base64: small, mimeType: 'image/jpeg', comment: 'Filled and repainted the crack.' });
    expect(r.error).toBeUndefined();
    expect(r).toMatchObject({ attachmentId: '900', uploaded: true, queued: true });
    expect(m.upload).toHaveBeenCalledWith('GHST-20', 'after-live-02.jpg', expect.any(Buffer), 'image/jpeg');
    const commentCall = m.user.mock.calls.find((c) => c[0].value.endsWith('/comment'));
    expect(commentCall).toBeTruthy();
    expect(m.app).not.toHaveBeenCalled();
    expect(m.enqueue.enqueueVerify).toHaveBeenCalledWith('GHST-20', expect.objectContaining({ afterAttachmentId: '900', mode: 'live' }));
    // The status moves to verifying before the job is pushed (queueVerify).
    expect(m.jira.setState).toHaveBeenCalledWith('GHST-20', expect.objectContaining({ status: 'verifying' }));
  });

  it('refuses a work item that is not a sample, before any write', async () => {
    m.jira.getIssue.mockImplementation(async () => ({ key: 'FAC-7', fields: { labels: [], project: { key: 'FAC' } } }));
    const r = await call({ base64: small, mimeType: 'image/jpeg' }, 'FAC-7');
    expect(r.error).toMatch(/Load sample data/);
    expect(m.upload).not.toHaveBeenCalled();
    expect(m.enqueue.enqueueVerify).not.toHaveBeenCalled();
  });

  it('refuses closed (history) sample cases', async () => {
    m.jira.getIssue.mockImplementation(async () => liveIssue({ labels: ['ghostline-sample', 'ghostline-sample-history-01'] }));
    const r = await call({ base64: small, mimeType: 'image/jpeg' });
    expect(r.error).toMatch(/open work items/);
    expect(m.upload).not.toHaveBeenCalled();
  });

  it('refuses a relabelled real work item (no installer record for it)', async () => {
    m.kv.clear();
    m.jira.getIssue.mockImplementation(async () => liveIssue({ project: { key: 'FAC' } }));
    const r = await call({ base64: small, mimeType: 'image/jpeg' }, 'FAC-40');
    expect(r.error).toMatch(/not a Ghostline sample/);
    expect(m.upload).not.toHaveBeenCalled();
    expect(m.enqueue.enqueueVerify).not.toHaveBeenCalled();
  });

  it('needs Create attachments', async () => {
    m.perm.mockResolvedValue(false);
    const r = await call({ base64: small, mimeType: 'image/jpeg' });
    expect(r.error).toMatch(/permission/);
    expect(m.upload).not.toHaveBeenCalled();
  });

  it('attaches the photo but does not start the check for someone who cannot edit the work item', async () => {
    // Create attachments (the installer's attach) yes, Edit work items no.
    m.perm.mockImplementation(async (_ref, perms) => !perms.includes('EDIT_ISSUES'));
    const r = await call({ base64: small, mimeType: 'image/jpeg' });
    // An error, so the panel says it plainly instead of waiting for a verdict that never comes.
    expect(r.error).toBe('Photo attached. Someone who can edit this work item needs to run the check.');
    expect(m.upload).toHaveBeenCalledTimes(1);
    expect(m.perm).toHaveBeenCalledWith({ issueKey: 'GHST-20' }, ['EDIT_ISSUES']);
    expect(m.enqueue.enqueueVerify).not.toHaveBeenCalled();
    expect(m.jira.setState).not.toHaveBeenCalled();
  });

  it('still queues the check when the job record cannot be read', async () => {
    m.store.getJob.mockRejectedValue(new Error('KVS down'));
    const r = await call({ base64: small, mimeType: 'image/jpeg' });
    expect(r).toMatchObject({ attachmentId: '900', queued: true });
    expect(m.enqueue.enqueueVerify).toHaveBeenCalledWith('GHST-20', expect.objectContaining({ afterAttachmentId: '900' }));
  });

  it('refuses non-image types', async () => {
    const r = await call({ base64: small, mimeType: 'text/html' });
    expect(r.error).toMatch(/JPEG, PNG or WebP/);
    expect(m.jira.getIssue).not.toHaveBeenCalled();
  });

  it('reuses an already attached sample after photo and does not double-queue a running verify', async () => {
    m.jira.getIssue.mockImplementation(async () => liveIssue({ attachment: [{ id: 10, filename: 'before-live-02.jpg' }, { id: 11, filename: 'after-live-02.jpg' }] }));
    m.store.getJob.mockResolvedValue({ kind: 'verify', state: 'running', at: new Date().toISOString() });
    const r = await call({ base64: small, mimeType: 'image/jpeg' });
    expect(r).toMatchObject({ attachmentId: '11', uploaded: false, alreadyQueued: true });
    expect(m.upload).not.toHaveBeenCalled();
    expect(m.enqueue.enqueueVerify).not.toHaveBeenCalled();
  });

  it('still verifies when the comment cannot be posted, and says so', async () => {
    m.user.mockImplementation(async () => res(403, { errorMessages: ['no'] }));
    const r = await call({ base64: small, mimeType: 'image/jpeg', comment: 'Fixed.' });
    expect(r.queued).toBe(true);
    expect(r.commentWarning).toMatch(/resolution comment/);
    expect(m.enqueue.enqueueVerify).toHaveBeenCalled();
  });
});
