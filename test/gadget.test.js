import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => ({
  requestJira: vi.fn(),
  jira: {
    searchJql: vi.fn(),
    requestJiraRaw: vi.fn(),
    route: (strings, ...vals) => ({ value: strings.reduce((a, s, i) => a + s + (vals[i] ?? ''), '') }),
    getIssue: vi.fn(),
    getState: vi.fn(),
    setState: vi.fn(),
    addComment: vi.fn(),
    addLabels: vi.fn(),
    removeLabels: vi.fn(),
    transitionToDone: vi.fn(),
    adfText: vi.fn(),
  },
  sql: {
    ensureSchema: vi.fn(async () => {}),
    getLatestAuditRun: vi.fn(async () => null),
    listAuditItems: vi.fn(async () => []),
    recordReview: vi.fn(),
    recentReviews: vi.fn(),
    calibration: vi.fn(),
    createAuditRun: vi.fn(),
    updateAuditRun: vi.fn(),
    getAuditRun: vi.fn(),
    addAuditItem: vi.fn(),
    getAuditItem: vi.fn(async () => null),
  },
  photo: { downloadAttachmentDecodable: vi.fn() },
  image: { normalize: vi.fn(), toDataUrl: vi.fn(), crop: vi.fn() },
}));

vi.mock('@forge/api', () => {
  const route = (strings, ...vals) => ({ value: strings.reduce((a, s, i) => a + s + (vals[i] ?? ''), '') });
  const api = { asUser: () => ({ requestJira: m.requestJira }), asApp: () => ({ requestJira: m.requestJira }) };
  return { default: api, route, asUser: api.asUser, asApp: api.asApp };
});
vi.mock('@forge/events', () => ({ Queue: class { push() {} } }));
vi.mock('../src/pipeline/jira.js', () => m.jira);
vi.mock('../src/store/sql.js', () => m.sql);
vi.mock('../src/store/kvs.js', () => ({ getJob: vi.fn(), setJob: vi.fn(), updateIssuePhotoStatus: vi.fn() }));
vi.mock('../src/jobs/verify.js', () => ({ runVerify: vi.fn() }));
vi.mock('../src/pipeline/recurrence.js', () => ({ findRecurrenceCandidates: vi.fn(async () => []) }));
vi.mock('../src/pipeline/image.js', () => m.image);
vi.mock('../src/pipeline/photoSource.js', () => m.photo);

const { gadgetResolver, aggregateFixRate, fixRateJql, windowMonths, normalizeWindow, pickWorst, worstReason, liveWorstItem, thumbRegion, boxInThumb, thumbTarget } = await import(
  '../src/resolvers/gadget.js'
);

const call = (functionKey, payload) => gadgetResolver({ call: { functionKey, payload }, context: {} }, {});
const jsonRes = (body, status = 200) => ({ ok: status < 300, status, json: async () => body });
const NOW = new Date('2026-12-17T12:00:00Z');
const issue = (n, resolved, assignee) => ({
  key: `FAC-${n}`,
  fields: { resolutiondate: resolved, assignee: assignee ? { displayName: assignee } : null },
});

describe('gadget JQL', () => {
  it('scopes done/active/status queries to the project and window', () => {
    const q = fixRateJql('fac', 90);
    expect(q.done).toBe('project = "FAC" AND statusCategory = done AND resolved >= -90d AND (labels IS EMPTY OR labels NOT IN ("ghostline-livecheck")) ORDER BY resolved DESC');
    expect(q.active).toBe('project = "FAC" AND (created >= -90d OR resolved >= -90d) AND (labels IS EMPTY OR labels NOT IN ("ghostline-livecheck"))');
    expect(q.status.verified).toContain('ghostlineStatus in (pass, override_pass)');
    expect(q.status.broken).toContain('ghostlineStatus in (fail, override_fail)');
    expect(q.status.review).toContain('ghostlineStatus in (uncertain)');
    expect(() => fixRateJql('FAC" OR 1=1', 90)).toThrow();
  });

  it('normalizes the window and lists covered months', () => {
    expect(normalizeWindow(undefined)).toBe(180);
    expect(normalizeWindow('abc')).toBe(180);
    expect(normalizeWindow(9999)).toBe(365);
    expect(windowMonths(90, NOW)).toEqual(['2026-09', '2026-10', '2026-11', '2026-12']);
    expect(windowMonths(30, NOW)).toEqual(['2026-11', '2026-12']);
  });
});

