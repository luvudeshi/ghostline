import { describe, it, expect } from 'vitest';
import { afterCreate, confirmText, listKeys, projectOf, rootCauseView, warningsOf, WARNING_TEXT } from '../static/panel/src/lib/rootCause.js';

const visit = (issueKey) => ({ issueKey, resolvedAt: '2026-12-01T10:00:00Z', claim: '"Fitted a clamp."', heldDays: 6 });
const history = (extra = {}) => ({
  visits: [visit('FAC-3'), visit('FAC-7')],
  hiddenCount: 0,
  truncated: false,
  current: { issueKey: 'FAC-12', reportedAt: '2026-12-18T09:00:00Z' },
  spanDays: 46,
  ...extra,
});

describe('ui-panel rootCause view', () => {
  it('shows the linked work item with its status', () => {
    const answer = { rootCause: { issueKey: 'FAC-13', summary: 'Repeat failure', statusName: 'In Progress', done: false }, canCreate: false };
    expect(rootCauseView(answer, history())).toEqual({ kind: 'tracked', issueKey: 'FAC-13', statusName: 'In Progress', done: false });
  });

  it('keeps a finished root cause as tracked, marked done', () => {
    const answer = { rootCause: { issueKey: 'FAC-13', statusName: 'Done', done: true }, canCreate: false };
    expect(rootCauseView(answer, history())).toMatchObject({ kind: 'tracked', done: true, statusName: 'Done' });
  });

  it('never offers a second one while one is linked, even if the answer says the user may create', () => {
    const answer = { rootCause: { issueKey: 'FAC-13', statusName: 'To Do', done: false }, canCreate: true };
    expect(rootCauseView(answer, history()).kind).toBe('tracked');
  });

  it('says one exists without naming it when this user cannot browse it', () => {
    expect(rootCauseView({ rootCause: { hidden: true }, canCreate: false }, history())).toEqual({ kind: 'hidden' });
    // A root cause without a key is treated the same way: nothing to link to.
    expect(rootCauseView({ rootCause: { summary: 'x' }, canCreate: true }, history())).toEqual({ kind: 'hidden' });
  });

  it('offers the button only to a user who may create, with a visit to hand over', () => {
    expect(rootCauseView({ rootCause: null, canCreate: true }, history())).toEqual({ kind: 'offer' });
    expect(rootCauseView({ rootCause: null, canCreate: false }, history())).toEqual({ kind: 'none' });
    // Every earlier visit is hidden from this user: there is no history to put on the new work item.
    expect(rootCauseView({ rootCause: null, canCreate: true }, history({ visits: [], hiddenCount: 2 }))).toEqual({ kind: 'none' });
    expect(rootCauseView({ rootCause: null, canCreate: true }, null)).toEqual({ kind: 'none' });
  });

  it('takes only a literal true as permission to create', () => {
    for (const canCreate of ['true', 1, {}, undefined]) expect(rootCauseView({ rootCause: null, canCreate }, history())).toEqual({ kind: 'none' });
  });

  it('shows nothing when the lookup failed', () => {
    expect(rootCauseView(null, history())).toBeNull();
    expect(rootCauseView(undefined, history())).toBeNull();
    expect(rootCauseView({ error: 'Jira took too long to respond.' }, history())).toBeNull();
    expect(rootCauseView('nope', history())).toBeNull();
  });
});

describe('ui-panel rootCause confirmation step', () => {
  it('reads the project from a work item key', () => {
    expect(projectOf('FAC-12')).toBe('FAC');
    expect(projectOf(' chn2-7 ')).toBe('CHN2');
    expect(projectOf('A_B-1')).toBe('A_B');
    for (const bad of [null, undefined, '', 'FAC', '12', 'FAC-', '-12', 'FAC-12-3x']) expect(projectOf(bad)).toBeNull();
  });

  it('lists keys the way a sentence does', () => {
    expect(listKeys([])).toBe('');
    expect(listKeys(['FAC-3'])).toBe('FAC-3');
    expect(listKeys(['FAC-3', 'FAC-7'])).toBe('FAC-3 and FAC-7');
    expect(listKeys(['FAC-1', 'FAC-3', 'FAC-7'])).toBe('FAC-1, FAC-3 and FAC-7');
    expect(listKeys(['FAC-3', null, '', 'FAC-7'])).toBe('FAC-3 and FAC-7');
    expect(listKeys(null)).toBe('');
  });

  it('says where the work item goes and what it is linked to, before anything is created', () => {
    expect(confirmText(history())).toEqual({
      question: 'Create a root-cause work item in FAC?',
      detail: 'It lists the repair history above and is linked to this work item and FAC-3 and FAC-7.',
    });
    expect(confirmText(history({ visits: [visit('FAC-7')] })).detail).toBe('It lists the repair history above and is linked to this work item and FAC-7.');
  });

  it('asks without a project when the current key is missing', () => {
    expect(confirmText(history({ current: null })).question).toBe('Create a root-cause work item?');
  });
});

describe('ui-panel rootCause after a create', () => {
  it('shows the new work item as tracked straight away, and stops offering', () => {
    expect(afterCreate({ issueKey: 'FAC-13', created: true })).toEqual({ canCreate: false, rootCause: { issueKey: 'FAC-13', summary: null, statusName: null, done: false } });
    expect(rootCauseView(afterCreate({ issueKey: 'FAC-13', created: true }), history())).toEqual({ kind: 'tracked', issueKey: 'FAC-13', statusName: null, done: false });
  });

  it('shows the same for a second click that found the existing one', () => {
    expect(afterCreate({ issueKey: 'FAC-13', created: false }).rootCause.issueKey).toBe('FAC-13');
  });

  it('falls back to "one exists" when the answer names no work item', () => {
    expect(afterCreate({ hidden: true, created: false })).toEqual({ canCreate: false, rootCause: { hidden: true } });
    expect(afterCreate(null)).toEqual({ canCreate: false, rootCause: { hidden: true } });
    expect(rootCauseView(afterCreate({}), history())).toEqual({ kind: 'hidden' });
  });

  it('has words for the warnings it passes on, in a fixed order, and drops the rest', () => {
    expect(warningsOf({ warnings: ['labels', 'links'] })).toEqual(['links', 'labels']);
    expect(warningsOf({ warnings: ['labels', 'something-new'] })).toEqual(['labels']);
    expect(warningsOf({ warnings: 'labels' })).toEqual([]);
    expect(warningsOf(null)).toEqual([]);
    for (const w of warningsOf({ warnings: ['links', 'labels'] })) expect(WARNING_TEXT[w]).toMatch(/\.$/);
    expect(WARNING_TEXT.labels).toContain('ghostline-exempt');
    expect(warningsOf({ warnings: ['exempt', 'links'] })).toEqual(['links', 'exempt']);
    expect(WARNING_TEXT.exempt).toContain('project admin or Jira admin');
  });
});

describe('the offer caption (components/RootCause.jsx)', () => {
  it('says the work item is linked to the repairs shown, not to every visit (hidden ones are not linked)', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../static/panel/src/components/RootCause.jsx', import.meta.url), 'utf8');
    expect(src).toContain('One work item for the cause, linked to these repairs. A project admin or Jira admin who creates it exempts it from the photo check; for anyone else, an admin must add the ghostline-exempt label.');
    expect(src).not.toContain('linked to every visit');
  });
});
