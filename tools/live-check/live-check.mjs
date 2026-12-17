#!/usr/bin/env node
/**
 * Ghostline post-deploy LIVE end-to-end check. Run after every `forge deploy`:
 *
 *   JIRA_SITE=https://<site>.atlassian.net JIRA_EMAIL=... JIRA_API_TOKEN=... npm run live:check
 *   npm run live:check -- --dry-run
 *
 * See tools/live-check/README.md. Reads credentials from env only; never prints the token.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { parseManifest } from '../../static/audit/src/lib/samplePlan.js';
import { GATE_ALLOWED_STATUSES } from '../../src/contracts.js';
import {
  USAGE,
  LIVECHECK_LABEL,
  EXEMPT_LABEL,
  RESULT,
  STATUS,
  parseArgs,
  planRun,
  makeRunId,
  pollUntil,
  realSleep,
  stateOf,
  hasBaseline,
  hasVerdictFor,
  apiKeyMissing,
  row,
  fmtMs,
  baselineRow,
  verdictRow,
  gateRow,
  evidenceRow,
  statusJql,
  jqlRow,
  auditSteps,
  summarize,
  formatTable,
  sortRows,
  pickDoneTransition,
  pickReopenTransition,
} from './lib.mjs';
import { readEnv, missingEnv, createClient, jiraApi, adfParagraphs } from './jira.mjs';

/** Time allowed for the verdict comment / evidence PNG to land after the verdict is stored. */
const EVIDENCE_TIMEOUT_MS = 90 * 1000;

const isAllowed = (status) => GATE_ALLOWED_STATUSES.includes(status);

export const SAMPLE_MANIFEST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'static', 'audit', 'public', 'sample', 'manifest.json');

/** Lazily imported so --dry-run and the unit tests never load jimp. */
async function defaultPhotos() {
  return import('./photos.mjs');
}

export async function loadSampleCases(file = SAMPLE_MANIFEST) {
  return parseManifest(JSON.parse(await readFile(file, 'utf8'))).cases;
}

function printPlan(plan, env, opts, log) {
  log(`Ghostline live check ${plan.runId} -> ${env.site || '(JIRA_SITE unset)'}${opts.dryRun ? '  [dry run: no network]' : ''}`);
  log(`Trigger: ${plan.trigger}   Issue type: ${env.issueType}   Label: ${LIVECHECK_LABEL}\n`);
  for (const s of plan.steps) log(`  ${s}`);
  log('');
  for (const it of plan.items) {
    log(`  ${it.role.toUpperCase()} item: case ${it.caseId} (expected ${it.expected})`);
    log(`    summary: ${it.summary}`);
    log(`    photos:  ${it.beforePath} -> ${it.names.before}, ${it.afterPath} -> ${it.names.after}`);
    log(`    classifyPhotos (same account, 1 min apart): before=${it.classification.before} after=${it.classification.after}${it.classification.ok ? '' : '  !! MISCLASSIFIED'}`);
  }
  log('');
}

/**
 * Runs one item through steps 2-8. Never throws: an unexpected error becomes a FAIL row for the
 * step in progress. `item.key` and `item.isDone` are kept up to date for the cleanup.
 */
