import { describe, it, expect } from 'vitest';
import { recurrenceKeys } from '../src/resolvers/panel.js';

describe('recurrenceKeys', () => {
  it('reads keys from strings and objects', () => {
    expect(recurrenceKeys({ recurrenceOf: ['OPS-1', { issueKey: 'OPS-2', distance: 3 }] })).toEqual(['OPS-1', 'OPS-2']);
  });

  it('uppercases keys', () => {
    expect(recurrenceKeys({ recurrenceOf: ['ops-1', { issueKey: 'ops-2' }] })).toEqual(['OPS-1', 'OPS-2']);
  });

  it('drops empty entries', () => {
    expect(recurrenceKeys({ recurrenceOf: ['', null, {}, { issueKey: null }, 'OPS-3'] })).toEqual(['OPS-3']);
  });

  it('returns an empty list when recurrenceOf is missing or not a list', () => {
    expect(recurrenceKeys(undefined)).toEqual([]);
    expect(recurrenceKeys({})).toEqual([]);
    expect(recurrenceKeys({ recurrenceOf: 'OPS-1' })).toEqual([]);
    expect(recurrenceKeys({ recurrenceOf: { issueKey: 'OPS-1' } })).toEqual([]);
  });

  it('keeps duplicates and order', () => {
    expect(recurrenceKeys({ recurrenceOf: ['OPS-2', 'ops-2', 'OPS-1'] })).toEqual(['OPS-2', 'OPS-2', 'OPS-1']);
  });
});
