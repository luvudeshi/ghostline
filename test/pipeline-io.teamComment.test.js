// #279: comments written for the team are internal notes on Jira Service Management requests
// (src/pipeline/teamComment.js). The rule is #73's: an unchanged call on software and business projects,
// an internal note on a service project or when the project type can't be read.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../src/pipeline/jira.js', () => ({
  addComment: vi.fn(async () => ({ id: 'c1' })),
  getIssue: vi.fn(async () => null),
}));

import { addComment, getIssue } from '../src/pipeline/jira.js';
import { addTeamComment, isServiceRequest, serviceProjectOf, SERVICE_PROJECT_TYPE } from '../src/pipeline/teamComment.js';
import * as effects from '../src/jobs/effects.js';

const DOC = { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'This problem came back.' }] }] };
const inProject = (projectTypeKey, key = 'FAC') => ({ key: `${key}-1`, fields: { project: { key, ...(projectTypeKey === undefined ? {} : { projectTypeKey }) } } });

let warn;
beforeEach(() => {
  addComment.mockReset().mockResolvedValue({ id: 'c1' });
  getIssue.mockReset().mockResolvedValue(null);
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => warn.mockRestore());

describe('#279 serviceProjectOf', () => {
  it('reads the project type from an issue that carries it', () => {
    expect(SERVICE_PROJECT_TYPE).toBe('service_desk');
    expect(serviceProjectOf(inProject('service_desk'))).toBe(true);
    expect(serviceProjectOf(inProject('software'))).toBe(false);
    expect(serviceProjectOf(inProject('business'))).toBe(false);
  });

  it('answers null when the issue does not say', () => {
    for (const issue of [null, undefined, {}, { fields: {} }, { fields: { project: null } }, inProject(undefined), inProject(''), inProject(7), inProject(null)]) {
      expect(serviceProjectOf(issue)).toBeNull();
    }
  });
});

describe('#279 isServiceRequest', () => {
  it('is one read of the project field', async () => {
    getIssue.mockResolvedValue(inProject('service_desk'));
    expect(await isServiceRequest('SUP-4')).toBe(true);
    expect(getIssue).toHaveBeenCalledTimes(1);
    expect(getIssue).toHaveBeenCalledWith('SUP-4', ['project']);
  });

  it('never throws: a failed read is "could not tell"', async () => {
    getIssue.mockRejectedValue(new Error('Jira 503'));
    expect(await isServiceRequest('SUP-4')).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not read the project type of SUP-4'));
  });

  it('is still exported from jobs/effects.js, as the same function', () => {
    expect(effects.isServiceRequest).toBe(isServiceRequest);
    expect(effects.SERVICE_PROJECT_TYPE).toBe(SERVICE_PROJECT_TYPE);
  });
});

describe('#279 addTeamComment', () => {
  it.each(['software', 'business', 'product_discovery'])('on a %s project the addComment call is unchanged: two arguments, no options', async (type) => {
    const res = await addTeamComment('FAC-1', DOC, { issue: inProject(type) });
    expect(res).toEqual({ id: 'c1' });
    expect(addComment).toHaveBeenCalledTimes(1);
    expect(addComment.mock.calls[0]).toEqual(['FAC-1', DOC]);
    // The caller's issue said enough: nothing was read.
    expect(getIssue).not.toHaveBeenCalled();
  });

  it('on a service project the comment is an internal note', async () => {
    await addTeamComment('SUP-4', DOC, { issue: inProject('service_desk', 'SUP') });
    expect(addComment.mock.calls).toEqual([['SUP-4', DOC, { internal: true }]]);
    expect(getIssue).not.toHaveBeenCalled();
  });

  it('reads the project once when the caller holds no issue, or one without a project type', async () => {
    getIssue.mockResolvedValue(inProject('service_desk', 'SUP'));
    await addTeamComment('SUP-4', DOC);
    await addTeamComment('SUP-4', DOC, { issue: { key: 'SUP-4', fields: { summary: 'x' } } });
    expect(getIssue.mock.calls).toEqual([
      ['SUP-4', ['project']],
      ['SUP-4', ['project']],
    ]);
    expect(addComment.mock.calls).toEqual([
      ['SUP-4', DOC, { internal: true }],
      ['SUP-4', DOC, { internal: true }],
    ]);

    addComment.mockClear();
    getIssue.mockResolvedValue(inProject('software'));
    await addTeamComment('FAC-1', DOC);
    expect(addComment.mock.calls).toEqual([['FAC-1', DOC]]);
  });

  it('an unknown project type is treated as a service project: the comment stays internal', async () => {
    // No issue, the read fails.
    getIssue.mockRejectedValue(new Error('Jira 503'));
    await addTeamComment('SUP-4', DOC);
    // The read answers without a type.
    getIssue.mockReset().mockResolvedValue(inProject(undefined));
    await addTeamComment('SUP-4', DOC, { issue: inProject(undefined) });
    // The read answers nothing.
    getIssue.mockReset().mockResolvedValue(null);
    await addTeamComment('SUP-4', DOC);
    expect(addComment.mock.calls).toEqual([
      ['SUP-4', DOC, { internal: true }],
      ['SUP-4', DOC, { internal: true }],
      ['SUP-4', DOC, { internal: true }],
    ]);
  });

  it('rejects like addComment when Jira refuses the comment, so callers keep their own handling', async () => {
    addComment.mockRejectedValue(new Error('POST comment on SUP-4 failed: 403'));
    await expect(addTeamComment('SUP-4', DOC, { issue: inProject('service_desk', 'SUP') })).rejects.toThrow('403');
    await expect(addTeamComment('FAC-1', DOC, { issue: inProject('software') })).rejects.toThrow('403');
  });
});