export async function runItem(ctx, item, pair) {
  const { api, opts, env, log, now, project } = ctx;
  const rows = [];
  const label = () => `${item.role}/${item.key ?? '-'}`;
  const say = (m) => log(`[${label()}] ${m}`);
  const poll = (read, done, timeoutMs, extra = {}) =>
    pollUntil({
      read,
      done,
      timeoutMs,
      intervalMs: opts.intervalMs,
      now,
      sleep: ctx.sleep,
      onTick: ({ attempts, elapsedMs }) => {
        if (attempts % 6 === 0) say(`  ... still waiting (${fmtMs(elapsedMs)})`);
      },
      ...extra,
    });
  let step = '2 create';
  try {
    // 2. create + before photo
    const created = await api.createIssue({
      project: { key: project },
      issuetype: { name: env.issueType },
      summary: item.summary,
      description: adfParagraphs(
        `Ghostline post-deploy live check, run ${ctx.runId}. Throwaway work item: safe to delete (JQL: labels = ${LIVECHECK_LABEL}).\n\n` +
          `Sample case ${item.caseId}: ${item.meta?.description ?? ''}`,
      ),
      labels: [LIVECHECK_LABEL],
    });
    item.key = created.key;
    ctx.created.add(item.key);
    let unassignNote = '';
    try {
      await api.unassign(item.key);
    } catch (e) {
      unassignNote = `; could not unassign (${e.status ?? e.message}) - if the assignee is you, the ${EXEMPT_LABEL} escape hatch is refused`;
    }
    const beforeBytes = ctx.stamp(pair.before, new Date(now() - ctx.beforeLeadMs));
    const beforeAtt = await api.attach(item.key, item.names.before, beforeBytes);
    say(`created, ${item.names.before} attached`);
    rows.push(row('2 create', label(), RESULT.PASS, `${item.key} + ${item.names.before} (id ${beforeAtt?.id ?? '?'})${unassignNote}`));

    // 3. baseline
    step = '3 baseline';
    const pb = await poll(() => api.getState(item.key), (v) => hasBaseline(stateOf(v)), opts.baselineTimeoutMs);
    rows.push(baselineRow(label(), pb, opts.baselineTimeoutMs));
    if (!pb.ok) return skipFrom(rows, label(), 4, 'no baseline');
    say(`baseline after ${fmtMs(pb.elapsedMs)}`);

    // 4. after photo + resolution comment
    step = '4 after photo';
    const afterBytes = ctx.stamp(pair.after, new Date(now()));
    const afterAtt = await api.attach(item.key, item.names.after, afterBytes);
    await api.comment(item.key, item.resolutionComment);
    const afterId = String(afterAtt?.id ?? '');
    rows.push(
      row(
        '4 after photo',
        label(),
        item.classification.ok ? RESULT.PASS : RESULT.FAIL,
        `${item.names.after} (id ${afterId || '?'}) + comment; classified as ${item.classification.ok ? 'AFTER' : 'NOT after'}` +
          (pair.seed != null ? `; variant dHash +${pair.distance}` : '; exact sample pixels'),
      ),
    );

    // 5. trigger the verification, wait for the verdict
    step = '5 verdict';
    if (opts.trigger === 'close') {
      await api.labels(item.key, [EXEMPT_LABEL]);
      const done = pickDoneTransition(await api.transitions(item.key));
      if (!done) {
        rows.push(row('5 verdict', label(), RESULT.FAIL, 'no transition into a Done-category status from here'));
        return skipFrom(rows, label(), 6, 'not verified');
      }
      const r = await api.transition(item.key, done);
      if (!r.ok) {
        rows.push(row('5 verdict', label(), RESULT.FAIL, `Done with ${EXEMPT_LABEL} was rejected (${r.status}): ${r.message}. Try --trigger panel.`));
        return skipFrom(rows, label(), 6, 'not verified');
      }
      item.isDone = true;
      say(`moved to ${done.to?.name ?? 'Done'} with ${EXEMPT_LABEL}; waiting for the verify job`);
    } else {
      say(`ACTION: open ${env.site}/browse/${item.key} -> Ghostline panel -> "Verify fix" (waiting up to ${fmtMs(opts.verdictTimeoutMs)})`);
    }
    const pv = await poll(() => api.getState(item.key), (v) => hasVerdictFor(stateOf(v), afterId || null), opts.verdictTimeoutMs);
    rows.push(verdictRow(label(), item.role, pv, opts.verdictTimeoutMs));
    if (!pv.ok) return skipFrom(rows, label(), 6, 'no verdict');
    let state = stateOf(pv.value);
    item.status = state.status;
    item.apiKeyMissing = apiKeyMissing(state);
    say(`verdict ${state.status} after ${fmtMs(pv.elapsedMs)}`);

    // 7. evidence comment + attachment (written right after the verdict)
    step = '7 evidence';
    const pe = await poll(
      async () => {
        const [issue, s] = await Promise.all([api.getIssue(item.key, ['comment', 'attachment']), api.getState(item.key)]);
        return { issue, state: stateOf(s) ?? state };
      },
      (v) => evidenceRow(label(), v.state, v.issue).result === RESULT.PASS,
      EVIDENCE_TIMEOUT_MS,
    );
    rows.push(pe.value ? evidenceRow(label(), pe.value.state, pe.value.issue) : row('7 evidence', label(), RESULT.FAIL, pe.lastError?.message ?? 'could not read the work item'));

    // 8. JQL alias
    step = '8 jql alias';
    const jql = statusJql(item.key, state.status);
    const pj = await poll(() => api.search(jql), (res) => (res?.issues ?? []).some((i) => i.key === item.key), opts.jqlTimeoutMs, {
      fatal: (e) => e?.status === 400,
    });
    rows.push(jqlRow(label(), jql, pj, opts.jqlTimeoutMs));

    // 6. Done gate
    step = '6 done gate';
    let status = state.status;
    let note = '';
    if (opts.trigger === 'close') {
      await api.labels(item.key, [], [EXEMPT_LABEL]);
      const re = pickReopenTransition(await api.transitions(item.key));
      if (!re) {
        rows.push(row('6 done gate', label(), RESULT.FAIL, 'no transition out of Done to re-test the gate'));
        return rows;
      }
      const rr = await api.transition(item.key, re);
      if (!rr.ok) {
        rows.push(row('6 done gate', label(), RESULT.FAIL, `reopen rejected (${rr.status}): ${rr.message}`));
        return rows;
      }
      item.isDone = false;
      if (isAllowed(status)) {
        // Security review: a reopened PASS goes back to baselined (src/triggers/issueUpdated.js).
        const pr = await poll(() => api.getState(item.key), (v) => !isAllowed(stateOf(v)?.status), opts.reopenTimeoutMs);
        if (!pr.ok) {
          rows.push(row('6 done gate', label(), RESULT.WARN, `reopened pass not reset within ${fmtMs(opts.reopenTimeoutMs)} (trigger lag?); gate not re-tested`, pr.elapsedMs));
          return rows;
        }
        status = stateOf(pr.value)?.status;
        note = `; reopened pass reset to ${status} after ${fmtMs(pr.elapsedMs)} (by design)`;
      }
    }
    const expect = isAllowed(status) ? 'allow' : 'block';
    const d = pickDoneTransition(await api.transitions(item.key));
    if (!d) {
      rows.push(row('6 done gate', label(), RESULT.FAIL, 'no transition into a Done-category status'));
      return rows;
    }
    const at = await api.transition(item.key, d);
    if (at.ok) item.isDone = true;
    const g = gateRow(label(), expect, at, { status });
    rows.push({ ...g, detail: `${g.detail}${note}` });
    if (item.role === 'pass' && expect !== 'allow') {
      const why = isAllowed(state.status)
        ? 'allow-on-pass not testable with --trigger close (reopening resets a pass); run --trigger panel'
        : item.apiKeyMissing
          ? 'allow-on-pass not exercised: API key missing, so no pass verdict'
          : `allow-on-pass not exercised: verdict was ${state.status}`;
      rows.push(row('6 done gate', label(), RESULT.SKIP, why));
    }
    return rows;
  } catch (e) {
    rows.push(row(step, label(), RESULT.FAIL, e?.message ?? String(e)));
    return rows;
  }
}

