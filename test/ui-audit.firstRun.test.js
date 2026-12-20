// Audit page getting-started guide (static/audit/src/lib/firstRun.js): steps derived from Jira and the live verdict record.
import { describe, it, expect } from 'vitest';
import {
  DEFAULT_SAMPLE_KEY,
  STEP_ORDER,
  blockCandidate,
  blockedKey,
  deriveSteps,
  guideMode,
  guideRequest,
  hasAfterPhoto,
  liveSuggestions,
  liveVerdictOf,
  readBlocked,
  sampleCandidates,
} from '../static/audit/src/lib/firstRun.js';

const hist = (n, over = {}) => ({ issueKey: `GHST-${n}`, caseId: `history-${String(n).padStart(2, '0')}`, done: true, hasBefore: true, hasAfter: true, attachments: [], ...over });
const live = (n, over = {}) => ({ issueKey: `GHST-${16 + n}`, caseId: `live-${String(n).padStart(2, '0')}`, summary: `Live ${n}`, done: false, hasBefore: true, hasAfter: false, attachments: [`before-live-0${n}.jpg`], ...over });
const sampleSet = () => [...Array.from({ length: 16 }, (_, i) => hist(i + 1)), ...Array.from({ length: 8 }, (_, i) => live(i + 1))];
const states = (d) => Object.fromEntries(d.steps.map((s) => [s.id, s.state]));

describe('deriveSteps', () => {
  it('a fresh site: load sample data is next, nothing else possible', () => {
    const d = deriveSteps({ sampleKey: null, issues: [], run: null });
    expect(states(d)).toEqual({ sample: 'next', audit: 'waiting', verify: 'waiting', gate: 'waiting', block: 'waiting' });
    expect(d.doneCount).toBe(0);
    expect(d.total).toBe(5);
    expect(d.allDone).toBe(false);
  });

  it('after the install: audit is next, live verification already possible', () => {
    const d = deriveSteps({ sampleKey: 'GHST', issues: sampleSet(), run: null });
    expect(states(d)).toEqual({ sample: 'done', audit: 'next', verify: 'ready', gate: 'ready', block: 'waiting' });
    expect(d.history).toBe(16);
    expect(d.live).toBe(8);
  });

  it('after the audit: verifying a live work item is next; the gate installed with the samples already lets the block step run', () => {
    const d = deriveSteps({ sampleKey: 'GHST', issues: sampleSet(), run: { id: 'r1', state: 'running' }, gate: { on: true } });
    expect(states(d)).toEqual({ sample: 'done', audit: 'done', verify: 'next', gate: 'done', block: 'ready' });
    expect(d.next).toBe('verify');
  });

  it('an after photo alone does not finish "Verify a fix live": the check may still be running or never have started', () => {
    const issues = sampleSet();
    issues[17] = live(2, { attachments: ['before-live-02.jpg', 'ghostline-after-1765.jpg'] });
    const d = deriveSteps({ sampleKey: 'GHST', issues, run: { id: 'r1' } });
    expect(states(d)).toMatchObject({ verify: 'next' });
    expect(d.next).toBe('verify');
    expect(hasAfterPhoto(live(1, { hasAfter: true }))).toBe(true);
    expect(hasAfterPhoto(live(1))).toBe(false);
  });

  it('a verdict from a live check (pass, fail or uncertain) finishes it', () => {
    for (const verdict of ['pass', 'fail', 'uncertain']) {
      const d = deriveSteps({ sampleKey: 'GHST', issues: sampleSet(), run: { id: 'r1' }, liveVerdict: { issueKey: 'GHST-18', verdict } });
      expect(states(d)).toMatchObject({ verify: 'done', gate: 'next', block: 'waiting' });
      expect(d.allDone).toBe(false);
    }
    const all = deriveSteps({ sampleKey: 'GHST', issues: sampleSet(), run: { id: 'r1' }, gate: { on: true }, blocked: { issueKey: 'GHST-18' }, liveVerdict: { issueKey: 'GHST-18', verdict: 'fail' } });
    expect(all.allDone).toBe(true);
    expect(all.doneCount).toBe(STEP_ORDER.length);
  });

  it('ignores anything that is not a live verdict, and needs the sample data', () => {
    for (const liveVerdict of [null, {}, { issueKey: 'GHST-18' }, { issueKey: 'GHST-18', verdict: 'override_pass' }, { issueKey: '', verdict: 'pass' }, { verdict: 'pass' }]) {
      expect(deriveSteps({ sampleKey: 'GHST', issues: sampleSet(), run: { id: 'r1' }, liveVerdict }).steps[2].done).toBe(false);
    }
    expect(liveVerdictOf({ issueKey: 'GHST-18', verdict: 'pass', at: 'x' })).toEqual({ issueKey: 'GHST-18', verdict: 'pass', at: 'x' });
    expect(liveVerdictOf({ issueKey: 'GHST-18', verdict: 'skipped' })).toBe(null);
    // No sample data: nothing to show the step against.
    expect(deriveSteps({ sampleKey: null, issues: [], liveVerdict: { issueKey: 'KAN-1', verdict: 'pass' } }).steps[2].done).toBe(false);
    // Closed samples with after photos (the history set) never count either.
    expect(deriveSteps({ sampleKey: 'GHST', issues: [hist(1)], run: null }).steps[2].done).toBe(false);
  });
});

