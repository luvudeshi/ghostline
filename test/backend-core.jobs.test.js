import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';

const db = vi.hoisted(() => ({ state: new Map(), jobs: new Map(), index: [] }));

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
}));
vi.mock('../src/graph/publish.js', () => ({ resolveBaseUrl: vi.fn(async () => 'https://acme.atlassian.net') }));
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
vi.mock('../src/pipeline/analyze.js', () => ({
  analyzeBaseline: vi.fn(),
  verifyFix: vi.fn(),
}));
vi.mock('../src/pipeline/recurrence.js', () => ({
  findRecurrenceCandidates: vi.fn(async () => []),
  confirmRecurrences: vi.fn(async (c) => c.filter((x) => x.distance > 4 && x.distance <= 8)),
  modelSamePlaceConfirmer: vi.fn(() => undefined),
  recycledBeforeMatches: vi.fn((c, ok = []) => c.filter((x) => x.distance <= 4 && !ok.some((o) => o.issueKey === x.issueKey))),
  baselineShowsDefect: vi.fn(() => false),
}));
vi.mock('../src/store/kvs.js', () => ({
  indexPhoto: vi.fn(async () => {}),
  listPhotoIndex: vi.fn(async () => db.index),
  setJob: vi.fn(async (k, v) => void db.jobs.set(k, v)),
  getJob: vi.fn(async (k) => db.jobs.get(k) ?? null),
  projectOf: (k) => String(k).split('-')[0],
}));
vi.mock('../src/store/guide.js', () => ({ recordLiveVerdict: vi.fn(async () => null) }));
vi.mock('../src/store/sql.js', () => ({
  calibration: vi.fn(async () => ({ threshold: 77, agreementRate: 0.6, total: 5 })),
  recentReviews: vi.fn(async () => [{ defectLabel: 'leak', modelVerdict: 'pass', decision: 'reject', note: 'still dripping', issueKey: 'FAC-0' }]),
}));
vi.mock('../src/jobs/effects.js', async () => {
  const real = await vi.importActual('../src/jobs/effects.js');
  return { ...real, applyVerdictEffects: vi.fn(async () => ({ actions: ['comment'], errors: [], evidenceAttachmentId: '999' })) };
});

import { getIssue, setState, addComment, linkIssues } from '../src/pipeline/jira.js';
import { analyzeBaseline, verifyFix } from '../src/pipeline/analyze.js';
import { findRecurrenceCandidates, confirmRecurrences } from '../src/pipeline/recurrence.js';
import { timeLeftMs, withDeadline } from '../src/pipeline/claude.js';
import { indexPhoto, setJob } from '../src/store/kvs.js';
import { calibration } from '../src/store/sql.js';
import { recordLiveVerdict } from '../src/store/guide.js';
import { LIVECHECK_LABEL } from '../src/contracts.js';
import { applyVerdictEffects } from '../src/jobs/effects.js';
import { runBaseline, baselineJob, buildPhotoRef, mergePhotoRef, BASELINE_BUDGET_MS, RECURRENCE_RESERVE_MS } from '../src/jobs/baseline.js';
import { runVerify, verifyJob, pickResolutionComment, adfToText, loadCalibration, modelFor, captureInfoFor } from '../src/jobs/verify.js';

