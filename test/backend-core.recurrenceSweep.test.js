import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => ({
  jira: {
    getIssue: vi.fn(),
    getState: vi.fn(),
    setState: vi.fn(async (k, p) => p),
    addComment: vi.fn(async () => ({ id: 'c1' })),
    linkIssues: vi.fn(async () => {}),
    adfText: (paras) => ({ type: 'doc', version: 1, paras }),
  },
  kvs: {
    index: [],
    indexPhoto: vi.fn(async () => {}),
    getIndexedPhoto: vi.fn(async () => null),
    listPhotoIndex: vi.fn(async () => m.kvs.index),
    recordRecurrenceLinks: vi.fn(async (p, links) => links),
    projectOf: (k) => String(k).split('-')[0],
  },
  download: vi.fn(async (meta) => ({ decoded: { buffer: Buffer.from(String(meta.id ?? meta.attachmentId)), width: 10, height: 10 } })),
  dhash: vi.fn(async (buf) => (buf.toString() === '2' ? 'aaaaaaaaaaaaaaaa' : 'bbbbbbbbbbbbbbbb')),
  claude: { hasApiKey: vi.fn(() => false), callClaude: vi.fn(), resolveModel: () => 'claude-sonnet-5-5' },
}));

vi.mock('../src/pipeline/jira.js', () => m.jira);
vi.mock('../src/graph/publish.js', () => ({ resolveBaseUrl: vi.fn(async () => 'https://acme.atlassian.net/') }));
vi.mock('../src/store/kvs.js', () => m.kvs);
vi.mock('../src/pipeline/photoSource.js', () => ({ downloadAttachmentDecodable: m.download }));
vi.mock('../src/pipeline/image.js', () => ({ normalize: vi.fn(async (b) => b), toBase64: (b) => Buffer.from(b).toString('base64') }));
vi.mock('../src/pipeline/hash.js', async (orig) => ({ ...(await orig()), dhash: m.dhash }));
vi.mock('../src/pipeline/claude.js', () => m.claude);
vi.mock('../src/settings.js', () => ({
  recurrenceMaxDistance: vi.fn(async () => 18),
  // No admin model choice: the Forge variable or default (src/settings.js modelForMode).
  modelForMode: vi.fn(async (mode, fallback) => (typeof fallback === 'function' ? fallback(mode) : fallback)),
}));

const { indexClosedIssue, indexClosedIssueWithin, closedAfterStatus, sweepRecurrences } = await import('../src/jobs/recurrenceSweep.js');

const att = (id, created, author) => ({ id, filename: `${id}.jpg`, mimeType: 'image/jpeg', size: 1, created, author: { accountId: author } });
const closedIssue = (key = 'FAC-1') => ({
  key,
  fields: {
    project: { key: 'FAC' },
    reporter: { accountId: 'rep' },
    created: '2026-10-01T10:00:00.000Z',
    status: { statusCategory: { key: 'done' } },
    attachment: [att('1', '2026-10-01T10:01:00.000Z', 'rep'), att('2', '2026-10-03T10:00:00.000Z', 'tech')],
  },
});

beforeEach(() => {
  vi.clearAllMocks();
  m.kvs.index = [];
  m.kvs.getIndexedPhoto.mockResolvedValue(null);
  m.claude.hasApiKey.mockReturnValue(false);
});

