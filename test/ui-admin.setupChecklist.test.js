import { describe, it, expect } from 'vitest';
import React from 'react';
import { SetupSection, nextSetupStep } from '../static/admin/src/components/sections.jsx';

/*
 * Admin Setup checklist (also on Get started): which row says "Next step", and what the Done gate row says
 * before sample data is loaded. "Load sample data" puts the Done gate rule on the GHST demo project's
 * workflow itself, so editing a workflow by hand must not be the first thing a fresh install is told to do.
 */

const data = { apiKeyConfigured: true, modelOptions: [], settings: { enforcement: { allProjects: true } } };
const conn = { result: null, testing: false };
const setupWith = (items) => ({ checkedAt: '2026-12-19T10:00:00Z', items });
const FRESH = { apiKey: { ok: true }, validator: { ok: false, workflows: [] }, sampleData: { ok: false, seeded: false, hasVerifications: false } };

/** SetupSection has no hooks, so calling it returns its element tree: walk it for rows and their text. */
function render(setup) {
  return SetupSection({ setup, setupError: null, checking: false, onReload: () => {}, data, conn, onTest: () => {} });
}
function walk(node, visit) {
  if (node == null || typeof node === 'boolean') return;
  if (Array.isArray(node)) return node.forEach((n) => walk(n, visit));
  if (!React.isValidElement(node)) return;
  visit(node);
  walk(node.props?.children, visit);
}
function text(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(text).join('');
  if (React.isValidElement(node)) return text(node.props?.children);
  return '';
}
function rows(setup) {
  const out = [];
  walk(render(setup), (el) => {
    if (el.type === 'li' && /\bpunch__row\b/.test(el.props.className || '')) out.push({ id: el.key, next: /\bis-next\b/.test(el.props.className), cls: el.props.className, text: text(el.props.children) });
  });
  return out;
}

const LEAD = 'Load sample data adds this rule to the GHST sample project for you. To gate your own project:';

describe('Setup checklist: next step', () => {
  it('fresh install: the next step is loading sample data, not editing a workflow by hand', () => {
    const setup = setupWith(FRESH);
    const r = rows(setup);
    expect(r.filter((x) => x.next).map((x) => x.id)).toEqual(['sampleData']);
    expect(r.find((x) => x.id === 'sampleData').text).toMatch(/^Work items with photos to check/);
  });

  it('an unmet step reads as to do, not as an error (no fail tone on a fresh install)', () => {
    const r = rows(setupWith(FRESH));
    const gate = r.find((x) => x.id === 'validator');
    expect(gate.cls).toMatch(/\bpunch__row--todo\b/);
    expect(gate.text).toMatch(/To do/);
    expect(r.some((x) => /\bpunch__row--fail\b/.test(x.cls))).toBe(false);
  });

  it('sample data first even when other rows are open (no API key, draft-only gate)', () => {
    const setup = setupWith({ ...FRESH, apiKey: { ok: false }, validator: { ok: false, draftOnly: true, workflows: [] } });
    expect(rows(setup).filter((x) => x.next).map((x) => x.id)).toEqual(['sampleData']);
  });

  it('sample data loaded: the first open row is next again', () => {
    const loaded = { ok: true, seeded: true, hasVerifications: false };
    expect(rows(setupWith({ ...FRESH, sampleData: loaded })).filter((x) => x.next).map((x) => x.id)).toEqual(['validator']);
    expect(rows(setupWith({ ...FRESH, apiKey: { ok: false }, sampleData: loaded })).filter((x) => x.next).map((x) => x.id)).toEqual(['apiKey']);
    expect(rows(setupWith({ apiKey: { ok: true }, validator: { ok: true, workflows: [{ name: 'GHST workflow' }] }, sampleData: loaded })).some((x) => x.next)).toBe(false);
  });

  it('when the sample data check itself failed, the first open row keeps the mark', () => {
    const setup = setupWith({ ...FRESH, sampleData: { ok: null, error: 'Could not search work items (timeout).' } });
    expect(rows(setup).filter((x) => x.next).map((x) => x.id)).toEqual(['validator']);
  });

  it('nothing is next before the first check', () => {
    expect(nextSetupStep(null, [{ id: 'validator', ok: false }])).toBeNull();
    expect(rows(null).some((x) => x.next)).toBe(false);
  });
});

describe('Setup checklist: Done gate row', () => {
  it('before sample data is loaded, says Load sample data adds the rule to GHST, then how to gate your own project', () => {
    const t = rows(setupWith(FRESH)).find((x) => x.id === 'validator').text;
    expect(t).toContain(LEAD);
    expect(t.indexOf(LEAD)).toBeLessThan(t.indexOf('Add the rule to the transition that moves work items to Done:'));
  });

  it('#489 also gives the team-managed path, and the missing-key row sends customers to support, not the forge CLI', () => {
    const t = rows(setupWith(FRESH)).find((x) => x.id === 'validator').text;
    expect(t).toContain('team-managed project');
    expect(t).toContain('Edit workflow');
    const key = rows(setupWith({ ...FRESH, apiKey: { ok: false } })).find((x) => x.id === 'apiKey').text;
    expect(key).toContain('set by the app’s publisher');
    expect(key).not.toMatch(/forge/);
  });

  it('keeps the lead line when the sample data check failed (loading it still adds the rule)', () => {
    const t = rows(setupWith({ ...FRESH, sampleData: { ok: null, error: 'x' } })).find((x) => x.id === 'validator').text;
    expect(t).toContain(LEAD);
  });

  it('no lead line once sample data is loaded, or when the gate is already on', () => {
    const loaded = { ok: true, seeded: true };
    expect(rows(setupWith({ ...FRESH, sampleData: loaded })).find((x) => x.id === 'validator').text).not.toContain(LEAD);
    const on = rows(setupWith({ ...FRESH, validator: { ok: true, workflows: [{ name: 'Facilities workflow' }] } })).find((x) => x.id === 'validator').text;
    expect(on).not.toContain(LEAD);
    expect(on).toMatch(/^Done gate rule on a workflowActive in Facilities workflow/);
  });
});

describe('Setup checklist: Rovo agent and MCP tools row', () => {
  it('gives the same path as the judge guide (View app details, Details, Enable tools, confirm)', () => {
    const t = rows(setupWith(FRESH)).find((x) => x.id === 'mcp').text;
    expect(t).toContain('Open Connected apps, then Ghostline, then View app details, then Details.');
    expect(t).toContain('Scroll to Tools, select Enable tools, confirm Enable, and check that Expose tools to MCP-compatible apps shows Enabled.');
    expect(t).not.toMatch(/switch the tools on/);
  });
});

describe('Setup checklist: sample data labels', () => {
  it('names each sample label in a code chip that does not break at its hyphen (375px read "ghostline-" / "sample")', () => {
    const loaded = { ok: true, seeded: true, hasVerifications: false };
    const row = rows(setupWith({ ...FRESH, sampleData: loaded })).find((x) => x.id === 'sampleData');
    expect(row.text).toContain('Sample data is loaded (labels ghostline-sample or ghostline-seed).');
    const chips = [];
    walk(render(setupWith({ ...FRESH, sampleData: loaded })), (el) => {
      if (el.type === 'code' && el.props.className === 'label-name') chips.push(text(el.props.children));
    });
    expect(chips).toEqual(['ghostline-sample', 'ghostline-seed']);
  });
});