describe('aggregateFixRate', () => {
  it('prefers live status over audit verdicts and computes reported vs verified', () => {
    const doneIssues = [
      issue(1, '2026-11-02T10:00:00Z', 'Ana'),
      issue(2, '2026-11-03T10:00:00Z', 'Ana'),
      issue(3, '2026-12-01T10:00:00Z', 'Bo'),
      issue(4, '2026-12-02T10:00:00Z', 'Bo'),
      issue(5, '2026-12-03T10:00:00Z', 'Bo'),
      issue(6, '2026-10-10T10:00:00Z', null),
    ];
    const live = { verified: new Set(['FAC-1', 'FAC-3']), broken: new Set(['FAC-4']), review: new Set() };
    const auditItems = [
      { issueKey: 'FAC-1', verdict: 'fail', assignee: 'Ana' }, // overridden by live pass
      { issueKey: 'FAC-2', verdict: 'fail', assignee: 'Ana' },
      { issueKey: 'FAC-5', verdict: 'uncertain', assignee: 'Bo' },
      { issueKey: 'FAC-6', verdict: 'skipped' },
    ];
    const r = aggregateFixRate({ doneIssues, activeCount: 8, live, auditItems, days: 90, now: NOW });

    expect(r.breakdown).toEqual({ verified: 2, broken: 2, review: 1, unverified: 1 });
    expect(r.reported).toEqual({ done: 6, active: 8, rate: 0.75 });
    expect(r.verified.judged).toBe(5);
    expect(r.verified.passShare).toBe(0.4);
    expect(r.verified.rate).toBe(0.3);
    expect(r.verified.coverage).toBe(0.8333);
    expect(r.verified.fromLive).toBe(3);
    expect(r.verified.fromAudit).toBe(2);
    expect(r.gapPts).toBe(45);

    const nov = r.trend.find((t) => t.month === '2026-11');
    expect(nov).toMatchObject({ label: 'Nov', done: 2, verified: 1, broken: 1, judged: 2, passShare: 0.5 });
    const oct = r.trend.find((t) => t.month === '2026-10');
    expect(oct).toMatchObject({ done: 1, unverified: 1, judged: 0, passShare: null, verifiedRate: null });
    expect(r.trend.map((t) => t.month)).toEqual(['2026-09', '2026-10', '2026-11', '2026-12']);

    // Bo: 1 verified of 3 judged (33%), Ana: 1 of 2 (50%). Unassigned is never an offender.
    expect(r.offenders.map((o) => [o.name, o.verifiedRate])).toEqual([
      ['Bo', 0.3333],
      ['Ana', 0.5],
    ]);
  });

  it('counts done items beyond the search cap as unverified and handles no evidence', () => {
    const r = aggregateFixRate({ doneIssues: [issue(1, '2026-12-01T00:00:00Z', 'Ana')], doneCount: 4, activeCount: 5, days: 30, now: NOW });
    expect(r.reported).toEqual({ done: 4, active: 5, rate: 0.8 });
    expect(r.breakdown).toEqual({ verified: 0, broken: 0, review: 0, unverified: 4 });
    expect(r.verified.rate).toBeNull();
    expect(r.gapPts).toBeNull();
    expect(r.offenders).toEqual([]);
  });

  it('names offenders the way the audit does: contractor label first, then assignee, then the audit row', () => {
    const doneIssues = [
      // Assigned to Ana, but closed by a contractor: the audit and the still-broken tiles say Brightline Facilities.
      { key: 'FAC-1', fields: { resolutiondate: '2026-12-01T10:00:00Z', assignee: { displayName: 'Ana' }, labels: ['ghostline-contractor-brightline-facilities'] } },
      // A sample item with no assignee, only the contractor label, verified live after the last audit.
      { key: 'GHST-2', fields: { resolutiondate: '2026-12-02T10:00:00Z', assignee: null, labels: ['ghostline-contractor-brightline-facilities'] } },
      // Nobody on the work item: the audit's name still applies.
      { key: 'FAC-3', fields: { resolutiondate: '2026-12-03T10:00:00Z', assignee: null, labels: [] } },
      { key: 'FAC-4', fields: { resolutiondate: '2026-12-04T10:00:00Z', assignee: null, labels: [] } },
    ];
    const live = { verified: new Set(['GHST-2']), broken: new Set(['FAC-1']), review: new Set() };
    const auditItems = [
      { issueKey: 'FAC-3', verdict: 'fail', assignee: 'Bo' },
      { issueKey: 'FAC-4', verdict: 'fail', assignee: 'Bo' },
    ];
    const r = aggregateFixRate({ doneIssues, activeCount: 4, live, auditItems, days: 30, now: NOW });
    expect(r.offenders.map((o) => o.name).sort()).toEqual(['Bo', 'Brightline Facilities']);
    expect(r.offenders.find((o) => o.name === 'Brightline Facilities')).toMatchObject({ done: 2, verified: 1, broken: 1 });
    expect(r.offenders.some((o) => o.name === 'Ana' || o.name === 'Unassigned')).toBe(false);
  });

  it('takes the gap from the two printed percentages, so the chip always equals their difference', () => {
    const fixRate = (doneN, activeCount, passN) => {
      const doneIssues = Array.from({ length: doneN }, (_, i) => issue(i + 1, '2026-12-01T00:00:00Z', 'Ana'));
      const live = {
        verified: new Set(doneIssues.slice(0, passN).map((i) => i.key)),
        broken: new Set(doneIssues.slice(passN).map((i) => i.key)),
        review: new Set(),
      };
      return aggregateFixRate({ doneIssues, activeCount, live, days: 30, now: NOW });
    };
    const printed = (rate) => Number((rate * 100).toFixed(0)); // the gadget's pct()
    // 16 of 24 Done, 8 of 16 passing: the bars read 67% and 33%, so the chip says 34 (it said 33).
    const a = fixRate(16, 24, 8);
    expect([printed(a.reported.rate), printed(a.verified.rate)]).toEqual([67, 33]);
    expect(a.gapPts).toBe(34);
    // 18 of 24 Done, 9 of 18 passing: 75% and 38%, so 37 (it said 38).
    const b = fixRate(18, 24, 9);
    expect([printed(b.reported.rate), printed(b.verified.rate)]).toEqual([75, 38]);
    expect(b.gapPts).toBe(37);
    for (let active = 5; active <= 30; active++) {
      for (let done = 1; done <= active; done++) {
        for (let pass = 0; pass <= done; pass++) {
          const r = fixRate(done, active, pass);
          expect(r.gapPts).toBe(printed(r.reported.rate) - printed(r.verified.rate));
        }
      }
    }
  });

  it('keeps the active denominator at least as large as done', () => {
    const r = aggregateFixRate({ doneIssues: [issue(1, '2026-12-01T00:00:00Z')], activeCount: 0, days: 30, now: NOW });
    expect(r.reported.rate).toBe(1);
  });
});