describe('indexClosedIssue (index on close, no AI)', () => {
  it('hashes the before and after photos; the after is "closed" without a verdict on it', async () => {
    m.jira.getIssue.mockResolvedValue(closedIssue());
    m.jira.getState.mockResolvedValue(null);
    const r = await indexClosedIssue({ issueKey: 'FAC-1' });
    expect(r.indexed).toEqual([
      { role: 'after', attachmentId: '2', status: 'closed' },
      { role: 'before', attachmentId: '1', status: 'closed' },
    ]);
    expect(m.kvs.indexPhoto).toHaveBeenCalledWith({ projectKey: 'FAC', issueKey: 'FAC-1', attachmentId: '2', role: 'after', dhash: 'aaaaaaaaaaaaaaaa', status: 'closed', created: '2026-10-03T10:00:00.000Z' });
    expect(m.claude.callClaude).not.toHaveBeenCalled();
  });

  it('keeps the live verdict status when that verdict judged this after photo, and skips indexed photos', async () => {
    const state = { status: 'fail', verdict: { after: { attachmentId: '2' } } };
    m.kvs.getIndexedPhoto.mockImplementation(async (p, k, id) => (id === '1' ? { dhash: 'cccccccccccccccc', role: 'before' } : null));
    const r = await indexClosedIssue({ issueKey: 'FAC-1', issue: closedIssue(), state });
    expect(r.indexed).toEqual([{ role: 'after', attachmentId: '2', status: 'fail' }]);
    expect(m.download).toHaveBeenCalledTimes(1);
    expect(m.jira.getIssue).not.toHaveBeenCalled();
    expect(closedAfterStatus({ status: 'pass', verdict: { after: { attachmentId: '9' } } }, '2')).toBe('closed');
    expect(closedAfterStatus({ status: 'verifying', verdict: { after: { attachmentId: '2' } } }, '2')).toBe('closed');
    expect(closedAfterStatus({ status: 'override_pass', verdict: { after: { attachmentId: 2 } } }, '2')).toBe('override_pass');
  });

  it('skips work items without an after photo and never throws', async () => {
    const one = closedIssue();
    one.fields.attachment = one.fields.attachment.slice(0, 1);
    expect((await indexClosedIssue({ issueKey: 'FAC-1', issue: one, state: null })).skipped).toBe('no-after-photo');
    m.download.mockRejectedValueOnce(new Error('403'));
    const r = await indexClosedIssue({ issueKey: 'FAC-1', issue: closedIssue(), state: null });
    expect(r.errors).toEqual(['after: 403']);
    expect(r.indexed.map((x) => x.role)).toEqual(['before']);
    m.jira.getIssue.mockRejectedValueOnce(new Error('500'));
    expect((await indexClosedIssue({ issueKey: 'FAC-1' })).skipped).toMatch(/error: 500/);
  });

  it('never indexes a live-check work item (tools/live-check)', async () => {
    const lc = closedIssue('FAC-9');
    lc.fields.labels = ['ghostline-livecheck'];
    m.jira.getIssue.mockResolvedValue(lc);
    expect(await indexClosedIssue({ issueKey: 'FAC-9' })).toEqual({ issueKey: 'FAC-9', indexed: [], skipped: 'livecheck' });
    expect(await indexClosedIssue({ issueKey: 'FAC-9', issue: lc, state: null })).toMatchObject({ skipped: 'livecheck' });
    expect(m.jira.getIssue).toHaveBeenCalledWith('FAC-9', expect.arrayContaining(['labels']));
    expect(m.kvs.indexPhoto).not.toHaveBeenCalled();
    expect(m.download).not.toHaveBeenCalled();
  });

  it('indexClosedIssueWithin gives up after its budget', async () => {
    m.jira.getIssue.mockImplementationOnce(() => new Promise(() => {}));
    expect(await indexClosedIssueWithin(5, { issueKey: 'FAC-1' })).toEqual({ issueKey: 'FAC-1', indexed: [], skipped: 'timeout' });
  });
});

