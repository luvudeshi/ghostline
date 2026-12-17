import { describe, it, expect, vi, beforeEach } from 'vitest';

const store = new Map();
vi.mock('@forge/kvs', () => ({
  kvs: {
    get: vi.fn(async (k) => store.get(k)),
    set: vi.fn(async (k, v) => void store.set(k, v)),
    delete: vi.fn(async (k) => void store.delete(k)),
  },
}));
vi.mock('@forge/teamwork-graph', () => ({ graph: { setObjects: vi.fn() } }));
vi.mock('../src/pipeline/jira.js', () => ({
  getIssue: vi.fn(),
  getState: vi.fn(),
  requestJiraRaw: vi.fn(),
  route: (strings, ...vals) => strings.reduce((a, s, i) => a + s + (i < vals.length ? vals[i] : ''), ''),
}));

import { graph } from '@forge/teamwork-graph';
import { getIssue, getState, requestJiraRaw } from '../src/pipeline/jira.js';
import {
  buildEvidenceObject,
  buildEvidenceText,
  baseUrlFromSelf,
  evidenceObjectId,
  publishEvidence,
  sendObjects,
  _resetBaseUrlCache,
} from '../src/graph/publish.js';
import { backfillJql, backfillEvidence, graphStatus, handlePublishEvidenceToGraph } from '../src/graph/backfill.js';
import { onConnectionChange } from '../src/graph/connector.js';
import { CONNECTION_KEY } from '../src/graph/connection.js';

const issue = {
  id: '10042',
  key: 'FAC-12',
  self: 'https://acme.atlassian.net/rest/api/3/issue/10042',
  fields: {
    summary: 'Oil leak under pump 3',
    assignee: { displayName: 'Rita Contractor' },
    created: '2026-12-01T10:00:00.000+0000',
    status: { name: 'Done' },
    project: { key: 'FAC', name: 'Facilities Maintenance' },
  },
};
const mkState = (over = {}) => ({
  status: 'pass',
  confidence: 91,
  baseline: { defectLabel: 'oil leak', defectDescription: 'Oil pooling under the pump base', createdAt: '2026-12-01T10:05:00.000Z' },
  verdict: {
    verdict: 'pass',
    confidence: 91,
    samePlace: 'yes',
    defectResolved: 'yes',
    claimSupported: 'yes',
    reasons: ['Pump base is dry', 'Same pump label visible'],
    flags: [],
    resolutionComment: 'Replaced gasket',
    model: 'claude-opus-5-5',
    createdAt: '2026-12-02T09:00:00.000Z',
    evidenceAttachmentId: '777',
  },
  review: null,
  recurrenceOf: [],
  updatedAt: '2026-12-02T09:00:05.000Z',
  ...over,
});

beforeEach(() => {
  store.clear();
  vi.clearAllMocks();
  _resetBaseUrlCache();
});

