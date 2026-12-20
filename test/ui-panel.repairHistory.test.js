import { describe, it, expect } from 'vitest';
import {
  claimOf,
  hasHistory,
  headline,
  heldSummary,
  heldText,
  hiddenCountOf,
  hiddenText,
  historyKey,
  keysOf,
  loadingShape,
  showsLedger,
  visitNumber,
  visitsOf,
} from '../static/panel/src/lib/repairHistory.js';

// As the resolver answers: the technician's words arrive already cleaned and in straight quotes.
const visit = (issueKey, extra = {}) => ({ issueKey, resolvedAt: '2026-12-01T10:00:00Z', claim: '"Fitted a clamp."', heldDays: 6, ...extra });
const history = (extra = {}) => ({
  visits: [visit('FAC-3', { heldDays: 37 }), visit('FAC-7')],
  hiddenCount: 0,
  truncated: false,
  current: { issueKey: 'FAC-12', reportedAt: '2026-12-18T09:00:00Z' },
  spanDays: 46,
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
    expect(headline(history())).toBe('Visit 3 to this spot, 46 days after the first report.');
    expect(headline(history({ spanDays: 1 }))).toBe('Visit 3 to this spot, 1 day after the first report.');
  });

  it('leaves the days out when unknown or under a day', () => {
    expect(headline(history({ spanDays: null }))).toBe('Visit 3 to this spot.');
    expect(headline(history({ spanDays: 0 }))).toBe('Visit 3 to this spot.');
    expect(headline(history({ spanDays: undefined }))).toBe('Visit 3 to this spot.');
    expect(headline(history({ spanDays: 'soon' }))).toBe('Visit 3 to this spot.');
  });

  it('says "or more" for a chain too long to walk', () => {
    expect(headline(history({ truncated: true }))).toBe('Visit 3 or more to this spot, 46 days after the earliest report found.');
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

  it("takes the resolver's straight quotes off the technician's words (the panel sets curly ones)", () => {
    expect(claimOf({ claim: '"Fitted a clamp over the joint."' })).toBe('Fitted a clamp over the joint.');
    expect(claimOf({ claim: '  "Fitted a clamp."  ' })).toBe('Fitted a clamp.');
    // Inner quotes are the resolver's single ones and stay; only the outer pair goes.
    expect(claimOf({ claim: "\"Said 'fixed' and left.\"" })).toBe("Said 'fixed' and left.");
    // Unquoted text (an older resolver) is used as it is.
    expect(claimOf({ claim: 'Fitted a clamp.' })).toBe('Fitted a clamp.');
  });

  it('is null when there are no words, even inside quotes', () => {
    for (const bad of [{}, { claim: '' }, { claim: '   ' }, { claim: '""' }, { claim: '"  "' }, { claim: '"' }, { claim: 42 }, null]) expect(claimOf(bad)).toBeNull();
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

  it('draws nothing for an error, a missing answer or an empty one', () => {
    expect(hasHistory(history())).toBe(true);
    expect(hasHistory(history({ visits: [], hiddenCount: 1 }))).toBe(true);
    expect(hasHistory(null)).toBe(false);
    expect(hasHistory({ error: 'Jira took too long to respond.', visits: [visit('FAC-7')] })).toBe(false);
    expect(hasHistory(history({ visits: [] }))).toBe(false);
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

describe('ui-panel repairHistory room kept while loading', () => {
  it('reads the keys this work item repeats, one each', () => {
    expect(keysOf([{ issueKey: 'FAC-7', distance: 6 }, 'FAC-3', { issueKey: 'FAC-7' }, null, {}])).toEqual(['FAC-7', 'FAC-3']);
    expect(keysOf(undefined)).toEqual([]);
  });

  it('keeps one line for a single earlier work item, named', () => {
    expect(loadingShape([{ issueKey: 'FAC-7' }])).toEqual({ ledger: false, issueKey: 'FAC-7' });
  });

  it('keeps a row per earlier work item and one for this one', () => {
    expect(loadingShape([{ issueKey: 'FAC-7' }, { issueKey: 'FAC-3' }])).toEqual({ ledger: true, rows: 3 });
    // Never more rows than the resolver returns (six visits and this work item).
    expect(loadingShape(Array.from({ length: 9 }, (_, i) => ({ issueKey: `FAC-${i + 1}` })))).toEqual({ ledger: true, rows: 7 });
  });

  it('keeps nothing when the work item repeats nothing', () => {
    expect(loadingShape([])).toBeNull();
    expect(loadingShape(null)).toBeNull();
  });
});

describe('ui-panel repairHistory heldSummary', () => {
  it('says how long each earlier repair held, oldest first', () => {
    expect(heldSummary(history())).toBe('Repairs held 37 and 6 days.');
    expect(heldSummary({ visits: [visit('FAC-1', { heldDays: 72 }), visit('FAC-3', { heldDays: 37 }), visit('FAC-7')] })).toBe('Repairs held 72, 37 and 6 days.');
    expect(heldSummary({ visits: [visit('FAC-7', { heldDays: 5 })] })).toBe('The repair held 5 days.');
  });

  it('spells out a day or less', () => {
    expect(heldSummary({ visits: [visit('FAC-3', { heldDays: 0 }), visit('FAC-7', { heldDays: 1 })] })).toBe('Repairs held under a day and 1 day.');
  });

  it('is null when any repair’s dates are unknown, or there is nothing', () => {
    expect(heldSummary({ visits: [visit('FAC-3', { heldDays: null }), visit('FAC-7')] })).toBeNull();
    expect(heldSummary({ visits: [] })).toBeNull();
    expect(heldSummary(null)).toBeNull();
  });
});