describe('getFixRate resolver', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.requestJira.mockImplementation(async () =>
      jsonRes({ permissions: { BROWSE_PROJECTS: { havePermission: true } } }),
    );
    m.jira.requestJiraRaw.mockResolvedValue(jsonRes({ count: 20 }));
  });

  it('joins JQL, live statuses and the latest audit run', async () => {
    const done = Array.from({ length: 19 }, (_, i) => issue(i + 1, '2026-12-05T00:00:00Z', i < 10 ? 'Ana' : 'Bo'));
    m.jira.searchJql.mockImplementation(async (jql) => {
      if (jql.includes('pass, override_pass')) return done.slice(0, 14).map((i) => ({ key: i.key }));
      if (jql.includes('fail, override_fail')) return [{ key: 'FAC-15' }];
      if (jql.includes('uncertain')) return [];
      return done;
    });
    m.sql.getLatestAuditRun.mockResolvedValue({ id: 'run-1', state: 'done', startedAt: '2026-12-10T00:00:00Z' });
    m.sql.listAuditItems.mockResolvedValue([
      { issueKey: 'FAC-16', verdict: 'fail', assignee: 'Bo' },
      { issueKey: 'FAC-17', verdict: 'uncertain', assignee: 'Bo' },
    ]);

    const r = await call('getFixRate', { projectKey: 'FAC', days: 90 });
    expect(r.error).toBeUndefined();
    expect(r.projectKey).toBe('FAC');
    expect(r.reported).toEqual({ done: 19, active: 20, rate: 0.95 });
    expect(r.breakdown).toEqual({ verified: 14, broken: 2, review: 1, unverified: 2 });
    expect(r.verified.rate).toBe(0.7824);
    expect(r.gapPts).toBe(17);
    expect(r.offenders[0].name).toBe('Bo');
    expect(r.auditRun).toMatchObject({ id: 'run-1', state: 'done' });
    expect(m.sql.listAuditItems).toHaveBeenCalledWith('run-1');
    expect(m.jira.requestJiraRaw.mock.calls[0][1].body).toContain('created >= -90d');
  });

  it('degrades when the status JQL alias or SQL is unavailable', async () => {
    m.jira.requestJiraRaw.mockRejectedValue(new Error('nope'));
    m.jira.searchJql.mockImplementation(async (jql, fields) => {
      if (jql.includes('ghostlineStatus')) throw new Error("Field 'ghostlineStatus' does not exist");
      return [issue(1, '2026-12-05T00:00:00Z', 'Ana')];
    });
    m.sql.ensureSchema.mockRejectedValueOnce(new Error('sql down'));
    const r = await call('getFixRate', { projectKey: 'FAC', days: 30 });
    expect(r.error).toBeUndefined();
    expect(r.reported.done).toBe(1);
    expect(r.breakdown.unverified).toBe(1);
    expect(r.auditRun).toBeNull();
  });

  it('returns {error} without project access or a valid key', async () => {
    m.requestJira.mockResolvedValue(jsonRes({ permissions: { BROWSE_PROJECTS: { havePermission: false } } }));
    expect((await call('getFixRate', { projectKey: 'FAC' })).error).toBe("Project FAC wasn't found, or you don't have access to it.");
    // #361: both gadget calls go through the audit's shared project check.
    expect((await call('getWorstThumb', { projectKey: 'FAC', issueKey: 'FAC-1' })).error).toBe("Project FAC wasn't found, or you don't have access to it.");
    expect((await call('getFixRate', {})).error).toMatch(/project key/);
  });

  it('lists projects through the shared audit handler', async () => {
    m.requestJira.mockResolvedValue(jsonRes({ values: [{ key: 'FAC', name: 'Facilities' }], isLast: true }));
    expect(await call('listProjects')).toEqual([{ key: 'FAC', name: 'Facilities' }]);
  });
});