describe('buildEvidenceObject', () => {
  it('builds an atlassian:document associated to the work item', () => {
    const o = buildEvidenceObject({ issue, state: mkState(), baseUrl: 'https://acme.atlassian.net', now: 1765000000000 });
    expect(o.schemaVersion).toBe('1.0');
    expect(o.id).toBe('ghostline-evidence-10042');
    expect(o.updateSequenceNumber).toBe(1765000000000);
    expect(o.url).toBe('https://acme.atlassian.net/browse/FAC-12');
    expect(o.displayName).toBe('Proof-of-fix evidence FAC-12 Oil leak under pump 3: Verified fix');
    expect(o.createdAt).toBe('2026-12-01T10:05:00.000Z');
    expect(o.lastUpdatedAt).toBe('2026-12-02T09:00:05.000Z');
    expect(o.permissions).toEqual([{ accessControls: [{ principals: [{ type: 'ATLASSIAN_WORKSPACE' }] }] }]);
    expect(o.associations.set).toEqual([{ associationType: 'issueIdOrKeys', values: ['FAC-12'] }]);
    const doc = o['atlassian:document'];
    expect(doc.type).toEqual({ category: 'DOCUMENT', mimeType: 'text/plain', fileExtension: 'txt' });
    expect(doc.content.mimeType).toBe('text/plain');
    expect(doc.content.text).toContain('VERIFIED FIX');
    expect(doc.labels).toContain('ghostline-pass');
  });

  it('returns null when there is nothing to publish', () => {
    expect(buildEvidenceObject({ issue, state: mkState({ status: 'verifying' }), baseUrl: 'https://x' })).toBeNull();
    expect(buildEvidenceObject({ issue, state: mkState({ verdict: null }), baseUrl: 'https://x' })).toBeNull();
    expect(buildEvidenceObject({ issue, state: null, baseUrl: 'https://x' })).toBeNull();
    expect(buildEvidenceObject({ issue, state: mkState(), baseUrl: null })).toBeNull();
  });

  it('keeps lastUpdatedAt >= createdAt and uses the review time for overrides', () => {
    const o = buildEvidenceObject({
      issue,
      state: mkState({ status: 'override_pass', review: { decision: 'approve', note: 'ok', at: '2026-12-03T00:00:00.000Z' } }),
      baseUrl: 'https://acme.atlassian.net',
    });
    expect(o.lastUpdatedAt).toBe('2026-12-03T00:00:00.000Z');
    expect(o.displayName).toMatch(/approved by reviewer/);
    const weird = buildEvidenceObject({ issue, state: mkState({ updatedAt: '2020-01-01T00:00:00Z' }), baseUrl: 'https://x' });
    expect(Date.parse(weird.lastUpdatedAt)).toBeGreaterThanOrEqual(Date.parse(weird.createdAt));
  });

  it('clips long display names to 255 chars', () => {
    const long = { ...issue, fields: { ...issue.fields, summary: 'x'.repeat(600) } };
    expect(buildEvidenceObject({ issue: long, state: mkState(), baseUrl: 'https://x' }).displayName.length).toBeLessThanOrEqual(255);
  });
});

describe('buildEvidenceText', () => {
  it('summarises the verdict, answers, flags, review and recurrence', () => {
    const t = buildEvidenceText(
      issue,
      mkState({
        status: 'fail',
        verdict: { ...mkState().verdict, verdict: 'fail', defectResolved: 'no', flags: [{ code: 'after_reused_from_other_issue', hard: true, detail: 'matches FAC-3' }] },
        recurrenceOf: [{ issueKey: 'FAC-3', distance: 10 }],
        review: { decision: 'reject', note: 'still dripping', at: '2026-12-03T00:00:00Z' },
      }),
    );
    expect(t).toContain('FIX NOT VERIFIED');
    expect(t).toContain('Is the defect gone? No');
    expect(t).toContain('[hard fail] after_reused_from_other_issue: matches FAC-3');
    expect(t).toContain('Human review: rejected on 2026-12-03');
    expect(t).toContain('previously closed as Done in FAC-3');
    expect(t).toContain('Rita Contractor');
    expect(t).toContain('Replaced gasket');
  });
  it('says no forensic flags were raised when clean', () => {
    expect(buildEvidenceText(issue, mkState())).toContain('none raised');
  });
});

describe('helpers', () => {
  it('derives the site URL from the issue self link', () => {
    expect(baseUrlFromSelf('https://acme.atlassian.net/rest/api/3/issue/1')).toBe('https://acme.atlassian.net');
    expect(baseUrlFromSelf('nope')).toBeNull();
    expect(baseUrlFromSelf(undefined)).toBeNull();
  });
  it('falls back to the key for the object id', () => {
    expect(evidenceObjectId({ key: 'FAC-1' })).toBe('ghostline-evidence-FAC-1');
  });
  it('builds the backfill JQL and rejects bad project keys', () => {
    expect(backfillJql('fac')).toBe('ghostlineStatus in ("pass", "fail", "uncertain", "override_pass", "override_fail") AND project = "FAC" ORDER BY updated DESC');
    expect(backfillJql()).not.toContain('project');
    expect(() => backfillJql('FAC" OR 1=1')).toThrow();
  });
});

