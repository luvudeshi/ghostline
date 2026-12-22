import { describe, it, expect, vi, beforeEach } from 'vitest';
import { scaled } from './support/timing.js'; // time limits stretch on a busy machine: test/README.md

const store = new Map();
vi.mock('@forge/kvs', () => ({
  kvs: {
    get: vi.fn(async (k) => store.get(k)),
    set: vi.fn(async (k, v) => void store.set(k, v)),
    delete: vi.fn(async (k) => void store.delete(k)),
  },
}));
vi.mock('@forge/teamwork-graph', () => ({ graph: { setObjects: vi.fn(), deleteObjectsByExternalId: vi.fn(async () => ({ success: true })) } }));
vi.mock('../src/pipeline/jira.js', () => ({
  getIssue: vi.fn(),
  getState: vi.fn(),
  requestJiraRaw: vi.fn(),
  route: (strings, ...vals) => strings.reduce((a, s, i) => a + s + (i < vals.length ? vals[i] : ''), ''),
}));

vi.mock('../src/graph/audience.js', () => ({ isProjectOpenToWorkspace: vi.fn(async () => true) }));

import { graph } from '@forge/teamwork-graph';
import { isProjectOpenToWorkspace } from '../src/graph/audience.js';
import { getIssue, getState, requestJiraRaw } from '../src/pipeline/jira.js';
import {
  buildEvidenceObject,
  buildEvidenceText,
  baseUrlFromSelf,
  evidenceObjectId,
  publishEvidence,
  retractEvidence,
  sendObjects,
  rejectedId,
  resolveBaseUrl,
  isSecurityRestricted,
  ISSUE_FIELDS,
  _resetBaseUrlCache,
} from '../src/graph/publish.js';
import { sealOf, graphDigestOf } from '../src/security/stateSeal.js';
import {
  backfillJql,
  backfillEvidence,
  graphStatus,
  handlePublishEvidenceToGraph,
  PUBLISH_ADMIN_ONLY,
  handleGetGraphStatus,
  searchWithState,
  REDACTED_ERROR,
} from '../src/graph/backfill.js';
import { onConnectionChange } from '../src/graph/connector.js';
import { CONNECTION_KEY, STATS_KEY } from '../src/graph/connection.js';

