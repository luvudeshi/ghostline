/**
 * Pure helpers for the post-deploy live check (tools/live-check/live-check.mjs): argument parsing,
 * the run plan, polling, and turning what Jira returned into PASS / WARN / FAIL / SKIP rows.
 * No network and no file IO here: everything is unit-tested in test/live-check.test.js.
 */
import { parseFlags } from '../lib/args.mjs';
import { ISSUE_PROPERTY_KEY, STATUS, GATE_ALLOWED_STATUSES } from '../../src/contracts.js';
import { classifyPhotos } from '../../src/pipeline/attachments.js';
import { VISUAL_CHECK_UNAVAILABLE } from '../../src/pipeline/verdict.js';
import { sampleFilename } from '../../static/audit/src/lib/samplePlan.js';

export { ISSUE_PROPERTY_KEY, STATUS };

export const LIVECHECK_LABEL = 'ghostline-livecheck';
/** Same value as EXEMPT_LABEL in src/validator/doneGate.js (asserted in the tests). */
export const EXEMPT_LABEL = 'ghostline-exempt';
/** Last paragraph of every Ghostline verdict comment (src/jobs/effects.js buildVerdictComment). */
export const COMMENT_MARKER = 'Checked by Ghostline';
export const EVIDENCE_PREFIX = 'ghostline-evidence-';
/** Marker the baseline/verify pipeline leaves when the model could not run (src/pipeline/analyze.js). */
const AI_UNAVAILABLE = 'AI analysis unavailable';
const MODEL_UNAVAILABLE = 'model-unavailable';

export const DEFAULTS = Object.freeze({
  projects: ['GHST', 'FAC'],
  trigger: 'close',
  passCase: 'live-01',
  failCase: 'live-02',
  baselineTimeoutS: 180,
  verdictTimeoutS: 300,
  jqlTimeoutS: 90,
  reopenTimeoutS: 180,
  intervalS: 5,
});

export const TRIGGERS = ['close', 'panel'];
export const ROLES = ['pass', 'fail'];

export const USAGE = `Usage: npm run live:check -- [options]
       node tools/live-check/live-check.mjs [options]

Post-deploy end-to-end check against the real Jira site. Creates throwaway work items labelled
${LIVECHECK_LABEL}, attaches sample before/after photos, waits for Ghostline's baseline and verdict,
then checks the Done gate, the evidence comment/attachment and the ghostlineStatus JQL alias.

Env:  JIRA_SITE, JIRA_EMAIL, JIRA_API_TOKEN   (required unless --dry-run; same as scripts/seed-demo.mjs)
      ISSUE_TYPE                              (default Task)

Options:
  --dry-run              print the plan, no network
  --project <KEY>        project to use (default: ${DEFAULTS.projects.join(', then ')})
  --trigger close|panel  how the verification is started (default ${DEFAULTS.trigger}):
                           close  automatic: add ${EXEMPT_LABEL}, move to Done (the on-issue-updated
                                  trigger verifies the after photo), then reopen for the gate check
                           panel  you click "Verify fix" in the Ghostline panel of each work item
  --only pass|fail       run one of the two items
  --pass-case <id>       sample case for the pass item (default ${DEFAULTS.passCase})
  --fail-case <id>       sample case for the fail item (default ${DEFAULTS.failCase})
  --cleanup              DELETE the work items this run created (only if still labelled ${LIVECHECK_LABEL})
  --audit                also print the manual steps for checking the retroactive audit
  --no-variant           upload the sample photos' exact pixels (expect the reused-photo check to fire
                           on repeat runs)
  --baseline-timeout <s> default ${DEFAULTS.baselineTimeoutS}
  --verdict-timeout <s>  default ${DEFAULTS.verdictTimeoutS}
  --interval <s>         poll interval, default ${DEFAULTS.intervalS}
  -h, --help             this text

Exit code: 0 = no FAIL rows (WARN/SKIP allowed), 1 = at least one FAIL, 2 = usage or env error.`;

