import { describe, it, expect, vi, beforeEach } from 'vitest';

const appRequest = vi.fn();
const userRequest = vi.fn();

vi.mock('@forge/api', async (importOriginal) => {
  const real = await importOriginal();
  const api = { asApp: () => ({ requestJira: appRequest }), asUser: () => ({ requestJira: userRequest }) };
  return { ...real, default: api, route: real.route };
});

const seal = vi.hoisted(() => ({ writeStateSeal: vi.fn(async () => {}) }));
vi.mock('../src/security/stateSeal.js', () => seal);

const jira = await import('../src/pipeline/jira.js');

/** Minimal fetch-like Response. */
function res(status, body = null) {
  const text = body === null ? '' : typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: String(status),
    headers: { get: () => null },
    text: async () => text,
    json: async () => JSON.parse(text),
    arrayBuffer: async () => new TextEncoder().encode(text).buffer,
  };
}
const pathOf = (call) => (typeof call[0] === 'string' ? call[0] : call[0].value);

beforeEach(() => {
  appRequest.mockReset();
  userRequest.mockReset();
  seal.writeStateSeal.mockReset();
  seal.writeStateSeal.mockResolvedValue(undefined);
});

describe('getIssue / getIssueAsUser', () => {
  it('requests the default fields and returns JSON', async () => {
    appRequest.mockResolvedValueOnce(res(200, { key: 'FAC-1', fields: { summary: 'Leak' } }));
    const issue = await jira.getIssue('FAC-1');
    expect(issue.fields.summary).toBe('Leak');
    expect(pathOf(appRequest.mock.calls[0])).toBe(
      '/rest/api/3/issue/FAC-1?fields=summary%2Cdescription%2Creporter%2Cassignee%2Ccreated%2Cresolutiondate%2Cstatus%2Cproject%2Cissuetype%2Clabels%2Cattachment%2Ccomment',
    );
  });

  it('returns null on 404 and throws a JiraError with the Jira message otherwise', async () => {
    appRequest.mockResolvedValueOnce(res(404, { errorMessages: ['Issue does not exist'] }));
    expect(await jira.getIssue('FAC-404')).toBeNull();
    appRequest.mockResolvedValueOnce(res(500, { errorMessages: ['boom'] }));
    await expect(jira.getIssue('FAC-1')).rejects.toMatchObject({ name: 'JiraError', status: 500, message: expect.stringMatching(/boom/) });
  });

  it('getIssueAsUser uses asUser and maps 401/403/404 to null', async () => {
    userRequest.mockResolvedValueOnce(res(200, { key: 'FAC-1' }));
    expect(await jira.getIssueAsUser('FAC-1')).toEqual({ key: 'FAC-1' });
    for (const s of [401, 403, 404]) {
      userRequest.mockResolvedValueOnce(res(s, {}));
      expect(await jira.getIssueAsUser('FAC-1')).toBeNull();
    }
    expect(appRequest).not.toHaveBeenCalled();
  });
});

describe('Jira rate limits (429)', () => {
  const limited = (retryAfter = '0') => ({ ...res(429, { message: 'Rate limit exceeded' }), headers: { get: (h) => (String(h).toLowerCase() === 'retry-after' ? retryAfter : null) } });

  it('waits and retries a read that Jira rate limited', async () => {
    appRequest.mockResolvedValueOnce(limited()).mockResolvedValueOnce(res(200, { key: 'FAC-1', fields: {} }));
    expect(await jira.getIssue('FAC-1')).toEqual({ key: 'FAC-1', fields: {} });
    expect(appRequest).toHaveBeenCalledTimes(2);
  });

  it('retries a write with the same body', async () => {
    appRequest.mockResolvedValueOnce(limited()).mockResolvedValueOnce(res(201, { id: '9' }));
    expect(await jira.addComment('FAC-1', jira.adfText(['hi']))).toEqual({ id: '9' });
    expect(appRequest).toHaveBeenCalledTimes(2);
    expect(appRequest.mock.calls[1][1].body).toBe(appRequest.mock.calls[0][1].body);
  });

  it('gives up with a 429 JiraError after two retries', async () => {
    appRequest.mockResolvedValue(limited());
    await expect(jira.getIssue('FAC-1')).rejects.toMatchObject({ name: 'JiraError', status: 429 });
    expect(appRequest).toHaveBeenCalledTimes(3);
  });

  it('requestJiraRaw (attachments, history, search) is retried too', async () => {
    appRequest.mockResolvedValueOnce(limited()).mockResolvedValueOnce(res(200, 'bytes'));
    const r = await jira.requestJiraRaw('/rest/api/3/attachment/content/1', {});
    expect(r.status).toBe(200);
    expect(appRequest).toHaveBeenCalledTimes(2);
  });

  it('retryAfterMs: honours Retry-After seconds (capped), else backs off', () => {
    const h = (v) => ({ headers: { get: () => v } });
    expect(jira.retryAfterMs(h('2'), 0)).toBe(2000);
    expect(jira.retryAfterMs(h('600'), 0)).toBe(3000);
    expect(jira.retryAfterMs(h(null), 0)).toBe(1000);
    expect(jira.retryAfterMs(h('Wed, 21 Oct 2026 07:28:00 GMT'), 1)).toBe(2000);
  });
});

