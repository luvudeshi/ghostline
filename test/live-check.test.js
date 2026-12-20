// Unit tests for the post-deploy live check (tools/live-check). No network: Jira is a fake.
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  parseArgs,
  planRun,
  uploadNames,
  expectClassification,
  pollUntil,
  apiKeyMissing,
  hasVerdictFor,
  stateOf,
  verdictRow,
  baselineRow,
  gateRow,
  evidenceRow,
  jqlRow,
  statusJql,
  summarize,
  formatTable,
  sortRows,
  row,
  fmtMs,
  pickDoneTransition,
  pickReopenTransition,
  adfToText,
  makeRunId,
  EXEMPT_LABEL,
  LIVECHECK_LABEL,
  ISSUE_PROPERTY_KEY,
} from '../tools/live-check/lib.mjs';
import { run, main, loadSampleCases } from '../tools/live-check/live-check.mjs';
import { readEnv, missingEnv } from '../tools/live-check/jira.mjs';
import { extractExifSegment, withExifSegment, cropRect, pixelRect, rng, makeVariantPair, samplePath } from '../tools/live-check/photos.mjs';
import { EXEMPT_LABEL as GATE_EXEMPT_LABEL } from '../src/validator/doneGate.js';
import { VISUAL_CHECK_UNAVAILABLE } from '../src/pipeline/verdict.js';
import { hamming, dhash } from '../src/pipeline/hash.js';
import { readFile } from 'node:fs/promises';
import exifr from 'exifr';

afterEach(() => vi.useRealTimers());

const DEFAULT_OPTS = parseArgs([]);

describe('live-check: args and plan', () => {
  it('parses defaults and flags', () => {
    expect(DEFAULT_OPTS).toMatchObject({ dryRun: false, trigger: 'close', passCase: 'live-01', failCase: 'live-02', variant: true, cleanup: false, project: null });
    expect(DEFAULT_OPTS.baselineTimeoutMs).toBe(180000);
    expect(DEFAULT_OPTS.verdictTimeoutMs).toBe(300000);
    const o = parseArgs(['--dry-run', '--project', 'fac', '--trigger=panel', '--only', 'fail', '--cleanup', '--audit', '--no-variant', '--verdict-timeout', '60']);
    expect(o).toMatchObject({ dryRun: true, project: 'FAC', trigger: 'panel', only: 'fail', cleanup: true, audit: true, variant: false, verdictTimeoutMs: 60000 });
  });

  it('rejects bad input', () => {
    expect(() => parseArgs(['--trigger', 'rest'])).toThrow(/--trigger/);
    expect(() => parseArgs(['--only', 'both'])).toThrow(/--only/);
    expect(() => parseArgs(['--project', 'not a key'])).toThrow(/project/);
    expect(() => parseArgs(['--nope'])).toThrow(/unknown option/);
    expect(() => parseArgs(['stray'])).toThrow(/unexpected/);
  });

  it('uses the same exempt label as the done gate', () => {
    expect(EXEMPT_LABEL).toBe(GATE_EXEMPT_LABEL);
    expect(ISSUE_PROPERTY_KEY).toBe('ghostline');
  });

  it('plans one pass and one fail item from the sample manifest, named so classifyPhotos pairs them', async () => {
    const cases = await loadSampleCases();
    const plan = planRun(DEFAULT_OPTS, cases, { runId: 'lcabc' });
    expect(plan.projects).toEqual(['GHST', 'FAC']);
    expect(plan.items.map((i) => [i.role, i.caseId])).toEqual([['pass', 'live-01'], ['fail', 'live-02']]);
    for (const it of plan.items) {
      expect(it.classification.ok).toBe(true);
      expect(it.summary).toMatch(/^\[livecheck lcabc\] (PASS|FAIL): /);
      expect(it.names.before).toBe(`before-${it.caseId}-lcabc.jpg`);
      expect(it.names.after).toBe(`after-${it.caseId}-lcabc.jpg`);
    }
    expect(plan.steps.join('\n')).toMatch(/remove ghostline-exempt, reopen/);
    expect(planRun({ ...DEFAULT_OPTS, only: 'fail', project: 'FAC' }, cases).items.map((i) => i.role)).toEqual(['fail']);
    expect(planRun({ ...DEFAULT_OPTS, project: 'FAC' }, cases).projects).toEqual(['FAC']);
    expect(() => planRun({ ...DEFAULT_OPTS, passCase: 'live-99' }, cases)).toThrow(/live-99/);
  });

  it('shows why the after-word matters: same author 1 min apart without a hint is a sibling before shot', () => {
    expect(expectClassification(uploadNames('live-01', 'r1')).ok).toBe(true);
    const plain = expectClassification({ before: 'IMG_0001.jpg', after: 'IMG_0002.jpg' });
    expect(plain.ok).toBe(false);
    expect(plain.after).toBe(null);
    // "rafter" is not the word "after"
    expect(expectClassification({ before: 'before.jpg', after: 'rafter-leak.jpg' }).ok).toBe(false);
  });

  it('makes short unique run ids', () => {
    expect(makeRunId(1_700_000_000_000, () => 0.5)).toMatch(/^lc[0-9a-z]+$/);
    expect(makeRunId(1, () => 0)).not.toBe(makeRunId(1, () => 0.99));
  });
});

