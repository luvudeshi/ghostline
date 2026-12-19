import { describe, it, expect } from 'vitest';
import { statusMeta, STATUS_META } from '../static/panel/src/lib/status.js';

describe('statusMeta (static/panel/src/lib/status.js)', () => {
  it('returns the tone and label for verdict statuses', () => {
    expect(statusMeta('pass')).toEqual({ tone: 'success', label: 'Verified', title: 'Verified' });
    expect(statusMeta('fail')).toEqual({ tone: 'danger', label: 'Not fixed', title: 'Not fixed' });
    expect(statusMeta('uncertain')).toEqual({ tone: 'warning', label: 'Needs review', title: 'Needs review' });
  });

  it('returns reviewer override wording', () => {
    expect(statusMeta('override_pass').label).toBe('Approved');
    expect(statusMeta('override_pass').tone).toBe('success');
    expect(statusMeta('override_fail').label).toBe('Rejected');
    expect(statusMeta('override_fail').tone).toBe('danger');
  });

  it('marks in-progress statuses as info', () => {
    for (const s of ['analysing', 'baselined', 'verifying']) expect(statusMeta(s).tone).toBe('info');
  });

  it('falls back to the no before photo entry for unknown or missing status', () => {
    expect(statusMeta('banana')).toBe(STATUS_META.none);
    expect(statusMeta(undefined)).toBe(STATUS_META.none);
    expect(statusMeta(null).label).toBe('No before photo');
  });

  it('returns the shared entry object, not a copy', () => {
    expect(statusMeta('pass')).toBe(STATUS_META.pass);
  });
});
