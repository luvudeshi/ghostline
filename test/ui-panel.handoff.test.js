import { describe, expect, it } from 'vitest';
import { HANDOFF_TTL_MS, rememberRow, wasShown } from '../static/panel/src/lib/handoff.js';

describe('panel verdict hand-off (#94)', () => {
  it('remembers a row answered on the verifying screen', () => {
    rememberRow('GHST-1', 'Same place?', 'pass', 1000);
    expect(wasShown('GHST-1', 'Same place?', 'pass', 1500)).toBe(true);
  });

  it('forgets it after the TTL', () => {
    rememberRow('GHST-2', 'Fixed?', 'pass', 0);
    expect(wasShown('GHST-2', 'Fixed?', 'pass', HANDOFF_TTL_MS)).toBe(true);
    expect(wasShown('GHST-2', 'Fixed?', 'pass', HANDOFF_TTL_MS + 1)).toBe(false);
  });

  it('keeps work items apart', () => {
    rememberRow('GHST-3', 'Photo checks', 'pass', 0);
    expect(wasShown('GHST-4', 'Photo checks', 'pass', 10)).toBe(false);
  });

  it('inks in fresh when the verdict answer differs from what was shown', () => {
    rememberRow('GHST-5', 'Fixed?', 'uncertain', 0);
    expect(wasShown('GHST-5', 'Fixed?', 'fail', 10)).toBe(false);
  });

  it('never matches a row that was not shown', () => {
    expect(wasShown('GHST-6', 'Matches the comment?', 'pass', 0)).toBe(false);
  });
});

describe('hand-off scope (#94 review)', () => {
  it('knows a work item was just verifying, and only that one', async () => {
    const { recentlyVerified } = await import('../static/panel/src/lib/handoff.js');
    rememberRow('GHST-7', 'Photo checks', 'pass', 1000);
    expect(recentlyVerified('GHST-7', 2000)).toBe(true);
    expect(recentlyVerified('GHST-7', 1000 + HANDOFF_TTL_MS + 1)).toBe(false);
    expect(recentlyVerified('GHST-8', 2000)).toBe(false);
  });
});
