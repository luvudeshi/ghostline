import { describe, it, expect } from 'vitest';
import { setHandoffScope, handoffScope } from '../static/panel/src/lib/handoff.js';

describe('setHandoffScope and handoffScope (static/panel/src/lib/handoff.js)', () => {
  it('starts with an empty scope', () => {
    expect(handoffScope()).toBe('');
  });

  it('remembers the work item key it was given', () => {
    setHandoffScope('FAC-12');
    expect(handoffScope()).toBe('FAC-12');
  });

  it('replaces the previous scope', () => {
    setHandoffScope('FAC-1');
    setHandoffScope('FAC-2');
    expect(handoffScope()).toBe('FAC-2');
  });

  it('resets to an empty string for a missing key', () => {
    setHandoffScope('FAC-3');
    setHandoffScope(null);
    expect(handoffScope()).toBe('');
    setHandoffScope('FAC-3');
    setHandoffScope(undefined);
    expect(handoffScope()).toBe('');
  });
});