const REPORTER = 'acc-reporter';
const TECH = 'acc-tech';
const adf = (t) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }] });
function mkIssue({ attachments, comments = [] } = {}) {
  return {
    key: 'FAC-1',
    fields: {
      summary: 'Oil leak under pump 3',
      created: '2026-12-01T09:00:00.000Z',
      reporter: { accountId: REPORTER },
      assignee: { accountId: TECH },
      project: { key: 'FAC' },
      attachment: attachments ?? [
        { id: 100, filename: 'leak.jpg', mimeType: 'image/jpeg', created: '2026-12-01T09:01:00.000Z', author: { accountId: REPORTER } },
        { id: 200, filename: 'ghostline-after-1.jpg', mimeType: 'image/jpeg', created: '2026-12-02T15:00:00.000Z', author: { accountId: TECH } },
      ],
      comment: { comments },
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
  afterRegionBox: null,
  remainingDefectBox: null,
  after: { attachmentId: '200' },
  resolutionComment: null,
  model: 'claude-opus-5-5',
  createdAt: 'y',
};

beforeEach(() => {
  vi.clearAllMocks();
  db.state.clear();
  db.jobs.clear();
  db.index = [];
  analyzeBaseline.mockResolvedValue(baselineResult);
  verifyFix.mockResolvedValue(passVerdict);
});

describe('helpers', () => {
  it('buildPhotoRef hashes the normalized image and reads EXIF from the original', async () => {
    const { ref, image } = await buildPhotoRef({ id: '100', filename: 'a.jpg', mimeType: 'image/jpeg', created: 'c', authorAccountId: REPORTER });
    expect(ref).toEqual({
      attachmentId: '100',
      filename: 'a.jpg',
      mimeType: 'image/jpeg',
      created: 'c',
      authorAccountId: REPORTER,
      capturedAt: '2026-12-01T10:00:00.000Z',
      capturedAtZoned: false,
      gps: null,
      dhash: '0000000000000000',
      analysedSize: { width: 800, height: 600 },
    });
    expect(image.width).toBe(800);
  });

  it('mergePhotoRef keeps our dhash', () => {
    expect(mergePhotoRef({ dhash: 'a', x: 1 }, { dhash: 'b', x: 2, y: null })).toEqual({ dhash: 'a', x: 2 });
  });

  it('adfToText and resolution comment selection', () => {
    expect(adfToText(adf('hello'))).toBe('hello\n');
    const issue = mkIssue({
      comments: [
        { body: adf('Any update?'), author: { accountId: REPORTER }, created: '2026-12-02T10:00:00Z' },
        { body: adf('Replaced the gasket and cleaned the base.'), author: { accountId: TECH }, created: '2026-12-02T11:00:00Z' },
        { body: adf('thanks'), author: { accountId: REPORTER }, created: '2026-12-02T12:00:00Z' },
        { body: adf('Ghostline: verified fix'), author: { accountId: 'app', accountType: 'app' }, created: '2026-12-02T13:00:00Z' },
      ],
    });
    expect(pickResolutionComment(issue)).toBe('Replaced the gasket and cleaned the base.');
    const noTech = mkIssue({ comments: [{ body: adf('first'), author: { accountId: 'x' }, created: '1' }, { body: adf('second'), author: { accountId: 'y' }, created: '2' }] });
    expect(pickResolutionComment(noTech)).toBe('second');
    expect(pickResolutionComment(mkIssue())).toBeNull();
  });

  it('loadCalibration maps reviews to exemplars and degrades on SQL errors', async () => {
    expect(await loadCalibration('FAC')).toEqual({ threshold: 77, exemplars: [{ defectLabel: 'leak', modelVerdict: 'pass', decision: 'reject', note: 'still dripping' }] });
    calibration.mockRejectedValueOnce(new Error('sql down'));
    expect(await loadCalibration('FAC')).toEqual({ threshold: 70, exemplars: [] });
  });

  it('modelFor honours Forge variables', () => {
    expect(modelFor('live')).toBe('claude-opus-5-5');
    process.env.GHOSTLINE_MODEL_AUDIT = 'claude-haiku-x';
    expect(modelFor('audit')).toBe('claude-haiku-x');
    delete process.env.GHOSTLINE_MODEL_AUDIT;
  });
});

describe('runBaseline', () => {
  it('analyses the before photo, indexes it and sets status baselined', async () => {
    getIssue.mockResolvedValue(mkIssue());
    const r = await baselineJob({ body: { issueKey: 'FAC-1' } });
    expect(r.ok).toBe(true);
    expect(analyzeBaseline).toHaveBeenCalledWith(expect.objectContaining({ beforeMeta: expect.objectContaining({ id: '100' }), beforeRef: expect.objectContaining({ dhash: '0000000000000000' }), model: 'claude-opus-5-5' }));
    expect(indexPhoto).toHaveBeenCalledWith(expect.objectContaining({ projectKey: 'FAC', issueKey: 'FAC-1', attachmentId: '100', role: 'before', dhash: '0000000000000000', status: 'baselined' }));
    const st = db.state.get('FAC-1');
    expect(st.status).toBe('baselined');
    expect(st.baseline.before.dhash).toBe('0000000000000000');
    expect(st.baseline.before.capturedAt).toBe('2026-12-01T10:00:00.000Z');
    expect(db.jobs.get('FAC-1').state).toBe('done');
  });

  it('records hash-level recurrences, comments and links them', async () => {
    getIssue.mockResolvedValue(mkIssue());
    findRecurrenceCandidates.mockResolvedValueOnce([
      { issueKey: 'FAC-0', attachmentId: '5', distance: 6 },
      { issueKey: 'FAC-9', attachmentId: '6', distance: 15 },
    ]);
    const r = await runBaseline({ issueKey: 'FAC-1' });
    expect(r.recurrenceOf).toEqual([{ issueKey: 'FAC-0', distance: 6 }]);
    expect(db.state.get('FAC-1').recurrenceOf).toEqual([{ issueKey: 'FAC-0', distance: 6 }]);
    expect(addComment).toHaveBeenCalledTimes(1);
    expect(linkIssues).toHaveBeenCalledWith('FAC-1', 'FAC-0', 'Relates');
    // Linked first, then the history comment that says so.
    expect(linkIssues.mock.invocationCallOrder[0]).toBeLessThan(addComment.mock.invocationCallOrder[0]);
    // History, not a verdict: a note panel with a smart link to the earlier work item.
    const body = addComment.mock.calls[0][1];
    expect(body.content).toHaveLength(1);
    expect(body.content[0]).toMatchObject({ type: 'panel', attrs: { panelType: 'note' } });
    const paras = body.content[0].content;
    expect(paras[0].content[0]).toEqual({ type: 'text', text: 'This problem came back.', marks: [{ type: 'strong' }] });
    expect(paras[1].content[0].text).toBe('The before photo matches the after photo of a work item that was closed as fixed.');
    expect(paras[2].content).toEqual([{ type: 'inlineCard', attrs: { url: 'https://acme.atlassian.net/browse/FAC-0' } }]);
    expect(paras[3].content[0]).toEqual({ type: 'text', text: 'Linked as Relates, so the history stays together.', marks: [{ type: 'textColor', attrs: { color: '#626f86' } }] });
    // The search is told when this work item was reported (no extra Jira lookup).
    expect(findRecurrenceCandidates).toHaveBeenCalledWith(expect.objectContaining({ reportedAt: '2026-12-01T09:00:00.000Z' }));
  });

  it('a before photo that is the same picture as an earlier fix photo is a warning, never a recurrence link', async () => {
    getIssue.mockResolvedValue(mkIssue());
    findRecurrenceCandidates.mockResolvedValueOnce([{ issueKey: 'FAC-0', attachmentId: '5', distance: 2 }]);
    const r = await runBaseline({ issueKey: 'FAC-1' });
    expect(r.recurrenceOf).toEqual([]);
    expect(linkIssues).not.toHaveBeenCalled();
    expect(addComment).toHaveBeenCalledTimes(1);
    const panel = addComment.mock.calls[0][1].content[0];
    expect(panel).toMatchObject({ type: 'panel', attrs: { panelType: 'note' } });
    expect(panel.content[0].content[0]).toEqual({ type: 'text', text: 'This before photo was used before.', marks: [{ type: 'strong' }] });
    expect(panel.content).toContainEqual({ type: 'paragraph', content: [{ type: 'inlineCard', attrs: { url: 'https://acme.atlassian.net/browse/FAC-0' } }] });
    expect(JSON.stringify(panel)).not.toContain('Linked as Relates'); // a warning is never linked
  });

  // #279: both baseline comments are for the team. The project type comes from the issue the job already holds.
  const inProjectType = (projectTypeKey) => {
    const issue = mkIssue();
    issue.fields.project = { key: 'FAC', projectTypeKey };
    return issue;
  };
  it.each([
    ['came back', 6, 'This problem came back.'],
    ['before photo used before', 2, 'This before photo was used before.'],
  ])('#279 the "%s" comment is an internal note on a service project and unchanged on a software one', async (_name, distance, heading) => {
    getIssue.mockResolvedValue(inProjectType('service_desk'));
    findRecurrenceCandidates.mockResolvedValueOnce([{ issueKey: 'FAC-0', attachmentId: '5', distance }]);
    await runBaseline({ issueKey: 'FAC-1' });
    expect(addComment).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(addComment.mock.calls[0][1])).toContain(heading);
    expect(addComment.mock.calls[0][2]).toEqual({ internal: true });
    // The type was on the issue the job read for the baseline: no read for the project alone.
    expect(getIssue).not.toHaveBeenCalledWith('FAC-1', ['project']);

    addComment.mockClear();
    db.state.delete('FAC-1');
    getIssue.mockResolvedValue(inProjectType('software'));
    findRecurrenceCandidates.mockResolvedValueOnce([{ issueKey: 'FAC-0', attachmentId: '5', distance }]);
    await runBaseline({ issueKey: 'FAC-1' });
    expect(addComment).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(addComment.mock.calls[0][1])).toContain(heading);
    expect(addComment.mock.calls[0]).toHaveLength(2);
  });

  // #448: FAC-0 sits behind an issue security level FAC-1 doesn't share.
  const withRestricted = (...restricted) => async (key) => (restricted.includes(key) ? { key, fields: { security: { id: '10000', name: 'Restricted' } } } : mkIssue());

  it('#448 a recurrence of a restricted work item is stored as restricted, linked, and not named in the comment', async () => {
    getIssue.mockImplementation(withRestricted('FAC-0'));
    findRecurrenceCandidates.mockResolvedValueOnce([
      { issueKey: 'FAC-0', attachmentId: '5', distance: 6 },
      { issueKey: 'FAC-8', attachmentId: '6', distance: 7 },
    ]);
    const r = await runBaseline({ issueKey: 'FAC-1' });
    expect(r.recurrenceOf).toEqual([{ issueKey: 'FAC-0', distance: 6, restricted: true }, { issueKey: 'FAC-8', distance: 7 }]);
    expect(db.state.get('FAC-1').recurrenceOf).toEqual(r.recurrenceOf);
    // Both are linked: Jira hides a link from anyone who can't see the linked work item.
    expect(linkIssues).toHaveBeenCalledWith('FAC-1', 'FAC-0', 'Relates');
    expect(linkIssues).toHaveBeenCalledWith('FAC-1', 'FAC-8', 'Relates');
    expect(addComment).toHaveBeenCalledTimes(1);
    const body = JSON.stringify(addComment.mock.calls[0][1]);
    expect(body).not.toContain('FAC-0');
    expect(body).toContain('https://acme.atlassian.net/browse/FAC-8');
    expect(body).toContain('One of them is restricted, so it is not named here.');
    expect(body).toContain('Linked as Relates');
    getIssue.mockReset();
  });

  it('#457 the level lookup fails: the match is stored as unchecked, left unnamed in the comment, and said to be only possibly restricted', async () => {
    // A site with no security levels; Jira fails for FAC-0 while the match is stored.
    getIssue.mockImplementation(async (key) => {
      if (key === 'FAC-0') throw new Error('GET issue FAC-0 failed (503): Service unavailable');
      return mkIssue();
    });
    findRecurrenceCandidates.mockResolvedValueOnce([{ issueKey: 'FAC-0', attachmentId: '5', distance: 6 }]);
    const r = await runBaseline({ issueKey: 'FAC-1' });
    // Not `restricted: true`: nothing is known. And not unmarked: a later card or graph write would name it.
    expect(r.recurrenceOf).toEqual([{ issueKey: 'FAC-0', distance: 6, unchecked: true }]);
    expect(db.state.get('FAC-1').recurrenceOf).toEqual([{ issueKey: 'FAC-0', distance: 6, unchecked: true }]);
    expect(linkIssues).toHaveBeenCalledWith('FAC-1', 'FAC-0', 'Relates');
    expect(addComment).toHaveBeenCalledTimes(1);
    const body = JSON.stringify(addComment.mock.calls[0][1]);
    expect(body).not.toContain('FAC-0');
    expect(body).toContain('That work item may be restricted, so it is not named here.');

    // The next baseline looks it up again. Jira answers: no level, so the mark goes and nothing new is announced.
    getIssue.mockImplementation(async () => mkIssue());
    findRecurrenceCandidates.mockResolvedValueOnce([{ issueKey: 'FAC-0', attachmentId: '5', distance: 6 }]);
    const again = await runBaseline({ issueKey: 'FAC-1', force: true });
    expect(again.recurrenceOf).toEqual([{ issueKey: 'FAC-0', distance: 6 }]);
    expect(addComment).toHaveBeenCalledTimes(1);
    getIssue.mockReset();
  });

  it('#457 a later baseline whose lookups fail keeps the restriction the record already has', async () => {
    // FAC-0 is on a security level, FAC-1 has none: the first baseline stores the match as restricted.
    getIssue.mockImplementation(withRestricted('FAC-0'));
    const matches = [
      { issueKey: 'FAC-0', attachmentId: '5', distance: 6 },
      { issueKey: 'FAC-8', attachmentId: '6', distance: 7 },
    ];
    findRecurrenceCandidates.mockResolvedValueOnce(matches);
    await runBaseline({ issueKey: 'FAC-1' });
    expect(db.state.get('FAC-1').recurrenceOf).toEqual([{ issueKey: 'FAC-0', distance: 6, restricted: true }, { issueKey: 'FAC-8', distance: 7 }]);

    // The baseline runs again, and every read of a security level fails (a 5xx, or a 429 past the retries).
    getIssue.mockImplementation(async (key, fields) => {
      if (Array.isArray(fields) && fields.join() === 'security') throw new Error(`GET issue ${key} failed (503): Service unavailable`);
      return mkIssue();
    });
    findRecurrenceCandidates.mockResolvedValueOnce(matches);
    const r = await runBaseline({ issueKey: 'FAC-1', force: true });
    // FAC-0 stays restricted. FAC-8, known as open before, is unchecked until a lookup answers: unnamed meanwhile.
    expect(r.recurrenceOf).toEqual([{ issueKey: 'FAC-0', distance: 6, restricted: true }, { issueKey: 'FAC-8', distance: 7, unchecked: true }]);
    expect(db.state.get('FAC-1').recurrenceOf).toEqual(r.recurrenceOf);

    // Only this work item's own lookup fails: whether it shares FAC-0's level is not known, so FAC-0 stays restricted.
    getIssue.mockImplementation(async (key, fields) => {
      if (key === 'FAC-1' && Array.isArray(fields) && fields.join() === 'security') throw new Error('GET issue FAC-1 failed (503): Service unavailable');
      return withRestricted('FAC-0')(key);
    });
    findRecurrenceCandidates.mockResolvedValueOnce(matches);
    const third = await runBaseline({ issueKey: 'FAC-1', force: true });
    expect(third.recurrenceOf).toEqual([{ issueKey: 'FAC-0', distance: 6, restricted: true }, { issueKey: 'FAC-8', distance: 7 }]);
    getIssue.mockReset();
  });

  it('#457 the level lookup fails for a recycled before photo: the warning leaves it unnamed and says "may be"', async () => {
    getIssue.mockImplementation(async (key) => {
      if (key === 'FAC-0') throw new Error('GET issue FAC-0 failed (503): Service unavailable');
      return mkIssue();
    });
    findRecurrenceCandidates.mockResolvedValueOnce([{ issueKey: 'FAC-0', attachmentId: '5', distance: 2 }]);
    await runBaseline({ issueKey: 'FAC-1' });
    const body = JSON.stringify(addComment.mock.calls[0][1]);
    expect(body).toContain('This before photo was used before.');
    expect(body).toContain('That work item may be restricted, so it is not named here.');
    expect(body).not.toContain('FAC-0');
    getIssue.mockReset();
  });

  it('#448 a before photo recycled from a restricted work item: the warning does not name it', async () => {
    getIssue.mockImplementation(withRestricted('FAC-0'));
    findRecurrenceCandidates.mockResolvedValueOnce([{ issueKey: 'FAC-0', attachmentId: '5', distance: 2 }]);
    await runBaseline({ issueKey: 'FAC-1' });
    expect(addComment).toHaveBeenCalledTimes(1);
    const body = JSON.stringify(addComment.mock.calls[0][1]);
    expect(body).toContain('This before photo was used before.');
    expect(body).toContain('That work item is restricted, so it is not named here.');
    expect(body).not.toContain('FAC-0');
    getIssue.mockReset();
  });

  it('does not claim "Linked as Relates" when the link could not be made', async () => {
    getIssue.mockResolvedValue(mkIssue());
    findRecurrenceCandidates.mockResolvedValueOnce([{ issueKey: 'FAC-0', attachmentId: '5', distance: 6 }]);
    linkIssues.mockRejectedValueOnce(new Error('403 link issues permission'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await runBaseline({ issueKey: 'FAC-1' });
    expect(addComment).toHaveBeenCalledTimes(1);
    const body = JSON.stringify(addComment.mock.calls[0][1]);
    expect(body).toContain('This problem came back.');
    expect(body).toContain('https://acme.atlassian.net/browse/FAC-0');
    expect(body).not.toContain('Linked as Relates');
    warn.mockRestore();
  });

  it('a forced re-baseline keeps earlier recurrences and does not announce them again', async () => {
    getIssue.mockResolvedValue(mkIssue());
    db.state.set('FAC-1', { status: 'baselined', baseline: { ...baselineResult }, recurrenceOf: [{ issueKey: 'FAC-7', distance: 12 }] });
    findRecurrenceCandidates.mockResolvedValueOnce([{ issueKey: 'FAC-0', attachmentId: '5', distance: 6 }]);
    const r = await runBaseline({ issueKey: 'FAC-1', force: true });
    expect(r.recurrenceOf.map((x) => x.issueKey)).toEqual(['FAC-7', 'FAC-0']);
    expect(addComment).toHaveBeenCalledTimes(1);
    expect(linkIssues).toHaveBeenCalledTimes(1);
    expect(linkIssues).toHaveBeenCalledWith('FAC-1', 'FAC-0', 'Relates');
  });

  it('audit mode records recurrences silently', async () => {
    getIssue.mockResolvedValue(mkIssue());
    findRecurrenceCandidates.mockResolvedValueOnce([{ issueKey: 'FAC-0', attachmentId: '5', distance: 6 }]);
    await runBaseline({ issueKey: 'FAC-1', mode: 'audit' });
    expect(addComment).not.toHaveBeenCalled();
  });

  it('falls back to a forensic-only baseline when analysis throws', async () => {
    getIssue.mockResolvedValue(mkIssue());
    analyzeBaseline.mockRejectedValueOnce(new Error('Claude down'));
    const r = await runBaseline({ issueKey: 'FAC-1' });
    expect(r.ok).toBe(true);
    expect(r.baseline).toMatchObject({ model: 'none', defectLabel: 'Oil leak under pump 3', defectBox: null });
  });

  it('skips when already baselined on the same photo', async () => {
    getIssue.mockResolvedValue(mkIssue());
    db.state.set('FAC-1', { status: 'baselined', baseline: { before: { attachmentId: '100' } } });
    expect((await runBaseline({ issueKey: 'FAC-1' })).skipped).toBe('already-baselined');
    expect(analyzeBaseline).not.toHaveBeenCalled();
  });

  it('re-analyses a baseline stored while the model was unavailable once a key is set', async () => {
    process.env.ANTHROPIC_API_KEY = 'k';
    try {
      getIssue.mockResolvedValue(mkIssue());
      db.state.set('FAC-1', { status: 'baselined', baseline: { ...baselineResult, model: 'none', analysisError: 'AI unavailable' } });
      const r = await runBaseline({ issueKey: 'FAC-1' });
      expect(r.skipped).toBeUndefined();
      expect(analyzeBaseline).toHaveBeenCalledTimes(1);
    } finally {
      delete process.env.ANTHROPIC_API_KEY;
    }
  });

  it('no photos -> status none, no analysis', async () => {
    getIssue.mockResolvedValue(mkIssue({ attachments: [] }));
    expect((await runBaseline({ issueKey: 'FAC-1' })).skipped).toBe('no-before-photo');
    expect(db.state.get('FAC-1').status).toBe('none');
  });

  it('download failure -> job error, never throws', async () => {
    getIssue.mockResolvedValue(mkIssue());
    const { downloadAttachment } = await import('../src/pipeline/attachments.js');
    downloadAttachment.mockRejectedValueOnce(new Error('403 from media'));
    const r = await runBaseline({ issueKey: 'FAC-1' });
    expect(r).toMatchObject({ ok: false, error: '403 from media' });
    expect(db.jobs.get('FAC-1')).toMatchObject({ state: 'error', error: '403 from media' });
  });

  it('the baseline job runs under a deadline well inside the 300 s consumer timeout', async () => {
    expect(BASELINE_BUDGET_MS).toBe(240 * 1000);
    getIssue.mockResolvedValue(mkIssue());
    let left = null;
    analyzeBaseline.mockImplementationOnce(async () => {
      left = timeLeftMs();
      return baselineResult;
    });
    await baselineJob({ body: { issueKey: 'FAC-1' } });
    // Claude calls inside the job see the budget (Infinity without one): retries stop before Forge kills the job.
    expect(Number.isFinite(left)).toBe(true);
    expect(left).toBeLessThanOrEqual(BASELINE_BUDGET_MS);
    expect(left).toBeGreaterThan(BASELINE_BUDGET_MS - 10_000);
  });

  it('same-place checks stop a minute before the job deadline', async () => {
    getIssue.mockResolvedValue(mkIssue());
    findRecurrenceCandidates.mockResolvedValueOnce([{ issueKey: 'FAC-0', attachmentId: '5', distance: 12 }]);
    const start = Date.now();
    await baselineJob({ body: { issueKey: 'FAC-1' } });
    expect(confirmRecurrences).toHaveBeenCalledTimes(1);
    const { deadline } = confirmRecurrences.mock.calls[0][2];
    expect(Number.isFinite(deadline)).toBe(true);
    expect(deadline).toBeGreaterThanOrEqual(start + BASELINE_BUDGET_MS - RECURRENCE_RESERVE_MS - 10_000);
    expect(deadline).toBeLessThanOrEqual(Date.now() + BASELINE_BUDGET_MS - RECURRENCE_RESERVE_MS);

    // Almost out of time: no new check may start (the deadline has already arrived).
    confirmRecurrences.mockClear();
    db.state.clear();
    findRecurrenceCandidates.mockResolvedValueOnce([{ issueKey: 'FAC-0', attachmentId: '5', distance: 12 }]);
    const before = Date.now();
    await withDeadline(Date.now() + 30_000, () => runBaseline({ issueKey: 'FAC-1' }));
    const late = confirmRecurrences.mock.calls[0][2].deadline;
    expect(late).toBeGreaterThanOrEqual(before);
    expect(late).toBeLessThanOrEqual(Date.now());

    // No job deadline (e.g. a test or script calling runBaseline directly): unchanged, no limit.
    confirmRecurrences.mockClear();
    db.state.clear();
    findRecurrenceCandidates.mockResolvedValueOnce([{ issueKey: 'FAC-0', attachmentId: '5', distance: 12 }]);
    await runBaseline({ issueKey: 'FAC-1' });
    expect(confirmRecurrences.mock.calls[0][2].deadline).toBe(Infinity);
  });
});

describe('runVerify', () => {
  it('runs baseline inline, verifies with calibration and other photos, applies live effects', async () => {
    getIssue.mockResolvedValue(
      mkIssue({ comments: [{ body: adf('Fixed: replaced the seal'), author: { accountId: TECH }, created: '2026-12-02T15:01:00Z' }] }),
    );
    db.index = [
      { issueKey: 'FAC-1', attachmentId: '100', role: 'before', dhash: 'a'.repeat(16) },
      { issueKey: 'FAC-7', attachmentId: '700', role: 'after', dhash: 'b'.repeat(16) },
    ];
    const r = await verifyJob({ body: { issueKey: 'FAC-1', mode: 'live' } });
    expect(r.ok).toBe(true);
    expect(analyzeBaseline).toHaveBeenCalledTimes(1);
    const args = verifyFix.mock.calls[0][0];
    expect(args.afterMeta.id).toBe('200');
    expect(args.resolutionComment).toBe('Fixed: replaced the seal');
    expect(args.otherPhotos).toEqual([{ issueKey: 'FAC-7', attachmentId: '700', dhash: 'b'.repeat(16) }]);
    expect(args.calibration.threshold).toBe(77);
    expect(args.model).toBe('claude-opus-5-5');
    expect(args.afterRef.dhash).toBe('ffffffffffffffff');

    const st = db.state.get('FAC-1');
    expect(st).toMatchObject({ status: 'pass', confidence: 90 });
    expect(st.verdict.after.dhash).toBe('ffffffffffffffff');
    expect(indexPhoto).toHaveBeenCalledWith(expect.objectContaining({ attachmentId: '200', role: 'after', status: 'pass' }));
    expect(applyVerdictEffects).toHaveBeenCalledWith('FAC-1', expect.objectContaining({ status: 'pass' }), { summary: 'Oil leak under pump 3', issueTypeId: null, attachmentIds: ['100', '200'] });
    expect(r.verdict.evidenceAttachmentId).toBe('999');
    expect(db.jobs.get('FAC-1').state).toBe('done');
    // went through 'verifying' on the way
    expect(setState.mock.calls.some(([, p]) => p.status === 'verifying')).toBe(true);
    // ...recording the photo under check, so the panel shows it while the check runs.
    expect(setState.mock.calls.find(([, p]) => p.status === 'verifying')[1].verifyingAfterId).toBe('200');
    // The audit guide's "Verify a fix live" learns that a live check gave a verdict.
    expect(recordLiveVerdict).toHaveBeenCalledTimes(1);
    expect(recordLiveVerdict).toHaveBeenCalledWith({ projectKey: 'FAC', issueKey: 'FAC-1', verdict: 'pass', at: 'y' });
  });

  it('#457 a match stored as unchecked is looked up again before the card is written; one that is not costs no lookup', async () => {
    const securityReads = () => getIssue.mock.calls.filter(([, f]) => Array.isArray(f) && f.join() === 'security').map(([k]) => k);
    const stored = (recurrenceOf) => db.state.set('FAC-1', { status: 'baselined', baseline: baselineResult, recurrenceOf });

    // Nothing unchecked: the verify job reads no security level for the stored matches.
    getIssue.mockResolvedValue(mkIssue());
    stored([{ issueKey: 'FAC-0', distance: 6 }, { issueKey: 'FAC-5', distance: 3, restricted: true }]);
    expect((await runVerify({ issueKey: 'FAC-1' })).ok).toBe(true);
    expect(securityReads()).toEqual([]);
    expect(db.state.get('FAC-1').recurrenceOf).toEqual([{ issueKey: 'FAC-0', distance: 6 }, { issueKey: 'FAC-5', distance: 3, restricted: true }]);

    // FAC-0 was stored during an outage. Jira answers now: FAC-0 is restricted, FAC-8 is not.
    vi.clearAllMocks();
    getIssue.mockImplementation(async (key) => (key === 'FAC-0' ? { key, fields: { security: { id: '10000', name: 'Restricted' } } } : mkIssue()));
    stored([{ issueKey: 'FAC-0', distance: 6, unchecked: true }, { issueKey: 'FAC-8', distance: 7, unchecked: true }, { issueKey: 'FAC-5', distance: 3, restricted: true }]);
    expect((await runVerify({ issueKey: 'FAC-1' })).ok).toBe(true);
    expect(securityReads().sort()).toEqual(['FAC-0', 'FAC-1', 'FAC-8']);
    const settled = [{ issueKey: 'FAC-0', distance: 6, restricted: true }, { issueKey: 'FAC-8', distance: 7 }, { issueKey: 'FAC-5', distance: 3, restricted: true }];
    expect(db.state.get('FAC-1')).toMatchObject({ status: 'pass', recurrenceOf: settled });
    // The card and the graph text are written from the settled list.
    expect(applyVerdictEffects).toHaveBeenCalledWith('FAC-1', expect.objectContaining({ status: 'pass', recurrenceOf: settled }), expect.anything());

    // The lookups fail again: the verdict stands, nothing is rewritten, and the entry stays unchecked.
    vi.clearAllMocks();
    getIssue.mockImplementation(async (key, fields) => {
      if (Array.isArray(fields) && fields.join() === 'security') throw new Error(`GET issue ${key} failed (503): Service unavailable`);
      return mkIssue();
    });
    stored([{ issueKey: 'FAC-0', distance: 6, unchecked: true }]);
    const r = await runVerify({ issueKey: 'FAC-1' });
    expect(r.ok).toBe(true);
    expect(setState.mock.calls.some(([, patch]) => Object.keys(patch).join() === 'recurrenceOf')).toBe(false);
    expect(db.state.get('FAC-1')).toMatchObject({ status: 'pass', recurrenceOf: [{ issueKey: 'FAC-0', distance: 6, unchecked: true }] });
    expect(applyVerdictEffects).toHaveBeenCalledTimes(1);
    getIssue.mockReset();
  });

  it('#457 the re-check changes only the match list: the effects still describe this run\'s verdict when the record moved on meanwhile', async () => {
    db.state.set('FAC-1', { status: 'baselined', baseline: baselineResult, recurrenceOf: [{ issueKey: 'FAC-0', distance: 6, unchecked: true }] });
    // While the level is being read, a new check begins on the work item (another photo was uploaded).
    getIssue.mockImplementation(async (key, fields) => {
      if (key === 'FAC-0' && Array.isArray(fields) && fields.join() === 'security') {
        db.state.set('FAC-1', { ...db.state.get('FAC-1'), status: 'verifying', priorStatus: 'pass', verifyingAfterId: '300' });
      }
      return mkIssue();
    });
    expect((await runVerify({ issueKey: 'FAC-1' })).ok).toBe(true);
    // The new check's state is kept, with the settled list...
    expect(db.state.get('FAC-1')).toMatchObject({ status: 'verifying', verifyingAfterId: '300', recurrenceOf: [{ issueKey: 'FAC-0', distance: 6 }] });
    // ...and the card and comment of this run are written from this run's verdict, as before.
    expect(applyVerdictEffects).toHaveBeenCalledTimes(1);
    const [, used] = applyVerdictEffects.mock.calls[0];
    expect(used).toMatchObject({ status: 'pass', confidence: 90, recurrenceOf: [{ issueKey: 'FAC-0', distance: 6 }] });
    expect(used.verifyingAfterId).not.toBe('300');
    getIssue.mockReset();
  });

  it('#457 the re-check of unchecked matches never fails a verification, and an audit run makes none', async () => {
    getIssue.mockResolvedValue(mkIssue());
    db.state.set('FAC-1', { status: 'baselined', baseline: baselineResult, recurrenceOf: [{ issueKey: 'FAC-0', distance: 6, unchecked: true }] });
    // The write of the settled list fails (the last setState of the run).
    const real = setState.getMockImplementation();
    setState.mockImplementation(async (k, patch) => {
      if (Object.keys(patch).join() === 'recurrenceOf') throw new Error('PUT property failed (500)');
      return real(k, patch);
    });
    const r = await runVerify({ issueKey: 'FAC-1' });
    setState.mockImplementation(real);
    expect(r.ok).toBe(true);
    expect(db.state.get('FAC-1')).toMatchObject({ status: 'pass', recurrenceOf: [{ issueKey: 'FAC-0', distance: 6, unchecked: true }] });
    expect(applyVerdictEffects).toHaveBeenCalledTimes(1);

    // Audit mode writes no card and no graph text, so it looks nothing up.
    vi.clearAllMocks();
    db.state.set('FAC-1', { status: 'baselined', baseline: baselineResult, recurrenceOf: [{ issueKey: 'FAC-0', distance: 6, unchecked: true }] });
    await runVerify({ issueKey: 'FAC-1', mode: 'audit', auditRunId: 'run1' });
    expect(getIssue.mock.calls.filter(([, f]) => Array.isArray(f) && f.join() === 'security')).toEqual([]);
    getIssue.mockReset();
  });

  it('only a finished live check records a live verdict for the guide (not an error, an audit, a skip or a live-check work item)', async () => {
    // Error path: the uncertain placeholder is not a verification.
    getIssue.mockResolvedValue(mkIssue());
    db.state.set('FAC-1', { status: 'baselined', baseline: baselineResult });
    verifyFix.mockRejectedValueOnce(new Error('boom'));
    await runVerify({ issueKey: 'FAC-1' });
    // Audit mode.
    db.state.set('FAC-1', { status: 'baselined', baseline: baselineResult });
    await runVerify({ issueKey: 'FAC-1', mode: 'audit', auditRunId: 'run1' });
    // No after photo.
    getIssue.mockResolvedValue(mkIssue({ attachments: [mkIssue().fields.attachment[0]] }));
    await runVerify({ issueKey: 'FAC-1' });
    expect(recordLiveVerdict).not.toHaveBeenCalled();
    // A live-check work item (tools/live-check) is checked but never counted.
    const lc = mkIssue();
    lc.fields.labels = [LIVECHECK_LABEL];
    getIssue.mockResolvedValue(lc);
    db.state.set('FAC-1', { status: 'baselined', baseline: baselineResult });
    const r = await runVerify({ issueKey: 'FAC-1' });
    expect(r.ok).toBe(true);
    expect(recordLiveVerdict).not.toHaveBeenCalled();
    // A failed record never fails the verification (recordLiveVerdict never throws; a stub that resolves null).
    getIssue.mockResolvedValue(mkIssue());
    db.state.set('FAC-1', { status: 'baselined', baseline: baselineResult });
    verifyFix.mockResolvedValueOnce({ ...passVerdict, verdict: 'fail', createdAt: 'z' });
    expect((await runVerify({ issueKey: 'FAC-1' })).ok).toBe(true);
    expect(recordLiveVerdict).toHaveBeenLastCalledWith({ projectKey: 'FAC', issueKey: 'FAC-1', verdict: 'fail', at: 'z' });
  });

  it('error path: job error + state uncertain with a reason (never stuck verifying)', async () => {
    getIssue.mockResolvedValue(mkIssue());
    db.state.set('FAC-1', { status: 'baselined', baseline: baselineResult });
    verifyFix.mockRejectedValueOnce(new Error('jimp exploded'));
    const r = await runVerify({ issueKey: 'FAC-1' });
    expect(r.ok).toBe(false);
    expect(r.error).toBe('jimp exploded');
    const st = db.state.get('FAC-1');
    expect(st.status).toBe('uncertain');
    expect(st.verdict.verdict).toBe('uncertain');
    expect(st.verdict.reasons[0]).toMatch(/jimp exploded/);
    expect(st.verdict.after.attachmentId).toBe('200');
    expect(db.jobs.get('FAC-1')).toMatchObject({ state: 'error', error: 'jimp exploded' });
    expect(applyVerdictEffects).not.toHaveBeenCalled();
  });

  it('issue not found -> uncertain + error, no throw', async () => {
    getIssue.mockResolvedValue(null);
    const r = await runVerify({ issueKey: 'FAC-1' });
    expect(r.ok).toBe(false);
    expect(db.state.get('FAC-1').status).toBe('uncertain');
  });

  it('audit mode: no effects, audit model, reviewer override status preserved', async () => {
    getIssue.mockResolvedValue(mkIssue());
    db.state.set('FAC-1', { status: 'override_pass', baseline: baselineResult });
    verifyFix.mockResolvedValueOnce({ ...passVerdict, verdict: 'fail', confidence: 95 });
    const r = await runVerify({ issueKey: 'FAC-1', mode: 'audit', auditRunId: 'run1' });
    expect(r.ok).toBe(true);
    expect(r.verdict.verdict).toBe('fail');
    expect(verifyFix.mock.calls[0][0].model).toBe('claude-sonnet-5-5');
    expect(db.state.get('FAC-1').status).toBe('override_pass');
    expect(applyVerdictEffects).not.toHaveBeenCalled();
  });

  it('honours an explicit afterAttachmentId', async () => {
    const issue = mkIssue();
    issue.fields.attachment.push({ id: 300, filename: 'IMG_2.jpg', mimeType: 'image/jpeg', created: '2026-12-03T10:00:00Z', author: { accountId: TECH } });
    getIssue.mockResolvedValue(issue);
    db.state.set('FAC-1', { status: 'baselined', baseline: baselineResult });
    await runVerify({ issueKey: 'FAC-1', afterAttachmentId: '300' });
    expect(verifyFix.mock.calls[0][0].afterMeta.id).toBe('300');
  });

  it('passes the panel alignment score from the queue event to verifyFix', async () => {
    getIssue.mockResolvedValue(mkIssue());
    db.state.set('FAC-1', { status: 'baselined', baseline: baselineResult });
    await verifyJob({ body: { issueKey: 'FAC-1', afterAttachmentId: '200', mode: 'live', alignmentScore: 0.2, captureSource: 'camera' } });
    expect(verifyFix.mock.calls[0][0]).toEqual(expect.objectContaining({ alignmentScore: 0.2, captureSource: 'camera' }));
  });

  it('re-runs fall back to the capture record stored by the panel for the same photo', async () => {
    getIssue.mockResolvedValue(mkIssue());
    db.state.set('FAC-1', { status: 'pass', baseline: baselineResult, capture: { attachmentId: '200', alignmentScore: 0.3, source: 'file' } });
    await runVerify({ issueKey: 'FAC-1' });
    expect(verifyFix.mock.calls[0][0]).toEqual(expect.objectContaining({ alignmentScore: 0.3, captureSource: 'file' }));
  });

  it('captureInfoFor ignores a capture record for a different photo', () => {
    const state = { capture: { attachmentId: '9', alignmentScore: 0.1, source: 'camera' } };
    expect(captureInfoFor('200', {}, state)).toEqual({ alignmentScore: null, captureSource: null });
    expect(captureInfoFor('9', {}, state)).toEqual({ alignmentScore: 0.1, captureSource: 'camera' });
    expect(captureInfoFor('9', { alignmentScore: 0.7, captureSource: 'file' }, state)).toEqual({ alignmentScore: 0.7, captureSource: 'file' });
  });

  it('no after photo -> job error, status untouched', async () => {
    getIssue.mockResolvedValue(mkIssue({ attachments: [mkIssue().fields.attachment[0]] }));
    db.state.set('FAC-1', { status: 'baselined', baseline: baselineResult });
    const r = await runVerify({ issueKey: 'FAC-1' });
    expect(r.skipped).toBe('no-after-photo');
    expect(db.state.get('FAC-1').status).toBe('baselined');
    expect(verifyFix).not.toHaveBeenCalled();
  });

  it('no after photo while verifying -> status restored to what queueVerify replaced', async () => {
    getIssue.mockResolvedValue(mkIssue({ attachments: [mkIssue().fields.attachment[0]] }));
    db.state.set('FAC-1', { status: 'verifying', priorStatus: 'baselined', baseline: baselineResult });
    const r = await runVerify({ issueKey: 'FAC-1' });
    expect(r.ok).toBe(false);
    expect(db.state.get('FAC-1').status).toBe('baselined');
    expect(db.jobs.get('FAC-1').state).toBe('error');
  });

  it('no after photo while verifying without priorStatus -> status derived from the stored verdict', async () => {
    getIssue.mockResolvedValue(mkIssue({ attachments: [mkIssue().fields.attachment[0]] }));
    db.state.set('FAC-1', { status: 'verifying', baseline: baselineResult, verdict: { ...passVerdict, verdict: 'fail' } });
    await runVerify({ issueKey: 'FAC-1' });
    expect(db.state.get('FAC-1').status).toBe('fail');
  });

  it('a requested AFTER photo that is gone is not swapped for another image', async () => {
    getIssue.mockResolvedValue(mkIssue());
    db.state.set('FAC-1', { status: 'verifying', priorStatus: 'baselined', baseline: baselineResult });
    const r = await runVerify({ issueKey: 'FAC-1', afterAttachmentId: '555' });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/no longer attached/);
    expect(verifyFix).not.toHaveBeenCalled();
    expect(db.state.get('FAC-1').status).toBe('baselined');
  });

  it('live re-verify keeps a reviewer override for the same AFTER photo (no model call)', async () => {
    getIssue.mockResolvedValue(mkIssue());
    const reviewed = { ...passVerdict, verdict: 'uncertain', confidence: 60, after: { attachmentId: '200' } };
    db.state.set('FAC-1', { status: 'verifying', priorStatus: 'override_pass', baseline: baselineResult, verdict: reviewed });
    const r = await runVerify({ issueKey: 'FAC-1', afterAttachmentId: '200' });
    expect(r.ok).toBe(true);
    expect(r.skipped).toBe('reviewer-decided');
    expect(verifyFix).not.toHaveBeenCalled();
    expect(db.state.get('FAC-1').status).toBe('override_pass');
    expect(applyVerdictEffects).not.toHaveBeenCalled();
  });

  it('live re-verify of an overridden item with a NEW after photo runs the model', async () => {
    const issue = mkIssue();
    issue.fields.attachment.push({ id: 300, filename: 'IMG_2.jpg', mimeType: 'image/jpeg', created: '2026-12-03T10:00:00Z', author: { accountId: TECH } });
    getIssue.mockResolvedValue(issue);
    db.state.set('FAC-1', { status: 'override_fail', baseline: baselineResult, verdict: { ...passVerdict, verdict: 'fail', after: { attachmentId: '200' } } });
    await runVerify({ issueKey: 'FAC-1', afterAttachmentId: '300' });
    expect(verifyFix).toHaveBeenCalledTimes(1);
    expect(db.state.get('FAC-1').status).toBe('pass');
  });

  it('audit mode reuses a stored model verdict for the same AFTER photo and never writes live state', async () => {
    getIssue.mockResolvedValue(mkIssue());
    const live = { ...passVerdict, evidenceAttachmentId: '999', after: { attachmentId: '200' } };
    db.state.set('FAC-1', { status: 'pass', confidence: 90, baseline: baselineResult, verdict: live });
    const r = await runVerify({ issueKey: 'FAC-1', mode: 'audit', auditRunId: 'run1' });
    expect(r.ok).toBe(true);
    expect(r.reused).toBe(true);
    expect(r.verdict).toEqual(live);
    expect(verifyFix).not.toHaveBeenCalled();
    expect(setState).not.toHaveBeenCalled();
    expect(setJob).not.toHaveBeenCalled();
  });

  it('audit mode judges again a stored verdict an outage left unfinished (never reuses it)', async () => {
    getIssue.mockResolvedValue(mkIssue());
    const unfinished = {
      ...passVerdict,
      verdict: 'uncertain',
      after: { attachmentId: '200' },
      analysis: { unanswered: { defectResolved: 'model-unavailable', claimSupported: 'model-unavailable' } },
    };
    db.state.set('FAC-1', { status: 'uncertain', baseline: baselineResult, verdict: unfinished });
    const r = await runVerify({ issueKey: 'FAC-1', mode: 'audit', auditRunId: 'run1' });
    expect(r.reused).toBeUndefined();
    expect(verifyFix).toHaveBeenCalledTimes(1);
    expect(setState).not.toHaveBeenCalled();
  });

  it('live re-verify keeps a reviewer override even over a check an outage left unfinished', async () => {
    getIssue.mockResolvedValue(mkIssue());
    const reviewed = {
      ...passVerdict,
      verdict: 'uncertain',
      after: { attachmentId: '200' },
      analysis: { unanswered: { defectResolved: 'check-failed' } },
    };
    db.state.set('FAC-1', { status: 'verifying', priorStatus: 'override_pass', baseline: baselineResult, verdict: reviewed });
    const r = await runVerify({ issueKey: 'FAC-1', afterAttachmentId: '200' });
    expect(r.skipped).toBe('reviewer-decided');
    expect(verifyFix).not.toHaveBeenCalled();
    expect(db.state.get('FAC-1').status).toBe('override_pass');
  });

  it('audit mode on a never-verified item returns the audit verdict without persisting it', async () => {
    getIssue.mockResolvedValue(mkIssue());
    db.state.set('FAC-1', { status: 'baselined', baseline: baselineResult });
    verifyFix.mockResolvedValueOnce({ ...passVerdict, verdict: 'fail', confidence: 88 });
    const r = await runVerify({ issueKey: 'FAC-1', mode: 'audit', auditRunId: 'run1' });
    expect(r.verdict.verdict).toBe('fail');
    expect(db.state.get('FAC-1').status).toBe('baselined');
    expect(db.state.get('FAC-1').verdict ?? null).toBeNull();
    expect(setState).not.toHaveBeenCalled();
    expect(indexPhoto).toHaveBeenCalledWith(expect.objectContaining({ role: 'after', status: 'fail' }));
  });

  it('audit mode failure leaves the live state alone', async () => {
    getIssue.mockResolvedValue(mkIssue());
    db.state.set('FAC-1', { status: 'baselined', baseline: baselineResult });
    verifyFix.mockRejectedValueOnce(new Error('overloaded'));
    const r = await runVerify({ issueKey: 'FAC-1', mode: 'audit' });
    expect(r.ok).toBe(false);
    expect(db.state.get('FAC-1').status).toBe('baselined');
  });

  it('photos of confirmed recurrences stay in the reuse check, marked so only a near-identical copy counts', async () => {
    getIssue.mockResolvedValue(mkIssue());
    db.state.set('FAC-1', { status: 'baselined', baseline: baselineResult, recurrenceOf: [{ issueKey: 'FAC-7', distance: 6 }] });
    db.index = [
      { issueKey: 'FAC-7', attachmentId: '700', role: 'after', dhash: 'b'.repeat(16) },
      { issueKey: 'FAC-8', attachmentId: '800', role: 'after', dhash: 'c'.repeat(16) },
    ];
    await runVerify({ issueKey: 'FAC-1' });
    const others = verifyFix.mock.calls[0][0].otherPhotos;
    expect(others.map((p) => [p.issueKey, p.recurrence === true])).toEqual([
      ['FAC-7', true],
      ['FAC-8', false],
    ]);
  });

  it('re-derives a baseline stored while the model was unavailable once a key is set', async () => {
    process.env.ANTHROPIC_API_KEY = 'k';
    try {
      getIssue.mockResolvedValue(mkIssue());
      db.state.set('FAC-1', { status: 'baselined', baseline: { ...baselineResult, model: 'none', defectBox: null } });
      await runVerify({ issueKey: 'FAC-1' });
      expect(analyzeBaseline).toHaveBeenCalledTimes(1);
      expect(db.state.get('FAC-1').baseline.model).toBe('claude-opus-5-5');
    } finally {
      delete process.env.ANTHROPIC_API_KEY;
    }
  });

  it('pickResolutionComment prefers the assignee and ignores doubting comments', () => {
    const c = (t, who, at) => ({ body: adf(t), author: { accountId: who }, created: at });
    const withAssignee = mkIssue({ comments: [c('Replaced the seal', TECH, '2026-12-02T10:00Z'), c('Still not fixed?', 'mgr', '2026-12-02T11:00Z')] });
    expect(pickResolutionComment(withAssignee)).toBe('Replaced the seal');
    const noAssignee = mkIssue({ comments: [c('Patched the hole', 'tech2', '2026-12-02T10:00Z'), c('Is this done?', 'mgr', '2026-12-02T11:00Z')] });
    noAssignee.fields.assignee = null;
    expect(pickResolutionComment(noAssignee)).toBe('Patched the hole');
  });

  it("#363 the fix-audit-followup command's comment on an original is never read as the technician's words", () => {
    // The command (mcp/commands/fix-audit-followup.md) comments on each failed work item as the signed-in
    // user. A sample technician's comment without a fix word ("Filled and painted the crack.") used to
    // lose to that newer comment, which then showed up as "the technician's words".
    const command = readFileSync(new URL('../mcp/commands/fix-audit-followup.md', import.meta.url), 'utf8');
    const template = command.split('addOrEditJiraIssueComment')[1].split('```')[1].trim();
    expect(template).toMatch(/Follow-up for a re-inspection: <new key>\.$/);
    expect(template).toContain('Result: <result>. <reason>.'); // Ghostline's words ("Not fixed (sure, 95%)"), never a raw status
    const followUp = template.replace('<result>', 'Not fixed (sure, 95%)').replace('<reason>', 'Photo check: The after photo is already attached to GHST-1').replace('<new key>', 'GHST-25');
    expect(followUp).not.toMatch(/<[a-z ]+>/);
    const c = (t, who, at) => ({ body: adf(t), author: { accountId: who, accountType: 'atlassian' }, created: at });
    const issue = mkIssue({ comments: [c('Filled and painted the crack.', 'tech2', '2026-12-02T10:00Z'), c(followUp, 'mgr', '2026-12-20T10:00Z')] });
    issue.fields.assignee = null;
    expect(pickResolutionComment(issue)).toBe('Filled and painted the crack.');
    // Even when whoever ran the command is the work item's assignee.
    const asAssignee = mkIssue({ comments: [c('Filled and painted the crack.', 'tech2', '2026-12-02T10:00Z'), c(followUp, TECH, '2026-12-20T10:00Z')] });
    expect(pickResolutionComment(asAssignee)).toBe('Filled and painted the crack.');
  });

  it("#389 the fix-audit-followup command writes Ghostline's words into Jira and says nothing about people", () => {
    // The agent's rules (prompts/fix-auditor.txt, rules 2, 3 and 10) hold for what this command writes too.
    const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
    const command = read('mcp/commands/fix-audit-followup.md');
    expect(command).toContain('**Say what the photos show, never what anyone did or meant.**');
    expect(command).toContain('a photo check is not proof of intent');
    expect(command).toContain('recommend nothing about a person or a contractor');
    expect(command).toContain("**Write results in Ghostline's words, never as a raw status.**");
    // Ghostline's own word for each status, as explain-verdict's "Final:" gives it.
    expect(command).toContain('`fail` is "Not fixed", `uncertain` is "Needs review" and `override_fail` is "Rejected by a reviewer"');
    // No template writes a raw status or a bare confidence number.
    expect(command).not.toMatch(/<status>|confidence <confidence>/);
    expect(command).toContain('| Original | Closed by | Result | Main reason | Will create |');
    // The recording recipe shows the same words in its expected plan.
    const recipe = read('docs/BONUS_MCP.md');
    expect(recipe).toContain('| **GHST-8** | Apex Building Services | Not fixed (sure, 95%) | The after photo is already attached to GHST-1 |');
    expect(recipe).not.toMatch(/\|\s*(pass|fail|uncertain)\s*\|/);
  });

  it("#369 every sample technician's comment stays the technician's words after a later comment by someone else", () => {
    // The sample work items have no assignee set by the loader, so the technician's comment is picked by
    // its repair verb. Four sample comments had none on the list ("Filled and painted the crack."), and
    // any later comment (a judge's "Thanks") was then quoted as the technician's claim.
    const manifest = JSON.parse(readFileSync(new URL('../static/audit/public/sample/manifest.json', import.meta.url), 'utf8'));
    const claims = manifest.cases.map((k) => k.meta?.resolutionComment).filter(Boolean);
    expect(claims.length).toBeGreaterThanOrEqual(16);
    const c = (t, who, at) => ({ body: adf(t), author: { accountId: who, accountType: 'atlassian' }, created: at });
    const LATER = ['Thanks, will tell the tenant.', 'Adding the facilities manager for visibility.', 'Invoice 4471 attached.'];
    const lost = [];
    for (const claim of claims) {
      for (const later of LATER) {
        const issue = mkIssue({ comments: [c(claim, 'tech2', '2026-12-02T10:00Z'), c(later, 'judge', '2026-12-20T10:00Z')] });
        issue.fields.assignee = null;
        if (pickResolutionComment(issue) !== claim) lost.push(claim);
      }
    }
    expect([...new Set(lost)]).toEqual([]);
    // Past tense only: a report about paint, tape or filler is not a fix claim.
    const report = mkIssue({ comments: [c('Tile swapped.', 'tech2', '2026-12-02T10:00Z'), c('The paint above the sink needs a fill and some tape.', 'judge', '2026-12-20T10:00Z')] });
    report.fields.assignee = null;
    expect(pickResolutionComment(report)).toBe('Tile swapped.');
  });

  it('security F5: pickResolutionComment never uses a restricted comment (role/group visibility, JSM internal note)', () => {
    const c = (t, who, at, extra = {}) => ({ body: adf(t), author: { accountId: who }, created: at, ...extra });
    const issue = mkIssue({
      comments: [
        c('Fixed the leak and resealed the valve', TECH, '2026-12-02T09:00Z'),
        c('Fixed temporarily, mould behind panel, tenant not told', TECH, '2026-12-02T10:00Z', { visibility: { type: 'role', value: 'Administrators' } }),
        c('Internal: parts were never ordered', TECH, '2026-12-02T11:00Z', { jsdPublic: false }),
      ],
    });
    expect(pickResolutionComment(issue)).toBe('Fixed the leak and resealed the valve');
    const onlyRestricted = mkIssue({ comments: [c('secret', TECH, '2026-12-02T10:00Z', { visibility: { type: 'group', value: 'staff' } })] });
    expect(pickResolutionComment(onlyRestricted)).toBeNull();
  });

  it('no before photo at all -> uncertain for review', async () => {
    getIssue.mockResolvedValue(mkIssue({ attachments: [] }));
    const r = await runVerify({ issueKey: 'FAC-1' });
    expect(r.skipped).toBe('no-before-photo');
    expect(db.state.get('FAC-1').status).toBe('uncertain');
  });

  it('missing issueKey', async () => {
    expect((await runVerify({})).ok).toBe(false);
    expect(setJob).not.toHaveBeenCalled();
  });
});
