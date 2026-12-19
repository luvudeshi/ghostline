import { describe, it, expect } from 'vitest';
import { isReusedPhoto } from '../static/audit/src/lib/report.js';
import { FLAGS } from '../src/contracts.js';

describe('isReusedPhoto (static/audit/src/lib/report.js)', () => {
  it('is true when the after photo is reused from another work item', () => {
    expect(isReusedPhoto({ flags: [{ code: FLAGS.AFTER_REUSED_FROM_OTHER_ISSUE.code }] })).toBe(true);
  });

  it('is true when the after photo is the before photo again', () => {
    expect(isReusedPhoto({ flags: [{ code: FLAGS.AFTER_IDENTICAL_TO_BEFORE.code }] })).toBe(true);
  });

  it('is false for a merely similar photo or other checks', () => {
    expect(isReusedPhoto({ flags: [{ code: 'after_similar_to_other_issue' }] })).toBe(false);
    expect(isReusedPhoto({ flags: [{ code: 'gps_mismatch' }, { code: 'no_exif' }] })).toBe(false);
  });

  it('is false with no flags', () => {
    expect(isReusedPhoto({ flags: [] })).toBe(false);
  });

  it('finds a reuse flag anywhere in the list', () => {
    expect(isReusedPhoto({ flags: [{ code: 'no_exif' }, { code: 'after_reused_from_other_issue' }] })).toBe(true);
  });
});
