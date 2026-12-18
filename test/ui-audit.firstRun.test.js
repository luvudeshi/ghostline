// Audit page getting-started guide (static/audit/src/lib/firstRun.js): steps derived from Jira, no storage.
import { describe, it, expect } from 'vitest';
import {
  DEFAULT_SAMPLE_KEY,
  deriveSteps,
  guideMode,
  guideRequest,
  hasAfterPhoto,
  liveSuggestions,
  sampleCandidates,
} from '../static/audit/src/lib/firstRun.js';

const hist = (n, over = {}) => ({ issueKey: `GHST-${n}`, caseId: `history-${String(n).padStart(2, '0')}`, done: true, hasBefore: true, hasAfter: true, attachments: [], ...over });
const live = (n, over = {}) => ({ issueKey: `GHST-${16 + n}`, caseId: `live-${String(n).padStart(2, '0')}`, summary: `Live ${n}`, done: false, hasBefore: true, hasAfter: false, attachments: [`before-live-0${n}.jpg`], ...over });
const sampleSet = () => [...Array.from({ length: 16 }, (_, i) => hist(i + 1)), ...Array.from({ length: 8 }, (_, i) => live(i + 1))];
const states = (d) => Object.fromEntries(d.steps.map((s) => [s.id, s.state]));

describe('deriveSteps', () => {
  it('a fresh site: load sample data is next, nothing else possible', () => {
    const d = deriveSteps({ sampleKey: null, issues: [], run: null });
    expect(states(d)).toEqual({ sample: 'next', audit: 'waiting', verify: 'waiting' });
    expect(d.doneCount).toBe(0);
    expect(d.allDone).toBe(false);
  });

  it('after the install: audit is next, live verification already possible', () => {
    const d = deriveSteps({ sampleKey: 'GHST', issues: sampleSet(), run: null });
    expect(states(d)).toEqual({ sample: 'done', audit: 'next', verify: 'ready' });
    expect(d.history).toBe(16);
    expect(d.live).toBe(8);
  });

  it('after the audit: verifying a live work item is the last step', () => {
    const d = deriveSteps({ sampleKey: 'GHST', issues: sampleSet(), run: { id: 'r1', state: 'running' } });
    expect(states(d)).toEqual({ sample: 'done', audit: 'done', verify: 'next' });
    expect(d.next).toBe('verify');
  });

  it('an after photo on an open sample (bundled or captured in the panel) finishes it', () => {
    const issues = sampleSet();
    issues[17] = live(2, { attachments: ['before-live-02.jpg', 'ghostline-after-1765.jpg'] });
    const d = deriveSteps({ sampleKey: 'GHST', issues, run: { id: 'r1' } });
    expect(d.allDone).toBe(true);
    expect(hasAfterPhoto(live(1, { hasAfter: true }))).toBe(true);
    expect(hasAfterPhoto(live(1))).toBe(false);
    // A closed sample with an after photo does not count as a live verification.
    expect(deriveSteps({ sampleKey: 'GHST', issues: [hist(1)], run: null }).steps[2].done).toBe(false);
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