describe('sweepRecurrences (after an audit run)', () => {
  const H = '0000000000000000';
  const near = '000000000000003f'; // distance 6 (hash-confirmed)
  const same = '0000000000000003'; // distance 2: the same picture (a recycled photo, never linked)
  const loose = '0000000000000fff'; // distance 12 (needs the model)
  const open = (key, { links = [], created = '2026-12-01T09:00:00.000Z' } = {}) => ({
    key,
    fields: { status: { statusCategory: { key: 'new' } }, created, summary: 'Leak again', issuelinks: links, project: { key: 'FAC' } },
  });
  const done = (resolutiondate = '2026-11-01T00:00:00.000Z') => ({ fields: { status: { statusCategory: { key: 'done' } }, resolutiondate } });
  const baselined = (recurrenceOf = []) => ({ status: 'baselined', baseline: { before: { attachmentId: '50', dhash: H } }, recurrenceOf });

  it('links an open work item whose BEFORE photo matches a closed ticket\'s AFTER photo (whatever its verdict)', async () => {
    m.kvs.index = [
      { issueKey: 'FAC-20', attachmentId: '50', role: 'before', dhash: H, status: 'baselined' },
      { issueKey: 'FAC-3', attachmentId: '7', role: 'after', dhash: near, status: 'uncertain', created: '2026-10-30T00:00:00.000Z' },
      { issueKey: 'FAC-4', attachmentId: '8', role: 'after', dhash: 'ffffffffffffffff', status: 'closed' }, // far away
    ];
    m.jira.getIssue.mockImplementation(async (k) => (k === 'FAC-20' ? open('FAC-20') : done()));
    m.jira.getState.mockResolvedValue(baselined());
    const r = await sweepRecurrences({ projectKey: 'FAC' });
    expect(r).toEqual({ projectKey: 'FAC', checked: 1, linked: [{ issueKey: 'FAC-20', of: 'FAC-3', distance: 6, method: 'hash' }] });
    expect(m.jira.setState).toHaveBeenCalledWith('FAC-20', { recurrenceOf: [{ issueKey: 'FAC-3', distance: 6 }] });
    expect(m.jira.linkIssues).toHaveBeenCalledWith('FAC-20', 'FAC-3', 'Relates');
    expect(m.jira.addComment).toHaveBeenCalledTimes(1);
    // The same history comment as the live baseline: a note panel with a smart link per earlier item.
    const [commentKey, body] = m.jira.addComment.mock.calls[0];
    expect(commentKey).toBe('FAC-20');
    expect(body.content[0]).toMatchObject({ type: 'panel', attrs: { panelType: 'note' } });
    expect(body.content[0].content.map((p) => p.content[0].text ?? p.content[0].attrs.url)).toEqual([
      'This problem came back.',
      'The before photo matches the after photo of a work item that was closed as fixed.',
      'https://acme.atlassian.net/browse/FAC-3',
      'Linked as Relates, so the history stays together.',
    ]);
    expect(m.kvs.recordRecurrenceLinks).toHaveBeenCalledWith('FAC', [{ issueKey: 'FAC-20', of: 'FAC-3', distance: 6, method: 'hash' }]);
  });

  it('#448 a match behind a security level the open work item does not share is stored as restricted, linked, and not named', async () => {
    m.kvs.index = [
      { issueKey: 'FAC-20', attachmentId: '50', role: 'before', dhash: H, status: 'baselined' },
      { issueKey: 'FAC-3', attachmentId: '7', role: 'after', dhash: near, status: 'uncertain', created: '2026-10-30T00:00:00.000Z' },
    ];
    const restricted = done();
    restricted.fields.security = { id: '10000', name: 'Restricted' };
    m.jira.getIssue.mockImplementation(async (k) => (k === 'FAC-20' ? open('FAC-20') : restricted));
    m.jira.getState.mockResolvedValue(baselined());
    const r = await sweepRecurrences({ projectKey: 'FAC' });
    expect(r.linked).toEqual([{ issueKey: 'FAC-20', of: 'FAC-3', distance: 6, method: 'hash' }]);
    expect(m.jira.setState).toHaveBeenCalledWith('FAC-20', { recurrenceOf: [{ issueKey: 'FAC-3', distance: 6, restricted: true }] });
    expect(m.jira.linkIssues).toHaveBeenCalledWith('FAC-20', 'FAC-3', 'Relates');
    expect(m.jira.addComment).toHaveBeenCalledTimes(1);
    const body = m.jira.addComment.mock.calls[0][1];
    expect(JSON.stringify(body)).not.toContain('FAC-3');
    expect(body.content[0].content.map((p) => p.content[0].text ?? p.content[0].attrs.url)).toEqual([
      'This problem came back.',
      'The before photo matches the after photo of a work item that was closed as fixed.',
      'That work item is restricted, so it is not named here.',
      'Linked as Relates, so the history stays together.',
    ]);
  });

  it('#457 the level lookup fails: the match is stored as unchecked, and the comment leaves it unnamed', async () => {
    m.kvs.index = [
      { issueKey: 'FAC-20', attachmentId: '50', role: 'before', dhash: H, status: 'baselined' },
      { issueKey: 'FAC-3', attachmentId: '7', role: 'after', dhash: near, status: 'uncertain', created: '2026-10-30T00:00:00.000Z' },
    ];
    // The sweep's own reads of FAC-3 work; the read of its security level fails, twice.
    m.jira.getIssue.mockImplementation(async (k, fields) => {
      if (k === 'FAC-3' && Array.isArray(fields) && fields.join() === 'security') throw new Error('GET issue FAC-3 failed (503): Service unavailable');
      return k === 'FAC-20' ? open('FAC-20') : done();
    });
    m.jira.getState.mockResolvedValue(baselined());
    await sweepRecurrences({ projectKey: 'FAC' });
    expect(m.jira.setState).toHaveBeenCalledWith('FAC-20', { recurrenceOf: [{ issueKey: 'FAC-3', distance: 6, unchecked: true }] });
    expect(m.jira.linkIssues).toHaveBeenCalledWith('FAC-20', 'FAC-3', 'Relates');
    const body = m.jira.addComment.mock.calls[0][1];
    expect(JSON.stringify(body)).not.toContain('FAC-3');
    expect(body.content[0].content.map((p) => p.content[0].text ?? p.content[0].attrs.url)).toEqual([
      'This problem came back.',
      'The before photo matches the after photo of a work item that was closed as fixed.',
      'That work item may be restricted, so it is not named here.',
      'Linked as Relates, so the history stays together.',
    ]);
  });

  it.each([
    ['service_desk', { internal: true }],
    ['software', undefined],
  ])('#279 on a %s project the came-back comment is posted with options %o', async (projectTypeKey, options) => {
    m.kvs.index = [
      { issueKey: 'FAC-20', attachmentId: '50', role: 'before', dhash: H, status: 'baselined' },
      { issueKey: 'FAC-3', attachmentId: '7', role: 'after', dhash: near, status: 'uncertain', created: '2026-10-30T00:00:00.000Z' },
    ];
    const item = open('FAC-20');
    item.fields.project = { key: 'FAC', projectTypeKey };
    m.jira.getIssue.mockImplementation(async (k) => (k === 'FAC-20' ? item : done()));
    m.jira.getState.mockResolvedValue(baselined());
    await sweepRecurrences({ projectKey: 'FAC' });
    expect(m.jira.addComment).toHaveBeenCalledTimes(1);
    const call = m.jira.addComment.mock.calls[0];
    expect(call[0]).toBe('FAC-20');
    expect(JSON.stringify(call[1])).toContain('This problem came back.');
    // A service project: an internal note. A software project: the call as it always was, two arguments.
    expect(call.slice(2)).toEqual(options ? [options] : []);
    // The sweep read the project with the work item: no read for the project alone.
    expect(m.jira.getIssue).not.toHaveBeenCalledWith('FAC-20', ['project']);
  });

  it('announces without "Linked as Relates" when the Relates link fails', async () => {
    m.kvs.index = [
      { issueKey: 'FAC-20', attachmentId: '50', role: 'before', dhash: H, status: 'baselined' },
      { issueKey: 'FAC-3', attachmentId: '7', role: 'after', dhash: near, status: 'uncertain', created: '2026-10-30T00:00:00.000Z' },
    ];
    m.jira.getIssue.mockImplementation(async (k) => (k === 'FAC-20' ? open('FAC-20') : done()));
    m.jira.getState.mockResolvedValue(baselined());
    m.jira.linkIssues.mockRejectedValueOnce(new Error('403'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await sweepRecurrences({ projectKey: 'FAC' });
    warn.mockRestore();
    expect(m.jira.addComment).toHaveBeenCalledTimes(1);
    const body = JSON.stringify(m.jira.addComment.mock.calls[0][1]);
    expect(body).toContain('This problem came back.');
    expect(body).not.toContain('Linked as Relates');
  });

  it('never links or announces live-check work items, open (to check) or Done (as a source)', async () => {
    m.kvs.index = [
      { issueKey: 'FAC-20', attachmentId: '50', role: 'before', dhash: H, status: 'baselined' },
      { issueKey: 'FAC-22', attachmentId: '52', role: 'before', dhash: H, status: 'baselined' },
      { issueKey: 'FAC-3', attachmentId: '7', role: 'after', dhash: near, status: 'pass' }, // a live-check item indexed by an older version
    ];
    const lc = (issue) => ({ ...issue, fields: { ...issue.fields, labels: ['ghostline-livecheck'] } });
    m.jira.getIssue.mockImplementation(async (k) => (k === 'FAC-20' ? open('FAC-20') : k === 'FAC-22' ? lc(open('FAC-22')) : lc(done())));
    m.jira.getState.mockResolvedValue(baselined());
    const r = await sweepRecurrences({ projectKey: 'FAC' });
    expect(r).toEqual({ projectKey: 'FAC', checked: 1, linked: [] }); // FAC-22 (live-check) is not even checked
    expect(m.jira.linkIssues).not.toHaveBeenCalled();
    expect(m.jira.addComment).not.toHaveBeenCalled();
    expect(m.jira.setState).not.toHaveBeenCalled();
  });

  it('is idempotent: known recurrences are logged but not re-linked or re-announced; existing Jira links are kept', async () => {
    m.kvs.index = [
      { issueKey: 'FAC-20', attachmentId: '50', role: 'before', dhash: H, status: 'baselined' },
      { issueKey: 'FAC-3', attachmentId: '7', role: 'after', dhash: near, status: 'pass' },
      { issueKey: 'FAC-5', attachmentId: '9', role: 'after', dhash: near, status: 'closed' },
    ];
    m.jira.getIssue.mockImplementation(async (k) => (k === 'FAC-20' ? open('FAC-20', { links: [{ outwardIssue: { key: 'FAC-5' } }] }) : done()));
    m.jira.getState.mockResolvedValue(baselined([{ issueKey: 'FAC-3', distance: 6 }]));
    const r = await sweepRecurrences({ projectKey: 'FAC', announce: false });
    expect(r.linked).toEqual([{ issueKey: 'FAC-20', of: 'FAC-5', distance: 6, method: 'hash' }]);
    expect(m.jira.setState).toHaveBeenCalledWith('FAC-20', { recurrenceOf: [{ issueKey: 'FAC-3', distance: 6 }, { issueKey: 'FAC-5', distance: 6 }] });
    expect(m.jira.linkIssues).not.toHaveBeenCalled(); // FAC-5 was already linked in Jira
    expect(m.jira.addComment).not.toHaveBeenCalled();
    expect(m.kvs.recordRecurrenceLinks.mock.calls[0][1].map((l) => l.of)).toEqual(['FAC-3', 'FAC-5']);
  });

  it('ignores closed work items, open earlier tickets, fixes closed after the report and unconfirmed loose matches', async () => {
    m.kvs.index = [
      { issueKey: 'FAC-20', attachmentId: '50', role: 'before', dhash: H, status: 'baselined' },
      { issueKey: 'FAC-21', attachmentId: '51', role: 'before', dhash: H, status: 'pass' },
      { issueKey: 'FAC-3', attachmentId: '7', role: 'after', dhash: near, status: 'fail' }, // still open
      { issueKey: 'FAC-4', attachmentId: '8', role: 'after', dhash: near, status: 'closed' }, // closed after FAC-20 was reported
      { issueKey: 'FAC-6', attachmentId: '10', role: 'after', dhash: loose, status: 'pass' }, // loose, no API key
    ];
    m.jira.getIssue.mockImplementation(async (k) => {
      if (k === 'FAC-20') return open('FAC-20');
      if (k === 'FAC-21') return { ...open('FAC-21'), fields: { ...open('FAC-21').fields, status: { statusCategory: { key: 'done' } } } };
      if (k === 'FAC-3') return { fields: { status: { statusCategory: { key: 'indeterminate' } } } };
      if (k === 'FAC-4') return done('2026-12-05T00:00:00.000Z');
      return done();
    });
    m.jira.getState.mockResolvedValue(baselined());
    const r = await sweepRecurrences({ projectKey: 'FAC' });
    expect(r).toEqual({ projectKey: 'FAC', checked: 1, linked: [] });
    expect(m.jira.setState).not.toHaveBeenCalled();
    expect(m.jira.getState).toHaveBeenCalledTimes(1); // FAC-21 is Done: its audit item carries its own
  });

  it('confirms loose matches with the same-place model check when an API key is set', async () => {
    m.claude.hasApiKey.mockReturnValue(true);
    m.claude.callClaude.mockResolvedValue({ samePlace: 'yes', samePlaceConfidence: 90 });
    m.kvs.index = [
      { issueKey: 'FAC-20', attachmentId: '50', role: 'before', dhash: H, status: 'baselined' },
      { issueKey: 'FAC-6', attachmentId: '10', role: 'after', dhash: loose, status: 'closed' },
    ];
    m.jira.getIssue.mockImplementation(async (k) => (k === 'FAC-20' ? open('FAC-20') : done()));
    m.jira.getState.mockResolvedValue(baselined());
    const r = await sweepRecurrences({ projectKey: 'FAC' });
    expect(r.linked).toEqual([{ issueKey: 'FAC-20', of: 'FAC-6', distance: 12, method: 'model' }]);
    expect(m.claude.callClaude).toHaveBeenCalledTimes(1);
  });

  it('re-reads the state right before writing: a pair a live baseline added meanwhile is not re-added or re-announced', async () => {
    m.kvs.index = [
      { issueKey: 'FAC-20', attachmentId: '50', role: 'before', dhash: H, status: 'baselined' },
      { issueKey: 'FAC-3', attachmentId: '7', role: 'after', dhash: near, status: 'closed' },
    ];
    m.jira.getIssue.mockImplementation(async (k) => (k === 'FAC-20' ? open('FAC-20') : done()));
    m.jira.getState.mockResolvedValueOnce(baselined()).mockResolvedValueOnce(baselined([{ issueKey: 'FAC-3', distance: 6 }]));
    const r = await sweepRecurrences({ projectKey: 'FAC' });
    expect(r.linked).toEqual([]);
    expect(m.jira.setState).not.toHaveBeenCalled();
    expect(m.jira.addComment).not.toHaveBeenCalled();
    expect(m.jira.linkIssues).not.toHaveBeenCalled();
  });

  it('never links a BEFORE photo that is the same picture as an earlier AFTER photo, and skips reopened sources', async () => {
    m.kvs.index = [
      { issueKey: 'FAC-20', attachmentId: '50', role: 'before', dhash: H, status: 'baselined' },
      { issueKey: 'FAC-3', attachmentId: '7', role: 'after', dhash: same, status: 'pass' }, // recycled photo
      { issueKey: 'FAC-4', attachmentId: '8', role: 'after', dhash: near, status: 'closed' }, // indexed closed, reopened since
    ];
    m.jira.getIssue.mockImplementation(async (k) => {
      if (k === 'FAC-20') return open('FAC-20');
      if (k === 'FAC-4') return { fields: { status: { statusCategory: { key: 'indeterminate' } }, resolutiondate: null } };
      return done();
    });
    m.jira.getState.mockResolvedValue(baselined());
    const r = await sweepRecurrences({ projectKey: 'FAC' });
    expect(r).toEqual({ projectKey: 'FAC', checked: 1, linked: [] });
    expect(m.jira.setState).not.toHaveBeenCalled();
  });

  it('checks work items whose BEFORE was indexed at close last, so they never crowd out open ones', async () => {
    m.kvs.index = [
      { issueKey: 'FAC-20', attachmentId: '50', role: 'before', dhash: H, status: 'baselined' },
      { issueKey: 'FAC-3', attachmentId: '7', role: 'after', dhash: near, status: 'closed' },
      ...Array.from({ length: 45 }, (_, i) => ({ issueKey: `FAC-${100 + i}`, attachmentId: `b${i}`, role: 'before', dhash: H, status: 'closed' })),
    ];
    m.jira.getIssue.mockImplementation(async (k) => (k === 'FAC-20' ? open('FAC-20') : k === 'FAC-3' ? done() : { ...open(k), fields: { ...open(k).fields, status: { statusCategory: { key: 'done' } } } }));
    m.jira.getState.mockResolvedValue(baselined());
    const r = await sweepRecurrences({ projectKey: 'FAC' });
    expect(r.linked).toEqual([{ issueKey: 'FAC-20', of: 'FAC-3', distance: 6, method: 'hash' }]);
    expect(m.jira.getIssue.mock.calls[0][0]).toBe('FAC-20');
  });

  it('a truncated sweep reports the work items it did not finish', async () => {
    m.kvs.index = [
      { issueKey: 'FAC-20', attachmentId: '50', role: 'before', dhash: H, status: 'baselined' },
      { issueKey: 'FAC-21', attachmentId: '51', role: 'before', dhash: H, status: 'baselined' },
      { issueKey: 'FAC-3', attachmentId: '7', role: 'after', dhash: near, status: 'closed' },
    ];
    const r = await sweepRecurrences({ projectKey: 'FAC', deadline: Date.now() });
    expect(r).toMatchObject({ truncated: true, remaining: ['FAC-21', 'FAC-20'] });
    // Out of time for a model check: the work item is left for the follow-up sweep.
    m.claude.hasApiKey.mockReturnValue(true);
    m.kvs.index = [
      { issueKey: 'FAC-20', attachmentId: '50', role: 'before', dhash: H, status: 'baselined' },
      { issueKey: 'FAC-6', attachmentId: '10', role: 'after', dhash: loose, status: 'closed' },
    ];
    m.jira.getIssue.mockImplementation(async (k) => (k === 'FAC-20' ? open('FAC-20') : done()));
    m.jira.getState.mockResolvedValue(baselined());
    const late = await sweepRecurrences({ projectKey: 'FAC', deadline: Date.now() + 50 * 1000 });
    expect(late).toMatchObject({ checked: 1, linked: [], truncated: true, remaining: ['FAC-20'] });
    expect(m.claude.callClaude).not.toHaveBeenCalled();
  });

  it('does nothing without closed AFTER photos, stops near its deadline and never throws', async () => {
    m.kvs.index = [{ issueKey: 'FAC-20', attachmentId: '50', role: 'before', dhash: H, status: 'baselined' }];
    expect(await sweepRecurrences({ projectKey: 'FAC' })).toEqual({ projectKey: 'FAC', checked: 0, linked: [] });
    expect(m.jira.getIssue).not.toHaveBeenCalled();
    m.kvs.index.push({ issueKey: 'FAC-3', attachmentId: '7', role: 'after', dhash: near, status: 'pass' });
    expect(await sweepRecurrences({ projectKey: 'FAC', deadline: Date.now() })).toMatchObject({ checked: 0, truncated: true });
    m.kvs.listPhotoIndex.mockRejectedValueOnce(new Error('kvs down'));
    expect((await sweepRecurrences({ projectKey: 'FAC' })).error).toBe('kvs down');
    expect((await sweepRecurrences({})).error).toMatch(/projectKey/);
  });
});

describe('historyComment (one builder for the three history announcements)', () => {
  it('drops the "Linked as Relates" line when told the link is not there', async () => {
    const { historyComment } = await import('../src/pipeline/historyComment.js');
    const linked = JSON.stringify(historyComment({ keys: ['FAC-3'], base: 'https://acme.atlassian.net' }));
    const unlinked = JSON.stringify(historyComment({ keys: ['FAC-3'], base: 'https://acme.atlassian.net', linked: false }));
    expect(linked).toContain('Linked as Relates, so the history stays together.');
    expect(unlinked).not.toContain('Linked as Relates');
    expect(unlinked).toContain('This problem came back.');
  });

  it('lists each earlier work item as its own smart link and pluralizes the sentence', async () => {
    const { historyComment } = await import('../src/pipeline/historyComment.js');
    const doc = historyComment({ kind: 'came-back', keys: ['FAC-3', { issueKey: 'FAC-9' }, 'FAC-3'], base: 'https://acme.atlassian.net' });
    const paras = doc.content[0].content;
    expect(paras[1].content[0].text).toBe('The before photo matches the after photos of work items that were closed as fixed.');
    expect(paras.filter((p) => p.content[0].type === 'inlineCard').map((p) => p.content[0].attrs.url)).toEqual([
      'https://acme.atlassian.net/browse/FAC-3',
      'https://acme.atlassian.net/browse/FAC-9',
    ]);
  });

  it('without a site URL writes the keys as text instead of guessing a link', async () => {
    const { historyComment } = await import('../src/pipeline/historyComment.js');
    const doc = historyComment({ kind: 'recycled', keys: ['FAC-3'], base: null });
    expect(JSON.stringify(doc)).not.toContain('inlineCard');
    expect(doc.content[0].content[2]).toEqual({ type: 'paragraph', content: [{ type: 'text', text: 'FAC-3', marks: [{ type: 'strong' }] }] });
    expect(doc.content[0].attrs.panelType).toBe('note');
  });
});