describe('live-check: polling with fake timers', () => {
  it('resolves when done() is true and reports the elapsed time', async () => {
    vi.useFakeTimers();
    let n = 0;
    const p = pollUntil({ read: async () => ++n, done: (v) => v >= 3, timeoutMs: 60000, intervalMs: 5000 });
    await vi.advanceTimersByTimeAsync(10000);
    const r = await p;
    expect(r).toMatchObject({ ok: true, value: 3, attempts: 3, timedOut: false });
    expect(r.elapsedMs).toBe(10000);
  });

  it('times out at timeoutMs (3 min baseline) and keeps the last value', async () => {
    vi.useFakeTimers();
    const p = pollUntil({ read: async () => ({ status: 'none' }), done: () => false, timeoutMs: 180000, intervalMs: 5000 });
    await vi.advanceTimersByTimeAsync(200000);
    const r = await p;
    expect(r).toMatchObject({ ok: false, timedOut: true, value: { status: 'none' } });
    expect(r.elapsedMs).toBe(180000);
    expect(r.attempts).toBe(37);
  });

  it('survives transient read errors, but stops on fatal ones', async () => {
    vi.useFakeTimers();
    let n = 0;
    const flaky = pollUntil({
      read: async () => {
        n++;
        if (n < 3) throw new Error('503');
        return 'ok';
      },
      done: (v) => v === 'ok',
      timeoutMs: 60000,
      intervalMs: 1000,
    });
    await vi.advanceTimersByTimeAsync(5000);
    expect(await flaky).toMatchObject({ ok: true, attempts: 3, lastError: null });

    const err = Object.assign(new Error('Field ghostlineStatus does not exist'), { status: 400 });
    const fatal = await pollUntil({ read: async () => Promise.reject(err), done: () => true, timeoutMs: 60000, fatal: (e) => e.status === 400 });
    expect(fatal).toMatchObject({ ok: false, timedOut: false, attempts: 1, lastError: err });
  });

  it('never sleeps past the deadline', async () => {
    const sleeps = [];
    let t = 0;
    await pollUntil({ read: async () => 0, done: () => false, timeoutMs: 12000, intervalMs: 5000, now: () => t, sleep: async (ms) => { sleeps.push(ms); t += ms; } });
    expect(sleeps).toEqual([5000, 5000, 2000]);
  });
});

const verdictState = (status, extra = {}) => ({
  status,
  baseline: { before: { attachmentId: '1' }, model: 'claude-sonnet-5-5' },
  verdict: { verdict: status, confidence: 88, reasons: ['Stain is gone'], flags: [], after: { attachmentId: '2' }, ...extra },
});

