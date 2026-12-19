import { describe, it, expect } from 'vitest';
import { assigneeName } from '../static/audit/src/lib/report.js';

describe('assigneeName (static/audit/src/lib/report.js)', () => {
  it('says Unassigned for empty values', () => {
    expect(assigneeName(null)).toBe('Unassigned');
    expect(assigneeName(undefined)).toBe('Unassigned');
    expect(assigneeName('')).toBe('Unassigned');
  });

  it('trims a plain display name', () => {
    expect(assigneeName('  Dana Field  ')).toBe('Dana Field');
  });

  it('says Unassigned for a name that is only spaces', () => {
    expect(assigneeName('   ')).toBe('Unassigned');
  });

  it('prefers displayName on a Jira user object', () => {
    expect(assigneeName({ displayName: 'Dana Field', name: 'dfield', emailAddress: 'd@example.com' })).toBe('Dana Field');
  });

  it('falls back to name, then emailAddress', () => {
    expect(assigneeName({ name: 'dfield', emailAddress: 'd@example.com' })).toBe('dfield');
    expect(assigneeName({ emailAddress: 'd@example.com' })).toBe('d@example.com');
  });

  it('says Unassigned for a user object with no usable field', () => {
    expect(assigneeName({})).toBe('Unassigned');
    expect(assigneeName({ displayName: '', accountId: 'abc' })).toBe('Unassigned');
  });
});
