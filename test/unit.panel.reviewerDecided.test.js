import { describe, it, expect } from 'vitest';
import { reviewerDecided } from '../src/resolvers/panel.js';

const state = (status, afterId = '11') => ({ status, verdict: { verdict: 'uncertain', after: { attachmentId: afterId } } });

describe('reviewerDecided', () => {
  it('is true when a reviewer decided this exact after photo', () => {
    expect(reviewerDecided(state('override_pass'), '11')).toBe(true);
    expect(reviewerDecided(state('override_fail'), '11')).toBe(true);
  });

  it('compares attachment ids as strings', () => {
    expect(reviewerDecided(state('override_pass', 11), '11')).toBe(true);
    expect(reviewerDecided(state('override_pass', '11'), 11)).toBe(true);
  });

  it('is false for a different after photo', () => {
    expect(reviewerDecided(state('override_pass', '11'), '12')).toBe(false);
  });

  it('is false for a model verdict', () => {
    for (const s of ['pass', 'fail', 'uncertain', 'baselined']) expect(reviewerDecided(state(s), '11')).toBe(false);
  });

  it('uses the prior status while a verify is running', () => {
    expect(reviewerDecided({ ...state('verifying'), priorStatus: 'override_fail' }, '11')).toBe(true);
    expect(reviewerDecided({ ...state('verifying'), priorStatus: 'fail' }, '11')).toBe(false);
  });

  it('is false with no after id or no state', () => {
    expect(reviewerDecided(state('override_pass'), null)).toBe(false);
    expect(reviewerDecided(state('override_pass'), undefined)).toBe(false);
    expect(reviewerDecided(undefined, '11')).toBe(false);
  });
});