describe('getState / setState', () => {
  it('reads the ghostline property value, null when absent', async () => {
    appRequest.mockResolvedValueOnce(res(200, { key: 'ghostline', value: { status: 'pass' } }));
    expect(await jira.getState('FAC-1')).toEqual({ status: 'pass' });
    expect(pathOf(appRequest.mock.calls[0])).toBe('/rest/api/3/issue/FAC-1/properties/ghostline');
    appRequest.mockResolvedValueOnce(res(404));
    expect(await jira.getState('FAC-1')).toBeNull();
  });

  it('merges the patch into existing state and stamps updatedAt', async () => {
    appRequest
      .mockResolvedValueOnce(res(200, { value: { status: 'baselined', confidence: null, baseline: { defectLabel: 'leak' }, recurrenceOf: [] } }))
      .mockResolvedValueOnce(res(200));
    const next = await jira.setState('FAC-1', { status: 'verifying' });
    expect(next).toMatchObject({ status: 'verifying', baseline: { defectLabel: 'leak' }, verdict: null, review: null });
    expect(Date.parse(next.updatedAt)).toBeGreaterThan(0);
    const [, init] = appRequest.mock.calls[1];
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body)).toEqual(next);
  });

  it('seals every state it writes', async () => {
    appRequest.mockResolvedValueOnce(res(404)).mockResolvedValueOnce(res(200));
    const next = await jira.setState('FAC-3', { status: 'pass' });
    expect(seal.writeStateSeal).toHaveBeenCalledTimes(1);
    expect(seal.writeStateSeal).toHaveBeenCalledWith('FAC-3', next);
  });

  it('retries a failed seal write once, so a passing fix is not left blocked at Done', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      seal.writeStateSeal.mockRejectedValueOnce(new Error('kvs blip'));
      appRequest.mockResolvedValueOnce(res(404)).mockResolvedValueOnce(res(200));
      const next = await jira.setState('FAC-3', { status: 'pass' });
      expect(seal.writeStateSeal).toHaveBeenCalledTimes(2);
      expect(seal.writeStateSeal).toHaveBeenLastCalledWith('FAC-3', next);
      expect(warn).not.toHaveBeenCalled();

      // Both attempts fail: the write still succeeds (the gate fails closed) and the failure is logged once.
      seal.writeStateSeal.mockReset();
      seal.writeStateSeal.mockRejectedValue(new Error('kvs down'));
      appRequest.mockResolvedValueOnce(res(404)).mockResolvedValueOnce(res(200));
      await expect(jira.setState('FAC-3', { status: 'pass' })).resolves.toMatchObject({ status: 'pass' });
      expect(seal.writeStateSeal).toHaveBeenCalledTimes(2);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toMatch(/could not seal the state of FAC-3/);
    } finally {
      warn.mockRestore();
    }
  });

  it('#366 onlyIf is decided on the read the write merges into: false writes nothing and seals nothing', async () => {
    const stored = { status: 'fail', verdict: { verdict: 'fail', createdAt: '2026-12-20T10:00:05.000Z' } };
    appRequest.mockResolvedValueOnce(res(200, { value: stored }));
    const seen = [];
    const skipped = await jira.setState('FAC-1', { verdict: { verdict: 'pass' } }, { onlyIf: (current) => (seen.push(current), false) });
    expect(skipped).toBeNull();
    expect(seen).toEqual([stored]); // what Jira holds now, not what the caller remembered
    expect(appRequest).toHaveBeenCalledTimes(1); // the read only: no PUT
    expect(seal.writeStateSeal).not.toHaveBeenCalled();

    // true: the usual merge, write and seal.
    appRequest.mockResolvedValueOnce(res(200, { value: stored })).mockResolvedValueOnce(res(200));
    const next = await jira.setState('FAC-1', { confidence: 91 }, { onlyIf: () => true });
    expect(next).toMatchObject({ status: 'fail', confidence: 91, verdict: stored.verdict });
    expect(appRequest.mock.calls[2][1].method).toBe('PUT');
    expect(seal.writeStateSeal).toHaveBeenCalledWith('FAC-1', next);
  });

  it('starts from an empty state and refuses values over 32 KB', async () => {
    appRequest.mockResolvedValueOnce(res(404)).mockResolvedValueOnce(res(200));
    const next = await jira.setState('FAC-2', { status: 'none' });
    expect(next).toMatchObject({ status: 'none', confidence: null, baseline: null, recurrenceOf: [] });
    appRequest.mockResolvedValueOnce(res(404));
    await expect(jira.setState('FAC-2', { blob: 'x'.repeat(40000) })).rejects.toThrow(/Jira allows/);
  });
});

