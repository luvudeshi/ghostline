import { describe, it, expect } from 'vitest';
import {
  normalizeVerdict,
  normalizeFlags,
  normalizeItem,
  itemClaim,
  computeHeadline,
  runProgress,
  assigneeBreakdown,
  sortItems,
  filterItems,
  buildRecurrenceChains,
  normalizeClusters,
  decisionAgrees,
  decisionOutcome,
  isRunStalled,
  reportAfterStart,
  isRunActive as isRunActiveFn,
  thresholdFor,
  toPercent,
  rateToPercent,
  relativeTime,
} from '../static/audit/src/lib/report.js';

const raw = (o) => ({ issueKey: 'FAC-1', summary: 's', assignee: 'Ann', verdict: 'pass', confidence: 80, flags: [], reasons: [], ...o });

describe('ui-audit report helpers', () => {
  it('normalizes verdicts including reviewer overrides', () => {
    expect(normalizeVerdict('pass')).toBe('pass');
    expect(normalizeVerdict('override_pass')).toBe('pass');
    expect(normalizeVerdict('override_fail')).toBe('fail');
    expect(normalizeVerdict('uncertain')).toBe('uncertain');
    expect(normalizeVerdict('skipped')).toBe('skipped');
    expect(normalizeVerdict(undefined)).toBe('skipped');
  });

  it('normalizes flags from objects, strings and JSON', () => {
    expect(normalizeFlags([{ code: 'no_exif', hard: false, detail: '' }])).toEqual([{ code: 'no_exif', hard: false, detail: '' }]);
    expect(normalizeFlags(['after_reused_from_other_issue'])[0].hard).toBe(true);
    expect(normalizeFlags('[{"code":"gps_mismatch"}]')).toEqual([{ code: 'gps_mismatch', hard: false, detail: '' }]);
    expect(normalizeFlags(null)).toEqual([]);
    // the server may store string codes as hard:false; contracts decide hardness by code
    expect(normalizeFlags([{ code: 'after_identical_to_before', hard: false }])[0].hard).toBe(true);
  });

  it('carries the technician claim; rows written before claims were stored are not "no comment"', () => {
    const ev = (o) => ({ v: 1, answers: {}, before: {}, after: {}, ...o });
    expect(normalizeItem(raw({ claim: 'Crack repaired and painted.', evidence: ev({ claim: 'Crack repaired and painted.' }) }))).toMatchObject({
      claim: 'Crack repaired and painted.',
      claimRecorded: true,
    });
    // Reads evidence.claim when the item field is missing, and collapses whitespace.
    expect(itemClaim({ evidence: ev({ claim: ' Tile \n fixed. ' }) })).toEqual({ claim: 'Tile fixed.', claimRecorded: true });
    // Recorded with no comment: the detail says "No resolution comment".
    expect(itemClaim({ claim: null, evidence: ev({ claim: null }) })).toEqual({ claim: null, claimRecorded: true });
    // Older rows: no claim key, or no evidence at all.
    expect(itemClaim({ claim: null, evidence: ev({}) })).toEqual({ claim: null, claimRecorded: false });
    expect(normalizeItem(raw({}))).toMatchObject({ claim: null, claimRecorded: false });
    expect(itemClaim({ claim: '   ', evidence: null })).toEqual({ claim: null, claimRecorded: false });
  });

  it('normalizes items (assignee objects, JSON reasons, recurrenceOf variants)', () => {
    const it1 = normalizeItem(raw({ assignee: { displayName: 'Bo' }, reasons: '["leak still visible"]', recurrenceOf: 'FAC-0' }));
    expect(it1.assignee).toBe('Bo');
    expect(it1.topReason).toBe('leak still visible');
    expect(it1.recurrenceOf).toEqual(['FAC-0']);
    const it2 = normalizeItem(raw({ assignee: null, recurrenceOf: [{ issueKey: 'FAC-2', distance: 3 }], confidence: 0.42 }));
    expect(it2.assignee).toBe('Unassigned');
    expect(it2.recurrenceOf).toEqual(['FAC-2']);
    expect(it2.confidence).toBe(42);
    const it3 = normalizeItem(raw({ reasons: [], flags: [{ code: 'after_identical_to_before', detail: '' }] }));
    expect(it3.topReason).toMatch(/same picture/);
  });

  it('computes the headline from items, with the uncertain upper bound', () => {
    const items = [
      raw({ issueKey: 'A-1', verdict: 'fail' }),
      raw({ issueKey: 'A-2', verdict: 'pass' }),
      raw({ issueKey: 'A-3', verdict: 'uncertain' }),
      raw({ issueKey: 'A-4', verdict: 'override_fail', flags: [{ code: 'after_reused_from_other_issue', hard: false, detail: 'FAC-1' }] }),
      raw({ issueKey: 'A-5', verdict: 'skipped' }),
    ].map(normalizeItem);
    const h = computeHeadline({ run: { reusedPhotos: 1, recurrences: 0 }, items, summary: { recurrences: [{ issueKey: 'A-1', of: 'A-0' }] } });
    expect(h.audited).toBe(4);
    expect(h.stillBroken).toBe(50);
    expect(h.upTo).toBe(75);
    expect(h.recurrences).toBe(1);
    expect(h.reusedPhotos).toBe(1);
  });

  it('falls back to run counters and summary rate without items', () => {
    const h = computeHeadline({ run: { counts: { pass: 6, fail: 3, uncertain: 1, skipped: 2 } }, items: [], summary: {} });
    expect(h.audited).toBe(10);
    expect(h.stillBroken).toBe(30);
    expect(h.upTo).toBe(40);
    expect(h.reusedPhotos).toBe(0);
    const h2 = computeHeadline({ run: null, items: [], summary: { stillBrokenRate: 0.25, reusedPhotos: 3 } });
    expect(h2.stillBroken).toBe(25);
    expect(h2.reusedPhotos).toBe(3);
  });

  it('reports run progress', () => {
    expect(runProgress(null)).toBe(0);
    expect(runProgress({ state: 'running', eligible: 10, processed: 4 })).toBe(40);
    expect(runProgress({ state: 'done', eligible: 10, processed: 4 })).toBe(100);
    expect(runProgress({ state: 'running', total: 0 })).toBe(3);
  });

  it('ranks assignees by real fix rate, worst first', () => {
    const items = [
      raw({ assignee: 'Ann', verdict: 'pass' }),
      raw({ assignee: 'Ann', verdict: 'pass' }),
      raw({ assignee: 'Bo', verdict: 'fail' }),
      raw({ assignee: 'Bo', verdict: 'pass' }),
      raw({ assignee: 'Cy', verdict: 'skipped' }),
    ].map(normalizeItem);
    const rows = assigneeBreakdown(items);
    expect(rows.map((r) => r.name)).toEqual(['Bo', 'Ann']);
    expect(rows[0].fixRate).toBe(50);
    const fallback = assigneeBreakdown([], [{ name: 'Vendor X', total: 4, fail: 1 }]);
    expect(fallback[0]).toMatchObject({ name: 'Vendor X', pass: 3, fail: 1, fixRate: 75 });
  });

  it('sorts and filters items', () => {
    const items = [
      raw({ issueKey: 'A-1', verdict: 'pass', confidence: 90 }),
      raw({ issueKey: 'A-2', verdict: 'fail', confidence: 95, summary: 'Leaking pump' }),
      raw({ issueKey: 'A-3', verdict: 'uncertain', flags: ['no_exif'] }),
      raw({ issueKey: 'A-4', verdict: 'fail', recurrenceOf: 'A-0' }),
    ].map(normalizeItem);
    expect(sortItems(items).map((i) => i.issueKey)).toEqual(['A-2', 'A-4', 'A-3', 'A-1']);
    expect(filterItems(items, { verdict: 'fail' })).toHaveLength(2);
    expect(filterItems(items, { verdict: 'flagged' }).map((i) => i.issueKey)).toEqual(['A-3']);
    expect(filterItems(items, { verdict: 'recurring' }).map((i) => i.issueKey)).toEqual(['A-4']);
    expect(filterItems(items, { verdict: 'reused' })).toHaveLength(0);
    expect(filterItems(items, { query: 'pump' }).map((i) => i.issueKey)).toEqual(['A-2']);
    expect(filterItems(items, { assignee: 'Nobody' })).toHaveLength(0);
  });

  it('builds recurrence chains oldest -> newest', () => {
    const chains = buildRecurrenceChains([
      { issueKey: 'FAC-9', of: 'FAC-3' },
      { issueKey: 'FAC-17', of: { issueKey: 'FAC-9' } },
      { issueKey: 'FAC-30', of: ['FAC-21'] },
    ]);
    expect(chains).toEqual([
      ['FAC-3', 'FAC-9', 'FAC-17'],
      ['FAC-21', 'FAC-30'],
    ]);
    expect(buildRecurrenceChains([])).toEqual([]);
  });

  it('normalizes reused clusters', () => {
    expect(normalizeClusters([['B-2', 'B-1'], ['B-1', 'B-2'], ['C-1'], ['D-1', 'D-2', 'D-3']])).toEqual([
      ['D-1', 'D-2', 'D-3'],
      ['B-1', 'B-2'],
    ]);
  });

  it('mirrors the calibration rule', () => {
    expect(decisionAgrees({ decision: 'approve', modelVerdict: 'pass' })).toBe(true);
    expect(decisionAgrees({ decision: 'approve', modelVerdict: 'uncertain' })).toBe(false);
    expect(decisionAgrees({ decision: 'reject', modelVerdict: 'fail' })).toBe(true);
    expect(thresholdFor(0.5, 2)).toBe(70);
    expect(thresholdFor(0.8, 10)).toBe(70);
    expect(thresholdFor(0.5, 10)).toBe(85);
    expect(thresholdFor(0, 10)).toBe(90);
    expect(thresholdFor(1, 10)).toBe(60);
    // Approving the review queue relaxes the bar; rejecting it tightens it.
    expect(thresholdFor(null, 0, { reviewed: 4, approved: 4 })).toBe(60);
    expect(thresholdFor(null, 0, { reviewed: 4, approved: 0 })).toBe(80);
    expect(decisionOutcome({ decision: 'approve', modelVerdict: 'uncertain' })).toBe('too-cautious');
    expect(decisionOutcome({ decision: 'reject', modelVerdict: 'uncertain' })).toBe('caution-confirmed');
    expect(decisionOutcome({ decision: 'reject', modelVerdict: 'pass' })).toBe('corrected');
    expect(decisionOutcome({ decision: 'approve', modelVerdict: 'override_pass' })).toBe('agreed');
  });

  it('formats numbers and times', () => {
    expect(toPercent(null)).toBe(null);
    expect(toPercent(77)).toBe(77);
    expect(rateToPercent(0.5)).toBe(50);
    expect(rateToPercent(65)).toBe(65);
    const now = Date.parse('2026-12-17T12:00:00Z');
    expect(relativeTime('2026-12-17T11:59:50Z', now)).toBe('just now');
    expect(relativeTime('2026-12-17T10:00:00Z', now)).toBe('2 hours ago');
  });
});