describe('live-check: result classification', () => {
  it('reads the property response and detects verdicts for a given after photo', () => {
    const s = verdictState('pass');
    expect(stateOf({ key: 'ghostline', value: s })).toBe(s);
    expect(stateOf(null)).toBe(null);
    expect(hasVerdictFor(s, '2')).toBe(true);
    expect(hasVerdictFor(s, '3')).toBe(false);
    expect(hasVerdictFor({ ...s, status: 'verifying' }, '2')).toBe(false);
    expect(hasVerdictFor({ status: 'baselined', baseline: s.baseline }, null)).toBe(false);
  });

  it('detects a missing API key from the baseline or the verdict', () => {
    expect(apiKeyMissing({ baseline: { before: { attachmentId: '1' }, model: 'none' } })).toBe(true);
    expect(apiKeyMissing({ baseline: { model: 'x', analysisError: 'AI analysis unavailable' } })).toBe(true);
    expect(apiKeyMissing(verdictState('uncertain', { reasons: [VISUAL_CHECK_UNAVAILABLE] }))).toBe(true);
    expect(apiKeyMissing(verdictState('uncertain', { analysis: { unanswered: { samePlace: 'model-unavailable' } } }))).toBe(true);
    expect(apiKeyMissing(verdictState('uncertain'))).toBe(false);
  });

  it('verdict rows: missing API key is a WARN, a ghost fix let through is a FAIL', () => {
    const ok = (state) => ({ ok: true, value: { key: 'ghostline', value: state }, elapsedMs: 42000 });
    expect(verdictRow('pass/X-1', 'pass', ok(verdictState('pass')), 300000).result).toBe('PASS');
    expect(verdictRow('fail/X-2', 'fail', ok(verdictState('fail')), 300000).result).toBe('PASS');
    const ghost = verdictRow('fail/X-2', 'fail', ok(verdictState('pass')), 300000);
    expect(ghost.result).toBe('FAIL');
    expect(ghost.detail).toMatch(/GHOST FIX/);
    const noKey = verdictRow('pass/X-1', 'pass', ok(verdictState('uncertain', { reasons: [VISUAL_CHECK_UNAVAILABLE] })), 300000);
    expect(noKey.result).toBe('WARN');
    expect(noKey.detail).toMatch(/^API key missing/);
    expect(verdictRow('pass/X-1', 'pass', ok(verdictState('fail')), 300000).result).toBe('WARN');
    const late = verdictRow('pass/X-1', 'pass', { ok: false, timedOut: true, value: { value: { status: 'verifying' } }, elapsedMs: 300000 }, 300000);
    expect(late).toMatchObject({ result: 'FAIL', ms: 300000 });
    expect(late.detail).toMatch(/no verdict within 5m00s \(last status: verifying\)/);
  });

  it('baseline rows report timing and trigger lag', () => {
    expect(baselineRow('p', { ok: true, value: { value: { baseline: { before: { attachmentId: '1' }, model: 'none' } } }, elapsedMs: 95000 }, 180000).detail).toMatch(
      /1m35s.*API key missing/,
    );
    const r = baselineRow('p', { ok: false, timedOut: true, elapsedMs: 180000 }, 180000);
    expect(r.result).toBe('FAIL');
    expect(r.detail).toMatch(/trigger lag/);
  });

  it('gate rows', () => {
    const blocked = { ok: false, status: 400, message: 'Ghostline: Done is blocked because the fix is waiting for a reviewer.' };
    expect(gateRow('f', 'block', blocked, { status: 'uncertain' }).result).toBe('PASS');
    expect(gateRow('f', 'block', { ok: false, status: 400, message: 'Resolution is required' }).result).toBe('WARN');
    expect(gateRow('f', 'block', { ok: true, status: 204 }, { status: 'fail' }).result).toBe('FAIL');
    expect(gateRow('f', 'block', { ok: true, status: 204 }, { status: 'uncertain' }).result).toBe('WARN');
    expect(gateRow('p', 'allow', { ok: true, status: 204 }).result).toBe('PASS');
    expect(gateRow('p', 'allow', blocked).result).toBe('FAIL');
  });

  it('evidence rows need the Ghostline comment, plus the PNG on pass/fail/uncertain', () => {
    const comment = { body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Checked by Ghostline with photo checks.' }] }] } };
    const png = { id: '9', filename: 'ghostline-evidence-1.png' };
    const issue = (comments, attachment) => ({ fields: { comment: { comments }, attachment } });
    expect(evidenceRow('p', verdictState('pass', { evidenceAttachmentId: '9' }), issue([comment], [png])).result).toBe('PASS');
    expect(evidenceRow('p', verdictState('fail'), issue([comment], [])).result).toBe('FAIL');
    expect(evidenceRow('p', verdictState('fail'), issue([], [png])).result).toBe('FAIL');
    expect(evidenceRow('p', verdictState('pass', { evidenceAttachmentId: '7' }), issue([comment], [png])).result).toBe('WARN');
    // #96: a Needs review verdict carries the evidence card too.
    expect(evidenceRow('p', verdictState('uncertain'), issue([comment], [])).result).toBe('FAIL');
    expect(evidenceRow('p', verdictState('uncertain', { evidenceAttachmentId: '9' }), issue([comment], [png])).result).toBe('PASS');
    const ovr = evidenceRow('p', verdictState('override_pass'), issue([comment], []));
    expect(ovr.result).toBe('PASS');
    expect(ovr.detail).toMatch(/by design/);
    expect(adfToText(comment.body)).toContain('Checked by Ghostline');
  });

  it('jql rows', () => {
    expect(statusJql('GHST-9', 'override_pass')).toBe('key = GHST-9 AND ghostlineStatus = "override_pass"');
    expect(jqlRow('p', 'q', { ok: true, elapsedMs: 3000 }, 90000).result).toBe('PASS');
    const bad = jqlRow('p', 'q', { ok: false, lastError: Object.assign(new Error("Field 'ghostlineStatus' does not exist"), { status: 400 }) }, 90000);
    expect(bad.result).toBe('FAIL');
    expect(bad.detail).toMatch(/entityProperty/);
  });

  it('summary, sorting and table', () => {
    const rows = sortRows([row('8 jql alias', 'a', 'PASS'), row('10 x', 'a', 'SKIP'), row('2 create', 'a', 'WARN', 'w', 61000), row('cleanup', 'a', 'PASS')]);
    expect(rows.map((r) => r.check)).toEqual(['2 create', '8 jql alias', '10 x', 'cleanup']);
    expect(summarize(rows)).toMatchObject({ overall: 'WARN', exitCode: 0, warn: 1, skip: 1 });
    expect(summarize([...rows, row('3 baseline', 'a', 'FAIL')])).toMatchObject({ overall: 'FAIL', exitCode: 1 });
    expect(summarize([row('1', 'a', 'PASS')]).overall).toBe('PASS');
    const t = formatTable(rows);
    expect(t.split('\n')[0]).toMatch(/^Check\s+Item\s+Result\s+Time\s+Detail$/);
    expect(t).toContain('1m01s');
    expect(fmtMs(null)).toBe('');
  });

  it('picks Done and reopen transitions', () => {
    const ts = [
      { id: '1', to: { name: 'To Do', statusCategory: { key: 'new' } } },
      { id: '2', to: { name: 'In Progress', statusCategory: { key: 'indeterminate' } } },
      { id: '3', to: { name: "Won't do", statusCategory: { key: 'done' } } },
      { id: '4', to: { name: 'Done', statusCategory: { key: 'done' } } },
    ];
    expect(pickDoneTransition(ts).id).toBe('4');
    expect(pickDoneTransition(ts.slice(0, 3)).id).toBe('3');
    expect(pickReopenTransition(ts).id).toBe('2');
    expect(pickReopenTransition([ts[0], ts[3]]).id).toBe('1');
    expect(pickDoneTransition([])).toBe(null);
  });
});

describe('live-check: env', () => {
  it('reads the same env vars as scripts/seed-demo.mjs', () => {
    expect(readEnv({ JIRA_SITE: 'x.atlassian.net/', JIRA_EMAIL: 'e', JIRA_API_TOKEN: 't' })).toMatchObject({ site: 'https://x.atlassian.net', issueType: 'Task' });
    expect(missingEnv({ JIRA_SITE: 'x' })).toEqual(['JIRA_EMAIL', 'JIRA_API_TOKEN']);
  });
});

describe('live-check: photos', () => {
  const jpeg = (...segs) => new Uint8Array([0xff, 0xd8, ...segs.flat(), 0xff, 0xda, 0x00, 0x02, 1, 2, 3, 0xff, 0xd9]);
  const seg = (marker, payload) => [0xff, marker, 0, payload.length + 2, ...payload];
  const exifPayload = [...Buffer.from('Exif\0\0'), 0x49, 0x49, 42, 0];
  const app0 = seg(0xe0, [...Buffer.from('JFIF\0'), 1, 2]);

  it('extracts and re-inserts the EXIF segment', () => {
    const exif = new Uint8Array(seg(0xe1, exifPayload));
    const src = jpeg(app0, [...exif]);
    expect([...extractExifSegment(src)]).toEqual([...exif]);
    const bare = jpeg(app0);
    expect(extractExifSegment(bare)).toBe(null);
    const out = withExifSegment(bare, exif);
    expect([...extractExifSegment(out)]).toEqual([...exif]);
    expect(out.length).toBe(bare.length + exif.length);
    // replacing never duplicates the block
    expect(withExifSegment(out, exif).length).toBe(out.length);
    expect(withExifSegment(new Uint8Array([1, 2, 3]), exif)).toEqual(new Uint8Array([1, 2, 3]));
  });

  it('crop rects stay inside the frame and are reproducible', () => {
    for (let s = 0; s < 50; s++) {
      const r = cropRect(rng(s));
      expect(r.w).toBeGreaterThanOrEqual(0.82);
      expect(r.x + r.w).toBeLessThanOrEqual(1 + 1e-9);
      expect(r.y + r.h).toBeLessThanOrEqual(1 + 1e-9);
      const p = pixelRect(r, 1024, 768);
      expect(p.x + p.w).toBeLessThanOrEqual(1024);
      expect(p.y + p.h).toBeLessThanOrEqual(768);
    }
    expect(cropRect(rng(7))).toEqual(cropRect(rng(7)));
  });

  it('variant pair: far from the sample hash, keeps the EXIF clock fields', async () => {
    const [b, a] = await Promise.all([readFile(samplePath('sample/live-01/before.jpg')), readFile(samplePath('sample/live-01/after.jpg'))]);
    const v = await makeVariantPair(new Uint8Array(b), new Uint8Array(a), { seed: 12345, tries: 3 });
    expect(v.distance).toBeGreaterThan(8); // the reused-photo check fires at <= 8
    expect(hamming(v.afterHash, await dhash(a))).toBe(v.distance);
    const meta = await exifr.parse(Buffer.from(v.after));
    expect(meta.Make).toBe('Ghostline');
    expect(meta).toHaveProperty('DateTimeOriginal');
  });
});

// ---------------------------------------------------------------------------
// End-to-end with a fake Jira (no network)
// ---------------------------------------------------------------------------

const BLOCK = {
  fail: "Ghostline: Done is blocked because the after photo doesn't show the fix yet.",
  uncertain: 'Ghostline: Done is blocked because the fix is waiting for a reviewer.',
  baselined: 'Ghostline: Done is blocked because no after photo has been verified yet.',
};

function fakeJira({ verdicts = { pass: 'pass', fail: 'fail' }, apiKey = true, baselinePolls = 2, verdictPolls = 2, gate = true, panel = false, baseline = true } = {}) {
  const issues = new Map();
  let n = 0;
  let att = 100;
  const deleted = [];
  const notFound = () => Object.assign(new Error('404'), { status: 404 });
  const get = (key) => issues.get(key) ?? (() => { throw notFound(); })();
  const startVerify = (i) => {
    i.pendingVerdict = verdictPolls;
  };
  const tick = (i) => {
    if (i.pendingBaseline != null && --i.pendingBaseline <= 0) {
      i.pendingBaseline = null;
      i.state = { status: 'baselined', baseline: { before: { attachmentId: i.beforeId }, model: apiKey ? 'claude' : 'none' } };
    }
    if (i.pendingVerdict != null && --i.pendingVerdict <= 0) {
      i.pendingVerdict = null;
      const v = apiKey ? verdicts[i.role] : 'uncertain';
      const evidence = String(++att); // every live verdict gets the evidence card, uncertain included (#96)
      i.attachment.push({ id: evidence, filename: `ghostline-evidence-${evidence}.png` });
      i.comments.push({ body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Checked by Ghostline with photo checks.' }] }] } });
      i.state = {
        ...i.state,
        status: v,
        verdict: { verdict: v, confidence: apiKey ? 90 : 0, reasons: apiKey ? ['ok'] : [VISUAL_CHECK_UNAVAILABLE], flags: [], after: { attachmentId: i.afterId }, evidenceAttachmentId: evidence },
      };
    }
  };
  const api = {
    calls: [],
    deleted,
    issues,
    myself: async () => ({ accountId: 'me' }),
    project: async (k) => {
      if (k === 'GHST') return { key: 'GHST', name: 'Ghostline demo', style: 'next-gen' };
      throw notFound();
    },
    createIssue: async (fields) => {
      const key = `GHST-${++n}`;
      issues.set(key, { key, role: /\] PASS:/.test(fields.summary) ? 'pass' : 'fail', labels: [...fields.labels], done: false, attachment: [], comments: [], state: null });
      return { key };
    },
    unassign: async () => {},
    attach: async (key, filename) => {
      const i = get(key);
      const a = { id: String(++att), filename };
      i.attachment.push(a);
      if (filename.startsWith('before')) {
        i.beforeId = a.id;
        if (baseline) i.pendingBaseline = baselinePolls;
      } else {
        i.afterId = a.id;
        if (panel) startVerify(i); // the human clicked Verify fix
      }
      return a;
    },
    getState: async (key) => {
      const i = get(key);
      tick(i);
      return i.state ? { key: 'ghostline', value: structuredClone(i.state) } : null;
    },
    getIssue: async (key) => {
      const i = get(key);
      return { key, fields: { labels: [...i.labels], status: { statusCategory: { key: i.done ? 'done' : 'indeterminate' } }, attachment: [...i.attachment], comment: { comments: [...i.comments] } } };
    },
    comment: async (key, text) => get(key).comments.push({ body: text }),
    labels: async (key, add = [], remove = []) => {
      const i = get(key);
      i.labels = [...i.labels.filter((l) => !remove.includes(l)), ...add];
    },
    transitions: async (key) =>
      get(key).done
        ? [{ id: '21', to: { name: 'In Progress', statusCategory: { key: 'indeterminate' } } }]
        : [{ id: '31', to: { name: 'Done', statusCategory: { key: 'done' } } }, { id: '21', to: { name: 'In Progress', statusCategory: { key: 'indeterminate' } } }],
    transition: async (key, t) => {
      const i = get(key);
      api.calls.push(['transition', key, t.to.name, [...i.labels]]);
      if (t.to.statusCategory.key === 'done') {
        const status = i.state?.status ?? 'none';
        if (!gate || i.labels.includes(EXEMPT_LABEL) || ['pass', 'override_pass'].includes(status)) {
          i.done = true;
          if (!['pass', 'override_pass', 'fail'].includes(status) && i.afterId && i.state?.verdict?.after?.attachmentId !== i.afterId) startVerify(i);
          return { ok: true, status: 204, message: '' };
        }
        return { ok: false, status: 400, message: BLOCK[status] ?? 'Ghostline: Done is blocked because there is no before photo yet.' };
      }
      i.done = false;
      if (i.state?.status === 'pass') i.state = { ...i.state, status: 'baselined', reopenedAt: 'now' };
      return { ok: true, status: 204, message: '' };
    },
    search: async (jql) => {
      const m = /key = (\S+) AND ghostlineStatus = "([^"]+)"/.exec(jql);
      const i = m && issues.get(m[1]);
      return { issues: i && i.state?.status === m[2] ? [{ key: i.key }] : [] };
    },
    deleteIssue: async (key) => {
      deleted.push(key);
      issues.delete(key);
    },
  };
  return api;
}

