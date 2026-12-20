import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { TOUR_COPY, TOUR_DISMISS_KEY, TOUR_EXPECTED, TOUR_ORDER, dismissTour, tourDismissed, tourNav, tourPosition, tourStops, tourVerdict } from '../static/panel/src/lib/sampleTour.js';
// Read-only: the audit page owns the scenario names and their order. Nothing here changes those files.
import { SCENARIO_META } from '../static/audit/src/lib/samplePlan.js';
import { liveSuggestions } from '../static/audit/src/lib/firstRun.js';

const manifest = JSON.parse(readFileSync(new URL('../static/audit/public/sample/manifest.json', import.meta.url), 'utf8'));
const liveCases = manifest.cases.filter((c) => /^live-/.test(c.id));

/**
 * The audit guide's order (firstRun.js LIVE_ORDER is not exported): ask its own sorter to order one open
 * sample per scenario.
 */
function auditOrder() {
  const scenarios = Object.keys(SCENARIO_META);
  const cases = scenarios.map((scenario) => ({ id: `live-${scenario}`, scenario }));
  // Reversed input, same case-id prefix: only the scenario rank can produce the order that comes back.
  const issues = cases.map((c, i) => ({ issueKey: `GHST-${i + 1}`, caseId: c.id })).reverse();
  return liveSuggestions(issues, cases, scenarios.length).map((s) => s.scenario);
}

describe('ui-panel sample tour copy', () => {
  it('covers the audit page’s scenarios in the audit guide’s order', () => {
    expect(TOUR_ORDER).toEqual(auditOrder());
    expect(Object.keys(TOUR_COPY).sort()).toEqual(Object.keys(SCENARIO_META).sort());
    expect([...TOUR_ORDER].sort()).toEqual(Object.keys(SCENARIO_META).sort());
  });

  it('uses the audit page’s name for each scenario', () => {
    for (const scenario of TOUR_ORDER) expect(TOUR_COPY[scenario].label, scenario).toBe(SCENARIO_META[scenario].label);
  });

  it('has one plain sentence per scenario: what happened, never what someone intended', () => {
    for (const scenario of TOUR_ORDER) {
      const { sentence } = TOUR_COPY[scenario];
      expect(sentence, scenario).toMatch(/^[A-Z].*\.$/);
      expect(sentence.length, scenario).toBeLessThanOrEqual(100);
      expect(sentence, scenario).not.toMatch(/\b(fraud\w*|cheat\w*|fake\w*|lie[ds]?|lying|dishonest\w*|scam\w*)\b/i);
      expect(sentence, scenario).not.toMatch(/[·•!]/);
      // No expected verdict: the stamp's words stay on the stamp.
      expect(sentence, scenario).not.toMatch(/\b(Verified|Not fixed|Needs review)\b/);
      // The setup, not the outcome: nothing that gives the verdict away before the check runs.
      expect(sentence, scenario).not.toMatch(/\b(still|real|gone|already used|different spot|too dark|second time|so a person)\b/i);
    }
  });

  it('knows the verdict each open sample was built for, as the sample set records it', () => {
    expect(Object.keys(TOUR_EXPECTED).sort()).toEqual([...TOUR_ORDER].sort());
    for (const c of liveCases) expect(TOUR_EXPECTED[c.scenario], `${c.id} (${c.scenario})`).toBe(c.meta.expected);
  });

  it('has words for every open case in the sample set', () => {
    expect(liveCases.length).toBeGreaterThan(0);
    for (const c of liveCases) expect(TOUR_COPY[c.scenario], `${c.id} (${c.scenario})`).toBeTruthy();
  });
});

describe('ui-panel sample tour stops', () => {
  it('orders the sample set’s open cases like the audit guide does, and leaves the closed ones out', () => {
    const stops = tourStops(manifest.cases);
    expect(stops).toHaveLength(liveCases.length);
    expect(stops.every((s) => /^live-\d+$/.test(s.caseId))).toBe(true);
    const issues = liveCases.map((c, i) => ({ issueKey: `GHST-${i + 17}`, caseId: c.id }));
    expect(stops.map((s) => s.caseId)).toEqual(liveSuggestions(issues, manifest.cases, 99).map((s) => s.caseId));
  });

  it('puts two cases of one scenario in case order', () => {
    const stops = tourStops([
      { id: 'live-07', scenario: 'pass' },
      { id: 'live-01', scenario: 'pass' },
      { id: 'live-02', scenario: 'fail' },
    ]);
    expect(stops.map((s) => s.caseId)).toEqual(['live-02', 'live-01', 'live-07']);
  });

  it('skips history cases, cases without words, and anything that is not a case', () => {
    const stops = tourStops([{ id: 'history-04', scenario: 'pass' }, { id: 'live-09', scenario: 'brand-new' }, { id: 'live-03' }, null, 'live-01']);
    expect(stops).toEqual([]);
    for (const bad of [null, undefined, {}, 'x']) expect(tourStops(bad)).toEqual([]);
  });
});

