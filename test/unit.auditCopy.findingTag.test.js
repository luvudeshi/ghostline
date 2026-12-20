import { describe, it, expect } from 'vitest';
import { findingTag } from '../static/audit/src/components/copy.js';

describe('findingTag (static/audit/src/components/copy.js)', () => {
  it('uses the label of the first hard flag', () => {
    const item = {
      flags: [
        { code: 'gps_mismatch', hard: false },
        { code: 'after_reused_from_other_issue', hard: true },
        { code: 'after_identical_to_before', hard: true },
      ],
    };
    expect(findingTag(item)).toBe('Reused photo');
  });

  it('builds a label from an unknown hard flag code', () => {
    expect(findingTag({ flags: [{ code: 'odd_new_check', hard: true }] })).toBe('Odd new check');
  });

  it('says Came back for a recurrence with no hard flag', () => {
    expect(findingTag({ flags: [{ code: 'no_exif', hard: false }], recurrenceOf: ['FAC-1'] })).toBe('Came back');
  });

  it('prefers a hard flag over a recurrence', () => {
    expect(findingTag({ flags: [{ code: 'after_identical_to_before', hard: true }], recurrenceOf: ['FAC-1'] })).toBe('Same photo');
  });

  it('says Different place for a different-place fail instead of Still visible', () => {
    expect(findingTag({ flags: [], evidence: { answers: { samePlace: 'no', defectResolved: 'uncertain' } } })).toBe('Different place');
    expect(findingTag({ flags: [], recurrenceOf: ['FAC-1'], evidence: { answers: { samePlace: 'no', defectResolved: null } } })).toBe('Different place');
    // A confident "not fixed" with an unsure "no" to Same place? is still visible.
    expect(findingTag({ flags: [], evidence: { answers: { samePlace: 'no', defectResolved: 'no' } } })).toBe('Still visible');
    // A hard flag still wins.
    expect(findingTag({ flags: [{ code: 'after_reused_from_other_issue', hard: true }], evidence: { answers: { samePlace: 'no' } } })).toBe('Reused photo');
  });

  it('says Still visible otherwise', () => {
    expect(findingTag({ flags: [] })).toBe('Still visible');
    expect(findingTag({ flags: [], recurrenceOf: [] })).toBe('Still visible');
    expect(findingTag({ flags: [{ code: 'low_alignment', hard: false }], recurrenceOf: null })).toBe('Still visible');
  });
});
