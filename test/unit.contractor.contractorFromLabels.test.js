import { describe, it, expect } from 'vitest';
import { contractorFromLabels } from '../src/pipeline/contractor.js';

describe('contractorFromLabels', () => {
  it('maps a known contractor slug to its display name', () => {
    expect(contractorFromLabels(['ghostline-contractor-northside-hvac'])).toBe('Northside HVAC Ltd');
    expect(contractorFromLabels(['ghostline-contractor-apex-building-services'])).toBe('Apex Building Services');
  });

  it('title-cases an unknown slug, one word per hyphen part', () => {
    expect(contractorFromLabels(['ghostline-contractor-acme-roof-co'])).toBe('Acme Roof Co');
    expect(contractorFromLabels(['ghostline-contractor-acme'])).toBe('Acme');
  });

  it('matches the prefix and slug in any case', () => {
    expect(contractorFromLabels(['Ghostline-Contractor-Brightline-Facilities'])).toBe('Brightline Facilities');
  });

  it('skips other labels and uses the first contractor label', () => {
    expect(contractorFromLabels(['facilities', 'ghostline-contractor-acme', 'ghostline-contractor-northside-hvac'])).toBe('Acme');
  });

  it('returns null when no label carries the prefix', () => {
    expect(contractorFromLabels(['facilities', 'ghostline-livecheck'])).toBeNull();
    expect(contractorFromLabels([])).toBeNull();
  });

  it('returns null for null, undefined and missing input', () => {
    expect(contractorFromLabels(null)).toBeNull();
    expect(contractorFromLabels(undefined)).toBeNull();
    expect(contractorFromLabels()).toBeNull();
  });

  it('ignores non-string labels', () => {
    expect(contractorFromLabels([{ name: 'ghostline-contractor-acme' }, 7, null])).toBeNull();
  });

  it('returns null when the slug after the prefix is empty or invalid', () => {
    expect(contractorFromLabels(['ghostline-contractor-'])).toBeNull();
    expect(contractorFromLabels(['ghostline-contractor-acme--hvac'])).toBeNull();
  });
});