/** Real @forge/teamwork-graph 5.5 RejectedObject shape. */
const rejectedObj = (id, message) => ({ key: { entityType: 'atlassian:document', entityId: { id } }, errors: [{ message, key: 'url' }] });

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
    expect(o.displayName).toBe('Proof-of-fix evidence FAC-12 Oil leak under pump 3: Verified');
    expect(o.description).toBe('Ghostline result for FAC-12: Verified (sure, 91%). The Ghostline Done gate lets this work item move to Done.');
    expect(o.createdAt).toBe('2026-12-01T10:05:00.000Z');
    expect(o.lastUpdatedAt).toBe('2026-12-02T09:00:05.000Z');
    expect(o.permissions).toEqual([{ accessControls: [{ principals: [{ type: 'ATLASSIAN_WORKSPACE' }] }] }]);
    expect(o.associations.set).toEqual([{ associationType: 'issueIdOrKeys', values: ['FAC-12'] }]);
    const doc = o['atlassian:document'];
    expect(doc.type).toEqual({ category: 'DOCUMENT', mimeType: 'text/plain', fileExtension: 'txt' });
    expect(doc.content.mimeType).toBe('text/plain');
    expect(doc.content.text).toContain('Result: Verified (the visual check said Verified, sure, 91%). The Ghostline Done gate lets this work item move to Done.');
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
    expect(o.displayName).toBe('Proof-of-fix evidence FAC-12 Oil leak under pump 3: Approved by a reviewer');
    const weird = buildEvidenceObject({ issue, state: mkState({ updatedAt: '2020-01-01T00:00:00Z' }), baseUrl: 'https://x' });
    expect(Date.parse(weird.lastUpdatedAt)).toBeGreaterThanOrEqual(Date.parse(weird.createdAt));
  });

  it('clips long display names to 255 chars', () => {
    const long = { ...issue, fields: { ...issue.fields, summary: 'x'.repeat(600) } };
    expect(buildEvidenceObject({ issue: long, state: mkState(), baseUrl: 'https://x' }).displayName.length).toBeLessThanOrEqual(255);
  });

  it('never builds an object for a work item under an issue-security level', () => {
    const secret = { ...issue, fields: { ...issue.fields, security: { id: '10000', name: 'Board only' } } };
    expect(isSecurityRestricted(secret)).toBe(true);
    expect(isSecurityRestricted(issue)).toBe(false);
    expect(buildEvidenceObject({ issue: secret, state: mkState(), baseUrl: 'https://acme.atlassian.net' })).toBeNull();
    expect(ISSUE_FIELDS).toContain('security');
  });

  it('never builds an object for a live-check work item (tools/live-check)', () => {
    const lc = { ...issue, fields: { ...issue.fields, labels: ['facilities', 'ghostline-livecheck'] } };
    expect(buildEvidenceObject({ issue: lc, state: mkState(), baseUrl: 'https://acme.atlassian.net' })).toBeNull();
    expect(buildEvidenceObject({ issue: { ...issue, fields: { ...issue.fields, labels: ['facilities'] } }, state: mkState(), baseUrl: 'https://x' })).not.toBeNull();
    expect(ISSUE_FIELDS).toContain('labels');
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
    expect(t).toContain(
      "Result: Not fixed (the visual check said Not fixed, sure, 91%). Where the Ghostline Done gate is on, this work item can't move to Done until a new after photo shows the fix.",
    );
    expect(t).toContain('- Fixed? No');
    expect(t).toContain('- Failed: The after photo is already attached to another work item (matches FAC-3)');
    expect(t).toContain('Reviewer decision: rejected on 2026-12-03');
    expect(t).toContain('Came back: this problem was closed as Done before in FAC-3 (same asset, matched by photo similarity).');
    expect(t).toContain('Rita Contractor');
    expect(t).toContain('Replaced gasket');
  });
  it('#448 an earlier work item stored as restricted is counted in "Came back", never named', () => {
    const cameBack = (recurrenceOf) => buildEvidenceText(issue, mkState({ recurrenceOf })).split('\n').find((l) => l.startsWith('Came back'));
    expect(cameBack([{ issueKey: 'FAC-3', distance: 10 }, { issueKey: 'FAC-5', distance: 4, restricted: true }])).toBe(
      'Came back: this problem was closed as Done before in FAC-3 and another work item (same asset, matched by photo similarity).',
    );
    // #457: named keys keep their commas; the unnamed ones follow after "and".
    expect(cameBack([{ issueKey: 'FAC-3', distance: 10 }, { issueKey: 'FAC-4', distance: 9 }, { issueKey: 'FAC-5', distance: 4, restricted: true }, { issueKey: 'FAC-6', distance: 4, restricted: true }])).toBe(
      'Came back: this problem was closed as Done before in FAC-3, FAC-4 and 2 other work items (same asset, matched by photo similarity).',
    );
    expect(cameBack([{ issueKey: 'FAC-3', distance: 10 }, { issueKey: 'FAC-4', distance: 9 }])).toBe(
      'Came back: this problem was closed as Done before in FAC-3, FAC-4 (same asset, matched by photo similarity).',
    );
    expect(cameBack([{ issueKey: 'FAC-5', distance: 4, restricted: true }, { issueKey: 'FAC-6', distance: 4, restricted: true }])).toBe(
      'Came back: this problem was closed as Done before in 2 other work items (same asset, matched by photo similarity).',
    );
    expect(buildEvidenceText(issue, mkState({ recurrenceOf: [{ issueKey: 'FAC-5', distance: 4, restricted: true }] }))).not.toContain('FAC-5');
    // #457: a match whose security level could not be read when it was stored is counted the same way.
    expect(cameBack([{ issueKey: 'FAC-3', distance: 10 }, { issueKey: 'FAC-5', distance: 4, unchecked: true }])).toBe(
      'Came back: this problem was closed as Done before in FAC-3 and another work item (same asset, matched by photo similarity).',
    );
    expect(buildEvidenceText(issue, mkState({ recurrenceOf: [{ issueKey: 'FAC-5', distance: 4, unchecked: true }] }))).not.toContain('FAC-5');
  });
  it('never claims Done is blocked outright: the gate may be off for the project or workflow', () => {
    for (const status of ['fail', 'uncertain', 'override_fail']) {
      const t = buildEvidenceText(issue, mkState({ status }));
      expect(t, status).not.toMatch(/keeps (this work item|it) out of Done/);
      expect(t, status).not.toMatch(/Done is blocked/);
    }
    expect(buildEvidenceText(issue, mkState({ status: 'override_fail' }))).toContain(
      "A reviewer rejected the fix. Where the Ghostline Done gate is on, this work item can't move to Done until a new after photo shows the fix.",
    );
    expect(buildEvidenceText(issue, mkState({ status: 'uncertain' }))).toContain('Waiting for a reviewer in the Ghostline review queue.');
  });
  it('says no photo check raised anything when clean', () => {
    expect(buildEvidenceText(issue, mkState())).toContain('Photo checks (capture time, reused photo, location): nothing raised.');
  });
});