describe('ui-panel sample tour position', () => {
  const stops = tourStops(manifest.cases);

  it('says which sample this is, with its name and sentence', () => {
    const first = tourPosition(stops, stops[0].caseId);
    expect(first).toMatchObject({ index: 0, number: 1, total: stops.length, scenario: 'fail', label: 'Still broken' });
    expect(first.sentence).toBe(TOUR_COPY.fail.sentence);
    const last = tourPosition(stops, stops.at(-1).caseId);
    expect(last).toMatchObject({ number: stops.length, total: stops.length, scenario: 'uncertain' });
  });

  it('is null off the tour: history items, other work items, an unknown case, no stops yet', () => {
    expect(tourPosition(stops, 'history-04')).toBeNull();
    expect(tourPosition(stops, null)).toBeNull();
    expect(tourPosition(stops, 'live-99')).toBeNull();
    expect(tourPosition(null, 'live-02')).toBeNull();
  });
});

describe('ui-panel sample tour navigation', () => {
  const stops = tourStops(manifest.cases);
  const keyOf = (caseId) => `GHST-${16 + Number(caseId.slice(-2))}`;
  const all = stops.map((s) => ({ caseId: s.caseId, issueKey: keyOf(s.caseId) }));

  it('links each sample to the one before and the one after it', () => {
    for (let i = 0; i < stops.length; i++) {
      const nav = tourNav(stops, stops[i].caseId, all);
      expect(nav.previous?.issueKey ?? null, stops[i].caseId).toBe(i > 0 ? keyOf(stops[i - 1].caseId) : null);
      expect(nav.next?.issueKey ?? null, stops[i].caseId).toBe(i < stops.length - 1 ? keyOf(stops[i + 1].caseId) : null);
      expect(nav.atEnd, stops[i].caseId).toBe(i === stops.length - 1);
    }
  });

  it('opens the reused-photo sample after the still-broken one (the sample set’s first two stops)', () => {
    expect(stops[0]).toEqual({ caseId: 'live-02', scenario: 'fail' });
    expect(tourNav(stops, 'live-02', all).next).toEqual({ caseId: 'live-04', issueKey: 'GHST-20' });
  });

  it('skips a sample that is missing on this site', () => {
    const some = all.filter((s) => s.caseId !== stops[1].caseId);
    expect(tourNav(stops, stops[0].caseId, some).next).toEqual({ caseId: stops[2].caseId, issueKey: keyOf(stops[2].caseId) });
    expect(tourNav(stops, stops[2].caseId, some).previous).toEqual({ caseId: stops[0].caseId, issueKey: keyOf(stops[0].caseId) });
  });

  it('is at the end when no later sample exists, so the panel points at the audit', () => {
    const onlyFirstTwo = all.slice(0, 2);
    expect(tourNav(stops, stops[1].caseId, onlyFirstTwo)).toEqual({ previous: onlyFirstTwo[0], next: null, atEnd: true });
    expect(tourNav(stops, stops[0].caseId, [])).toEqual({ previous: null, next: null, atEnd: true });
  });

  it('never links a sample to itself, and takes the first key when a case is listed twice', () => {
    const twice = [...all, { caseId: stops[1].caseId, issueKey: 'GHST-99' }];
    const nav = tourNav(stops, stops[0].caseId, twice);
    expect(nav.next.issueKey).toBe(keyOf(stops[1].caseId));
    expect(nav.previous).toBeNull();
  });

  it('gives no links for a case that is not on the tour, or for an unusable answer', () => {
    expect(tourNav(stops, 'history-04', all)).toEqual({ previous: null, next: null, atEnd: false });
    expect(tourNav(stops, stops[0].caseId, null)).toEqual({ previous: null, next: null, atEnd: true });
    expect(tourNav(stops, stops[0].caseId, [{ caseId: stops[1].caseId }, { issueKey: 'GHST-1' }, null])).toMatchObject({ next: null });
  });
});

describe('ui-panel sample tour dismissal', () => {
  const fakeStorage = () => {
    const data = new Map();
    return { getItem: (k) => (data.has(k) ? data.get(k) : null), setItem: (k, v) => data.set(k, String(v)), data };
  };

  it('remembers the dismissal under its own key', () => {
    const storage = fakeStorage();
    expect(tourDismissed(storage)).toBe(false);
    expect(dismissTour(storage)).toBe(true);
    expect(storage.data.get(TOUR_DISMISS_KEY)).toBe('1');
    expect(tourDismissed(storage)).toBe(true);
  });

  it('treats blocked or missing storage as not dismissed, without throwing', () => {
    const blocked = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    expect(tourDismissed(blocked)).toBe(false);
    expect(dismissTour(blocked)).toBe(false);
    expect(tourDismissed(null)).toBe(false);
    expect(dismissTour(null)).toBe(false);
  });
});

describe('ui-panel sample tour live verdict', () => {
  it('says nothing about the verdict until a check has finished', () => {
    for (const v of [null, undefined, 'verifying', 'baselined', 'override_pass', '']) expect(tourVerdict('fail', v)).toBeNull();
    expect(tourVerdict('brand-new', 'fail')).toBeNull();
  });

  it('puts Ghostline’s own verdict next to the one the sample was built for', () => {
    expect(tourVerdict('fail', 'fail')).toEqual({ verdict: 'fail', expected: 'fail', matches: true });
    expect(tourVerdict('recurrence', 'pass')).toEqual({ verdict: 'pass', expected: 'pass', matches: true });
    expect(tourVerdict('uncertain', 'uncertain')).toMatchObject({ matches: true });
    // Said honestly when they differ.
    expect(tourVerdict('pass', 'uncertain')).toEqual({ verdict: 'uncertain', expected: 'pass', matches: false });
    expect(tourVerdict('reused', 'pass')).toMatchObject({ matches: false, expected: 'fail' });
  });
});