describe('sendObjects', () => {
  it('chunks by 100 and counts accepted / rejected', async () => {
    graph.setObjects.mockImplementation(async ({ objects }) => ({
      success: true,
      results: { accepted: objects.slice(1).map((o) => ({ entityId: { id: o.id } })), rejected: [{ entityId: { id: objects[0].id }, errors: [{ message: 'bad' }] }] },
    }));
    const objs = Array.from({ length: 150 }, (_, i) => ({ id: `o${i}` }));
    const r = await sendObjects(objs, 'conn-1');
    expect(graph.setObjects).toHaveBeenCalledTimes(2);
    expect(graph.setObjects.mock.calls[0][0].objects).toHaveLength(100);
    expect(graph.setObjects.mock.calls[0][0].connectionId).toBe('conn-1');
    expect(r.accepted).toBe(148);
    expect(r.rejected).toEqual([{ id: 'o0', error: 'bad' }, { id: 'o100', error: 'bad' }]);
  });
  it('never throws when the SDK throws', async () => {
    graph.setObjects.mockRejectedValue(new Error('boom'));
    expect(await sendObjects([{ id: 'a' }], 'c')).toEqual({ accepted: 0, rejected: [], errors: ['boom'] });
  });
});

describe('publishEvidence', () => {
  it('is a no-op without a connection', async () => {
    expect(await publishEvidence('FAC-12', mkState())).toEqual({ skipped: 'no-connection' });
    expect(graph.setObjects).not.toHaveBeenCalled();
  });

  it('publishes one object and records stats', async () => {
    store.set(CONNECTION_KEY, { connectionId: 'conn-1' });
    getIssue.mockResolvedValue(issue);
    graph.setObjects.mockResolvedValue({ success: true, results: { accepted: [{}], rejected: [] } });
    const r = await publishEvidence('FAC-12', mkState());
    expect(r).toEqual({ ok: true, objectId: 'ghostline-evidence-10042' });
    expect(graph.setObjects.mock.calls[0][0].objects[0].url).toBe('https://acme.atlassian.net/browse/FAC-12');
    expect(store.get('twg:stats').lastIssueKey).toBe('FAC-12');
  });

  it('reads the state when not given and skips non-verdict states', async () => {
    store.set(CONNECTION_KEY, { connectionId: 'conn-1' });
    getState.mockResolvedValue({ status: 'baselined', verdict: null });
    expect(await publishEvidence('FAC-12')).toEqual({ skipped: 'nothing-to-publish' });
  });

  it('returns {error} on SDK failure and on unexpected exceptions', async () => {
    store.set(CONNECTION_KEY, { connectionId: 'conn-1' });
    getIssue.mockResolvedValue(issue);
    graph.setObjects.mockResolvedValue({ success: false, error: 'forbidden' });
    expect(await publishEvidence('FAC-12', mkState())).toEqual({ error: 'forbidden' });
    expect(store.get('twg:stats').lastError).toContain('forbidden');
    getIssue.mockRejectedValue(new Error('jira down'));
    expect(await publishEvidence('FAC-12', mkState())).toEqual({ error: 'jira down' });
  });

  it('falls back to serverInfo for the site URL', async () => {
    store.set(CONNECTION_KEY, { connectionId: 'conn-1' });
    getIssue.mockResolvedValue({ ...issue, self: undefined });
    requestJiraRaw.mockResolvedValue({ ok: true, json: async () => ({ baseUrl: 'https://acme.atlassian.net/' }) });
    graph.setObjects.mockResolvedValue({ success: true, results: { accepted: [{}] } });
    expect((await publishEvidence('FAC-12', mkState())).ok).toBe(true);
    expect(graph.setObjects.mock.calls[0][0].objects[0].url).toBe('https://acme.atlassian.net/browse/FAC-12');
  });
});

