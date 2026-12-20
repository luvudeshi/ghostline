// static/admin/src/lib/gateCopy.js projectGate. New cases beyond test/ui-admin.gateCopy.test.js: the exact
// text when no workflow has the rule, and a project that is off whatever the rule state.
import { describe, it, expect } from 'vitest';
import { projectGate } from '../static/admin/src/lib/gateCopy.js';

describe('projectGate', () => {
  it('rule not on any workflow: says when it will block', () => {
    const want = { blocked: false, text: 'Blocked once the rule is on its workflow' };
    expect(projectGate({ on: true, ruleOn: false, allProjects: true })).toEqual(want);
    expect(projectGate({ on: true, ruleOn: false, allProjects: false })).toEqual(want);
  });

  it('a project that is off is never blocked, whatever the rule state', () => {
    for (const ruleOn of [true, false, null]) {
      for (const allProjects of [true, false]) {
        expect(projectGate({ on: false, ruleOn, allProjects })).toEqual({ blocked: false, text: 'Checked, never blocked' });
      }
    }
  });

  it('setup still loading counts as blocked', () => {
    expect(projectGate({ on: true, ruleOn: null, allProjects: true })).toEqual({ blocked: true, text: 'Blocked if its workflow has the rule' });
  });

  it('treats a falsy on as off', () => {
    expect(projectGate({ on: 0, ruleOn: true, allProjects: false }).blocked).toBe(false);
    expect(projectGate({ ruleOn: true, allProjects: false }).blocked).toBe(false);
  });

  it('only ruleOn false (not undefined) lifts the block', () => {
    expect(projectGate({ on: true, ruleOn: undefined, allProjects: false })).toEqual({ blocked: true, text: 'Blocked if its workflow has the rule' });
  });
});
