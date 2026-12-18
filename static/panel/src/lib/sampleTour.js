/**
 * The sample tour: a strip at the top of the panel on the open sample work items ("Load sample data"), so
 * someone trying Ghostline alone knows which case they are looking at and where to go next
 * (components/SampleTour.jsx). Pure: no React, no bridge. Unit-tested from test/ui-panel.sampleTour.test.js.
 *
 * The order and the names are the audit page's (static/audit/src/lib/firstRun.js LIVE_ORDER and
 * static/audit/src/lib/samplePlan.js SCENARIO_META). The test reads both and fails if this file drifts.
 */

/** Scenario order: a fix that isn't, the photo checks, then a real fix, "came back" and the unclear one. */
export const TOUR_ORDER = ['fail', 'reused', 'wrong-place', 'identical', 'pass', 'recurrence', 'uncertain'];

/**
 * One name and one plain sentence per scenario. The sentence says what happened in the sample, never what
 * someone intended, and it is true both before and after the after photo is attached.
 */
export const TOUR_COPY = {
  fail: {
    label: 'Still broken',
    sentence: 'The repair note says it is fixed, but the after photo still shows the problem.',
  },
  reused: {
    label: 'Reused photo',
    sentence: 'The after photo was already used to close another work item.',
  },
  'wrong-place': {
    label: 'Wrong place',
    sentence: 'The after photo shows a different spot from the one that was reported.',
  },
  identical: {
    label: 'Same photo twice',
    sentence: 'The after photo is the before photo, attached a second time.',
  },
  pass: {
    label: 'Repaired',
    sentence: 'A real repair. The after photo shows the same spot with the problem gone.',
  },
  recurrence: {
    label: 'Came back',
    sentence: 'This spot was closed as fixed once before, and the problem has been reported again.',
  },
  uncertain: {
    label: 'Unclear',
    sentence: 'The after photo is too dark and tilted to judge, so a person decides.',
  },
};

/** localStorage key for "hide the tour": remembered in this browser only. */
export const TOUR_DISMISS_KEY = 'ghostline.panel.sampleTour.hidden';

const LIVE_CASE_RE = /^live-\d{1,3}$/;

function rank(scenario) {
  const i = TOUR_ORDER.indexOf(scenario);
  return i < 0 ? TOUR_ORDER.length : i;
}

/**
 * The tour's stops from the sample manifest's cases: the open ("live") cases that have words here, in
 * scenario order, then by case id (the same order as the audit guide's suggestions).
 * @returns {{ caseId: string, scenario: string }[]}
 */
export function tourStops(cases) {
  return (Array.isArray(cases) ? cases : [])
    .filter((c) => c && LIVE_CASE_RE.test(String(c.id || '')) && TOUR_COPY[c.scenario])
    .map((c) => ({ caseId: String(c.id), scenario: c.scenario }))
    .sort((a, b) => rank(a.scenario) - rank(b.scenario) || a.caseId.localeCompare(b.caseId));
}

/**
 * Where a case sits in the tour, with its words.
 * @returns {{ index: number, number: number, total: number, scenario: string, label: string, sentence: string } | null}
 *   null when the case is not a stop (a history item, a work item that is not a sample, an unknown case).
 */
export function tourPosition(stops, caseId) {
  const list = Array.isArray(stops) ? stops : [];
  const index = list.findIndex((s) => s.caseId === caseId);
  if (index < 0) return null;
  const { scenario } = list[index];
  return { index, number: index + 1, total: list.length, scenario, ...TOUR_COPY[scenario] };
}

/**
 * Previous and next for a case, given where the other samples live in Jira.
 * @param {{ caseId: string, scenario: string }[]} stops  from tourStops
 * @param {string} caseId                                 the case on screen
 * @param {{ caseId: string, issueKey: string }[]} siblings  the sampleSiblings resolver's answer
 * @returns {{ previous: { caseId, issueKey } | null, next: { caseId, issueKey } | null, atEnd: boolean }}
 *   A stop whose work item is missing on this site is skipped. `atEnd` is true when nothing is left after
 *   this case: the panel then points at the audit page instead of a next sample.
 */
export function tourNav(stops, caseId, siblings) {
  const list = Array.isArray(stops) ? stops : [];
  const index = list.findIndex((s) => s.caseId === caseId);
  if (index < 0) return { previous: null, next: null, atEnd: false };
  const keyOf = new Map();
  for (const s of Array.isArray(siblings) ? siblings : []) {
    const key = String(s?.issueKey || '').trim();
    if (s?.caseId && key && !keyOf.has(s.caseId)) keyOf.set(s.caseId, key);
  }
  const pick = (candidates) => {
    const hit = candidates.find((s) => keyOf.has(s.caseId));
    return hit ? { caseId: hit.caseId, issueKey: keyOf.get(hit.caseId) } : null;
  };
  const previous = pick(list.slice(0, index).reverse());
  const next = pick(list.slice(index + 1));
  return { previous, next, atEnd: !next };
}

/** True when the tour was dismissed in this browser. Storage that throws (blocked, private mode) counts as not dismissed. */
export function tourDismissed(storage) {
  try {
    return storage?.getItem(TOUR_DISMISS_KEY) === '1';
  } catch {
    return false;
  }
}

/** Remembers the dismissal. Returns false when it could not be stored (the strip still hides for this visit). */
export function dismissTour(storage) {
  try {
    storage?.setItem(TOUR_DISMISS_KEY, '1');
    return Boolean(storage);
  } catch {
    return false;
  }
}