const failItem = (n, confidence, extra = {}) => ({
  issueKey: `FAC-${n}`,
  summary: `Item ${n}`,
  assignee: 'Bo',
  verdict: 'fail',
  confidence,
  flags: '[]',
  reasons: JSON.stringify(['The reported problem is still visible in the after photo (sure)']),
  afterId: String(900 + n),
  evidence: null,
  ...extra,
});

describe('worst still-broken items', () => {
  it('keeps audit fails in the window that are still broken live, highest certainty first', () => {
    const doneIssues = [1, 2, 3, 4, 5].map((n) => issue(n, `2026-12-${String(10 + n).padStart(2, '0')}T00:00:00Z`, 'Bo'));
    const auditItems = [
      failItem(1, 80),
      failItem(2, 95),
      failItem(3, 99), // live says verified now (reviewer approved)
      { ...failItem(4, 90), verdict: 'pass' },
      failItem(5, 80),
      failItem(9, 100), // not Done in the window
    ];
    const w = pickWorst({ doneIssues, live: { verified: new Set(['FAC-3']), broken: new Set(['FAC-1']) }, auditItems, now: NOW });
    expect(w.map((x) => x.issueKey)).toEqual(['FAC-2', 'FAC-5', 'FAC-1']);
    expect(w[0]).toMatchObject({ summary: 'Item 2', confidence: 95, doneDaysAgo: 5, hasPhoto: true, reason: 'Problem still visible', detail: 'The reported problem is still visible in the after photo' });
  });

  it('says what is wrong in one short line', () => {
    expect(worstReason({ flags: [{ code: 'after_identical_to_before', hard: true }] })).toBe('Same photo');
    expect(
      worstReason({ issueKey: 'FAC-2', flags: [{ code: 'after_reused_from_other_issue', hard: true, detail: 'Matches the after photo of FAC-7.' }] }),
    ).toBe('Photo reused from FAC-7');
    expect(worstReason({ flags: [], evidence: { answers: { samePlace: 'no' } } })).toBe('Photo shows a different place');
    expect(worstReason({ flags: [], evidence: { answers: { samePlace: 'yes', defectResolved: 'no' } } })).toBe('Problem still visible');
    expect(worstReason({ flags: [], reasons: [] })).toBe('Fix not shown in the photo');
  });

  it('a reviewer-rejected item says so, with the note, not the model reason', () => {
    const doneIssues = [issue(1, '2026-12-15T00:00:00Z', 'Bo'), issue(2, '2026-12-15T00:00:00Z', 'Bo')];
    const state = (verdict, note) => ({
      status: 'override_fail',
      confidence: 75,
      review: note ? { note } : undefined,
      verdict: { verdict, confidence: 75, flags: [], reasons: [verdict === 'pass' ? 'The crack is filled and painted; it is no longer visible (sure).' : "Ghostline can't tell if the reported problem is fixed."], after: { attachmentId: '77' } },
    });
    const liveItems = [liveWorstItem('FAC-1', state('uncertain', 'Crack still visible at the top edge')), liveWorstItem('FAC-2', state('pass'))];
    const w = pickWorst({ doneIssues, live: { broken: new Set(['FAC-1', 'FAC-2']) }, liveItems, now: NOW });
    expect(w.map((x) => [x.issueKey, x.reason, x.detail])).toEqual([
      ['FAC-1', 'Rejected by a reviewer', 'Reviewer rejected this fix: "Crack still visible at the top edge"'],
      ['FAC-2', 'Rejected by a reviewer', 'Reviewer rejected this fix'],
    ]);
    // a hard photo check still names the photo problem
    expect(worstReason({ flags: [{ code: 'after_identical_to_before', hard: true }], reasons: ['Reviewer rejected this fix.'] })).toBe('Same photo');
  });

  it('crops a 4:3 region around the box and maps the box into it', () => {
    const r = thumbRegion({ x1: 400, y1: 300, x2: 500, y2: 400 }, 1000, 750);
    expect((r.x2 - r.x1) / (r.y2 - r.y1)).toBeCloseTo(4 / 3, 1);
    expect(r.x1).toBeLessThanOrEqual(400);
    expect(r.x2).toBeGreaterThanOrEqual(500);
    const b = boxInThumb({ x1: 400, y1: 300, x2: 500, y2: 400 }, r);
    expect(b.x1).toBeGreaterThan(0);
    expect(b.x2).toBeLessThan(1);
    // a box at the edge keeps the region inside the photo
    const edge = thumbRegion({ x1: 950, y1: 700, x2: 1000, y2: 750 }, 1000, 750);
    expect(edge.x2).toBe(1000);
    expect(edge.y2).toBe(750);
    expect(thumbRegion(null, 1000, 600)).toEqual({ x1: 100, y1: 0, x2: 900, y2: 600 });
    expect(thumbTarget({ afterId: 'x' })).toBeNull();
    expect(
      thumbTarget({ evidence: { after: { attachmentId: '12', analysedSize: { width: 10, height: 10 }, afterRegionBox: { x1: 1, y1: 1, x2: 2, y2: 2 }, remainingDefectBox: null } } }),
    ).toMatchObject({ attachmentId: '12', mark: 'reported-area' });
  });
});

