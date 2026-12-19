import { describe, it, expect } from 'vitest';
import { shortTag } from '../static/audit/src/lib/regions.js';

describe('shortTag (static/audit/src/lib/regions.js)', () => {
  it('uses the fallback for an empty label', () => {
    expect(shortTag('', 'Reported problem')).toBe('Reported problem');
    expect(shortTag(null, 'Reported problem')).toBe('Reported problem');
    expect(shortTag(undefined, 'Reported problem')).toBe('Reported problem');
  });

  it('capitalises the first letter', () => {
    expect(shortTag('cracked tile', 'x')).toBe('Cracked tile');
  });

  it('keeps at most four words', () => {
    expect(shortTag('water stain on the ceiling near vent', 'x')).toBe('Water stain on the');
  });

  it('trims and collapses runs of spaces', () => {
    expect(shortTag('   loose    handrail  ', 'x')).toBe('Loose handrail');
  });

  it('does not lower-case the rest of the label', () => {
    expect(shortTag('HVAC filter', 'x')).toBe('HVAC filter');
  });

  it('turns a number label into a string', () => {
    expect(shortTag(404, 'x')).toBe('404');
  });

  it('returns an empty string for a label that is only spaces', () => {
    expect(shortTag('   ', 'Reported problem')).toBe('');
  });
});