describe('Done gate steps', () => {
  it('the gate is done only when Jira says it is on; unknown or off leaves it to do', () => {
    for (const gate of [null, { on: null }, { on: false, manual: { reason: 'shared' } }]) {
      expect(deriveSteps({ sampleKey: 'GHST', issues: sampleSet(), run: { id: 'r' }, gate }).steps[3]).toMatchObject({ id: 'gate', done: false });
    }
    // Without sample data there is nothing to put a gate on.
    expect(deriveSteps({ sampleKey: null, issues: [], gate: { on: true } }).steps[3]).toMatchObject({ done: false, state: 'waiting' });
  });

  it('"See the gate block a fake fix" needs the gate on and an open sample; done once a block is stored', () => {
    const closed = sampleSet().map((it) => ({ ...it, done: true }));
    expect(states(deriveSteps({ sampleKey: 'GHST', issues: closed, run: { id: 'r' }, gate: { on: true } })).block).toBe('waiting');
    expect(states(deriveSteps({ sampleKey: 'GHST', issues: sampleSet(), run: { id: 'r' }, gate: { on: false } })).block).toBe('waiting');
    const d = deriveSteps({ sampleKey: 'GHST', issues: sampleSet(), run: { id: 'r' }, gate: { on: true }, blocked: { issueKey: 'GHST-18' } });
    expect(d.steps[4]).toMatchObject({ id: 'block', done: true, state: 'done' });
  });

  it('tries the fix that is not a fix first, then a reused photo, else any open sample', () => {
    expect(blockCandidate([{ issueKey: 'GHST-17', scenario: 'pass' }, { issueKey: 'GHST-20', scenario: 'reused' }, { issueKey: 'GHST-18', scenario: 'fail' }])?.issueKey).toBe('GHST-18');
    expect(blockCandidate([{ issueKey: 'GHST-17', scenario: 'pass' }, { issueKey: 'GHST-20', scenario: 'reused' }])?.issueKey).toBe('GHST-20');
    expect(blockCandidate([{ issueKey: 'GHST-17', scenario: null }])?.issueKey).toBe('GHST-17');
    expect(blockCandidate([])).toBeNull();
  });

  it('skips an open sample Ghostline already passed or a reviewer approved: the gate would let it through', () => {
    const fail = { issueKey: 'GHST-18', scenario: 'fail', ghostStatus: 'override_pass' };
    const reused = { issueKey: 'GHST-20', scenario: 'reused', ghostStatus: null };
    expect(blockCandidate([fail, reused])?.issueKey).toBe('GHST-20');
    expect(blockCandidate([{ ...fail, ghostStatus: 'pass' }, { issueKey: 'GHST-17', scenario: 'pass', ghostStatus: 'fail' }])?.issueKey).toBe('GHST-17');
    expect(blockCandidate([{ ...fail, ghostStatus: 'pass' }])).toBeNull();
    // A sample that failed or awaits review is still a fake fix to try.
    expect(blockCandidate([{ ...fail, ghostStatus: 'fail' }, reused])?.issueKey).toBe('GHST-18');
    expect(blockCandidate([{ ...fail, ghostStatus: 'pending_review' }, reused])?.issueKey).toBe('GHST-18');
  });

  it('finds a fake fix past the three suggested when the first ones already pass', () => {
    const cases = [
      { id: 'live-01', scenario: 'fail' },
      { id: 'live-02', scenario: 'reused' },
      { id: 'live-03', scenario: 'wrong-place' },
      { id: 'live-04', scenario: 'reused' },
    ];
    const issues = [live(1, { ghostStatus: 'override_pass' }), live(2, { ghostStatus: 'pass' }), live(3), live(4)];
    expect(liveSuggestions(issues, cases)[0]).toMatchObject({ issueKey: 'GHST-17', ghostStatus: 'override_pass' });
    expect(blockCandidate(liveSuggestions(issues, cases, 99))?.issueKey).toBe('GHST-20');
  });

  it('remembers the block per sample project and survives bad storage', () => {
    const store = new Map();
    const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
    expect(readBlocked(storage, 'GHST')).toBeNull();
    storage.setItem(blockedKey('GHST'), JSON.stringify({ issueKey: 'GHST-18', message: 'Ghostline: Done is blocked' }));
    expect(readBlocked(storage, 'GHST')).toMatchObject({ issueKey: 'GHST-18' });
    expect(readBlocked(storage, 'KAN')).toBeNull();
    storage.setItem(blockedKey('KAN'), '{not json');
    expect(readBlocked(storage, 'KAN')).toBeNull();
    expect(readBlocked(null, 'GHST')).toBeNull();
    expect(readBlocked({ getItem: () => { throw new Error('blocked'); } }, 'GHST')).toBeNull();
  });
});

