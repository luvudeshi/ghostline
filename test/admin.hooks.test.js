// Admin settings at their integration points: the workflow gate, the verify / baseline jobs and the
// usage counters, with @forge/kvs mocked as an in-memory store (the settings are read for real).
import { describe, it, expect, vi, beforeEach } from 'vitest';

const db = vi.hoisted(() => ({ kv: new Map(), state: new Map(), jobs: new Map(), kvsDown: false }));

vi.mock('@forge/kvs', () => {
  const query = () => {
    const q = { prefix: '', limit: 10, start: 0 };
    const b = {
      where: (_p, cond) => ((q.prefix = cond.value), b),
      limit: (n) => ((q.limit = n), b),
      cursor: (c) => ((q.start = Number(c)), b),
      getMany: async () => {
        const keys = [...db.kv.keys()].filter((k) => k.startsWith(q.prefix)).sort();
        const page = keys.slice(q.start, q.start + q.limit);
        const next = q.start + q.limit < keys.length ? String(q.start + q.limit) : undefined;
        return { results: page.map((key) => ({ key, value: db.kv.get(key) })), ...(next ? { nextCursor: next } : {}) };
      },
    };
    return b;
  };
  const kvs = {
    get: async (k) => {
      if (db.kvsDown) throw new Error('KVS unavailable');
      return db.kv.get(k);
    },
    set: async (k, v) => void db.kv.set(k, JSON.parse(JSON.stringify(v))),
    delete: async (k) => void db.kv.delete(k),
    query,
  };
  return { kvs, default: kvs, WhereConditions: { beginsWith: (value) => ({ condition: 'BEGINS_WITH', value }) } };
});
vi.mock('../src/pipeline/jira.js', () => ({
  getIssue: vi.fn(),
  getState: vi.fn(async (k) => db.state.get(k) ?? null),
  setState: vi.fn(async (k, patch) => {
    const next = { status: 'none', confidence: null, baseline: null, verdict: null, review: null, recurrenceOf: [], ...(db.state.get(k) || {}), ...patch, updatedAt: 'now' };
    db.state.set(k, next);
    return next;
  }),
  addComment: vi.fn(async () => ({ id: 'c' })),
  linkIssues: vi.fn(async () => {}),
  adfText: vi.fn((p) => ({ type: 'doc', version: 1, content: p })),
  route: (strings, ...values) => strings.reduce((out, str, i) => out + str + (i < values.length ? values[i] : ''), ''),
  // The label was added by an admin: one history entry, and Jira says that account is a project admin.
  requestJiraRaw: vi.fn(async (path, init) =>
    String(path).endsWith('/permissions/check')
      ? { ok: true, json: async () => ({ globalPermissions: ['ADMINISTER'], projectPermissions: [] }) }
      : { ok: true, json: async () => ({ startAt: 0, total: 1, values: [{ author: { accountId: 'acc-admin' }, items: [{ field: 'labels', fieldId: 'labels', fromString: '', toString: 'storm-damage' }] }] }) },
  ),
}));
vi.mock('../src/pipeline/attachments.js', async () => {
  const real = await vi.importActual('../src/pipeline/attachments.js');
  return { ...real, downloadAttachment: vi.fn(async (id) => Buffer.from(`raw-${id}`)) };
});
vi.mock('../src/pipeline/image.js', () => ({
  normalize: vi.fn(async (buf) => ({ buffer: Buffer.from(`norm-${buf}`), width: 800, height: 600, mimeType: 'image/jpeg' })),
}));
vi.mock('../src/pipeline/hash.js', () => ({
  dhash: vi.fn(async (buf) => (String(buf).includes('raw-100') ? '0000000000000000' : 'ffffffffffffffff')),
}));
vi.mock('../src/pipeline/exif.js', () => ({
  readExif: vi.fn(async () => ({ capturedAt: '2026-12-01T10:00:00.000Z', gps: null, make: null, model: null })),
}));
vi.mock('../src/pipeline/analyze.js', () => ({ analyzeBaseline: vi.fn(), verifyFix: vi.fn() }));
vi.mock('../src/pipeline/recurrence.js', () => ({
  findRecurrenceCandidates: vi.fn(async () => []),
  confirmRecurrences: vi.fn(async (c) => c),
  modelSamePlaceConfirmer: vi.fn(() => undefined),
}));
vi.mock('../src/store/kvs.js', () => ({
  indexPhoto: vi.fn(async () => {}),
  listPhotoIndex: vi.fn(async () => []),
  setJob: vi.fn(async (k, v) => void db.jobs.set(k, v)),
  getJob: vi.fn(async (k) => db.jobs.get(k) ?? null),
  projectOf: (k) => String(k).split('-')[0],
}));
vi.mock('../src/store/sql.js', async () => {
  const real = await vi.importActual('../src/store/sql.js');
  return {
    computeCalibration: real.computeCalibration,
    calibration: vi.fn(async () => ({ threshold: 70, agreementRate: null, total: 0 })),
    recentReviews: vi.fn(async () => []),
  };
});
vi.mock('../src/jobs/effects.js', async () => {
  const real = await vi.importActual('../src/jobs/effects.js');
  return { ...real, applyVerdictEffects: vi.fn(async () => ({ actions: [], errors: [] })) };
});