const PROJECT_KEY = /^[A-Z][A-Z0-9_]{1,9}$/;

/** Parses process.argv.slice(2). Throws with a readable message on bad input. */
export function parseArgs(argv = []) {
  const f = parseFlags(argv, {
    string: ['project', 'trigger', 'only', 'pass-case', 'fail-case'],
    number: ['baseline-timeout', 'verdict-timeout', 'interval'],
    boolean: ['dry-run', 'cleanup', 'audit', 'variant', 'help'],
    alias: { h: 'help' },
  });
  if (f._.length) throw new Error(`unexpected argument "${f._[0]}"`);
  const opts = {
    help: Boolean(f.help),
    dryRun: Boolean(f['dry-run']),
    cleanup: Boolean(f.cleanup),
    audit: Boolean(f.audit),
    variant: f.variant !== false,
    project: f.project ? String(f.project).toUpperCase() : null,
    trigger: f.trigger ?? DEFAULTS.trigger,
    only: f.only ?? null,
    passCase: f['pass-case'] ?? DEFAULTS.passCase,
    failCase: f['fail-case'] ?? DEFAULTS.failCase,
    baselineTimeoutMs: seconds(f['baseline-timeout'], DEFAULTS.baselineTimeoutS, '--baseline-timeout'),
    verdictTimeoutMs: seconds(f['verdict-timeout'], DEFAULTS.verdictTimeoutS, '--verdict-timeout'),
    jqlTimeoutMs: DEFAULTS.jqlTimeoutS * 1000,
    reopenTimeoutMs: DEFAULTS.reopenTimeoutS * 1000,
    intervalMs: seconds(f.interval, DEFAULTS.intervalS, '--interval'),
  };
  if (opts.project && !PROJECT_KEY.test(opts.project)) throw new Error(`--project "${opts.project}" is not a Jira project key`);
  if (!TRIGGERS.includes(opts.trigger)) throw new Error(`--trigger must be one of ${TRIGGERS.join('|')}`);
  if (opts.only && !ROLES.includes(opts.only)) throw new Error(`--only must be one of ${ROLES.join('|')}`);
  if (opts.intervalMs <= 0) throw new Error('--interval must be > 0');
  return opts;
}

function seconds(v, dflt, flag) {
  if (v === undefined) return dflt * 1000;
  if (!Number.isFinite(v) || v < 0) throw new Error(`${flag} must be a number of seconds >= 0`);
  return Math.round(v * 1000);
}

/** Projects to try, in order. */
export function projectCandidates(opts) {
  return opts.project ? [opts.project] : [...DEFAULTS.projects];
}

/** Short unique run id, e.g. "lcm4x2k9a" (base36 time + 2 random chars). */
export function makeRunId(now = Date.now(), rand = Math.random) {
  const r = Math.floor(rand() * 36 * 36).toString(36).padStart(2, '0');
  return `lc${Math.floor(now / 1000).toString(36)}${r}`;
}

/**
 * Upload names. The whole word "before"/"after" up front is what classifyPhotos keys on
 * (src/pipeline/attachments.js): a filename hint beats author and timing heuristics, so the same
 * account can upload both photos seconds apart. Same helper as the sample-data installer.
 */
export function uploadNames(caseId, runId) {
  const id = `${caseId}-${runId}`;
  return { before: sampleFilename(id, 'before', 'x.jpg'), after: sampleFilename(id, 'after', 'x.jpg') };
}

/**
 * Proves offline that the planned names classify the way the live check needs, using the real
 * classifyPhotos: both photos by the SAME account, the after photo one minute after the before one
 * (inside the 15-minute "sibling before shot" window that would otherwise make it a before photo).
 * @returns {{ok:boolean, before:string|null, after:string|null}}
 */