function skipFrom(rows, item, from, why) {
  const all = ['4 after photo', '5 verdict', '6 done gate', '7 evidence', '8 jql alias'];
  for (const c of all) if (Number(c[0]) >= from) rows.push(row(c, item, RESULT.SKIP, why));
  return rows;
}

/** Leaves items out of the demo (default) or deletes this run's items (--cleanup). Never throws. */
export async function cleanup(ctx, items) {
  const { api, opts } = ctx;
  const rows = [];
  for (const it of items.filter((i) => i.key)) {
    const label = `${it.role}/${it.key}`;
    try {
      const issue = await api.getIssue(it.key, ['labels', 'status']);
      const labels = issue?.fields?.labels ?? [];
      if (opts.cleanup) {
        if (!labels.includes(LIVECHECK_LABEL) || !ctx.created.has(it.key)) {
          rows.push(row('cleanup', label, RESULT.WARN, `not deleted: not labelled ${LIVECHECK_LABEL} or not created by this run`));
          continue;
        }
        await api.deleteIssue(it.key);
        rows.push(row('cleanup', label, RESULT.PASS, 'deleted'));
        continue;
      }
      const notes = [];
      if (labels.includes(EXEMPT_LABEL)) {
        await api.labels(it.key, [], [EXEMPT_LABEL]);
        notes.push(`removed ${EXEMPT_LABEL}`);
      }
      if (issue?.fields?.status?.statusCategory?.key === 'done') {
        const re = pickReopenTransition(await api.transitions(it.key));
        const r = re ? await api.transition(it.key, re) : { ok: false, message: 'no reopen transition' };
        notes.push(r.ok ? `reopened to ${re.to?.name ?? 'open'}` : `could not reopen: ${r.message}`);
      }
      notes.push(`left open, labelled ${LIVECHECK_LABEL}`);
      rows.push(row('cleanup', label, RESULT.PASS, notes.join('; ')));
    } catch (e) {
      rows.push(row('cleanup', label, RESULT.WARN, `cleanup failed: ${e?.message ?? e}`));
    }
  }
  return rows;
}

/** Step 1: credentials + project. Returns {rows, project|null}. */
export async function resolveProject(api, candidates) {
  try {
    await api.myself();
  } catch (e) {
    return { rows: [row('1 project', '-', RESULT.FAIL, `authentication failed: ${e?.message ?? e}`)], project: null };
  }
  const tried = [];
  for (const key of candidates) {
    try {
      const p = await api.project(key);
      const kind = p?.style === 'next-gen' ? 'team-managed' : p?.style === 'classic' ? 'company-managed' : p?.projectTypeKey ?? '';
      return { rows: [row('1 project', key, RESULT.PASS, `${key}${p?.name ? ` (${p.name}${kind ? `, ${kind}` : ''})` : ''}${tried.length ? `; not found: ${tried.join(', ')}` : ''}`)], project: key };
    } catch (e) {
      tried.push(`${key} (${e?.status ?? e?.message})`);
    }
  }
  return { rows: [row('1 project', '-', RESULT.FAIL, `no usable project: ${tried.join(', ')}`)], project: null };
}

