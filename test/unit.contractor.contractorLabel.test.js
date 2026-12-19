import { describe, it, expect } from 'vitest';
import { contractorLabel, CONTRACTOR_LABEL_PREFIX } from '../src/pipeline/contractor.js';

describe('contractorLabel', () => {
  it('prefixes a valid slug with the contractor label prefix', () => {
    expect(CONTRACTOR_LABEL_PREFIX).toBe('ghostline-contractor-');
    expect(contractorLabel('northside-hvac')).toBe('ghostline-contractor-northside-hvac');
  });

  it('accepts a single-word slug and digits', () => {
    expect(contractorLabel('acme')).toBe('ghostline-contractor-acme');
    expect(contractorLabel('crew-42')).toBe('ghostline-contractor-crew-42');
  });

  it('lowercases the slug before checking it', () => {
    expect(contractorLabel('Apex-Building-Services')).toBe('ghostline-contractor-apex-building-services');
  });

  it('returns null for empty, null and undefined input', () => {
    expect(contractorLabel('')).toBeNull();
    expect(contractorLabel(null)).toBeNull();
    expect(contractorLabel(undefined)).toBeNull();
  });

  it('returns null for leading, trailing or doubled hyphens', () => {
    expect(contractorLabel('-acme')).toBeNull();
    expect(contractorLabel('acme-')).toBeNull();
    expect(contractorLabel('acme--hvac')).toBeNull();
  });

  it('returns null for spaces, underscores and other symbols', () => {
    expect(contractorLabel('acme hvac')).toBeNull();
    expect(contractorLabel('acme_hvac')).toBeNull();
    expect(contractorLabel('acme.hvac')).toBeNull();
  });
});