export function expectClassification(names, { created = '2026-12-17T10:00:00.000Z' } = {}) {
  const t0 = Date.parse(created);
  const iso = (ms) => new Date(t0 + ms).toISOString();
  const atts = [
    { id: '1001', filename: names.before, mimeType: 'image/jpeg', size: 1, created: iso(5000), authorAccountId: 'me' },
    { id: '1002', filename: names.after, mimeType: 'image/jpeg', size: 1, created: iso(65000), authorAccountId: 'me' },
  ];
  const { before, after } = classifyPhotos({ attachments: atts, reporterAccountId: 'me', issueCreated: created });
  return { ok: before?.id === '1001' && after?.id === '1002', before: before?.filename ?? null, after: after?.filename ?? null };
}

/** Summary for a live-check work item. */
export function itemSummary(runId, role, meta = {}) {
  return `[livecheck ${runId}] ${role.toUpperCase()}: ${meta.summary || 'sample defect'}`.slice(0, 250);
}

/**
 * The run plan (pure). `cases` are parsed sample manifest cases (samplePlan.parseManifest).
 * Throws when a requested case is missing or has no after photo.
 */
export function planRun(opts, cases, { runId = 'lcdryrun00' } = {}) {
  const byId = new Map((cases || []).map((c) => [c.id, c]));
  const roles = opts.only ? [opts.only] : ROLES;
  const items = roles.map((role) => {
    const caseId = role === 'pass' ? opts.passCase : opts.failCase;
    const c = byId.get(caseId);
    if (!c) throw new Error(`Sample case "${caseId}" not found in the sample manifest. Known: ${[...byId.keys()].join(', ')}`);
    if (!c.after) throw new Error(`Sample case "${caseId}" has no after photo`);
    const names = uploadNames(caseId, runId);
    return {
      role,
      caseId,
      expected: role,
      summary: itemSummary(runId, role, c.meta),
      meta: c.meta,
      beforePath: c.before,
      afterPath: c.after,
      names,
      classification: expectClassification(names),
      resolutionComment: c.meta?.resolutionComment || 'Repair done.',
    };
  });
  return { runId, trigger: opts.trigger, projects: projectCandidates(opts), items, steps: planSteps(opts) };
}

/** Human-readable step list for the plan / dry run. */
export function planSteps(opts) {
  const s = Math.round;
  const steps = [
    `1. project: ${projectCandidates(opts).join(' -> ')} (first one that exists)`,
    `2. create a work item per case, labelled ${LIVECHECK_LABEL}, unassigned; attach before-<case>-<run>.jpg (EXIF time = now - 4 min)`,
    `3. poll issue property "${ISSUE_PROPERTY_KEY}" until baseline.before is set (timeout ${s(opts.baselineTimeoutMs / 1000)}s)`,
    `4. attach after-<case>-<run>.jpg (EXIF time = now) + the case's resolution comment`,
  ];
  if (opts.trigger === 'close') {
    steps.push(
      `5. add ${EXEMPT_LABEL}, move to Done (on-issue-updated trigger queues the verify job); poll for a verdict on that after photo (timeout ${s(opts.verdictTimeoutMs / 1000)}s)`,
      `6. remove ${EXEMPT_LABEL}, reopen, try Done again: expect HTTP 400 "Ghostline: Done is blocked ..." (a reopened PASS is reset to baselined by design, so the allow path needs --trigger panel)`,
    );
  } else {
    steps.push(
      `5. YOU click "Verify fix" in the Ghostline panel of each work item; poll for a verdict (timeout ${s(opts.verdictTimeoutMs / 1000)}s)`,
      '6. try Done: expect HTTP 400 "Ghostline: Done is blocked ..." on a non-pass, success on a pass',
    );
  }
  steps.push(
    `7. decided item: a comment containing "${COMMENT_MARKER}" and (pass/fail/uncertain) a ${EVIDENCE_PREFIX}*.png attachment`,
    `8. JQL: key = <item> AND ghostlineStatus = "<status>" finds the item (entity property alias)`,
    `9. ${opts.audit ? 'print the manual audit steps' : 'audit: skipped (add --audit for the manual steps)'}`,
    opts.cleanup
      ? `cleanup: DELETE this run's items (re-checked: label ${LIVECHECK_LABEL} + created by this run)`
      : `cleanup: remove ${EXEMPT_LABEL}, leave items open (not Done, so the audit ignores them); find them with labels = ${LIVECHECK_LABEL}`,
  );
  return steps;
}