describe('stalled audit runs', () => {
  const now = Date.parse('2026-12-17T12:00:00Z');
  const ago = (min) => new Date(now - min * 60e3).toISOString();
  it('a running run that has not moved for 20+ minutes is stalled and no longer active', () => {
    const run = { id: 'r', state: 'running', startedAt: ago(45), processed: 3, eligible: 10 };
    expect(isRunStalled(run, 0, now)).toBe(true);
    expect(isRunActiveFn(run, { lastChangeAt: 0, now })).toBe(false);
    // Progress seen 2 minutes ago: still active.
    expect(isRunStalled(run, now - 2 * 60e3, now)).toBe(false);
    expect(isRunActiveFn(run, { lastChangeAt: now - 2 * 60e3, now })).toBe(true);
  });
  it('fresh and finished runs are never stalled', () => {
    expect(isRunStalled({ state: 'queued', startedAt: ago(1) }, 0, now)).toBe(false);
    expect(isRunStalled({ state: 'done', startedAt: ago(600) }, 0, now)).toBe(false);
  });
  // #356: a page opened on a long run has not seen it move yet (lastChangeAt 0), and the backend keeps
  // answering "Run audit" with a run that recorded a work item in the last 20 minutes.
  it('#356 a long run that recorded a work item in the last 20 minutes is not stalled, however long ago it started', () => {
    const run = { id: 'r', state: 'running', startedAt: ago(60), processed: 40, eligible: 150 };
    expect(isRunStalled({ ...run, lastItemAt: ago(10) }, 0, now)).toBe(false);
    expect(isRunActiveFn({ ...run, lastItemAt: ago(10) }, { lastChangeAt: 0, now })).toBe(true);
    // Nothing recorded for over 20 minutes: stalled, so the banner's "nothing has moved for over 20 minutes" is true.
    expect(isRunStalled({ ...run, lastItemAt: ago(21) }, 0, now)).toBe(true);
    // No time sent (a young run, or an older backend), or one that can't be read: the start time and this page decide.
    expect(isRunStalled(run, 0, now)).toBe(true);
    expect(isRunStalled({ ...run, lastItemAt: 'not a date' }, 0, now)).toBe(true);
    expect(isRunStalled({ ...run, lastItemAt: null }, now - 60e3, now)).toBe(false);
  });
});