describe('helpers', () => {
  it('derives the site URL from the issue self link', () => {
    expect(baseUrlFromSelf('https://acme.atlassian.net/rest/api/3/issue/1')).toBe('https://acme.atlassian.net');
    expect(baseUrlFromSelf('nope')).toBeNull();
    expect(baseUrlFromSelf(undefined)).toBeNull();
  });
  it('rejects api.atlassian.com gateway self links (they are not browsable)', () => {
    expect(baseUrlFromSelf('https://api.atlassian.com/ex/jira/0b3a-cloud/rest/api/3/issue/10042')).toBeNull();
  });
  it('prefers context siteUrl, then serverInfo, then a browsable self link', async () => {
    const gateway = { ...issue, self: 'https://api.atlassian.com/ex/jira/0b3a-cloud/rest/api/3/issue/10042' };
    expect(await resolveBaseUrl(gateway, { siteUrl: 'https://ctx.atlassian.net/' })).toBe('https://ctx.atlassian.net');
    requestJiraRaw.mockResolvedValueOnce({ ok: true, json: async () => ({ baseUrl: 'https://acme.atlassian.net' }) });
    expect(await resolveBaseUrl(gateway)).toBe('https://acme.atlassian.net');
    _resetBaseUrlCache();
    requestJiraRaw.mockResolvedValueOnce({ ok: false, status: 500 });
    expect(await resolveBaseUrl(gateway)).toBeNull();
    expect(await resolveBaseUrl(issue)).toBe('https://acme.atlassian.net');
    expect(requestJiraRaw).toHaveBeenCalledTimes(2); // serverInfo failures are not retried for every issue
  });
  it('reads the id of a rejected object from the real SDK shape', () => {
    expect(rejectedId(rejectedObj('ghostline-evidence-1', 'bad url'))).toBe('ghostline-evidence-1');
    expect(rejectedId({ entityId: { id: 'x' } })).toBe('x');
    expect(rejectedId({})).toBe('?');
  });
  it('falls back to the key for the object id', () => {
    expect(evidenceObjectId({ key: 'FAC-1' })).toBe('ghostline-evidence-FAC-1');
  });
  it('builds the backfill JQL and rejects bad project keys', () => {
    expect(backfillJql('fac')).toBe('ghostlineStatus in ("pass", "fail", "uncertain", "override_pass", "override_fail") AND project = "FAC" AND (labels IS EMPTY OR labels NOT IN ("ghostline-livecheck")) ORDER BY updated DESC');
    expect(backfillJql()).not.toContain('project');
    expect(() => backfillJql('FAC" OR 1=1')).toThrow();
  });
});

