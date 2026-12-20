// static/admin/src/lib/gateCopy.js scopeCell and unsureCell. New cases beyond test/ui-admin.gateCopy.test.js:
// the value text for every project and for none, and the sub line under each Unsure value.
import { describe, it, expect } from 'vitest';
import { scopeCell, unsureCell } from '../static/admin/src/lib/gateCopy.js';

const listKeys = (k) => k.join(' + ');

describe('scopeCell', () => {
  it('every project, rule on', () => {
    expect(scopeCell({ allProjects: true, projects: [] }, true, listKeys)).toEqual({
      value: 'Every project with the rule',
      sub: 'Blocks Done where the workflow has the rule',
      tone: null,
    });
  });

  it('no projects chosen names that in the value', () => {
    expect(scopeCell({ allProjects: false, projects: [] }, true, listKeys)).toEqual({
      value: 'No projects chosen',
      sub: 'Select at least one project',
      tone: null,
    });
  });

  it('no projects chosen wins over a missing rule', () => {
    expect(scopeCell({ allProjects: false, projects: [] }, false, listKeys).sub).toBe('Select at least one project');
  });

  it('uses the given listKeys for the chosen projects', () => {
    expect(scopeCell({ allProjects: false, projects: ['FAC', 'FLEET'] }, true, listKeys).value).toBe('FAC + FLEET');
  });

  it('every project with no rule yet', () => {
    expect(scopeCell({ allProjects: true, projects: [] }, false, listKeys)).toEqual({
      value: 'Every project with the rule',
      sub: 'Not blocking yet. Add the rule to a workflow',
      tone: 'fail',
    });
  });
});

describe('unsureCell sub line', () => {
  it('allow: the fix stays in the queue, whatever the rule', () => {
    for (const ruleOn of [true, false, null]) {
      expect(unsureCell({ uncertainPolicy: 'allow' }, ruleOn)).toEqual({ value: 'Done allowed', sub: 'The fix stays in the review queue' });
    }
  });

  it('block: waits for a reviewer', () => {
    expect(unsureCell({ uncertainPolicy: 'block' }, true)).toEqual({ value: 'Done blocked', sub: 'Until a reviewer approves the fix' });
  });

  it('any policy other than allow blocks', () => {
    expect(unsureCell({}, true).value).toBe('Done blocked');
    expect(unsureCell({ uncertainPolicy: 'ALLOW' }, true).value).toBe('Done blocked');
  });
});
