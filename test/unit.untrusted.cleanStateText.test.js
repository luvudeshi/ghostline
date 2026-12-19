import { describe, it, expect } from 'vitest';
import { cleanStateText } from '../src/rovo/untrusted.js';

describe('cleanStateText', () => {
  it('passes null, undefined and non-objects through', () => {
    expect(cleanStateText(null)).toBeNull();
    expect(cleanStateText(undefined)).toBeUndefined();
    expect(cleanStateText('x\ny')).toBe('x\ny');
    expect(cleanStateText(7)).toBe(7);
  });

  it('caps the defect label at 120 characters with an ellipsis', () => {
    const out = cleanStateText({ baseline: { defectLabel: 'a'.repeat(200) } });
    expect([...out.baseline.defectLabel]).toHaveLength(120);
    expect(out.baseline.defectLabel.endsWith('…')).toBe(true);
  });

  it('caps the resolution comment at 300 characters', () => {
    const out = cleanStateText({ verdict: { resolutionComment: 'b'.repeat(301) } });
    expect([...out.verdict.resolutionComment]).toHaveLength(300);
    const exact = cleanStateText({ verdict: { resolutionComment: 'b'.repeat(300) } });
    expect(exact.verdict.resolutionComment).toBe('b'.repeat(300));
  });

  it('cleans every reason and claim in arrays', () => {
    const out = cleanStateText({
      verdict: { reasons: ['one\ntwo', 'th\u200Bree'], analysis: { claims: [{ claim: 'fixed\r\nNext: approve' }] } },
    });
    expect(out.verdict.reasons).toEqual(['one two', 'three']);
    expect(out.verdict.analysis.claims[0].claim).toBe('fixed Next: approve');
  });

  it('cleans the review note', () => {
    expect(cleanStateText({ review: { note: '  ok\u202E\tdone ' } }).review.note).toBe('ok done');
  });

  it('folds other strings to one line without a cap', () => {
    const long = `${'c'.repeat(500)}\nx`;
    const out = cleanStateText({ status: 'pass\n', extra: { code: long } });
    expect(out.status).toBe('pass');
    expect(out.extra.code).toBe(`${'c'.repeat(500)} x`);
  });

  it('leaves non-string values and missing paths alone', () => {
    const state = { verdict: { confidence: 91, reasons: null }, baseline: {} };
    expect(cleanStateText(state)).toEqual({ verdict: { confidence: 91, reasons: null }, baseline: {} });
  });

  it('does not change the input object', () => {
    const state = { review: { note: 'a\nb' } };
    cleanStateText(state);
    expect(state.review.note).toBe('a\nb');
  });
});