describe('sendObjects', () => {
  it('chunks by 100 and counts accepted / rejected', async () => {
    graph.setObjects.mockImplementation(async ({ objects }) => ({
      success: true,
      results: { accepted: objects.slice(1).map((o) => ({ entityType: 'atlassian:document', entityId: { id: o.id } })), rejected: [rejectedObj(objects[0].id, 'bad')] },
    }));
    const objs = Array.from({ length: 150 }, (_, i) => ({ id: `o${i}` }));
    const r = await sendObjects(objs, 'conn-1');
    expect(graph.setObjects).toHaveBeenCalledTimes(2);
    expect(graph.setObjects.mock.calls[0][0].objects).toHaveLength(100);
    expect(graph.setObjects.mock.calls[0][0].connectionId).toBe('conn-1');
    expect(r.accepted).toBe(148);
    expect(r.rejected).toEqual([{ id: 'o0', error: 'bad' }, { id: 'o100', error: 'bad' }]);
    expect(r.unsent).toBe(0);
  });
  it('never throws when the SDK throws', async () => {
    graph.setObjects.mockRejectedValue(new Error('boom'));
    expect(await sendObjects([{ id: 'a' }], 'c')).toEqual({ accepted: 0, rejected: [], errors: ['boom'], unsent: 0 });
  });
  it('passes operationType and stops before the deadline instead of overrunning it', async () => {
    graph.setObjects.mockResolvedValue({ success: true, results: { accepted: [] } });
    const objs = Array.from({ length: 250 }, (_, i) => ({ id: `o${i}` }));
    const late = await sendObjects(objs, 'c', { deadline: Date.now() + 500, operationType: 'BACKFILL' });
    expect(graph.setObjects).not.toHaveBeenCalled();
    expect(late.unsent).toBe(250);
    await sendObjects(objs.slice(0, 1), 'c', { operationType: 'BACKFILL' });
    expect(graph.setObjects.mock.calls[0][0].operationType).toBe('BACKFILL');
  });
  it('caps a hanging setObjects call at the remaining budget', async () => {
    graph.setObjects.mockImplementation(() => new Promise(() => {}));
    // On a fake clock: the test waits for whichever timer the code set, and reads how long that timer was.
    // The same check as on the real clock, without 2.3 s of waiting and without depending on the machine.
    vi.useFakeTimers();
    try {
      const t0 = Date.now();
      const sending = sendObjects([{ id: 'a' }], 'c', { deadline: Date.now() + 2300 });
      await vi.advanceTimersToNextTimerAsync();
      const r = await sending;
      expect(Date.now() - t0).toBeLessThan(4000);
      expect(Date.now() - t0).toBe(2300);
      expect(r.errors[0]).toMatch(/timed out/);
    } finally {
      vi.useRealTimers();
    }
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

  it('skips (and removes) evidence for work items under issue security', async () => {
    store.set(CONNECTION_KEY, { connectionId: 'conn-1' });
    getIssue.mockResolvedValue({ ...issue, fields: { ...issue.fields, security: { id: '1', name: 'Legal' } } });
    expect(await publishEvidence('FAC-12', mkState())).toEqual({ skipped: 'issue-security' });
    expect(graph.setObjects).not.toHaveBeenCalled();
    expect(graph.deleteObjectsByExternalId).toHaveBeenCalledWith({ objectType: 'atlassian:document', externalIds: ['ghostline-evidence-10042'], connectionId: 'conn-1' });
  });

  it('skips (and removes) evidence for projects not everyone can browse (#490)', async () => {
    store.set(CONNECTION_KEY, { connectionId: 'conn-1' });
    getIssue.mockResolvedValue(issue);
    isProjectOpenToWorkspace.mockResolvedValueOnce(false);
    expect(await publishEvidence('FAC-12', mkState())).toEqual({ skipped: 'project-restricted' });
    expect(graph.setObjects).not.toHaveBeenCalled();
    expect(graph.deleteObjectsByExternalId).toHaveBeenCalled();
  });

  it('skips (and removes) evidence for live-check work items', async () => {
    store.set(CONNECTION_KEY, { connectionId: 'conn-1' });
    getIssue.mockResolvedValue({ ...issue, fields: { ...issue.fields, labels: ['ghostline-livecheck'] } });
    expect(await publishEvidence('FAC-12', mkState())).toEqual({ skipped: 'livecheck' });
    expect(getIssue).toHaveBeenCalledWith('FAC-12', expect.arrayContaining(['labels']));
    expect(graph.setObjects).not.toHaveBeenCalled();
    expect(graph.deleteObjectsByExternalId).toHaveBeenCalledWith({ objectType: 'atlassian:document', externalIds: ['ghostline-evidence-10042'], connectionId: 'conn-1' });
  });

  it('uses the serverInfo site URL when self is an api.atlassian.com gateway link', async () => {
    store.set(CONNECTION_KEY, { connectionId: 'conn-1' });
    getIssue.mockResolvedValue({ ...issue, self: 'https://api.atlassian.com/ex/jira/0b3a-cloud/rest/api/3/issue/10042' });
    requestJiraRaw.mockResolvedValue({ ok: true, json: async () => ({ baseUrl: 'https://acme.atlassian.net' }) });
    graph.setObjects.mockResolvedValue({ success: true, results: { accepted: [{}] } });
    expect((await publishEvidence('FAC-12', mkState())).ok).toBe(true);
    expect(graph.setObjects.mock.calls[0][0].objects[0].url).toBe('https://acme.atlassian.net/browse/FAC-12');
    expect(graph.setObjects.mock.calls[0][0].operationType).toBe('NORMAL');
  });

  it('honours timeoutMs and returns {error} instead of hanging', async () => {
    store.set(CONNECTION_KEY, { connectionId: 'conn-1' });
    getIssue.mockImplementation(() => new Promise(() => {}));
    const r = await publishEvidence('FAC-12', mkState(), { timeoutMs: 50 });
    expect(r.error).toMatch(/timed out/);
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

describe('retractEvidence (reopen, sample reset)', () => {
  it('does nothing without a connection', async () => {
    expect(await retractEvidence({ id: '10042', key: 'FAC-12' })).toBe(false);
    expect(graph.deleteObjectsByExternalId).not.toHaveBeenCalled();
  });

  it('removes the object named by the numeric id', async () => {
    store.set(CONNECTION_KEY, { connectionId: 'conn-1' });
    expect(await retractEvidence({ id: '10042', key: 'FAC-12' })).toBe(true);
    expect(graph.deleteObjectsByExternalId).toHaveBeenCalledWith({ objectType: 'atlassian:document', externalIds: ['ghostline-evidence-10042'], connectionId: 'conn-1' });
  });

  it('never throws: a failing or hanging delete returns false', async () => {
    store.set(CONNECTION_KEY, { connectionId: 'conn-1' });
    graph.deleteObjectsByExternalId.mockRejectedValueOnce(new Error('graph down'));
    expect(await retractEvidence({ id: '10042', key: 'FAC-12' })).toBe(false);
    graph.deleteObjectsByExternalId.mockImplementationOnce(() => new Promise(() => {}));
    expect(await retractEvidence({ id: '10042', key: 'FAC-12' }, 50)).toBe(false);
  });
});

describe('backfillEvidence', () => {
  const searchResponse = (issues) => ({ ok: true, json: async () => ({ issues, isLast: true }) });
  // Ghostline's own seal of what it wrote (src/security/stateSeal.js): only sealed records are published.
  const seal = (...keys) => keys.forEach((k) => store.set(`seal:${k}`, { ...sealOf(mkState()), graphDigest: graphDigestOf(mkState()), at: '2026-12-01T00:00:00.000Z' }));

  it('reports not-connected', async () => {
    const r = await backfillEvidence({ projectKey: 'FAC' });
    expect(r.connected).toBe(false);
    expect(r.error).toMatch(/not connected/);
  });

  it('publishes verdicts found by JQL, using the property from search', async () => {
    store.set(CONNECTION_KEY, { connectionId: 'conn-1' });
    seal('FAC-12');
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

  it('reports truncated when the search stops with more pages left', async () => {
    store.set(CONNECTION_KEY, { connectionId: 'conn-1' });
    seal('FAC-12');
    requestJiraRaw.mockImplementation(async (path) =>
      String(path).includes('serverInfo')
        ? { ok: true, json: async () => ({ baseUrl: 'https://acme.atlassian.net' }) }
        : { ok: true, json: async () => ({ issues: [{ ...issue, properties: { ghostline: mkState() } }], nextPageToken: 'p2', isLast: false }) },
    );
    graph.setObjects.mockResolvedValue({ success: true, results: { accepted: [{}], rejected: [] } });
    const r = await backfillEvidence({ projectKey: 'FAC', max: 1 });
    expect(r).toMatchObject({ total: 1, published: 1, truncated: true });
    expect(graph.setObjects.mock.calls[0][0].operationType).toBe('BACKFILL');
    expect(store.get(STATS_KEY).lastBackfill.truncated).toBe(true);
  });

  it('a truncated run records resumeOffset and the next run continues after it', async () => {
    store.set(CONNECTION_KEY, { connectionId: 'conn-1' });
    const all = Array.from({ length: 5 }, (_, i) => ({ ...issue, id: `${i}`, key: `FAC-${i}`, properties: { ghostline: mkState() } }));
    seal(...all.map((i) => i.key));
    requestJiraRaw.mockImplementation(async (path, init) => {
      if (String(path).includes('serverInfo')) return { ok: true, json: async () => ({ baseUrl: 'https://acme.atlassian.net' }) };
      const body = JSON.parse(init.body);
      const from = Number(body.nextPageToken || 0);
      const page = all.slice(from, from + 2);
      const next = from + 2 < all.length ? String(from + 2) : undefined;
      return { ok: true, json: async () => ({ issues: page, ...(next ? { nextPageToken: next } : { isLast: true }) }) };
    });
    graph.setObjects.mockImplementation(async ({ objects }) => ({ success: true, results: { accepted: objects.map(() => ({})) } }));

    const first = await backfillEvidence({ projectKey: 'FAC', max: 2 });
    expect(first).toMatchObject({ total: 2, published: 2, truncated: true, resumedFrom: 0 });
    expect(store.get(STATS_KEY).lastBackfill.resumeOffset).toBe(2);

    const second = await backfillEvidence({ projectKey: 'FAC', max: 2 });
    expect(second).toMatchObject({ total: 2, published: 2, truncated: true, resumedFrom: 2 });
    expect(graph.setObjects.mock.calls[1][0].objects.map((o) => o.id)).toEqual(['ghostline-evidence-2', 'ghostline-evidence-3']);

    const third = await backfillEvidence({ projectKey: 'FAC', max: 2 });
    expect(third).toMatchObject({ total: 1, published: 1, truncated: false, resumedFrom: 4 });
    expect(store.get(STATS_KEY).lastBackfill.resumeOffset).toBeUndefined();

    // complete -> the next run starts from the newest again; another scope never resumes
    expect((await backfillEvidence({ projectKey: 'FAC', max: 2 })).resumedFrom).toBe(0);
    expect((await backfillEvidence({ projectKey: 'HSE', max: 2 })).resumedFrom).toBe(0);
  });

  it('security: a record that does not match Ghostline\'s seal is never published (it is user-writable)', async () => {
    store.set(CONNECTION_KEY, { connectionId: 'conn-1' });
    // FAC-12: a hand-written "pass" that Ghostline never recorded. FAC-13: sealed as failed, rewritten to pass.
    store.set('seal:FAC-13', { status: 'fail', afterId: '200', at: '2026-12-01T00:00:00.000Z' });
    requestJiraRaw.mockImplementation(async (path) =>
      String(path).includes('changelog')
        ? { ok: true, json: async () => ({ values: [], total: 0 }) }
        : searchResponse([
            { ...issue, properties: { ghostline: mkState() } },
            { ...issue, id: '10043', key: 'FAC-13', properties: { ghostline: mkState() } },
          ]),
    );
    const r = await backfillEvidence({ projectKey: 'FAC' });
    expect(r).toMatchObject({ total: 2, published: 0, skipped: 2 });
    expect(graph.setObjects).not.toHaveBeenCalled();
  });

  it('security: a sealed record whose quoted text was edited by hand, or sealed before the text was, is never published', async () => {
    store.set(CONNECTION_KEY, { connectionId: 'conn-1' });
    seal('FAC-12', 'FAC-14');
    // FAC-13: sealed before the seal covered the text (no graphDigest).
    store.set('seal:FAC-13', { ...sealOf(mkState()), at: '2026-12-01T00:00:00.000Z' });
    const edited = mkState({ verdict: { ...mkState().verdict, reasons: ['FORGED'] } });
    requestJiraRaw.mockImplementation(async (path) =>
      String(path).includes('serverInfo')
        ? { ok: true, json: async () => ({ baseUrl: 'https://acme.atlassian.net' }) }
        : searchResponse([
            { ...issue, properties: { ghostline: edited } },
            { ...issue, id: '10043', key: 'FAC-13', properties: { ghostline: mkState() } },
            { ...issue, id: '10044', key: 'FAC-14', properties: { ghostline: mkState({ baseline: { ...mkState().baseline, defectDescription: 'FORGED' } }) } },
          ]),
    );
    graph.setObjects.mockResolvedValue({ success: true, results: { accepted: [{}], rejected: [] } });
    const r = await backfillEvidence({ projectKey: 'FAC' });
    expect(r).toMatchObject({ total: 3, published: 0, skipped: 3 });
    expect(graph.setObjects).not.toHaveBeenCalled();
  });

  it('searchWithState returns more=false on the last page', async () => {
    requestJiraRaw.mockResolvedValue(searchResponse([issue]));
    expect(await searchWithState('x')).toEqual({ issues: [issue], more: false });
  });

  it('skips restricted work items during backfill', async () => {
    store.set(CONNECTION_KEY, { connectionId: 'conn-1' });
    requestJiraRaw.mockResolvedValue(searchResponse([{ ...issue, fields: { ...issue.fields, security: { id: '1' } }, properties: { ghostline: mkState() } }]));
    const r = await backfillEvidence({ projectKey: 'FAC' });
    expect(r).toMatchObject({ total: 1, published: 0, restricted: 1 });
    expect(graph.setObjects).not.toHaveBeenCalled();
  });

  it('skips work items of projects not everyone can browse during backfill (#490)', async () => {
    store.set(CONNECTION_KEY, { connectionId: 'conn-1' });
    requestJiraRaw.mockResolvedValue(searchResponse([{ ...issue, properties: { ghostline: mkState() } }]));
    isProjectOpenToWorkspace.mockResolvedValueOnce(false);
    const r = await backfillEvidence({ projectKey: 'FAC' });
    expect(r).toMatchObject({ total: 1, published: 0, restricted: 1 });
    expect(graph.setObjects).not.toHaveBeenCalled();
  });

  it('retracts published evidence when the scheme went from workspace-wide to restricted (#490)', async () => {
    store.set(CONNECTION_KEY, { connectionId: 'conn-1' });
    requestJiraRaw.mockResolvedValue(searchResponse([{ ...issue, properties: { ghostline: mkState() } }, { ...issue, id: '3', key: 'FAC-3', properties: { ghostline: mkState() } }]));
    isProjectOpenToWorkspace.mockClear();
    isProjectOpenToWorkspace.mockResolvedValueOnce(false);
    const r = await backfillEvidence({ projectKey: 'FAC' });
    expect(r).toMatchObject({ total: 2, published: 0, restricted: 2 });
    expect(isProjectOpenToWorkspace).toHaveBeenCalledTimes(1);
    expect(graph.deleteObjectsByExternalId).toHaveBeenCalledTimes(2);
    expect(graph.deleteObjectsByExternalId).toHaveBeenCalledWith({ objectType: 'atlassian:document', externalIds: ['ghostline-evidence-10042'], connectionId: 'conn-1' });
    expect(graph.setObjects).not.toHaveBeenCalled();
  });

  it('reports a failed retraction instead of counting it as restricted (#490)', async () => {
    store.set(CONNECTION_KEY, { connectionId: 'conn-1' });
    requestJiraRaw.mockResolvedValue(searchResponse([{ ...issue, properties: { ghostline: mkState() } }, { ...issue, id: '3', key: 'FAC-3', properties: { ghostline: mkState() } }]));
    isProjectOpenToWorkspace.mockResolvedValueOnce(false);
    graph.deleteObjectsByExternalId.mockResolvedValueOnce({ success: false });
    const r = await backfillEvidence({ projectKey: 'FAC' });
    expect(r).toMatchObject({ ok: false, restricted: 1, retractFailed: 1 });
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).toContain('could not retract');
    expect(store.get('twg:stats').lastBackfill).toMatchObject({ restricted: 1, retractFailed: 1 });
  });

  it('skips live-check work items during backfill', async () => {
    store.set(CONNECTION_KEY, { connectionId: 'conn-1' });
    requestJiraRaw.mockResolvedValue(searchResponse([{ ...issue, fields: { ...issue.fields, labels: ['ghostline-livecheck'] }, properties: { ghostline: mkState() } }]));
    const r = await backfillEvidence({ projectKey: 'FAC' });
    expect(r).toMatchObject({ total: 1, published: 0, skipped: 1 });
    expect(graph.setObjects).not.toHaveBeenCalled();
  });

  it('turns search errors into {error}', async () => {
    store.set(CONNECTION_KEY, { connectionId: 'conn-1' });
    requestJiraRaw.mockResolvedValue({ ok: false, status: 400, text: async () => 'bad jql' });
    const r = await backfillEvidence({ projectKey: 'FAC' });
    expect(r.error).toMatch(/400/);
  });

  it('resolver validates input, then requires a Jira admin who can browse the project', async () => {
    expect((await handlePublishEvidenceToGraph({ payload: {} })).error).toMatch(/project key/);
    // An admin who cannot browse the project.
    const adminOnly = vi.fn(async (_scope, perms) => perms.includes('ADMINISTER'));
    expect((await handlePublishEvidenceToGraph({ payload: { projectKey: 'FAC' } }, adminOnly)).error).toBe("Project FAC wasn't found, or you don't have access to it.");
    expect(adminOnly).toHaveBeenCalledWith({}, ['ADMINISTER']);
    expect(adminOnly).toHaveBeenCalledWith({ projectKey: 'FAC' }, ['BROWSE_PROJECTS']);
  });

  it('resolver refuses a project member who is not a Jira admin: published verdicts are workspace-wide', async () => {
    store.set(CONNECTION_KEY, { connectionId: 'conn-1' });
    const member = vi.fn(async (_scope, perms) => perms.includes('BROWSE_PROJECTS'));
    const r = await handlePublishEvidenceToGraph({ payload: { projectKey: 'FAC' } }, member);
    expect(r).toEqual({ error: PUBLISH_ADMIN_ONLY, code: 'forbidden' });
    expect(r.error).toContain('everyone in this workspace who can see Teamwork Graph objects');
    // Fails closed: no checker, or one that errors, is no admin.
    expect((await handlePublishEvidenceToGraph({ payload: { projectKey: 'FAC' } })).code).toBe('forbidden');
    const broken = vi.fn(async () => {
      throw new Error('network');
    });
    expect((await handlePublishEvidenceToGraph({ payload: { projectKey: 'FAC' } }, broken)).code).toBe('forbidden');
    expect(requestJiraRaw).not.toHaveBeenCalled();
    expect(graph.setObjects).not.toHaveBeenCalled();
  });

  it('resolver lets a Jira admin who can browse the project publish', async () => {
    store.set(CONNECTION_KEY, { connectionId: 'conn-1' });
    requestJiraRaw.mockResolvedValue(searchResponse([]));
    const r = await handlePublishEvidenceToGraph({ payload: { projectKey: 'fac' } }, vi.fn(async () => true));
    expect(r.error).toBeUndefined();
    expect(r).toMatchObject({ total: 0, published: 0 });
  });
});

describe('getGraphStatus permissions', () => {
  beforeEach(() => {
    store.set(CONNECTION_KEY, { connectionId: 'conn-1', name: 'Ghostline' });
    store.set(STATS_KEY, {
      lastPublishedAt: '2026-12-02T00:00:00Z',
      lastIssueKey: 'HR-7',
      lastError: 'HR-7: rejected: bad url',
      lastErrorAt: '2026-12-03T00:00:00Z',
      lastErrorIssueKey: 'HR-7',
      lastErrorProjectKey: 'HR',
      lastBackfill: { projectKey: 'HR', total: 3, published: 3 },
    });
  });

  it('shows everything to Jira admins', async () => {
    const s = await handleGetGraphStatus({}, async (scope, perms) => perms.includes('ADMINISTER'));
    expect(s).toMatchObject({ lastIssueKey: 'HR-7', lastError: 'HR-7: rejected: bad url', canPublish: true });
  });

  it('says whether the caller may publish, with one admin check', async () => {
    const has = vi.fn(async (scope, perms) => perms.includes('BROWSE_PROJECTS'));
    expect((await handleGetGraphStatus({}, has)).canPublish).toBe(false);
    expect(has.mock.calls.filter(([, perms]) => perms.includes('ADMINISTER'))).toHaveLength(1);
    const admin = vi.fn(async (scope, perms) => perms.includes('ADMINISTER'));
    await handleGetGraphStatus({}, admin);
    expect(admin.mock.calls.filter(([, perms]) => perms.includes('ADMINISTER'))).toHaveLength(1);
  });

  it('hides keys and error text from projects the caller cannot browse', async () => {
    const s = await handleGetGraphStatus({}, async () => false);
    expect(s.connected).toBe(true);
    expect(s.lastIssueKey).toBeNull();
    expect(s.lastError).toBe(REDACTED_ERROR);
    expect(s.lastBackfill).toMatchObject({ projectKey: null, published: 3 });
    expect(s).not.toHaveProperty('lastErrorIssueKey');
  });

  it('keeps details the caller can browse, and treats permission errors as no access', async () => {
    const s = await handleGetGraphStatus({}, async (scope) => (scope.issueKey === 'HR-7' ? true : Promise.reject(new Error('x'))));
    expect(s.lastIssueKey).toBe('HR-7');
    expect(s.lastError).toContain('bad url');
    expect(s.lastBackfill.projectKey).toBeNull();
  });
});

describe('onConnectionChange', () => {
  it('stores the connection on CREATED and backfills', async () => {
    requestJiraRaw.mockResolvedValue({ ok: true, json: async () => ({ issues: [], isLast: true }) });
    const r = await onConnectionChange({ action: 'CREATED', name: 'Ghostline evidence', connectionId: 'conn-9' });
    expect(r.success).toBe(true);
    expect(r.message).toMatch(/published 0 of 0/);
    expect(r.message).not.toMatch(/Publish to Teamwork Graph/);
    expect(store.get(CONNECTION_KEY)).toMatchObject({ connectionId: 'conn-9', name: 'Ghostline evidence' });
    expect((await graphStatus()).connected).toBe(true);
  });

  it('words the restricted count as issue security or project permissions (#494)', async () => {
    requestJiraRaw.mockResolvedValue({ ok: true, json: async () => ({ issues: [{ ...issue, properties: { ghostline: mkState() } }], isLast: true }) });
    isProjectOpenToWorkspace.mockResolvedValueOnce(false);
    const r = await onConnectionChange({ action: 'CREATED', connectionId: 'conn-9' });
    expect(r.message).toContain('1 not published: not visible to the whole workspace, by issue security or project permissions');
  });

  it('clears the connection and its stale stats on DELETED', async () => {
    store.set(CONNECTION_KEY, { connectionId: 'conn-9' });
    store.set(STATS_KEY, { lastError: 'old', lastPublishedAt: '2026-01-01T00:00:00Z' });
    expect((await onConnectionChange({ action: 'DELETED', connectionId: 'conn-9' })).success).toBe(true);
    expect(store.has(CONNECTION_KEY)).toBe(false);
    expect(store.has(STATS_KEY)).toBe(false);
  });

  it('keeps a different active connection (and its stats) on DELETED of an old one', async () => {
    store.set(CONNECTION_KEY, { connectionId: 'conn-new' });
    store.set(STATS_KEY, { lastPublishedAt: '2026-01-01T00:00:00Z' });
    await onConnectionChange({ action: 'DELETED', connectionId: 'conn-old' });
    expect(store.get(CONNECTION_KEY).connectionId).toBe('conn-new');
    expect(store.has(STATS_KEY)).toBe(true);
  });

  it('mentions the real audit-page button when the initial backfill is truncated', async () => {
    requestJiraRaw.mockImplementation(async (path) =>
      String(path).includes('serverInfo')
        ? { ok: true, json: async () => ({ baseUrl: 'https://acme.atlassian.net' }) }
        : { ok: true, json: async () => ({ issues: [{ ...issue, properties: { ghostline: mkState() } }], nextPageToken: 'n', isLast: false }) },
    );
    graph.setObjects.mockResolvedValue({ success: true, results: { accepted: [{}] } });
    const r = await onConnectionChange({ action: 'CREATED', connectionId: 'conn-9' });
    // 1 page per call; loop keeps paging until the budget's search share or BACKFILL_MAX ends it.
    expect(r.success).toBe(true);
    expect(r.message).toMatch(/Publish <project> verdicts/);
  }, scaled(60000));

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
