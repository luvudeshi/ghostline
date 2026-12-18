/**
 * The audit page's getting-started guide for a site with nothing to audit yet (FirstRunGuide.jsx).
 * Every step's state is derived from what is already in Jira (the sample work items from sampleStatus and the
 * latest audit run), so nothing new is stored; only "hide the guide" is remembered, in this browser.
 * Pure (no React, no bridge): unit-tested from test/ui-audit.firstRun.test.js.
 */

/** The project "Load sample data" creates by default (SampleDataInstaller.jsx DEFAULT_KEY). */
export const DEFAULT_SAMPLE_KEY = 'GHST';
/** Same window as the installer's "Run audit on GHST now": the sample work items were closed minutes ago. */
export const GUIDE_AUDIT_DAYS = 30;
export const DISMISS_KEY = 'ghostline.audit.guide.hidden';

/** Open sample cases worth opening first: a fix that isn't, a reused photo, then a real fix. */
const LIVE_ORDER = ['fail', 'reused', 'wrong-place', 'identical', 'pass', 'recurrence', 'uncertain'];

const isLive = (it) => String(it?.caseId || '').startsWith('live-');
const isHistory = (it) => String(it?.caseId || '').startsWith('history-');
/** An after photo on an open sample: the bundled one (after-live-NN.jpg) or one captured in the panel. */
export const hasAfterPhoto = (it) =>
  Boolean(it?.hasAfter) || (it?.attachments || []).some((n) => /^(after|ghostline-after)[-_. ]/i.test(String(n)));

/** Projects to look in for sample data, in order: the one showing, then the default sample project. */
export function sampleCandidates(projectKey, projects = []) {
  const keys = [];
  if (projectKey) keys.push(projectKey);
  if (DEFAULT_SAMPLE_KEY !== projectKey && (projects || []).some((p) => p?.key === DEFAULT_SAMPLE_KEY)) keys.push(DEFAULT_SAMPLE_KEY);
  return keys;
}

/** "?guide=sample" (the issue panel's "Load sample data" link) asks for the guide with the loader open. */
export function guideRequest(search) {
  try {
    const v = new URLSearchParams(String(search || '').replace(/^[^?]*\?/, '')).get('guide');
    return v === 'sample' ? 'sample' : v ? 'open' : null;
  } catch {
    return null;
  }
}

/**
 * The open sample work items to suggest in step 3, most telling first, with the installer's scenario words.
 * @param issues sampleStatus issues ({issueKey, caseId, summary, hasAfter, attachments})
 * @param cases  parsed manifest cases ({id, scenario, meta}) or [] when the manifest did not load
 */
export function liveSuggestions(issues = [], cases = [], limit = 3) {
  const byId = new Map((cases || []).map((c) => [c.id, c]));
  const rank = (s) => {
    const i = LIVE_ORDER.indexOf(s);
    return i < 0 ? LIVE_ORDER.length : i;
  };
  return (issues || [])
    .filter((it) => it?.issueKey && isLive(it) && !it.done)
    .map((it) => {
      const c = byId.get(it.caseId);
      return { issueKey: it.issueKey, caseId: it.caseId, summary: it.summary || c?.meta?.summary || '', scenario: c?.scenario || null, verified: hasAfterPhoto(it) };
    })
    .sort((a, b) => rank(a.scenario) - rank(b.scenario) || String(a.caseId).localeCompare(String(b.caseId)))
    .slice(0, limit);
}

/**
 * The three steps and what to show.
 * @param {{sampleKey:string|null, issues:object[], run:object|null}} s
 * @returns {{steps:{id,state,done}[], next:string|null, doneCount:number, allDone:boolean, history:number, live:number}}
 *   state: 'done' | 'next' (the one to do now) | 'ready' (can be done already) | 'waiting' (not possible yet)
 */
export function deriveSteps({ sampleKey = null, issues = [], run = null } = {}) {
  const history = (issues || []).filter(isHistory).length;
  const live = (issues || []).filter(isLive).length;
  const loaded = Boolean(sampleKey) && history + live > 0;
  const audited = loaded && Boolean(run);
  const verified = loaded && (issues || []).some((it) => isLive(it) && hasAfterPhoto(it));
  const done = { sample: loaded, audit: audited, verify: verified };
  const order = ['sample', 'audit', 'verify'];
  const next = order.find((id) => !done[id]) || null;
  const steps = order.map((id) => ({
    id,
    done: done[id],
    state: done[id] ? 'done' : id === next ? 'next' : id === 'verify' && loaded && live > 0 ? 'ready' : 'waiting',
  }));
  const doneCount = order.filter((id) => done[id]).length;
  return { steps, next, doneCount, allDone: doneCount === order.length, history, live };
}

/**
 * How the guide shows:
 *   'landing' replaces the empty audit dashboard (nothing has been audited yet),
 *   'open'    the whole guide above an audit (opened again from "Getting started"),
 *   'strip'   one line above the sample project's audit, pointing at the step still to do,
 *   'hidden'  hidden by the user, all done, or a project already audited without the sample data.
 * @param {{loaded:boolean, projectKey:string|null, sampleKey:string|null, sampleRun:object|null,
 *          currentRun:object|null, allDone:boolean, hiddenByUser:boolean, forced:boolean}} s
 */
export function guideMode({ loaded = true, projectKey = null, sampleKey = null, sampleRun = null, currentRun = null, allDone = false, hiddenByUser = false, forced = false } = {}) {
  const run = sampleKey && sampleKey === projectKey ? sampleRun : currentRun;
  if (forced) return run ? 'open' : 'landing';
  if (!loaded || hiddenByUser || allDone) return 'hidden';
  // Looking at a project that has its own audit: that is real use, not a first run.
  if (currentRun && sampleKey !== projectKey) return 'hidden';
  return run ? (sampleKey ? 'strip' : 'hidden') : 'landing';
}
