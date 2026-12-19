import { describe, it, expect } from 'vitest';
import { closedBy } from '../src/pipeline/contractor.js';

describe('closedBy', () => {
  it('prefers the contractor label over the assignee', () => {
    expect(closedBy({ labels: ['ghostline-contractor-northside-hvac'], assignee: { displayName: 'Sam Lee' } })).toBe('Northside HVAC Ltd');
  });

  it('falls back to the assignee display name without a contractor label', () => {
    expect(closedBy({ labels: ['facilities'], assignee: { displayName: 'Sam Lee' } })).toBe('Sam Lee');
    expect(closedBy({ assignee: { displayName: 'Sam Lee' } })).toBe('Sam Lee');
  });

  it('falls back to the assignee when the contractor label is invalid', () => {
    expect(closedBy({ labels: ['ghostline-contractor-'], assignee: { displayName: 'Sam Lee' } })).toBe('Sam Lee');
  });

  it('says Unassigned when there is no label and no assignee', () => {
    expect(closedBy({ labels: [], assignee: null })).toBe('Unassigned');
    expect(closedBy({ assignee: {} })).toBe('Unassigned');
  });

  it('says Unassigned for empty, missing and null fields', () => {
    expect(closedBy({})).toBe('Unassigned');
    expect(closedBy()).toBe('Unassigned');
    expect(closedBy(null)).toBe('Unassigned');
  });

  it('keeps an empty display name rather than replacing it', () => {
    expect(closedBy({ assignee: { displayName: '' } })).toBe('');
  });
});
