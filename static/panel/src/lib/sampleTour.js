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
 * One name and one plain sentence per scenario. The sentence is the test setup: what went into the sample,
 * never how it should come out, so it gives nothing away before the check runs (the name, which does, is
 * shown only once there is a verdict: tourVerdict). It is true both before and after the after photo is
 * attached.
 */
export const TOUR_COPY = {
  fail: {
    label: 'Still broken',
    sentence: 'A repair note that says the problem is fixed, and an after photo of the same spot.',
  },
  reused: {
    label: 'Reused photo',
    sentence: 'An after photo that also appears on another work item.',
  },
  'wrong-place': {
    label: 'Wrong place',
    sentence: 'An after photo that has to be matched to the spot in the report.',
  },
  identical: {
    label: 'Same photo twice',
    sentence: 'An after photo attached from the files already on this work item.',
  },
  pass: {
    label: 'Repaired',
    sentence: 'A repair note that says the problem is fixed, and an after photo taken after the work.',
  },
  recurrence: {
    label: 'Came back',
    sentence: 'A spot that was closed as fixed once before and has been reported again.',
  },
  uncertain: {
    label: 'Unclear',
    sentence: 'An after photo taken in poor light, at an angle.',
  },
};

/**
 * The verdict each scenario was built to produce (the sample set's manifest, meta.expected; the test
 * checks they agree). "Came back" is a real repair at a spot that failed before.
 */
export const TOUR_EXPECTED = {
  fail: 'fail',
  reused: 'fail',
  'wrong-place': 'fail',
  identical: 'fail',
  pass: 'pass',
  recurrence: 'pass',
  uncertain: 'uncertain',
};

/**
 * Once Ghostline has checked the sample: its own verdict next to the one the sample was built for, so the
 * tour shows the check got there by itself. `verdict` is the model's verdict ('pass' | 'fail' | 'uncertain');
 * anything else (no check yet, a check still running) gives null and the strip keeps to the setup.
 * @returns {{ verdict: string, expected: string, matches: boolean } | null}
 */
export function tourVerdict(scenario, verdict) {
  const expected = TOUR_EXPECTED[scenario];
  if (!expected || !['pass', 'fail', 'uncertain'].includes(verdict)) return null;
  return { verdict, expected, matches: verdict === expected };
}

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