describe('backfillEvidence', () => {
  const searchResponse = (issues) => ({ ok: true, json: async () => ({ issues, isLast: true }) });

  it('reports not-connected', async () => {
    const r = await backfillEvidence({ projectKey: 'FAC' });
    expect(r.connected).toBe(false);
    expect(r.error).toMatch(/not connected/);
  });

  it('publishes verdicts found by JQL, using the property from search', async () => {
    store.set(CONNECTION_KEY, { connectionId: 'conn-1' });
    requestJiraRaw.mockResolvedValue(
      searchResponse([
        { ...issue, properties: { ghostline: mkState() } },
        { ...issue, id: '2', key: 'FAC-2', properties: {} },
      ]),
    );
    getState.mockResolvedValue({ status: 'verifying', verdict: null });
    graph.setObjects.mockResolvedValue({ success: true, results: { accepted: [{}], rejected: [] } });
    const r = await backfillEvidence({ projectKey: 'FAC' });
    expect(r).toMatchObject({ ok: true, connected: true, total: 2, published: 1, skipped: 1, failed: 0 });
    const body = JSON.parse(requestJiraRaw.mock.calls[0][1].body);
    expect(body.properties).toEqual(['ghostline']);
    expect(body.jql).toContain('project = "FAC"');
    expect(store.get('twg:stats').lastBackfill.published).toBe(1);
  });

  it('turns search errors into {error}', async () => {
    store.set(CONNECTION_KEY, { connectionId: 'conn-1' });
    requestJiraRaw.mockResolvedValue({ ok: false, status: 400, text: async () => 'bad jql' });
    const r = await backfillEvidence({ projectKey: 'FAC' });
    expect(r.error).toMatch(/400/);
  });

  it('resolver checks project access and validates input', async () => {
    expect((await handlePublishEvidenceToGraph({ payload: {} })).error).toMatch(/project key/);
    const deny = vi.fn(async () => false);
    expect((await handlePublishEvidenceToGraph({ payload: { projectKey: 'FAC' } }, deny)).error).toMatch(/do not have access/);
  });
});

describe('onConnectionChange', () => {
  it('stores the connection on CREATED and backfills', async () => {
    requestJiraRaw.mockResolvedValue({ ok: true, json: async () => ({ issues: [], isLast: true }) });
    const r = await onConnectionChange({ action: 'CREATED', name: 'Ghostline evidence', connectionId: 'conn-9' });
    expect(r.success).toBe(true);
    expect(r.message).toMatch(/published 0 of 0/);
    expect(store.get(CONNECTION_KEY)).toMatchObject({ connectionId: 'conn-9', name: 'Ghostline evidence' });
    expect((await graphStatus()).connected).toBe(true);
  });

  it('clears the connection on DELETED', async () => {
    store.set(CONNECTION_KEY, { connectionId: 'conn-9' });
    expect((await onConnectionChange({ action: 'DELETED', connectionId: 'conn-9' })).success).toBe(true);
    expect(store.has(CONNECTION_KEY)).toBe(false);
  });

  it('keeps a different active connection on DELETED of an old one', async () => {
    store.set(CONNECTION_KEY, { connectionId: 'conn-new' });
    await onConnectionChange({ action: 'DELETED', connectionId: 'conn-old' });
    expect(store.get(CONNECTION_KEY).connectionId).toBe('conn-new');
  });

  it('rejects unknown actions and missing ids without throwing', async () => {
    expect((await onConnectionChange({ action: 'WAT' })).success).toBe(false);
    expect((await onConnectionChange({ action: 'CREATED' })).success).toBe(false);
    expect((await onConnectionChange(undefined)).success).toBe(false);
  });

  it('returns success:false when KVS fails', async () => {
    const { kvs } = await import('@forge/kvs');
    kvs.set.mockRejectedValueOnce(new Error('kvs down'));
    expect(await onConnectionChange({ action: 'UPDATED', connectionId: 'c' })).toEqual({ success: false, message: 'Connection change failed.' });
  });
});