// ---------------------------------------------------------------------------
// Polling
// ---------------------------------------------------------------------------

export const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Calls `read()` every `intervalMs` until `done(value)` is truthy or `timeoutMs` elapses.
 * Read errors are remembered and polling continues (Jira blips must not fail a 5-minute wait),
 * unless `fatal(err)` says otherwise.
 * @returns {Promise<{ok:boolean, value:any, elapsedMs:number, attempts:number, timedOut:boolean, lastError:Error|null}>}
 */
export async function pollUntil({ read, done, timeoutMs, intervalMs = 5000, now = () => Date.now(), sleep = realSleep, fatal = () => false, onTick }) {
  const start = now();
  let attempts = 0;
  let value;
  let lastError = null;
  for (;;) {
    attempts++;
    try {
      value = await read();
      lastError = null;
      if (done(value)) return { ok: true, value, elapsedMs: now() - start, attempts, timedOut: false, lastError: null };
    } catch (e) {
      if (fatal(e)) return { ok: false, value, elapsedMs: now() - start, attempts, timedOut: false, lastError: e };
      lastError = e;
    }
    onTick?.({ attempts, elapsedMs: now() - start, value });
    const left = timeoutMs - (now() - start);
    if (left <= 0) return { ok: false, value, elapsedMs: now() - start, attempts, timedOut: true, lastError };
    await sleep(Math.min(intervalMs, left));
  }
}

// ---------------------------------------------------------------------------
// Reading the ghostline issue property
// ---------------------------------------------------------------------------

/** Value of GET /rest/api/3/issue/{key}/properties/ghostline (or the bare value). */
export const stateOf = (res) => (res && typeof res === 'object' && 'value' in res && !('status' in res) ? res.value : res) ?? null;

export const hasBaseline = (state) => Boolean(state?.baseline?.before?.attachmentId);

const DECIDED = new Set([STATUS.PASS, STATUS.FAIL, STATUS.UNCERTAIN, STATUS.OVERRIDDEN_PASS, STATUS.OVERRIDDEN_FAIL]);

/** True once the property holds a finished verdict about `afterId` (any after photo when null). */
export function hasVerdictFor(state, afterId = null) {
  if (!state || !DECIDED.has(state.status) || !state.verdict) return false;
  if (afterId == null) return true;
  return String(state.verdict?.after?.attachmentId ?? '') === String(afterId);
}

/**
 * True when the verdict/baseline says the vision model never ran: no ANTHROPIC_API_KEY Forge
 * variable (or the model could not be reached). Verdicts are then `uncertain` by design.
 */
export function apiKeyMissing(state) {
  const b = state?.baseline;
  const v = state?.verdict;
  if (b && (b.model === 'none' || String(b.analysisError ?? '').startsWith(AI_UNAVAILABLE))) return true;
  if (!v) return false;
  if (Object.values(v.analysis?.unanswered ?? {}).includes(MODEL_UNAVAILABLE)) return true;
  return (v.reasons ?? []).some((r) => String(r).startsWith(VISUAL_CHECK_UNAVAILABLE));
}

// ---------------------------------------------------------------------------
// Result rows
// ---------------------------------------------------------------------------

export const RESULT = Object.freeze({ PASS: 'PASS', WARN: 'WARN', FAIL: 'FAIL', SKIP: 'SKIP' });