import { getIssue } from '../src/pipeline/jira.js';
import { analyzeBaseline, verifyFix } from '../src/pipeline/analyze.js';
import { findRecurrenceCandidates } from '../src/pipeline/recurrence.js';
import { doneGate } from '../src/validator/doneGate.js';
import { runVerify } from '../src/jobs/verify.js';
import { runBaseline, baselineJob } from '../src/jobs/baseline.js';
import { saveSettings, getUsage, monthKey, incrementUsage, _resetSettingsMemo } from '../src/settings.js';

const REPORTER = 'acc-reporter';
const TECH = 'acc-tech';
function mkIssue({ key = 'FAC-1', labels = [], attachments } = {}) {
  return {
    key,
    fields: {
      summary: 'Oil leak under pump 3',
      created: '2026-12-01T09:00:00.000Z',
      reporter: { accountId: REPORTER },
      assignee: { accountId: TECH },
      project: { key: key.split('-')[0] },
      labels,
      attachment: attachments ?? [
        { id: 100, filename: 'leak.jpg', mimeType: 'image/jpeg', created: '2026-12-01T09:01:00.000Z', author: { accountId: REPORTER } },
        { id: 200, filename: 'ghostline-after-1.jpg', mimeType: 'image/jpeg', created: '2026-12-02T15:00:00.000Z', author: { accountId: TECH } },
      ],
      comment: { comments: [] },
    },
  };
}
const baselineResult = {
  before: { attachmentId: '100', analysedSize: { width: 800, height: 600 } },
  defectLabel: 'oil leak',
  defectDescription: 'Oil pooling under pump 3',
  defectBox: { x1: 1, y1: 1, x2: 50, y2: 50 },
  sceneDescription: 'pump skid',
  model: 'claude-opus-5-5',
  createdAt: 'x',
};
const passVerdict = {
  verdict: 'pass',
  confidence: 90,
  samePlace: 'yes',
  defectResolved: 'yes',
  claimSupported: 'yes',
  reasons: ['dry'],
  flags: [],
  after: { attachmentId: '200' },
  model: 'claude-opus-5-5',
  createdAt: 'y',
};
const shardValues = () => [...db.kv.entries()].filter(([k]) => k.startsWith(`usage:${monthKey()}:`)).map(([, v]) => v);

beforeEach(() => {
  vi.clearAllMocks();
  db.kv.clear();
  db.state.clear();
  db.jobs.clear();
  db.kvsDown = false;
  _resetSettingsMemo();
  delete process.env.GHOSTLINE_MODEL_LIVE;
  delete process.env.GHOSTLINE_MODEL_AUDIT;
  analyzeBaseline.mockResolvedValue(baselineResult);
  verifyFix.mockResolvedValue(passVerdict);
});

describe('doneGate honours the admin settings', () => {
  it('a project outside the enforced list is allowed; an enforced one stays blocked', async () => {
    await saveSettings({ enforcement: { allProjects: false, projects: ['FAC'] } });
    getIssue.mockImplementation(async (k) => mkIssue({ key: k, attachments: [] }));
    expect(await doneGate({ issue: { key: 'OPS-4' } })).toEqual({ result: true });
    expect((await doneGate({ issue: { key: 'FAC-4' } })).result).toBe(false);
  });

  it('a custom exempt label lets the transition through', async () => {
    await saveSettings({ enforcement: { exemptLabel: 'storm-damage' } });
    getIssue.mockResolvedValue({ ...mkIssue({ labels: ['storm-damage'], attachments: [] }), id: '10001' });
    expect(await doneGate({ issue: { key: 'FAC-1' } })).toEqual({ result: true });
  });

  it('when KVS is down the default block is kept (fails closed)', async () => {
    await saveSettings({ enforcement: { allProjects: false, projects: ['FAC'] } });
    _resetSettingsMemo();
    db.kvsDown = true;
    getIssue.mockResolvedValue(mkIssue({ key: 'OPS-4', attachments: [] }));
    expect((await doneGate({ issue: { key: 'OPS-4' } })).result).toBe(false);
  });
});

