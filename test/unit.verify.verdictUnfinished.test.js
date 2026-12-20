import { describe, it, expect } from 'vitest';
import { verdictUnfinished, reusableVerdict } from '../src/jobs/verify.js';
import { verdictNeverJudged } from '../src/jobs/status.js';

const verdict = (unanswered, over = {}) => ({
  verdict: 'uncertain',
  model: 'claude-x',
  after: { attachmentId: '11' },
  analysis: unanswered === undefined ? undefined : { unanswered },
  ...over,
});

describe('verdictUnfinished', () => {
  it('is true when the model was unreachable or the check errored part-way', () => {
    expect(verdictUnfinished(verdict({ defectResolved: 'model-unavailable' }))).toBe(true);
    expect(verdictUnfinished(verdict({ samePlace: 'check-failed', defectResolved: 'check-failed' }))).toBe(true);
    expect(verdictUnfinished(verdict({ claimSupported: 'no-comment', defectResolved: 'model-unavailable' }))).toBe(true);
  });

  it('is false for a finished check, including questions skipped on purpose', () => {
    expect(verdictUnfinished(verdict({}))).toBe(false);
    expect(verdictUnfinished(verdict({ claimSupported: 'no-comment' }))).toBe(false);
    expect(verdictUnfinished(verdict({ defectResolved: 'different-place', claimSupported: 'different-place' }))).toBe(false);
    expect(verdictUnfinished(verdict({ samePlace: 'photo-check-failed' }))).toBe(false);
  });

  it('is false for verdicts without an analysis record, and for nothing at all', () => {
    expect(verdictUnfinished(verdict(undefined))).toBe(false);
    expect(verdictUnfinished(verdict(undefined, { analysis: null }))).toBe(false);
    expect(verdictUnfinished(null)).toBe(false);
    expect(verdictUnfinished(undefined)).toBe(false);
  });
});

describe('reusableVerdict', () => {
  const state = (v, status = 'uncertain') => ({ status, verdict: v });

  it('reuses a finished model verdict for the same after photo', () => {
    const v = verdict({ claimSupported: 'no-comment' });
    expect(reusableVerdict(state(v), '11')).toBe(v);
  });

  it('never reuses a verdict an outage left unfinished, though it names a model', () => {
    expect(reusableVerdict(state(verdict({ defectResolved: 'model-unavailable' })), '11')).toBeNull();
    expect(reusableVerdict(state(verdict({ defectResolved: 'check-failed' })), '11')).toBeNull();
  });

  it('keeps refusing placeholders, other photos and running checks', () => {
    expect(reusableVerdict(state(verdict({}, { model: 'none' })), '11')).toBeNull();
    expect(reusableVerdict(state(verdict({})), '12')).toBeNull();
    expect(reusableVerdict(state(verdict({}), 'verifying'), '11')).toBeNull();
  });
});

describe('verdictNeverJudged (a review of it never moves calibration)', () => {
  it('is true for a Needs review verdict no model answered', () => {
    expect(verdictNeverJudged(verdict({ samePlace: 'model-unavailable', defectResolved: 'model-unavailable' }, { model: null }))).toBe(true);
    expect(verdictNeverJudged(verdict({ defectResolved: 'check-failed' }))).toBe(true);
    expect(verdictNeverJudged(verdict(undefined, { model: 'none' }))).toBe(true);
    expect(verdictNeverJudged(verdict(undefined, { model: null }))).toBe(true);
  });

  it('is false for a model that was unsure, and for a Verified or Not fixed verdict', () => {
    expect(verdictNeverJudged(verdict({}))).toBe(false);
    expect(verdictNeverJudged(verdict({ claimSupported: 'no-comment' }))).toBe(false);
    expect(verdictNeverJudged(verdict(undefined, { verdict: 'pass', model: null }))).toBe(false);
    expect(verdictNeverJudged(null)).toBe(false);
  });
});