/** One table row. */
export const row = (check, item, result, detail = '', ms = null) => ({ check, item, result, detail, ms });

export function fmtMs(ms) {
  if (ms == null || !Number.isFinite(ms)) return '';
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`;
}

/** Step 3. */
export function baselineRow(item, poll, timeoutMs) {
  if (poll.ok) {
    const state = stateOf(poll.value);
    const note = apiKeyMissing(state) ? ' (API key missing: stored without the vision model)' : '';
    return row('3 baseline', item, RESULT.PASS, `baseline after ${fmtMs(poll.elapsedMs)}${note}`, poll.elapsedMs);
  }
  if (poll.timedOut) {
    const err = poll.lastError ? `; last read error: ${poll.lastError.message}` : '';
    return row('3 baseline', item, RESULT.FAIL, `no baseline within ${fmtMs(timeoutMs)} (Forge trigger lag or baseline job failing; check forge logs)${err}`, poll.elapsedMs);
  }
  return row('3 baseline', item, RESULT.FAIL, `property read failed: ${poll.lastError?.message ?? 'unknown error'}`, poll.elapsedMs);
}

/**
 * Step 5: how the verdict compares with what the case expects. A wrong verdict on a ghost fix
 * (pass on the fail case) is a FAIL; anything caused by a missing API key is a WARN, never a FAIL.
 */
export function verdictRow(item, role, poll, timeoutMs) {
  if (!poll.ok) {
    const state = stateOf(poll.value);
    const seen = state?.status ? ` (last status: ${state.status})` : '';
    const err = poll.lastError ? `; last read error: ${poll.lastError.message}` : '';
    return row('5 verdict', item, RESULT.FAIL, `no verdict within ${fmtMs(timeoutMs)}${seen}${err}`, poll.elapsedMs);
  }
  const state = stateOf(poll.value);
  const v = state?.verdict ?? {};
  const status = state?.status;
  const conf = Number.isFinite(Number(v.confidence)) && v.confidence !== null ? ` ${Math.round(Number(v.confidence))}%` : '';
  const reasons = (v.reasons ?? []).filter(Boolean).slice(0, 2).join(' | ');
  const flags = (v.flags ?? []).map((f) => f?.code).filter(Boolean);
  const detail = `${status}${conf} after ${fmtMs(poll.elapsedMs)}${flags.length ? `; flags: ${flags.join(',')}` : ''}${reasons ? `; ${reasons}` : ''}`;
  if (apiKeyMissing(state)) return row('5 verdict', item, RESULT.WARN, `API key missing -> ${detail}`, poll.elapsedMs);
  const passed = GATE_ALLOWED_STATUSES.includes(status);
  if (role === 'pass') return row('5 verdict', item, passed ? RESULT.PASS : RESULT.WARN, passed ? detail : `expected pass: ${detail}`, poll.elapsedMs);
  if (passed) return row('5 verdict', item, RESULT.FAIL, `GHOST FIX LET THROUGH, expected fail: ${detail}`, poll.elapsedMs);
  if (status === STATUS.FAIL || status === STATUS.OVERRIDDEN_FAIL) return row('5 verdict', item, RESULT.PASS, detail, poll.elapsedMs);
  return row('5 verdict', item, RESULT.WARN, `expected fail, got review: ${detail}`, poll.elapsedMs);
}

/**
 * Step 6. `attempt` = {ok:boolean, status:number, message:string} from POST .../transitions.
 * `expect` is 'block' for any non-pass status and 'allow' for a pass.
 */
export function gateRow(item, expect, attempt, { status } = {}) {
  const msg = String(attempt?.message ?? '').replace(/\s+/g, ' ').trim();
  const ghostline = /Ghostline/i.test(msg);
  if (expect === 'block') {
    if (!attempt.ok && attempt.status === 400 && ghostline) return row('6 done gate', item, RESULT.PASS, `blocked (400): ${clip(msg)}`);
    if (!attempt.ok && ghostline) return row('6 done gate', item, RESULT.PASS, `blocked (${attempt.status}): ${clip(msg)}`);
    if (!attempt.ok) return row('6 done gate', item, RESULT.WARN, `blocked by something other than Ghostline (${attempt.status}): ${clip(msg)}`);
    if (status === STATUS.UNCERTAIN) {
      return row('6 done gate', item, RESULT.WARN, 'Done ALLOWED on an uncertain verdict: admin "uncertain policy" is allow, or the validator is not on this transition');
    }
    return row('6 done gate', item, RESULT.FAIL, `Done ALLOWED on status "${status ?? 'none'}": validator not on this Done transition, or enforcement is off for the project`);
  }
  if (attempt.ok) return row('6 done gate', item, RESULT.PASS, 'pass verdict: Done allowed');
  return row('6 done gate', item, RESULT.FAIL, `pass verdict but Done blocked (${attempt.status}): ${clip(msg)}`);
}

const clip = (s, n = 140) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Plain text of an ADF document (or a plain string comment body). */
export function adfToText(node) {
  if (node == null) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(adfToText).join('');
  const own = typeof node.text === 'string' ? node.text : '';
  const kids = Array.isArray(node.content) ? node.content.map(adfToText).join(node.type === 'doc' ? '\n' : '') : '';
  return own + kids + (['paragraph', 'heading', 'listItem'].includes(node.type) ? '\n' : '');
}

/**
 * Step 7: evidence comment + attachment on a decided item. `issue` is GET issue with
 * fields=comment,attachment. Pass, fail and uncertain must have both; an override gets only a comment, by design.
 */
export function evidenceRow(item, state, issue) {
  const status = state?.status;
  const comments = issue?.fields?.comment?.comments ?? [];
  const hasComment = comments.some((c) => adfToText(c.body).includes(COMMENT_MARKER));
  const atts = issue?.fields?.attachment ?? [];
  const evidence = atts.filter((a) => String(a.filename ?? '').startsWith(EVIDENCE_PREFIX));
  const evId = state?.verdict?.evidenceAttachmentId;
  const linked = evId ? evidence.some((a) => String(a.id) === String(evId)) : false;
  const wantsEvidence = [STATUS.PASS, STATUS.FAIL, STATUS.UNCERTAIN].includes(status); // every live verdict gets the card (#96)
  const parts = [`comment ${hasComment ? 'yes' : 'NO'}`, `evidence ${evidence.length ? evidence.map((a) => a.filename).join(',') : 'none'}`];
  if (evId) parts.push(`property evidenceAttachmentId ${linked ? 'matches' : 'NOT attached'}`);
  if (!hasComment) return row('7 evidence', item, RESULT.FAIL, parts.join('; '));
  if (wantsEvidence && !evidence.length) return row('7 evidence', item, RESULT.FAIL, parts.join('; '));
  if (wantsEvidence && evId && !linked) return row('7 evidence', item, RESULT.WARN, parts.join('; '));
  if (!wantsEvidence) return row('7 evidence', item, RESULT.PASS, `${parts.join('; ')} (${status}: no evidence PNG by design)`);
  return row('7 evidence', item, RESULT.PASS, parts.join('; '));
}

/** JQL for step 8. */
export function statusJql(issueKey, status) {
  return `key = ${issueKey} AND ghostlineStatus = "${String(status).replace(/["\\]/g, '')}"`;
}

