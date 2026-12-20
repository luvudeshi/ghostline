/**
 * The audit page's getting-started guide for a site with nothing to audit yet (FirstRunGuide.jsx).
 * Every step's state is derived from what is already in Jira (the sample work items from sampleStatus, the
 * latest audit run, and whether the Done gate is on the sample project's workflow from sampleGateStatus) and
 * from the newest verdict a live check gave in the sample project (sampleStatus liveVerdict, src/store/guide.js).
 * Only "hide the guide" and "the gate blocked a fake fix" are remembered, in this browser.
 * Pure (no React, no bridge): unit-tested from test/ui-audit.firstRun.test.js.
 */

import { GATE_ALLOWED_STATUSES } from '../../../../src/contracts.js';

/** The project "Load sample data" creates by default (SampleDataInstaller.jsx DEFAULT_KEY). */
export const DEFAULT_SAMPLE_KEY = 'GHST';
/** Same window as the installer's "Run audit on GHST now": the sample work items were closed minutes ago. */
export const GUIDE_AUDIT_DAYS = 30;
export const DISMISS_KEY = 'ghostline.audit.guide.hidden';
/** "See the gate block a fake fix" done, per sample project: {issueKey, message, at}. */
export const BLOCKED_KEY_PREFIX = 'ghostline.audit.guide.blocked.';
export const blockedKey = (projectKey) => `${BLOCKED_KEY_PREFIX}${projectKey}`;
/** The steps, in order. */
export const STEP_ORDER = Object.freeze(['sample', 'audit', 'verify', 'gate', 'block']);
/** Scenarios whose open sample a Done gate demo should try: the fix that isn't, the reused photo. */
const BLOCK_SCENARIOS = ['fail', 'reused'];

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
      return {
        issueKey: it.issueKey,
        caseId: it.caseId,
        summary: it.summary || c?.meta?.summary || '',
        scenario: c?.scenario || null,
        verified: hasAfterPhoto(it),
        ghostStatus: it.ghostStatus ?? null,
      };
    })
    .sort((a, b) => rank(a.scenario) - rank(b.scenario) || String(a.caseId).localeCompare(String(b.caseId)))
    .slice(0, limit);
}

/**
 * The open sample to try "Move to Done" on: a fix that isn't (still broken, reused photo), else the first open one.
 * Skips one Ghostline already passed or a reviewer approved: the gate would let it through.
 * @param suggestions liveSuggestions(...) output
 */
export function blockCandidate(suggestions = []) {
  const open = (suggestions || []).filter((s) => s?.issueKey && !GATE_ALLOWED_STATUSES.includes(s.ghostStatus));
  for (const scenario of BLOCK_SCENARIOS) {
    const hit = open.find((s) => s.scenario === scenario);
    if (hit) return hit;
  }
  return open[0] || null;
}

/** A verdict from a live check (sampleStatus liveVerdict), or null: an audit or seeded verdict never gets here. */
export function liveVerdictOf(value) {
  return value && typeof value.issueKey === 'string' && value.issueKey && ['pass', 'fail', 'uncertain'].includes(value.verdict) ? value : null;
}

/**
 * The steps and what to show.
 * @param {{sampleKey:string|null, issues:object[], run:object|null, gate?:{on:true|false|null}|null, blocked?:object|null,
 *          liveVerdict?:{issueKey:string, verdict:string, at?:string}|null}} s
 *   gate: sampleGateStatus for the sample project (null while unknown); blocked: the stored block result;
 *   liveVerdict: the newest verdict a live check gave in the sample project. "Verify a fix live" is done only
 *   with one: an after photo alone is not a verification (the check may still be running, or never started).
 * @returns {{steps:{id,state,done}[], next:string|null, doneCount:number, total:number, allDone:boolean, history:number, live:number}}
 *   state: 'done' | 'next' (the one to do now) | 'ready' (can be done already) | 'waiting' (not possible yet)
 */
export function deriveSteps({ sampleKey = null, issues = [], run = null, gate = null, blocked = null, liveVerdict = null } = {}) {
  const history = (issues || []).filter(isHistory).length;
  const live = (issues || []).filter(isLive).length;
  const openLive = (issues || []).filter((it) => isLive(it) && !it.done).length;
  const loaded = Boolean(sampleKey) && history + live > 0;
  const audited = loaded && Boolean(run);
  const verified = loaded && Boolean(liveVerdictOf(liveVerdict));
  const gateOn = loaded && gate?.on === true;
  const done = { sample: loaded, audit: audited, verify: verified, gate: gateOn, block: loaded && Boolean(blocked?.issueKey) };
  // What can be done already, out of order.
  const possible = { sample: true, audit: loaded, verify: loaded && live > 0, gate: loaded, block: gateOn && openLive > 0 };
  const next = STEP_ORDER.find((id) => !done[id]) || null;
  const steps = STEP_ORDER.map((id) => ({
    id,
    done: done[id],
    state: done[id] ? 'done' : id === next ? 'next' : possible[id] && id !== 'sample' ? 'ready' : 'waiting',
  }));
  const doneCount = STEP_ORDER.filter((id) => done[id]).length;
  return { steps, next, doneCount, total: STEP_ORDER.length, allDone: doneCount === STEP_ORDER.length, history, live };
}

/** The stored block result for a project, or null (bad JSON or storage blocked in the Jira iframe). */
export function readBlocked(storage, projectKey) {
  try {
    const v = JSON.parse(storage?.getItem(blockedKey(projectKey)) || 'null');
    return v && typeof v === 'object' && typeof v.issueKey === 'string' ? v : null;
  } catch {
    return null;
  }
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
  // Looking at a project that has its own audit, or any other project once the sample was audited: that is
  // real use, not a first run, so its own audit dashboard (Period, Run audit) shows.
  if (sampleKey !== projectKey && (currentRun || (sampleKey && sampleRun))) return 'hidden';
  return run ? (sampleKey ? 'strip' : 'hidden') : 'landing';
}
