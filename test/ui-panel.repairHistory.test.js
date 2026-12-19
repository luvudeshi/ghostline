import { describe, it, expect } from 'vitest';
import {
  claimOf,
  hasHistory,
  headline,
  heldText,
  hiddenCountOf,
  hiddenText,
  historyKey,
  rootCauseView,
  showsLedger,
  visitNumber,
  visitsOf,
} from '../static/panel/src/lib/repairHistory.js';

const visit = (issueKey, extra = {}) => ({ issueKey, resolvedAt: '2026-12-01T10:00:00Z', claim: 'Fitted a clamp.', heldDays: 6, ...extra });
const history = (extra = {}) => ({
  visits: [visit('FAC-3', { heldDays: 37 }), visit('FAC-7')],
  hiddenCount: 0,
  truncated: false,
  current: { issueKey: 'FAC-12', reportedAt: '2026-12-18T09:00:00Z' },
  spanDays: 46,
  rootCause: null,
  canEscalate: true,
  ...extra,
});

describe('ui-panel repairHistory visits and counts', () => {
  it('reads the visits and ignores malformed entries', () => {
    expect(visitsOf(history()).map((v) => v.issueKey)).toEqual(['FAC-3', 'FAC-7']);
    expect(visitsOf({ visits: [null, {}, { issueKey: '' }, visit('FAC-9'), 'FAC-1'] }).map((v) => v.issueKey)).toEqual(['FAC-9']);
    expect(visitsOf(null)).toEqual([]);
    expect(visitsOf({ visits: 'FAC-1' })).toEqual([]);
  });

  it('counts hidden earlier visits as whole, positive numbers only', () => {
    expect(hiddenCountOf({ hiddenCount: 2 })).toBe(2);
    expect(hiddenCountOf({ hiddenCount: 1.9 })).toBe(1);
    for (const bad of [0, -1, null, undefined, 'two', NaN]) expect(hiddenCountOf({ hiddenCount: bad })).toBe(0);
  });

  it('numbers this visit after every earlier one, shown or hidden', () => {
    expect(visitNumber(history())).toBe(3);
    expect(visitNumber(history({ hiddenCount: 2 }))).toBe(5);
    expect(visitNumber({ visits: [] })).toBe(1);
  });
});

describe('ui-panel repairHistory headline', () => {
  it('says which visit this is and over how many days', () => {
    expect(headline(history())).toBe('Visit 3 to this spot in 46 days.');
    expect(headline(history({ spanDays: 1 }))).toBe('Visit 3 to this spot in 1 day.');
  });

  it('leaves the days out when unknown or under a day', () => {
    expect(headline(history({ spanDays: null }))).toBe('Visit 3 to this spot.');
    expect(headline(history({ spanDays: 0 }))).toBe('Visit 3 to this spot.');
    expect(headline(history({ spanDays: undefined }))).toBe('Visit 3 to this spot.');
    expect(headline(history({ spanDays: 'soon' }))).toBe('Visit 3 to this spot.');
  });

  it('says "or more" for a chain too long to walk', () => {
    expect(headline(history({ truncated: true }))).toBe('Visit 3 or more to this spot in 46 days.');
  });
});

describe('ui-panel repairHistory heldText and claimOf', () => {
  it('words how long a repair held', () => {
    expect(heldText(37)).toBe('Held 37 days');
    expect(heldText(1)).toBe('Held 1 day');
    expect(heldText(0)).toBe('Held under a day');
    expect(heldText(6.8)).toBe('Held 6 days');
  });

  it('says nothing when the dates are unknown', () => {
    for (const bad of [null, undefined, -1, NaN, 'long']) expect(heldText(bad)).toBeNull();
  });

  it("trims the technician's words to one line, or null", () => {
    expect(claimOf({ claim: '  Fitted a clamp\n over the joint.  ' })).toBe('Fitted a clamp over the joint.');
    for (const bad of [{}, { claim: '' }, { claim: '   ' }, { claim: 42 }, null]) expect(claimOf(bad)).toBeNull();
  });
});

describe('ui-panel repairHistory what to draw', () => {
  it('shows the ledger from the second earlier visit on', () => {
    expect(showsLedger(history())).toBe(true);
    expect(showsLedger(history({ visits: [visit('FAC-7')] }))).toBe(false);
    expect(showsLedger(history({ visits: [] }))).toBe(false);
  });

  it('words the hidden earlier repairs', () => {
    expect(hiddenText(history())).toBeNull();
    expect(hiddenText(history({ hiddenCount: 1 }))).toBe("1 earlier repair is on a work item you can't see.");
    expect(hiddenText(history({ hiddenCount: 3 }))).toBe("3 earlier repairs are on work items you can't see.");
  });

  it('offers the root-cause button only to a user who may open one, with a visit to link', () => {
    expect(rootCauseView(history())).toEqual({ kind: 'offer' });
    expect(rootCauseView(history({ canEscalate: false }))).toBeNull();
    expect(rootCauseView(history({ visits: [], hiddenCount: 2 }))).toBeNull();
  });

  it('links the root-cause work item once one exists, whatever canEscalate says', () => {
    const rootCause = { issueKey: 'FAC-13', summary: 'Repeat failure: leak', statusName: 'In Progress', done: false };
    expect(rootCauseView(history({ rootCause }))).toEqual({ kind: 'tracked', issueKey: 'FAC-13', statusName: 'In Progress', done: false });
    expect(rootCauseView(history({ rootCause: { issueKey: 'FAC-13', statusName: null, done: true } }))).toEqual({
      kind: 'tracked',
      issueKey: 'FAC-13',
      statusName: null,
      done: true,
    });
  });

  it('never names a root-cause work item this user cannot see', () => {
    expect(rootCauseView(history({ rootCause: { hidden: true } }))).toEqual({ kind: 'hidden' });
    expect(rootCauseView(history({ rootCause: { hidden: true, issueKey: 'SEC-1' } }))).toEqual({ kind: 'hidden' });
    expect(rootCauseView(history({ rootCause: {} }))).toEqual({ kind: 'hidden' });
  });

  it('draws nothing for an error, a missing answer or an empty one', () => {
    expect(hasHistory(history())).toBe(true);
    expect(hasHistory(history({ visits: [], hiddenCount: 1 }))).toBe(true);
    expect(hasHistory(history({ visits: [], rootCause: { hidden: true } }))).toBe(true);
    expect(hasHistory(null)).toBe(false);
    expect(hasHistory({ error: 'Jira took too long to respond.', visits: [visit('FAC-7')] })).toBe(false);
    expect(hasHistory(history({ visits: [], canEscalate: false }))).toBe(false);
  });
});

describe('ui-panel repairHistory historyKey', () => {
  it('is the same for the same earlier work items in any order or shape', () => {
    const a = historyKey([{ issueKey: 'FAC-7', distance: 6 }, { issueKey: 'FAC-3', distance: 14 }]);
    expect(a).toBe('FAC-3|FAC-7');
    expect(historyKey(['FAC-3', { issueKey: ' FAC-7 ' }])).toBe(a);
  });

  it('changes when a match is added, and is empty with none', () => {
    expect(historyKey([{ issueKey: 'FAC-7' }])).not.toBe(historyKey([{ issueKey: 'FAC-7' }, { issueKey: 'FAC-9' }]));
    expect(historyKey([])).toBe('');
    expect(historyKey(null)).toBe('');
    expect(historyKey([null, {}, ''])).toBe('');
  });
});