describe('comments, labels, links', () => {
  it('addComment posts ADF and returns the id', async () => {
    appRequest.mockResolvedValueOnce(res(201, { id: '10001' }));
    const doc = jira.adfText(['Hello']);
    expect(await jira.addComment('FAC-1', doc)).toEqual({ id: '10001' });
    expect(JSON.parse(appRequest.mock.calls[0][1].body)).toEqual({ body: doc });
  });

  it('addComment marks an internal note with the Jira Service Management comment property, and only when asked', async () => {
    appRequest.mockResolvedValue(res(201, { id: '10002' }));
    const doc = jira.adfText(['Evidence']);
    expect(await jira.addComment('SUP-4', doc, { internal: true })).toEqual({ id: '10002' });
    expect(pathOf(appRequest.mock.calls[0])).toBe('/rest/api/3/issue/SUP-4/comment');
    expect(JSON.parse(appRequest.mock.calls[0][1].body)).toEqual({
      body: doc,
      properties: [{ key: 'sd.public.comment', value: { internal: true } }],
    });
    // Public by default, and with internal: false or an empty options object: the body alone, as before.
    await jira.addComment('SUP-4', doc, { internal: false });
    await jira.addComment('SUP-4', doc, {});
    expect(JSON.parse(appRequest.mock.calls[1][1].body)).toEqual({ body: doc });
    expect(JSON.parse(appRequest.mock.calls[2][1].body)).toEqual({ body: doc });
  });

  it('addLabels / removeLabels send update ops and sanitise label text', async () => {
    appRequest.mockResolvedValue(res(204));
    await jira.addLabels('FAC-1', ['ghostline-pass', 'needs review', 'ghostline-pass', '']);
    expect(JSON.parse(appRequest.mock.calls[0][1].body)).toEqual({
      update: { labels: [{ add: 'ghostline-pass' }, { add: 'needs-review' }] },
    });
    await jira.removeLabels('FAC-1', ['ghostline-fail']);
    expect(JSON.parse(appRequest.mock.calls[1][1].body)).toEqual({ update: { labels: [{ remove: 'ghostline-fail' }] } });
    await jira.addLabels('FAC-1', []);
    expect(appRequest).toHaveBeenCalledTimes(2);
  });

  it('retries a label edit without notifyUsers when the app may not suppress notifications', async () => {
    appRequest.mockResolvedValueOnce(res(400, { errorMessages: ['notifyUsers not allowed'] })).mockResolvedValueOnce(res(204));
    await jira.addLabels('FAC-1', ['x']);
    expect(pathOf(appRequest.mock.calls[0])).toMatch(/notifyUsers=false/);
    expect(pathOf(appRequest.mock.calls[1])).toBe('/rest/api/3/issue/FAC-1');
  });

  it('linkIssues posts an issue link', async () => {
    appRequest.mockResolvedValueOnce(res(201));
    await jira.linkIssues('FAC-2', 'FAC-1', 'Relates');
    expect(JSON.parse(appRequest.mock.calls[0][1].body)).toEqual({
      type: { name: 'Relates' },
      inwardIssue: { key: 'FAC-2' },
      outwardIssue: { key: 'FAC-1' },
    });
  });
});