async function runFake(argv, fakeOpts) {
  vi.useFakeTimers();
  const api = fakeJira(fakeOpts);
  const lines = [];
  const opts = parseArgs(argv);
  let settled = false;
  const p = run(opts, {
    api,
    env: { site: 'https://example.atlassian.net', issueType: 'Task' },
    cases: await loadSampleCases(),
    log: (l) => lines.push(l),
    runId: 'lctest',
    stamp: (bytes) => bytes,
    preparePairs: async (items) => items.map(() => ({ before: new Uint8Array([1]), after: new Uint8Array([2]), seed: 1, distance: 20 })),
  }).finally(() => {
    settled = true;
  });
  // Real sleep/Date.now under fake timers: the two items wait in parallel, as they do live.
  for (let i = 0; i < 2000 && !settled; i++) await vi.advanceTimersByTimeAsync(1000);
  const res = await p;
  const by = (check, item) => res.rows.filter((r) => r.check === check && (!item || r.item.startsWith(item)));
  return { ...res, api, out: lines.join('\n'), by };
}

describe('live-check: full run against a fake Jira', () => {
  it('close trigger, API key set: everything passes, gate blocks the fail and the reopened pass', async () => {
    const { summary, by, api, out } = await runFake([]);
    expect(by('1 project')[0]).toMatchObject({ result: 'PASS', item: 'GHST' });
    for (const c of ['2 create', '3 baseline', '4 after photo', '5 verdict', '7 evidence', '8 jql alias', 'cleanup']) {
      expect(by(c).map((r) => r.result), c).toEqual(['PASS', 'PASS']);
    }
    expect(by('3 baseline')[0].detail).toMatch(/baseline after 5s/);
    const gate = by('6 done gate');
    expect(gate.filter((r) => r.result === 'PASS')).toHaveLength(2);
    expect(by('6 done gate', 'pass').find((r) => r.result === 'PASS').detail).toMatch(/no after photo has been verified yet.*reset to baselined/);
    expect(by('6 done gate', 'pass').find((r) => r.result === 'SKIP').detail).toMatch(/--trigger panel/);
    expect(by('6 done gate', 'fail')[0].detail).toMatch(/doesn't show the fix/);
    expect(summary).toMatchObject({ overall: 'PASS', exitCode: 0 });
    // exempt only while triggering the verification; nothing left Done or exempt
    for (const i of api.issues.values()) {
      expect(i.labels).toEqual([LIVECHECK_LABEL]);
      expect(i.done).toBe(false);
    }
    expect(out).toMatch(/Overall: PASS/);
    expect(out).toMatch(/Check\s+Item\s+Result/);
  });

  it('API key missing: verdicts are WARN "API key missing", never FAIL; the gate still blocks', async () => {
    const { summary, by, out } = await runFake([], { apiKey: false });
    expect(by('5 verdict').map((r) => r.result)).toEqual(['WARN', 'WARN']);
    expect(by('5 verdict')[0].detail).toMatch(/^API key missing/);
    expect(by('6 done gate', 'fail')[0]).toMatchObject({ result: 'PASS' });
    expect(by('6 done gate', 'pass').find((r) => r.result === 'SKIP').detail).toMatch(/API key missing/);
    expect(by('7 evidence').every((r) => r.result === 'PASS')).toBe(true);
    expect(summary).toMatchObject({ overall: 'WARN', exitCode: 0, fail: 0 });
    expect(out).toMatch(/Note: API key missing/);
  });

  it('no baseline within 3 minutes: FAIL with the timing, later steps skipped', async () => {
    const { summary, by } = await runFake(['--only', 'pass'], { baseline: false });
    expect(by('3 baseline')[0]).toMatchObject({ result: 'FAIL', ms: 180000 });
    expect(by('5 verdict')[0].result).toBe('SKIP');
    expect(summary.exitCode).toBe(1);
  });

  it('validator missing from the Done transition: gate FAIL', async () => {
    const { by, summary } = await runFake(['--only', 'fail'], { gate: false });
    expect(by('6 done gate')[0].result).toBe('FAIL');
    expect(summary.exitCode).toBe(1);
  });

  it('a ghost fix judged pass is a FAIL', async () => {
    const { by } = await runFake(['--only', 'fail'], { verdicts: { fail: 'pass' } });
    expect(by('5 verdict')[0]).toMatchObject({ result: 'FAIL' });
  });

  it('panel trigger: the pass item is allowed through Done, then reopened by the cleanup', async () => {
    const { by, summary, api, out } = await runFake(['--trigger', 'panel'], { panel: true });
    expect(out).toMatch(/ACTION: open https:\/\/example\.atlassian\.net\/browse\/GHST-\d+ -> Ghostline panel/);
    expect(by('6 done gate', 'pass')[0]).toMatchObject({ result: 'PASS', detail: 'pass verdict: Done allowed' });
    expect(by('6 done gate', 'fail')[0].result).toBe('PASS');
    expect(by('cleanup', 'pass')[0].detail).toMatch(/reopened/);
    expect(api.calls.some(([, , , labels]) => labels.includes(EXEMPT_LABEL))).toBe(false);
    expect(summary.exitCode).toBe(0);
  });

  it('--cleanup deletes only the items this run created', async () => {
    const { by, api } = await runFake(['--cleanup']);
    expect(by('cleanup').map((r) => r.detail)).toEqual(['deleted', 'deleted']);
    expect(api.deleted).toEqual(['GHST-1', 'GHST-2']);
  });

  it('falls back to FAC and fails cleanly when no project exists', async () => {
    const { by, summary } = await runFake(['--project', 'NOPE']);
    expect(by('1 project')[0]).toMatchObject({ result: 'FAIL' });
    expect(by('2 create')).toHaveLength(0);
    expect(summary.exitCode).toBe(1);
  });
});

describe('live-check: main()', () => {
  it('--dry-run prints the plan without env or network', async () => {
    const lines = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const code = await main(['--dry-run', '--audit'], { log: (l) => lines.push(l), error: (l) => lines.push(l), environ: {} });
    expect(code).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
    const out = lines.join('\n');
    expect(out).toMatch(/dry run: no network/);
    expect(out).toMatch(/before-live-01-lc[0-9a-z]+\.jpg/);
    expect(out).toMatch(/Audit \(manual/);
  });

  it('exits 2 without credentials, and on bad flags', async () => {
    const errs = [];
    expect(await main([], { log: () => {}, error: (l) => errs.push(l), environ: {} })).toBe(2);
    expect(errs[0]).toMatch(/Missing env: JIRA_SITE, JIRA_EMAIL, JIRA_API_TOKEN/);
    expect(await main(['--bogus'], { log: () => {}, error: () => {}, environ: {} })).toBe(2);
    expect(await main(['--help'], { log: () => {}, error: () => {}, environ: {} })).toBe(0);
  });
});