describe('worst items in the resolvers', () => {
  const perms = (deny = []) =>
    m.requestJira.mockImplementation(async (r) => {
      const url = String(r?.value ?? r);
      if (url.includes('/attachment/')) return jsonRes({ id: '901' });
      const denied = deny.some((k) => url.includes(`issueKey=${k}`));
      return jsonRes({ permissions: { BROWSE_PROJECTS: { havePermission: !denied } } });
    });

  beforeEach(() => {
    vi.clearAllMocks();
    m.jira.requestJiraRaw.mockResolvedValue(jsonRes({ count: 10 }));
  });

  it('getFixRate returns up to 3 worst items the user can see', async () => {
    perms(['FAC-2']);
    m.jira.searchJql.mockImplementation(async (jql) => (jql.includes('ghostlineStatus') ? [] : [1, 2, 3, 4, 5].map((n) => issue(n, '2026-12-05T00:00:00Z', 'Bo'))));
    m.sql.getLatestAuditRun.mockResolvedValue({ id: 'run-1', state: 'done', startedAt: '2026-12-10T00:00:00Z' });
    m.sql.listAuditItems.mockResolvedValue([failItem(1, 70), failItem(2, 99), failItem(3, 90), failItem(4, 85), failItem(5, 60)]);
    const r = await call('getFixRate', { projectKey: 'FAC', days: 90 });
    expect(r.error).toBeUndefined();
    expect(r.worst.map((w) => w.issueKey)).toEqual(['FAC-3', 'FAC-4', 'FAC-1']);
  });

  it('getWorstThumb crops the after photo around the still-visible box', async () => {
    perms();
    m.sql.getLatestAuditRun.mockResolvedValue({ id: 'run-1' });
    m.sql.getAuditItem.mockResolvedValue(
      failItem(1, 95, {
        evidence: { after: { attachmentId: '901', analysedSize: { width: 1000, height: 750 }, remainingDefectBox: { x1: 400, y1: 300, x2: 500, y2: 400 }, afterRegionBox: null } },
      }),
    );
    m.photo.downloadAttachmentDecodable.mockResolvedValue({ buffer: Buffer.from('x'), decoded: { buffer: Buffer.from('img'), width: 500, height: 375 } });
    m.image.crop.mockResolvedValue({ buffer: Buffer.from('jpg'), width: 240, height: 180 });
    m.image.toDataUrl.mockReturnValue('data:image/jpeg;base64,anBn');
    const r = await call('getWorstThumb', { projectKey: 'FAC', issueKey: 'fac-1' });
    expect(r.error).toBeUndefined();
    expect(m.sql.getAuditItem).toHaveBeenCalledWith('run-1', 'FAC-1');
    expect(r.thumb).toMatchObject({ dataUrl: 'data:image/jpeg;base64,anBn', width: 240, height: 180, mark: 'still-visible' });
    // box was scaled to the decoded size (half) before cropping
    const [, region, opts] = m.image.crop.mock.calls[0];
    expect(region.x1).toBeLessThanOrEqual(200);
    expect(region.x2).toBeGreaterThanOrEqual(250);
    expect(opts).toMatchObject({ pad: 0, size: 240 });
    expect(r.thumb.box.x1).toBeGreaterThan(0);
  });

  it('getWorstThumb refuses keys outside the project and returns no thumb for non-fails', async () => {
    perms();
    expect((await call('getWorstThumb', { projectKey: 'FAC', issueKey: 'OPS-1' })).error).toBe("That isn't a work item key.");
    m.sql.getLatestAuditRun.mockResolvedValue({ id: 'run-1' });
    m.sql.getAuditItem.mockResolvedValue({ ...failItem(1, 90), verdict: 'pass' });
    expect(await call('getWorstThumb', { projectKey: 'FAC', issueKey: 'FAC-1' })).toEqual({ thumb: null });
    perms(['FAC-1']);
    expect((await call('getWorstThumb', { projectKey: 'FAC', issueKey: 'FAC-1' })).error).toBe("Work item wasn't found, or you don't have access to it.");
    expect(m.photo.downloadAttachmentDecodable).not.toHaveBeenCalled();
  });
});