/** Step 8. */
export function jqlRow(item, jql, poll, timeoutMs) {
  if (poll.ok) return row('8 jql alias', item, RESULT.PASS, `${jql} -> found after ${fmtMs(poll.elapsedMs)}`, poll.elapsedMs);
  const err = poll.lastError?.message ?? '';
  if (/ghostlineStatus/i.test(err) || (poll.lastError?.status === 400 && err)) {
    return row('8 jql alias', item, RESULT.FAIL, `JQL rejected (is jira:entityProperty ghostline-index deployed?): ${clip(err)}`, poll.elapsedMs);
  }
  return row('8 jql alias', item, RESULT.FAIL, `${jql} found nothing within ${fmtMs(timeoutMs)}${err ? `; ${clip(err)}` : ''}`, poll.elapsedMs);
}

/** Manual steps for the retroactive audit (resolvers are not reachable over REST). */
export function auditSteps(site, projectKey) {
  const base = site || 'https://<site>.atlassian.net';
  return [
    'Audit (manual: Forge resolvers are not reachable over REST, so this tool calls nothing internal):',
    `  1. Open ${base} -> Apps (top bar) -> Ghostline Audit; pick project ${projectKey}.`,
    '  2. Run an audit for the last 180 days; wait for the progress bar to finish.',
    '  3. Expect counts for verified / still broken / needs review, and sample items flagged as reused or came back.',
    `  4. Open the review queue: uncertain items (JQL: ghostlineStatus = uncertain AND project = ${projectKey}) are listed.`,
    `     Live-check items are open, so the audit (Done items only) ignores them; they may appear in the review queue.`,
    '  5. Paste the audit summary line next to the table below.',
  ];
}

