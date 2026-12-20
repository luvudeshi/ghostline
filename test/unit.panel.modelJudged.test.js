import { describe, it, expect } from 'vitest';
import { modelJudged } from '../src/resolvers/panel.js';

const state = (status, { model = 'claude-x', afterId = '11', verdict = 'pass' } = {}) => ({
  status,
  verdict: { verdict, model, after: { attachmentId: afterId } },
});

describe('modelJudged', () => {
  it('is true when the model judged this exact after photo', () => {
    for (const s of ['pass', 'fail', 'uncertain']) expect(modelJudged(state(s), '11')).toBe(true);
  });

  it('compares attachment ids as strings', () => {
    expect(modelJudged(state('pass', { afterId: 11 }), '11')).toBe(true);
  });

  it('is false for a different after photo', () => {
    expect(modelJudged(state('pass'), '12')).toBe(false);
  });

  it('is false when no model ran', () => {
    expect(modelJudged(state('uncertain', { model: 'none' }), '11')).toBe(false);
    expect(modelJudged(state('uncertain', { model: '' }), '11')).toBe(false);
    expect(modelJudged({ status: 'uncertain', verdict: { verdict: 'uncertain', after: { attachmentId: '11' } } }, '11')).toBe(false);
  });

  it('is false when an outage left the check unfinished, even though a model answered part of it', () => {
    const unfinished = (reason) => ({
      status: 'uncertain',
      verdict: { verdict: 'uncertain', model: 'claude-x', after: { attachmentId: '11' }, analysis: { unanswered: { defectResolved: reason } } },
    });
    expect(modelJudged(unfinished('model-unavailable'), '11')).toBe(false);
    expect(modelJudged(unfinished('check-failed'), '11')).toBe(false);
    // Questions skipped for a reason that is the model's (or the photo checks') final answer still count.
    for (const reason of ['photo-check-failed', 'different-place', 'no-comment']) expect(modelJudged(unfinished(reason), '11')).toBe(true);
  });

  it('is false after a reviewer override or before any verdict', () => {
    expect(modelJudged(state('override_pass'), '11')).toBe(false);
    expect(modelJudged(state('override_fail'), '11')).toBe(false);
    expect(modelJudged(state('baselined'), '11')).toBe(false);
  });

  it('uses the prior status while a verify is running', () => {
    expect(modelJudged({ ...state('verifying'), priorStatus: 'fail' }, '11')).toBe(true);
  });

  it('is false with no after id or no state', () => {
    expect(modelJudged(state('pass'), null)).toBe(false);
    expect(modelJudged(undefined, '11')).toBe(false);
  });
});
