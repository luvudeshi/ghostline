import { describe, it, expect } from 'vitest';
import { planCase } from '../static/audit/src/lib/samplePlan.js';

const live = { id: 'live-01', kind: 'live', after: { path: 'after.jpg' } };
const history = { id: 'hist-01', kind: 'history', after: { path: 'after.jpg' } };

describe('planCase (static/audit/src/lib/samplePlan.js)', () => {
  it('creates a live case and attaches only its before photo', () => {
    expect(planCase(live)).toEqual(['create', 'before']);
  });

  it('only attaches the before photo to an existing live work item that lacks one', () => {
    expect(planCase(live, { issueKey: 'GL-1', hasBefore: false })).toEqual(['before']);
  });

  it('has nothing to do for a live work item that already has its before photo', () => {
    expect(planCase(live, { issueKey: 'GL-1', hasBefore: true, hasAfter: true })).toEqual([]);
  });

  it('runs every step for a new history case with an after photo', () => {
    expect(planCase(history)).toEqual(['create', 'before', 'wait', 'after', 'comment', 'close']);
  });

  it('skips the wait and after steps for a history case with no after photo', () => {
    expect(planCase({ ...history, after: null })).toEqual(['create', 'before', 'comment', 'close']);
  });

  it('resumes a half-done history case from where it stopped', () => {
    expect(planCase(history, { hasBefore: true, hasAfter: false })).toEqual(['wait', 'after', 'comment', 'close']);
    expect(planCase(history, { hasBefore: true, hasAfter: true })).toEqual(['comment', 'close']);
  });

  it('has nothing to do for a finished history case', () => {
    expect(planCase(history, { done: true })).toEqual([]);
  });
});