/** Overall result + exit code. */
export function summarize(rows) {
  const count = (r) => rows.filter((x) => x.result === r).length;
  const fails = count(RESULT.FAIL);
  const warns = count(RESULT.WARN);
  const overall = fails ? RESULT.FAIL : warns ? RESULT.WARN : RESULT.PASS;
  return { overall, exitCode: fails ? 1 : 0, pass: count(RESULT.PASS), warn: warns, fail: fails, skip: count(RESULT.SKIP) };
}

/** Compact fixed-width table. */
export function formatTable(rows, { width = 150 } = {}) {
  const headers = ['Check', 'Item', 'Result', 'Time', 'Detail'];
  const cells = rows.map((r) => [r.check, r.item, r.result, fmtMs(r.ms), r.detail ?? '']);
  const widths = headers.slice(0, 4).map((h, i) => Math.max(h.length, ...cells.map((c) => String(c[i]).length)));
  const lead = widths.reduce((a, w) => a + w + 2, 0);
  const detailW = Math.max(30, width - lead);
  const line = (c) => [...c.slice(0, 4).map((v, i) => String(v).padEnd(widths[i])), clip(String(c[4]), detailW)].join('  ').trimEnd();
  return [line(headers), [...widths, Math.min(detailW, 40)].map((w) => '-'.repeat(w)).join('  '), ...cells.map(line)].join('\n');
}

/** Sort rows by check number, keeping insertion order within a check. */
export function sortRows(rows) {
  return rows.map((r, i) => ({ r, i })).sort((a, b) => a.r.check.localeCompare(b.r.check, undefined, { numeric: true }) || a.i - b.i).map((x) => x.r);
}

// ---------------------------------------------------------------------------
// Transitions (pure picking)
// ---------------------------------------------------------------------------

const cat = (t) => t?.to?.statusCategory?.key ?? null;
const tname = (t) => String(t?.to?.name ?? t?.name ?? '').toLowerCase();

/** A transition into a Done-category status, preferring one named "Done". */
export function pickDoneTransition(transitions = []) {
  const done = transitions.filter((t) => cat(t) === 'done');
  return done.find((t) => tname(t) === 'done') ?? done[0] ?? null;
}

/** A transition out of Done: "In Progress" first, then any in-progress status, then To Do. */
export function pickReopenTransition(transitions = []) {
  const open = transitions.filter((t) => cat(t) && cat(t) !== 'done');
  return open.find((t) => tname(t) === 'in progress') ?? open.find((t) => cat(t) === 'indeterminate') ?? open[0] ?? null;
}
