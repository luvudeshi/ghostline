import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => ({ requestJira: vi.fn() }));
vi.mock('@forge/api', () => {
  const route = (strings, ...vals) => ({ value: strings.reduce((acc, s, i) => acc + s + (i < vals.length ? encodeURIComponent(vals[i]) : ''), '') });
  const api = { asUser: () => ({ requestJira: m.requestJira }), asApp: () => ({ requestJira: m.requestJira }) };
  return { default: api, route, asUser: api.asUser, asApp: api.asApp };
});

const f = await import('../src/rovo/format.js');

beforeEach(() => {
  vi.clearAllMocks();
  f._resetSiteBaseCache();
});

describe('site base URL and links', () => {
  it('prefers the invocation context, then a non-gateway self link, then cached /serverInfo', async () => {
    expect(await f.resolveSiteBase({ context: { jira: { url: 'https://acme.atlassian.net/browse/FAC-1?x=1' } } })).toBe('https://acme.atlassian.net');
    expect(await f.resolveSiteBase({}, { self: 'https://acme.atlassian.net/rest/api/3/issue/10001' })).toBe('https://acme.atlassian.net');
    expect(m.requestJira).not.toHaveBeenCalled();

    m.requestJira.mockResolvedValue({ ok: true, json: async () => ({ baseUrl: 'https://site.atlassian.net' }) });
    const gateway = { self: 'https://api.atlassian.com/ex/jira/abc/rest/api/3/issue/1' };
    expect(await f.resolveSiteBase({}, gateway)).toBe('https://site.atlassian.net');
    expect(await f.resolveSiteBase({}, gateway)).toBe('https://site.atlassian.net');
    expect(m.requestJira).toHaveBeenCalledTimes(1);
    expect(m.requestJira.mock.calls[0][0].value).toBe('/rest/api/3/serverInfo');
  });

  it('returns null (no guessed links) when the site is unknown', async () => {
    m.requestJira.mockRejectedValue(new Error('offline'));
    expect(await f.resolveSiteBase({ context: { jira: { url: 'http://insecure/x' } } })).toBeNull();
    expect(f.linksFor(null, ['FAC-1'])).toEqual({});
  });

  it('builds deduped, capped browse links', () => {
    const links = f.linksFor('https://s.atlassian.net', ['FAC-1', 'FAC-1', null, 'FAC-2'], 15);
    expect(links).toEqual({ 'FAC-1': 'https://s.atlassian.net/browse/FAC-1', 'FAC-2': 'https://s.atlassian.net/browse/FAC-2' });
    expect(Object.keys(f.linksFor('https://s', Array.from({ length: 30 }, (_, i) => `A-${i}`)))).toHaveLength(f.MAX_LINKS);
  });
});

describe('issue summaries', () => {
  const failState = {
    issueKey: 'FAC-12',
    status: 'fail',
    verdict: 'fail',
    confidence: 95,
    samePlace: 'yes',
    defectResolved: 'no',
    claimSupported: 'no',
    reasons: ['The leak is still visible under the sink'],
    flags: [],
    defect: { label: 'water leak' },
  };

  it('fail: verdict line, three checks, evidence and next step in 4 lines', () => {
    const text = f.issueSummary(failState, { title: 'Leak under sink' });
    const lines = text.split('\n');
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe('FAC-12 (Leak under sink): FAIL (not fixed), 95% confidence. Defect: water leak.');
    expect(lines[1]).toBe('Checks: same place: yes; defect gone: NO; matches resolution comment: NO.');
    expect(lines[2]).toBe('Evidence: The leak is still visible under the sink.');
    expect(lines[3]).toMatch(/^Next: reopen or reassign/);
  });

  it('a hard flag is the evidence line and drives the next step', () => {
    const s = { ...failState, flags: [{ code: 'after_reused_from_other_issue', hard: true, detail: 'matches FAC-7' }] };
    const text = f.issueSummary(s);
    expect(text).toMatch(/Forensics: the AFTER photo matches a photo already attached to another work item \(matches FAC-7\)\./);
    expect(text).toMatch(/Next: ask for a new AFTER photo taken on site/);
  });

  it('never calls an unverified item fixed', () => {
    expect(f.issueSummary({ issueKey: 'FAC-3', status: 'none', message: 'Ghostline has not analysed this work item yet.' })).toBe(
      'FAC-3: NOT VERIFIED (no photo evidence analysed yet).\nGhostline has not analysed this work item yet.\nNext: attach a BEFORE photo (reporter) and an AFTER photo (technician), then run verify-fix.',
    );
    expect(f.issueSummary({ issueKey: 'FAC-3', status: 'verifying', pending: true })).toMatch(/VERIFYING .*\nNext: the check is still running/);
    expect(f.verdictLine({ issueKey: 'FAC-4', status: 'override_pass', confidence: 60 })).toBe('FAC-4: PASS by reviewer override, 60% confidence.');
  });

  it('summaries stay within 2-5 lines for every status', () => {
    for (const status of ['none', 'baselined', 'verifying', 'pass', 'fail', 'uncertain', 'override_pass', 'override_fail']) {
      const n = f.issueSummary({ ...failState, status, review: { decision: 'approve', note: 'ok' } }).split('\n').length;
      expect(n).toBeGreaterThanOrEqual(2);
      expect(n).toBeLessThanOrEqual(5);
    }
  });
});