describe('guideMode', () => {
  it('replaces the empty dashboard on a site with nothing audited', () => {
    expect(guideMode({ projectKey: 'KAN' })).toBe('landing');
    expect(guideMode({ projectKey: 'GHST', sampleKey: 'GHST' })).toBe('landing');
  });

  it('shrinks to one line once the sample project is audited, and goes away when all is done', () => {
    const run = { id: 'r' };
    expect(guideMode({ projectKey: 'GHST', sampleKey: 'GHST', sampleRun: run, currentRun: run })).toBe('strip');
    expect(guideMode({ projectKey: 'GHST', sampleKey: 'GHST', sampleRun: run, currentRun: run, allDone: true })).toBe('hidden');
  });

  it('stays out of the way on a project already audited without sample data, or when hidden', () => {
    expect(guideMode({ projectKey: 'FAC', currentRun: { id: 'r' } })).toBe('hidden');
    expect(guideMode({ projectKey: 'FAC', sampleKey: 'GHST', currentRun: { id: 'r' } })).toBe('hidden');
    expect(guideMode({ projectKey: 'KAN', hiddenByUser: true })).toBe('hidden');
    expect(guideMode({ loaded: false })).toBe('hidden');
  });

  it('shows your own project its audit dashboard (Run audit) once the sample project was audited', () => {
    expect(guideMode({ projectKey: 'KAN', sampleKey: 'GHST', sampleRun: { id: 'r' } })).toBe('hidden');
    // Before the sample audit, the guide still greets a new project.
    expect(guideMode({ projectKey: 'KAN', sampleKey: 'GHST' })).toBe('landing');
    // On the sample project itself, the strip stays.
    expect(guideMode({ projectKey: 'GHST', sampleKey: 'GHST', sampleRun: { id: 'r' } })).toBe('strip');
    // Getting started still opens it.
    expect(guideMode({ projectKey: 'KAN', sampleKey: 'GHST', sampleRun: { id: 'r' }, forced: true })).toBe('landing');
  });

  it('opens in full when asked for (Getting started, or the panel link), above an existing audit', () => {
    expect(guideMode({ projectKey: 'FAC', currentRun: { id: 'r' }, hiddenByUser: true, forced: true })).toBe('open');
    expect(guideMode({ projectKey: 'KAN', hiddenByUser: true, forced: true })).toBe('landing');
  });
});

describe('helpers', () => {
  it('looks for sample data in the current project, then in GHST when it exists', () => {
    expect(sampleCandidates('KAN', [{ key: 'KAN' }])).toEqual(['KAN']);
    expect(sampleCandidates('KAN', [{ key: 'KAN' }, { key: DEFAULT_SAMPLE_KEY }])).toEqual(['KAN', 'GHST']);
    expect(sampleCandidates('GHST', [{ key: 'GHST' }])).toEqual(['GHST']);
    expect(sampleCandidates(null, [])).toEqual([]);
  });

  it('reads ?guide= from the page route', () => {
    expect(guideRequest('?guide=sample')).toBe('sample');
    expect(guideRequest('/?project=FAC&guide=1')).toBe('open');
    expect(guideRequest('?project=FAC')).toBeNull();
    expect(guideRequest('')).toBeNull();
  });

  it('suggests the most telling open work items first, with the installer scenario words', () => {
    const cases = [
      { id: 'live-01', scenario: 'pass' },
      { id: 'live-02', scenario: 'fail' },
      { id: 'live-04', scenario: 'reused' },
      { id: 'live-05', scenario: 'uncertain' },
    ];
    const s = liveSuggestions([live(1), live(5), live(4), live(2), hist(3)], cases);
    expect(s.map((x) => x.caseId)).toEqual(['live-02', 'live-04', 'live-01']);
    expect(s[0]).toMatchObject({ issueKey: 'GHST-18', scenario: 'fail', verified: false });
    // Without the manifest the open ones still show, in case order.
    expect(liveSuggestions([live(3), live(1)], []).map((x) => x.caseId)).toEqual(['live-01', 'live-03']);
  });
});
