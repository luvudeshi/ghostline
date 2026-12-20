import { describe, it, expect } from 'vitest';
import { issueKeyFromContext, UserError } from '../src/resolvers/panel.js';

const req = (key) => ({ context: { extension: { issue: { key } } } });

describe('issueKeyFromContext', () => {
  it('returns the work item key from the panel context', () => {
    expect(issueKeyFromContext(req('OPS-12'))).toBe('OPS-12');
  });

  it('accepts lowercase keys and underscores in the project part', () => {
    expect(issueKeyFromContext(req('ops-1'))).toBe('ops-1');
    expect(issueKeyFromContext(req('MY_PROJ2-7'))).toBe('MY_PROJ2-7');
  });

  it('throws a UserError when there is no work item', () => {
    expect(() => issueKeyFromContext({})).toThrow(UserError);
    expect(() => issueKeyFromContext(undefined)).toThrow("Ghostline isn't open on a Jira work item here. Open it from a work item.");
    expect(() => issueKeyFromContext({ context: { extension: {} } })).toThrow(UserError);
  });

  it('rejects malformed keys', () => {
    for (const bad of ['OPS', 'OPS-', '1OPS-2', 'OPS-1a', 'OPS 1', '../OPS-1', 'OPS-1/']) {
      expect(() => issueKeyFromContext(req(bad))).toThrow(UserError);
    }
  });
});
