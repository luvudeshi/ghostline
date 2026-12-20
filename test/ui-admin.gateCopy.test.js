// Settings page Done gate wording (static/admin/src/lib/gateCopy.js): never claim Done is blocked when no
// workflow carries the rule, and never show an impossible pass minimum in the title block.
import { describe, it, expect } from 'vitest';
import { passMinCell, projectGate, ruleOnFrom, scopeCell, signoffLine, unsureCell } from '../static/admin/src/lib/gateCopy.js';

const listKeys = (k) => (k.length ? (k.length === 1 ? k[0] : `${k.slice(0, -1).join(', ')} and ${k[k.length - 1]}`) : '');
const all = { allProjects: true, projects: [], uncertainPolicy: 'block' };
const some = { allProjects: false, projects: ['FAC', 'FLEET'], uncertainPolicy: 'block' };
const LIMITS = { passMinConfidence: [50, 99] };

describe('ruleOnFrom', () => {
  it('is null until setup loads, then follows the validator check', () => {
    expect(ruleOnFrom(null)).toBe(null);
    expect(ruleOnFrom({ items: { validator: { ok: false, workflows: [] } } })).toBe(false);
    expect(ruleOnFrom({ items: { validator: { ok: false, draftOnly: true } } })).toBe(false);
    expect(ruleOnFrom({ items: { validator: { ok: true } } })).toBe(true);
  });
  it('stays null when the workflow rules could not be read (never claims nothing is blocked)', () => {
    expect(ruleOnFrom({ items: { validator: { ok: null, error: 'Could not read workflow rules (HTTP 403).' } } })).toBe(null);
    expect(ruleOnFrom({ items: {} })).toBe(null);
  });
});

describe('fresh install (no workflow has the rule)', () => {
  it('no project row says Done is blocked', () => {
    for (const allProjects of [true, false]) {
      const g = projectGate({ on: true, ruleOn: false, allProjects });
      expect(g.blocked).toBe(false);
      expect(g.text).not.toMatch(/Done blocked/);
    }
  });
  it('the title block says nothing is blocked yet', () => {
    const s = scopeCell(all, false, listKeys);
    expect(s.sub).toBe('Not blocking yet. Add the rule to a workflow');
    expect(s.tone).toBe('fail');
    expect(unsureCell(all, false).value).toBe('Blocked once the rule is on');
    expect(unsureCell({ ...all, uncertainPolicy: 'allow' }, false).value).toBe('Done allowed');
  });
});

describe('rule on a workflow', () => {
  it('a selected project whose workflow lacks the rule is never claimed as blocked', () => {
    // ruleOn true only means some workflow has the rule (e.g. GHST after sample data), not this project's.
    for (const allProjects of [true, false]) {
      expect(projectGate({ on: true, ruleOn: true, allProjects }).text).not.toMatch(/Done blocked until verified/);
      expect(projectGate({ on: true, ruleOn: true, allProjects }).text).toMatch(/if its workflow has the rule/);
    }
    expect(scopeCell(some, true, listKeys).sub).toBe('Blocks Done where the workflow has the rule');
  });
  it('"every project" rows depend on each workflow having the rule', () => {
    expect(projectGate({ on: true, ruleOn: true, allProjects: true })).toEqual({ blocked: true, text: 'Blocked if its workflow has the rule' });
    expect(projectGate({ on: true, ruleOn: true, allProjects: false })).toEqual({ blocked: true, text: 'Blocked if its workflow has the rule' });
    expect(projectGate({ on: false, ruleOn: true, allProjects: false })).toEqual({ blocked: false, text: 'Checked, never blocked' });
  });
  it('keeps the plain wording while setup is loading', () => {
    expect(scopeCell(some, null, listKeys)).toEqual({ value: 'FAC and FLEET', sub: 'Blocks Done where the workflow has the rule', tone: null });
    expect(unsureCell(some, null).value).toBe('Done blocked');
    expect(projectGate({ on: true, ruleOn: null, allProjects: false }).text).toBe('Blocked if its workflow has the rule');
  });
  it('asks for a project when none is chosen, whatever the rule', () => {
    expect(scopeCell({ ...some, projects: [] }, false, listKeys).sub).toBe('Select at least one project');
  });
  it('the sign-off never claims a project is blocked regardless of its workflow', () => {
    expect(signoffLine(some, listKeys)).toBe('Done waits for an after photo that shows the fix in FAC and FLEET, on workflows that have the rule.');
    expect(signoffLine(all, listKeys)).toMatch(/every project whose workflow has the rule/);
    expect(signoffLine(some, listKeys)).not.toMatch(/will block/);
  });
});

describe('passMinCell', () => {
  it('shows the saved-format value only inside the limits', () => {
    expect(passMinCell(70, LIMITS).value).toBe('70% certainty');
    expect(passMinCell('85', LIMITS).value).toBe('85% certainty');
    expect(passMinCell('', LIMITS).value).toBe('Not set');
  });
  it('never shows an impossible certainty', () => {
    for (const v of ['150', '49', '70.5', 'abc', '-3']) {
      const c = passMinCell(v, LIMITS);
      expect(c.value).toBe('Needs a fix');
      expect(c.sub).toBe('Enter a whole number from 50 to 99');
      expect(c.tone).toBe('fail');
    }
  });
});
