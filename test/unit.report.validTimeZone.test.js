import { describe, it, expect } from 'vitest';
import { validTimeZone } from '../src/confluence/report.js';

describe('validTimeZone', () => {
  it('returns a valid IANA zone unchanged', () => {
    expect(validTimeZone('America/New_York')).toBe('America/New_York');
    expect(validTimeZone('Asia/Kolkata')).toBe('Asia/Kolkata');
    expect(validTimeZone('UTC')).toBe('UTC');
  });
  it('is null for a made up zone', () => {
    expect(validTimeZone('Mars/Olympus_Mons')).toBeNull();
    expect(validTimeZone('not a zone')).toBeNull();
  });
  it('is null for an empty or missing value', () => {
    expect(validTimeZone('')).toBeNull();
    expect(validTimeZone(undefined)).toBeNull();
    expect(validTimeZone(null)).toBeNull();
  });
  it('is null for a value that is not a string', () => {
    expect(validTimeZone(0)).toBeNull();
    expect(validTimeZone({ timeZone: 'UTC' })).toBeNull();
    expect(validTimeZone(['UTC'])).toBeNull();
  });
  it('is null for an overlong string', () => {
    expect(validTimeZone('A'.repeat(65))).toBeNull();
    expect(validTimeZone(`America/${'x'.repeat(60)}`)).toBeNull();
  });
});