describe('#356 the report after "Run audit" answers', () => {
  const shown = { run: { id: 'r1', state: 'running', processed: 40 }, items: [{ issueKey: 'FAC-1' }, { issueKey: 'FAC-2' }], summary: { recurrences: [{ issueKey: 'FAC-2' }] } };
  it('keeps the results on screen when the answer is the run already shown (the backend did not start a second one)', () => {
    const answer = { id: 'r1', state: 'running', processed: 41, lastItemAt: '2026-12-17T11:50:00.000Z' };
    const next = reportAfterStart(shown, answer);
    expect(next.items).toBe(shown.items);
    expect(next.summary).toBe(shown.summary);
    expect(next.run).toBe(answer);
  });
  it('starts from an empty report for a new run, or when nothing was shown', () => {
    const fresh = { id: 'r2', state: 'queued' };
    expect(reportAfterStart(shown, fresh)).toEqual({ run: fresh, items: [], summary: {} });
    expect(reportAfterStart(null, fresh)).toEqual({ run: fresh, items: [], summary: {} });
    expect(reportAfterStart({ run: null, items: [], summary: {} }, fresh)).toEqual({ run: fresh, items: [], summary: {} });
    // An answer with no id is never taken for the run on screen.
    expect(reportAfterStart({ run: {}, items: [1], summary: {} }, {})).toEqual({ run: {}, items: [], summary: {} });
  });
});