describe('audit views', () => {
  const byAssignee = [
    { name: 'Northside Plumbing', total: 9, fail: 5, uncertain: 1 },
    { name: 'Priya', total: 8, fail: 1, uncertain: 0 },
    { name: 'Rapid HVAC', total: 8, fail: 2, uncertain: 1 },
    { name: 'Temp', total: 1, fail: 1, uncertain: 0 },
  ];

  it('ranks by real fix rate (verified / audited), low-sample rows last', () => {
    const r = f.rankAssignees(byAssignee);
    expect(r.map((x) => [x.rank, x.name, x.realFixRatePercent, x.lowSample])).toEqual([
      [1, 'Northside Plumbing', 33.3, false],
      [2, 'Rapid HVAC', 62.5, false],
      [3, 'Priya', 87.5, false],
      [4, 'Temp', 0, true],
    ]);
    expect(r[0]).toMatchObject({ audited: 9, verifiedFixed: 3, stillBroken: 5, needsReview: 1, stillBrokenPercent: 55.6 });
  });

  it('links recurrence pairs into oldest-first chains (and survives cycles)', () => {
    expect(
      f.recurrenceChains([
        { issueKey: 'FAC-40', of: 'FAC-22' },
        { issueKey: 'FAC-22', of: 'FAC-9' },
        { issueKey: 'FAC-50', of: 'FAC-31' },
      ]),
    ).toEqual([
      ['FAC-9', 'FAC-22', 'FAC-40'],
      ['FAC-31', 'FAC-50'],
    ]);
    expect(f.recurrenceChains([{ issueKey: 'A-1', of: 'A-2' }, { issueKey: 'A-2', of: 'A-1' }])).toHaveLength(1);
  });

  it('headline: rate, denominator, uncertain upper bound, worst contractor, partial runs', () => {
    const summary = { judged: 25, stillBrokenRate: 0.32, stillBrokenUpperBound: 0.4, counts: { pass: 15, fail: 8, uncertain: 2, skipped: 0 } };
    const ranked = f.rankAssignees(byAssignee);
    expect(f.auditHeadline('FAC', { state: 'done' }, summary, ranked)).toBe(
      '32% of 25 audited Done work items still show the problem (up to 40% including 2 needing review); worst real fix rate: Northside Plumbing 33.3% (3 of 9).',
    );
    expect(f.auditHeadline('FAC', { state: 'running', processed: 25, eligible: 40 }, summary, [])).toMatch(/\. Partial: 25 of 40 processed so far\.$/);
    expect(f.auditHeadline('FAC', { state: 'running', processed: 0, eligible: 40 }, { judged: 0 })).toBe('FAC: audit running, no work items judged yet (0 of 40 processed).');
  });

  it('worst offenders carry reasons (hard flags explained), assignee and flags; clusters list assignees', () => {
    const items = [
      { issueKey: 'FAC-1', assignee: 'Ann', flags: [{ code: 'after_reused_from_other_issue', hard: true, detail: 'FAC-2' }] },
      { issueKey: 'FAC-2', assignee: 'Bob', flags: [] },
    ];
    const summary = {
      worst: [{ issueKey: 'FAC-1', summary: 'Tile', assignee: 'Ann', confidence: 95, reason: 'Hard flag' }],
      reusedClusters: [['FAC-1', 'FAC-2']],
    };
    expect(f.worstOffenders(summary, items)[0]).toEqual({
      issueKey: 'FAC-1',
      title: 'Tile',
      assignee: 'Ann',
      confidence: 95,
      reason: 'Forensics: the AFTER photo matches a photo already attached to another work item (FAC-2)',
      flags: ['after_reused_from_other_issue'],
    });
    expect(f.reusedPhotoClusters(summary, items)).toEqual([{ issueKeys: ['FAC-1', 'FAC-2'], size: 2, assignees: ['Ann', 'Bob'] }]);
  });

  it('audit summary is 2-5 lines and ends with a next step', () => {
    const summary = { judged: 25, stillBrokenRate: 0.32, stillBrokenUpperBound: 0.4, counts: { uncertain: 2 } };
    const ranked = f.rankAssignees(byAssignee);
    const text = f.auditSummaryText({
      projectKey: 'FAC',
      run: { state: 'done', days: 180 },
      summary,
      ranked,
      worst: [{ issueKey: 'FAC-31', assignee: 'Northside Plumbing', reason: 'still cracked' }],
      clusters: [{ issueKeys: ['FAC-7', 'FAC-19'] }],
      chains: [{ chain: ['FAC-9', 'FAC-22', 'FAC-40'] }],
    });
    const lines = text.split('\n');
    expect(lines.length).toBeGreaterThanOrEqual(2);
    expect(lines.length).toBeLessThanOrEqual(5);
    expect(lines[0]).toMatch(/^FAC, last 180 days: 32% of 25 audited/);
    expect(lines[1]).toBe('Worst real fix rates: Northside Plumbing 33.3% (3/9), Rapid HVAC 62.5% (5/8), Priya 87.5% (7/8).');
    expect(text).toMatch(/1 reused-photo cluster \(FAC-7\+FAC-19\); 1 recurrence chain \(FAC-9 > FAC-22 > FAC-40\)/);
    expect(lines.at(-1)).toMatch(/^Next: reopen FAC-31/);
  });
});

