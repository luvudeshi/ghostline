import { describe, it, expect, vi } from 'vitest';
import { redactStatusForUser, REDACTED_ERROR } from '../src/graph/backfill.js';

const full = {
  lastIssueKey: 'OPS-1',
  lastError: 'boom on OPS-2',
  lastErrorIssueKey: 'OPS-2',
  lastBackfill: { projectKey: 'OPS', sent: 4 },
  connected: true,
};

describe('redactStatusForUser', () => {
  it('returns the status unchanged with no permission checker or no status', async () => {
    expect(await redactStatusForUser(full)).toBe(full);
    expect(await redactStatusForUser(null, vi.fn())).toBeNull();
  });

  it('shows everything to a Jira admin', async () => {
    const has = vi.fn(async (_scope, perms) => perms[0] === 'ADMINISTER');
    expect(await redactStatusForUser(full, has)).toBe(full);
  });

  it('keeps keys the user can browse and drops the internal error fields', async () => {
    const has = vi.fn(async (_scope, perms) => perms[0] === 'BROWSE_PROJECTS');
    const out = await redactStatusForUser(full, has);
    expect(out).toEqual({ lastIssueKey: 'OPS-1', lastError: 'boom on OPS-2', lastBackfill: { projectKey: 'OPS', sent: 4 }, connected: true });
    expect(out).not.toHaveProperty('lastErrorIssueKey');
  });

  it('hides keys and the error from a user who can see nothing', async () => {
    const out = await redactStatusForUser(full, async () => false);
    expect(out.lastIssueKey).toBeNull();
    expect(out.lastError).toBe(REDACTED_ERROR);
    expect(out.lastBackfill).toEqual({ projectKey: null, sent: 4 });
    expect(out.connected).toBe(true);
  });

  it('treats a permission check that throws as no access', async () => {
    const out = await redactStatusForUser(full, async () => {
      throw new Error('network');
    });
    expect(out.lastIssueKey).toBeNull();
    expect(out.lastError).toBe(REDACTED_ERROR);
  });

  it('checks the error project from the issue key when no project is stored', async () => {
    const has = vi.fn(async () => false);
    await redactStatusForUser({ lastError: 'x', lastErrorIssueKey: 'abc-9' }, has);
    expect(has).toHaveBeenCalledWith({ issueKey: 'abc-9' }, ['BROWSE_PROJECTS']);
  });

  it('uses the stored error project when there is no issue key', async () => {
    const has = vi.fn(async (scope) => scope.projectKey === 'OPS');
    const out = await redactStatusForUser({ lastError: 'x', lastErrorProjectKey: 'OPS' }, has);
    expect(out.lastError).toBe('x');
    expect(has).toHaveBeenCalledWith({ projectKey: 'OPS' }, ['BROWSE_PROJECTS']);
  });

  it('redacts an error tied to no work item or project', async () => {
    const out = await redactStatusForUser({ lastError: 'x' }, async (_s, p) => p[0] === 'BROWSE_PROJECTS');
    expect(out.lastError).toBe(REDACTED_ERROR);
  });
});
