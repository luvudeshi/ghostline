import { describe, it, expect } from 'vitest';
import { progressRows, hasLiveProgress } from '../static/panel/src/lib/progress.js';

const ROWS = [
  { key: 'forensics', label: 'Photo checks', detail: 'Capture time' },
  { key: 'samePlace', label: 'Same place?', detail: 'Matching the scene' },
  { key: 'defectResolved', label: 'Fixed?', detail: 'Comparing close-ups' },
  { key: 'claimSupported', label: 'Matches the comment?', detail: 'Checking the comment' },
];
const job = (stage, partial = {}) => ({ kind: 'verify', state: 'running', stage, partial, at: new Date().toISOString() });
const states = (rows) => rows.map((r) => r.state);

describe('panel live verify progress', () => {
  it('no live stage (queued, done, baseline job, older backend) keeps the generic rows', () => {
    expect(progressRows(null, ROWS)).toBeNull();
    expect(progressRows({ kind: 'verify', state: 'queued' }, ROWS)).toBeNull();
    expect(progressRows({ kind: 'verify', state: 'running' }, ROWS)).toBeNull();
    expect(progressRows({ kind: 'verify', state: 'done', stage: 'deciding' }, ROWS)).toBeNull();
    expect(hasLiveProgress({ kind: 'baseline', state: 'running', stage: 'forensics' })).toBe(false);
  });

  it('ticks each question with its real answer as its stage finishes', () => {
    expect(states(progressRows(job('forensics'), ROWS))).toEqual(['pending', 'idle', 'idle', 'idle']);
    const f = { forensics: { flags: 0, hard: false } };
    expect(states(progressRows(job('same-place', f), ROWS))).toEqual(['pass', 'pending', 'idle', 'idle']);
    const sp = progressRows(job('fixed', { ...f, samePlace: 'yes', samePlaceReason: 'Same nameplate.' }), ROWS);
    expect(states(sp)).toEqual(['pass', 'pass', 'pending', 'pending']); // compare + claim run together
    expect(sp[1].text).toBe('Yes. Same nameplate.');
    const claimFirst = progressRows(job('fixed', { ...f, samePlace: 'yes', claimSupported: 'no' }), ROWS);
    expect(states(claimFirst)).toEqual(['pass', 'pass', 'pending', 'fail']);
    const done = progressRows(job('deciding', { ...f, samePlace: 'yes', defectResolved: 'uncertain', claimSupported: 'yes' }), ROWS);
    expect(states(done)).toEqual(['pass', 'pass', 'uncertain', 'pass']);
    expect(done.every((r) => r.done)).toBe(true);
  });

  it('skipped claim, hard forensic stop, different place and inline baseline', () => {
    const skipped = progressRows(job('claim', { forensics: { flags: 1 }, samePlace: 'yes', defectResolved: 'yes', claimSupported: 'skipped' }), ROWS);
    expect(skipped[0]).toMatchObject({ state: 'uncertain' });
    expect(skipped[3]).toMatchObject({ state: 'idle', text: 'No resolution comment to check' });
    const hard = progressRows(job('deciding', { forensics: { flags: 1, hard: true } }), ROWS);
    expect(states(hard)).toEqual(['fail', 'idle', 'idle', 'idle']);
    const elsewhere = progressRows(job('deciding', { forensics: { flags: 0 }, samePlace: 'no' }), ROWS);
    expect(states(elsewhere)).toEqual(['pass', 'fail', 'idle', 'idle']);
    expect(progressRows(job('baseline'), ROWS)[0]).toMatchObject({ state: 'pending', text: 'Reading the before photo first' });
  });

  it('no API key: deciding with only the photo checks leaves the model rows idle, not spinning', () => {
    const rows = progressRows(job('deciding', { forensics: { flags: 0, hard: false } }), ROWS);
    expect(states(rows)).toEqual(['pass', 'idle', 'idle', 'idle']);
    expect(rows.slice(1).every((r) => r.done && r.text === 'Not checked')).toBe(true);
  });
});
