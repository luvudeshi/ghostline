import { describe, it, expect } from 'vitest';
import { verdictWord } from '../static/audit/src/components/copy.js';

describe('verdictWord (static/audit/src/components/copy.js)', () => {
  it('maps each model verdict to its audit word', () => {
    expect(verdictWord('pass')).toBe('Verified');
    expect(verdictWord('fail')).toBe('Still broken');
    expect(verdictWord('uncertain')).toBe('Needs review');
    expect(verdictWord('skipped')).toBe('Not checked');
  });

  it('falls back to Not checked for an unknown or missing verdict', () => {
    expect(verdictWord('banana')).toBe('Not checked');
    expect(verdictWord(undefined)).toBe('Not checked');
    expect(verdictWord(null)).toBe('Not checked');
  });

  it('uses the reviewer word when the verdict was overridden', () => {
    expect(verdictWord('pass', true)).toBe('Approved');
    expect(verdictWord('fail', true)).toBe('Rejected');
  });

  it('keeps the model word when an override has no reviewer word for that verdict', () => {
    expect(verdictWord('uncertain', true)).toBe('Needs review');
    expect(verdictWord('banana', true)).toBe('Not checked');
  });

  it('treats a falsy override flag as no override', () => {
    expect(verdictWord('pass', false)).toBe('Verified');
    expect(verdictWord('fail', 0)).toBe('Still broken');
  });
});