describe('explain-verdict narrative', () => {
  const state = (over = {}) => ({
    status: 'uncertain',
    baseline: {
      defectLabel: 'cracked tile',
      defectBox: { x1: 1, y1: 1, x2: 5, y2: 5 },
      before: { attachmentId: '1', filename: 'before.jpg', dhash: '0000000000000000', gps: { lat: 51.5, lon: -0.1 }, capturedAt: '2026-12-01T10:00:00Z' },
    },
    capture: { alignmentScore: 0.72 },
    verdict: {
      verdict: 'uncertain',
      confidence: 55,
      samePlace: 'yes',
      defectResolved: 'uncertain',
      claimSupported: 'yes',
      reasons: ['Defect area: grout line partly hidden'],
      flags: [{ code: 'no_exif', hard: false, detail: '' }],
      after: { attachmentId: '2', filename: 'ghostline-after-1.jpg', dhash: 'ffff000000000000' },
      resolutionComment: 'Replaced the tile',
      model: 'claude-opus-5-5',
      evidenceAttachmentId: '9',
      analysis: {
        samePlaceConfidence: 90,
        samePlaceReason: 'same drain and wall',
        resolvedConfidence: 50,
        observation: 'grout line partly hidden',
        claimConfidence: 80,
        claimReason: 'new tile visible',
        claims: [{ claim: 'replaced the tile', assessment: 'supported' }],
        beforeCropRegion: {},
        afterCropRegion: {},
        threshold: 70,
        models: ['claude-opus-5-5'],
      },
      createdAt: '2026-12-02T10:00:00Z',
      ...over,
    },
  });

  it('walks forensics -> localize/crop/compare -> answers -> decision, with reviewer checks', () => {
    const e = f.explainVerdict('FAC-12', state(), { title: 'Cracked tile' });
    expect(e).toMatchObject({ issueKey: 'FAC-12', title: 'Cracked tile', status: 'uncertain', verdict: 'uncertain', confidence: 55, gateOpen: false });
    expect(e.forensics.map((c) => c.result)).toEqual(['passed', 'passed', 'not checkable', 'not checkable', 'passed']);
    expect(e.forensics[0].detail).toBe('hash distance 16 of 64 (identical is 4 or less)');
    expect(e.forensics[4].detail).toBe('72% aligned');
    expect(e.questions.map((q) => [q.key, q.answer, q.confidence])).toEqual([
      ['samePlace', 'yes', 90],
      ['defectResolved', 'uncertain', 50],
      ['claimSupported', 'yes', 80],
    ]);
    expect(e.questions[2].claims).toEqual([{ claim: 'replaced the tile', assessment: 'supported' }]);
    expect(e.compared).toMatchObject({ defect: { label: 'cracked tile', located: true }, zoomedCrops: true, passThreshold: 70, resolutionComment: 'Replaced the tile' });
    expect(e.narrative[0]).toMatch(/^1\. Forensics first \(deterministic, no AI\): no check flagged anything\. Not checkable: capture time, location\.$/);
    expect(e.narrative[1]).toBe('2. Claude located the cracked tile in the BEFORE photo (boxed), found the same spot in the AFTER photo, and compared zoomed crops of that region.');
    expect(e.narrative[2]).toBe('3. Answers: same place: yes (90%); defect gone: uncertain (50%); claim supported: yes (80%).');
    expect(e.narrative[3]).toMatch(/^4\. Decision: Not every condition for PASS was met \(defectResolved = uncertain\)/);
    expect(e.reviewerChecklist).toEqual(
      expect.arrayContaining([expect.stringMatching(/evidence image/), expect.stringMatching(/original camera photo/), 'Zoom into the boxed region: is the cracked tile still visible?']),
    );
  });

  it('hard flags: says the AI was skipped and names rule 1', () => {
    const e = f.explainVerdict(
      'FAC-12',
      state({ verdict: 'fail', confidence: 95, flags: [{ code: 'after_identical_to_before', hard: true, detail: 'distance 0' }] }),
    );
    expect(e.status).toBe('uncertain'); // status comes from the state, not the verdict
    expect(e.forensics[0].result).toBe('flagged');
    expect(e.narrative[1]).toMatch(/AI comparison was skipped/);
    expect(e.decisionRule).toMatch(/hard forensic flag forces FAIL/);
    expect(e.questions.every((q) => q.asked === false)).toBe(true);
  });

  it('reviewer overrides and missing verdicts are explained plainly', () => {
    const over = { ...state(), status: 'override_pass', review: { decision: 'approve', note: 'Checked on site' } };
    const e = f.explainVerdict('FAC-12', over);
    expect(e.decisionRule).toMatch(/reviewer approved the fix.*the model had said UNCERTAIN/);
    expect(e.narrative.at(-1)).toBe('Reviewer note: "Checked on site".');
    expect(e.gateOpen).toBe(true);
    expect(f.explainVerdict('FAC-1', { status: 'baselined', baseline: { defectLabel: 'leak' } }).narrative).toEqual([
      'The BEFORE photo was analysed (defect: leak), but no AFTER photo has been verified yet.',
    ]);
    expect(f.explainVerdict('FAC-1', null)).toMatchObject({ status: 'none', verdict: null, forensics: [], questions: [] });
  });

  it('no resolution comment makes the claim question not applicable; GPS distance is reported', () => {
    const s = state({ resolutionComment: null });
    s.verdict.after.gps = { lat: 51.5001, lon: -0.1 };
    s.verdict.after.capturedAt = '2026-12-02T09:00:00Z';
    s.verdict.flags = [];
    const e = f.explainVerdict('FAC-12', s);
    expect(e.questions[2]).toMatchObject({ answer: 'not applicable', confidence: null });
    expect(e.forensics[2]).toMatchObject({ result: 'passed', detail: 'taken 2026-12-02T09:00:00Z' });
    expect(e.forensics[3]).toMatchObject({ result: 'passed', detail: '11 m apart' });
  });
});