describe('runVerify uses the admin settings', () => {
  it('passes the chosen model, the forensic thresholds and the admin PASS minimum to verifyFix', async () => {
    await saveSettings({
      thresholds: { passMinConfidence: 84, dhashIdentical: 3, dhashReused: 7, dhashRecurrence: 11, gpsMaxMeters: 120 },
      models: { live: 'claude-haiku-5-5' },
    });
    getIssue.mockResolvedValue(mkIssue());
    const r = await runVerify({ issueKey: 'FAC-1' });
    expect(r.ok).toBe(true);
    const args = verifyFix.mock.calls[0][0];
    expect(args.model).toBe('claude-haiku-5-5');
    expect(args.thresholds).toEqual({ DHASH_IDENTICAL: 3, DHASH_REUSED: 7, DHASH_RECURRENCE_CANDIDATE: 11, GPS_MAX_METERS: 120 });
    expect(args.calibration.threshold).toBe(84);
    // The inline baseline used the same settings model and the admin recurrence distance.
    expect(analyzeBaseline.mock.calls[0][0].model).toBe('claude-haiku-5-5');
    expect(findRecurrenceCandidates).toHaveBeenCalledWith(expect.objectContaining({ maxDistance: 11 }));
  });

  it('keeps the Forge variable model when the admin saved other settings only', async () => {
    process.env.GHOSTLINE_MODEL_LIVE = 'claude-sonnet-5-5';
    await saveSettings({ enforcement: { exemptLabel: 'storm-damage' }, models: { live: null, audit: null } });
    getIssue.mockResolvedValue(mkIssue());
    await runVerify({ issueKey: 'FAC-1' });
    expect(verifyFix.mock.calls[0][0].model).toBe('claude-sonnet-5-5');
  });

  it('a live verification writes one usage shard with the verification and its model calls', async () => {
    getIssue.mockResolvedValue(mkIssue());
    verifyFix.mockImplementation(async () => {
      // What callClaude does per model call (in parallel inside a job).
      await Promise.all([1, 2, 3].map(() => incrementUsage({ model: 'claude-opus-5-5', calls: 1, usage: { input_tokens: 100, output_tokens: 10 } })));
      return passVerdict;
    });
    await runVerify({ issueKey: 'FAC-1' });
    const shards = shardValues();
    expect(shards).toHaveLength(1);
    expect(shards[0]).toMatchObject({ verifications: 1, auditItems: 0, calls: 3, inputTokens: 300, latencySamples: 1 });
  });

  it('an audit-mode run is counted as an audit item, not a live verification', async () => {
    getIssue.mockResolvedValue(mkIssue());
    await runVerify({ issueKey: 'FAC-1', mode: 'audit', auditRunId: 'run-1' });
    const u = await getUsage();
    expect(u.current).toMatchObject({ verifications: 0, auditItems: 1, avgLatencyMs: null });
  });
});

describe('baseline job', () => {
  it('passes the admin recurrence distance to findRecurrenceCandidates', async () => {
    await saveSettings({ thresholds: { dhashRecurrence: 6 } });
    getIssue.mockResolvedValue(mkIssue());
    await runBaseline({ issueKey: 'FAC-1' });
    expect(findRecurrenceCandidates).toHaveBeenCalledWith(expect.objectContaining({ projectKey: 'FAC', maxDistance: 6 }));
  });

  it('uses the contract default when settings are unavailable', async () => {
    db.kvsDown = true;
    getIssue.mockResolvedValue(mkIssue());
    await baselineJob({ body: { issueKey: 'FAC-1' } });
    expect(findRecurrenceCandidates).toHaveBeenCalledWith(expect.objectContaining({ maxDistance: 18 }));
  });
});