/**
 * The whole run with injectable dependencies (tests pass a fake api, clock and sleep).
 * @returns {Promise<{rows:object[], summary:object, plan:object}>}
 */
export async function run(opts, deps) {
  const { api, env, cases, log = console.log, now = () => Date.now(), sleep = realSleep } = deps;
  const runId = deps.runId ?? makeRunId(now());
  const plan = planRun(opts, cases, { runId });
  printPlan(plan, env, opts, log);
  const rows = [];
  const { rows: pRows, project } = await resolveProject(api, plan.projects);
  rows.push(...pRows);
  const ctx = {
    api,
    opts,
    env,
    log,
    now,
    sleep,
    runId,
    project,
    created: new Set(),
    stamp: deps.stamp,
    beforeLeadMs: deps.beforeLeadMs ?? 4 * 60 * 1000,
  };
  if (project) {
    const pairs = await deps.preparePairs(plan.items);
    const results = await Promise.all(plan.items.map((it, i) => runItem(ctx, it, pairs[i])));
    for (const r of results) rows.push(...r);
    rows.push(...(await cleanup(ctx, plan.items)));
  }
  rows.push(row('9 audit', '-', RESULT.SKIP, opts.audit ? 'manual: see the steps below' : 'not run (add --audit for the manual steps)'));
  const sorted = sortRows(rows);
  const summary = summarize(sorted);
  log('');
  log(formatTable(sorted));
  log('');
  const keys = plan.items.filter((i) => i.key).map((i) => `${i.role} ${i.key}`).join(', ');
  log(`Overall: ${summary.overall}  (${summary.pass} pass, ${summary.warn} warn, ${summary.fail} fail, ${summary.skip} skip)  run ${runId}${project ? `  project ${project}` : ''}${keys ? `  items: ${keys}` : ''}`);
  if (plan.items.some((i) => i.apiKeyMissing)) {
    log('Note: API key missing. Ghostline has no ANTHROPIC_API_KEY Forge variable (or cannot reach the model), so verdicts are "uncertain" by design. That is a WARN, not a failure.');
  }
  if (opts.audit) {
    log('');
    for (const l of auditSteps(env.site, project ?? plan.projects[0])) log(l);
  }
  return { rows: sorted, summary, plan };
}

export async function main(argv = process.argv.slice(2), { log = console.log, error = console.error, environ = process.env } = {}) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    error(`${e.message}\n\n${USAGE}`);
    return 2;
  }
  if (opts.help) {
    log(USAGE);
    return 0;
  }
  const env = readEnv(environ);
  let cases;
  try {
    cases = await loadSampleCases();
  } catch (e) {
    error(`Could not read the sample manifest: ${e.message}`);
    return 2;
  }
  if (opts.dryRun) {
    let plan;
    try {
      plan = planRun(opts, cases, { runId: makeRunId() });
    } catch (e) {
      error(e.message);
      return 2;
    }
    printPlan(plan, env, opts, log);
    if (opts.audit) for (const l of auditSteps(env.site, opts.project ?? plan.projects[0])) log(l);
    log('Dry run: nothing was sent to Jira.');
    return plan.items.every((i) => i.classification.ok) ? 0 : 1;
  }
  const missing = missingEnv(environ);
  if (missing.length) {
    error(`Missing env: ${missing.join(', ')}. Use --dry-run to only print the plan.`);
    return 2;
  }
  const photos = await defaultPhotos();
  const api = jiraApi(createClient(env.site, env.email, env.token, { log }));
  try {
    const { summary } = await run(opts, {
      api,
      env,
      cases,
      log,
      stamp: photos.stampCaptureTime,
      beforeLeadMs: photos.BEFORE_CAPTURE_LEAD_MS,
      preparePairs: async (items) => {
        const avoid = await photos.loadHistory();
        const seed = Date.now() >>> 0;
        const pairs = [];
        for (const [i, it] of items.entries()) pairs.push(await photos.preparePair(it, { variant: opts.variant, seed: seed + i * 104729, avoid }));
        await photos.saveHistory([...avoid, ...pairs.map((p) => p.afterHash)]).catch(() => {});
        return pairs;
      },
    });
    return summary.exitCode;
  } catch (e) {
    error(`live check aborted: ${e?.message ?? e}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().then(
    (code) => process.exit(code),
    (e) => {
      console.error(e?.message ?? e);
      process.exit(1);
    },
  );
}