describe('manifest wiring for explain-verdict', () => {
  it('declares a GET action exposed to the agent, skill and MCP server, with descriptions within Forge limits', async () => {
    const { readFileSync } = await import('node:fs');
    const yaml = (await import('js-yaml')).default;
    const mf = yaml.load(readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8'));
    const action = mf.modules.action.find((a) => a.key === 'explain-verdict');
    expect(action).toMatchObject({ function: 'rovo-actions', actionVerb: 'GET' });
    expect(action.inputs.issueKey.required).toBe(true);
    expect(mf.modules['rovo:agent'][0].actions).toContain('explain-verdict');
    expect(mf.modules['rovo:mcp'][0].tools).toContain('explain-verdict');
    expect(mf.modules['rovo:skill'][0].dependencies.tools).toContain('explain-verdict');
    for (const a of mf.modules.action) expect(a.description.length, a.key).toBeLessThanOrEqual(255);
    const src = readFileSync(new URL('../src/rovo/actions.js', import.meta.url), 'utf8');
    const keys = [...src.match(/ACTION_KEYS = \[([^\]]+)\]/)[1].matchAll(/'([a-z-]+)'/g)].map((x) => x[1]);
    expect(keys.sort()).toEqual(mf.modules.action.map((a) => a.key).sort());
    expect(src).toMatch(/'explain-verdict': explainVerdict/);
    const skill = readFileSync(new URL('../skills/ghostline-verifier/SKILL.md', import.meta.url), 'utf8');
    expect(skill).toMatch(/allowed-tools:.*explain-verdict/);
    expect(readFileSync(new URL('../mcp/SKILL.md', import.meta.url), 'utf8')).toMatch(/`explain-verdict`/);
  });
});