describe('transitionToDone', () => {
  it('uses the transition into the done status category', async () => {
    appRequest
      .mockResolvedValueOnce(
        res(200, {
          transitions: [
            { id: '11', to: { statusCategory: { key: 'indeterminate' } } },
            { id: '31', to: { statusCategory: { key: 'done' } } },
          ],
        }),
      )
      .mockResolvedValueOnce(res(204));
    expect(await jira.transitionToDone('FAC-1')).toEqual({ ok: true });
    expect(JSON.parse(appRequest.mock.calls[1][1].body)).toEqual({ transition: { id: '31' } });
  });

  it('sends the resolution when the Done transition screen has the field (company-managed Done screen)', async () => {
    appRequest
      .mockResolvedValueOnce(
        res(200, {
          transitions: [
            {
              id: '31',
              to: { statusCategory: { key: 'done' } },
              fields: { resolution: { required: true, allowedValues: [{ id: '10001', name: "Won't Do" }, { id: '10000', name: 'Done' }] } },
            },
          ],
        }),
      )
      .mockResolvedValueOnce(res(204));
    expect(await jira.transitionToDone('GHST-1')).toEqual({ ok: true });
    expect(appRequest.mock.calls[0][0].value_).toContain('expand=transitions.fields');
    expect(JSON.parse(appRequest.mock.calls[1][1].body)).toEqual({ transition: { id: '31' }, fields: { resolution: { id: '10000' } } });
  });

  it('returns {ok:false} with the validator message instead of throwing', async () => {
    appRequest
      .mockResolvedValueOnce(res(200, { transitions: [{ id: '31', to: { statusCategory: { key: 'done' } } }] }))
      .mockResolvedValueOnce(res(400, { errorMessages: ['Ghostline: proof-of-fix photo has not passed'] }));
    expect(await jira.transitionToDone('FAC-1')).toEqual({ ok: false, error: 'Ghostline: proof-of-fix photo has not passed' });

    appRequest.mockResolvedValueOnce(res(200, { transitions: [] }));
    expect((await jira.transitionToDone('FAC-1')).ok).toBe(false);

    appRequest.mockRejectedValueOnce(new Error('network down'));
    expect(await jira.transitionToDone('FAC-1')).toEqual({ ok: false, error: 'network down' });
  });
});

describe('searchJql', () => {
  it('follows nextPageToken and stops at maxResults', async () => {
    const page = (n, start) => Array.from({ length: n }, (_, i) => ({ key: `FAC-${start + i}` }));
    appRequest
      .mockResolvedValueOnce(res(200, { issues: page(100, 0), nextPageToken: 't1' }))
      .mockResolvedValueOnce(res(200, { issues: page(100, 100), nextPageToken: 't2' }))
      .mockResolvedValueOnce(res(200, { issues: page(50, 200), isLast: true }));
    const out = await jira.searchJql('project = FAC', ['summary'], 1000);
    expect(out).toHaveLength(250);
    expect(appRequest).toHaveBeenCalledTimes(3);
    const bodies = appRequest.mock.calls.map((c) => JSON.parse(c[1].body));
    expect(bodies[0]).toEqual({ jql: 'project = FAC', fields: ['summary'], maxResults: 100 });
    expect(bodies[1].nextPageToken).toBe('t1');
    expect(pathOf(appRequest.mock.calls[0])).toBe('/rest/api/3/search/jql');
  });

  it('caps at the requested size and at 1000', async () => {
    appRequest.mockResolvedValue(res(200, { issues: Array.from({ length: 100 }, (_, i) => ({ key: `K-${i}` })), nextPageToken: 'more' }));
    expect(await jira.searchJql('x', [], 30)).toHaveLength(30);
    expect(JSON.parse(appRequest.mock.calls[0][1].body).maxResults).toBe(30);
    appRequest.mockClear();
    expect(await jira.searchJql('x', [], 5000)).toHaveLength(1000);
    expect(appRequest).toHaveBeenCalledTimes(10);
  });
});

describe('adfText', () => {
  it('builds paragraphs with optional marks and skips empties', () => {
    expect(jira.adfText(['One', [{ text: 'Bold', bold: true }, ' plain'], '', null])).toEqual({
      type: 'doc',
      version: 1,
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'One' }] },
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Bold', marks: [{ type: 'strong' }] },
            { type: 'text', text: ' plain' },
          ],
        },
      ],
    });
  });
});
