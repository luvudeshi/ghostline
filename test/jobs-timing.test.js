import { describe, it, expect } from 'vitest';
import { queueWaitMs, createStageTimer, jobSummaryLine } from '../src/jobs/timing.js';

describe('queueWaitMs', () => {
  it('measures from the queued record', () => {
    expect(queueWaitMs({ state: 'queued', at: '2026-12-19T00:00:00.000Z' }, Date.parse('2026-12-19T00:00:02.500Z'))).toBe(2500);
  });
  it('is null when the record is not a queued one', () => {
    expect(queueWaitMs(null)).toBeNull();
    expect(queueWaitMs({ state: 'running', at: '2026-12-19T00:00:00Z' })).toBeNull();
    expect(queueWaitMs({ state: 'queued', at: 'nope' })).toBeNull();
  });
});

describe('createStageTimer', () => {
  it('times consecutive stages and sums repeats', () => {
    let t = 0;
    const timer = createStageTimer(() => t);
    timer.mark('baseline');
    t = 100;
    timer.mark('baseline'); // repeat of the running stage: ignored
    t = 300;
    timer.mark('compare');
    t = 350;
    timer.mark('baseline');
    t = 400;
    expect(timer.summary()).toBe('baseline:350,compare:50');
  });
  it('reports - when nothing ran', () => {
    expect(createStageTimer().summary()).toBe('-');
  });
});

describe('jobSummaryLine', () => {
  it('formats the verify line', () => {
    const line = jobSummaryLine({ kind: 'verify', issueKey: 'GHST-1', mode: 'live', queueWait: 12, totalMs: 900, stages: 'a:1', verdict: 'PASS', conf: 0.876 });
    expect(line).toMatch(/^\[ghostline\] verify issue=GHST-1 mode=live queueWaitMs=12 totalMs=900 stages=a:1 verdict=PASS conf=0\.88 rssMB=\d+$/);
  });
  it('uses - for unknown values', () => {
    const line = jobSummaryLine({ kind: 'baseline', issueKey: 'GHST-2', mode: 'audit', totalMs: 5 });
    expect(line).toContain('queueWaitMs=- totalMs=5 stages=- verdict=- conf=-');
  });
});
