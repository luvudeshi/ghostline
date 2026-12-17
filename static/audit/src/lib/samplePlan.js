/**
 * Pure planning helpers for the "Load sample data" installer (no React, no bridge: unit-tested
 * from test/sampleData.test.js). The installer reads sample/manifest.json from this Custom UI
 * bundle, asks the backend which sample work items already exist (sampleStatus) and then runs only
 * the missing steps, so re-running it is always safe.
 */

export const SAMPLE_MANIFEST_URL = './sample/manifest.json';
/** Delay between the before and the after upload on history items, so the after is clearly later. */
export const AFTER_WAIT_MS = 2000;
/** Above this the browser re-encodes a photo before sending it (invoke payloads max out at 500 KB). */
export const MAX_SEND_BYTES = 340 * 1024;
export const DEFAULT_CONCURRENCY = 3;

export const STEP_LABELS = {
  create: 'Create work item',
  before: 'Attach before photo',
  wait: 'Wait for the repair',
  after: 'Attach after photo',
  comment: 'Add resolution comment',
  close: 'Move to Done',
};

export const SCENARIO_META = {
  pass: { label: 'Repaired', tone: 'success', hint: 'after photo shows the fix' },
  fail: { label: 'Still broken', tone: 'danger', hint: 'defect still visible after the "fix"' },
  'wrong-place': { label: 'Wrong place', tone: 'danger', hint: 'after photo shows a different spot' },
  reused: { label: 'Reused photo', tone: 'danger', hint: 'after photo copied from another ticket' },
  identical: { label: 'Same photo twice', tone: 'danger', hint: 'after photo is the before photo' },
  uncertain: { label: 'Unclear', tone: 'warning', hint: 'dark, tilted, blurry after photo' },
  recurrence: { label: 'Came back', tone: 'discovery', hint: 'same spot as an older "fixed" ticket' },
};

export function scenarioMeta(scenario) {
  return SCENARIO_META[scenario] || { label: scenario || 'Sample', tone: 'neutral', hint: '' };
}

/** Validates/normalizes manifest.json. Throws with a readable message when unusable. */
export function parseManifest(json) {
  const cases = Array.isArray(json?.cases) ? json.cases : null;
  if (!cases || !cases.length) throw new Error('The sample data manifest is empty.');
  return {
    source: json.source || 'placeholder',
    cases: cases
      .filter((c) => c && typeof c.id === 'string' && c.meta?.summary && c.before)
      .map((c) => ({
        id: c.id,
        kind: c.kind === 'history' || c.meta?.history === true ? 'history' : 'live',
        scenario: c.scenario || null,
        meta: c.meta,
        before: c.before,
        after: c.after || null,
      })),
  };
}

/** Upload name: the before/after word up front is what Ghostline's photo classifier keys on. */
export function sampleFilename(caseId, which, path = '') {
  const ext = (/\.(jpe?g|png|webp)$/i.exec(path)?.[1] || 'jpg').toLowerCase();
  return `${which}-${caseId}.${ext === 'jpeg' ? 'jpg' : ext}`;
}

export function mimeFor(path = '') {
  const ext = (/\.([a-z0-9]+)$/i.exec(path)?.[1] || '').toLowerCase();
  return ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
}

/** Steps still needed for one case, given its existing work item summary (or null). */
export function planCase(c, existing = null) {
  if (c.kind === 'history') {
    if (existing?.done) return [];
    const steps = [];
    if (!existing) steps.push('create');
    if (!existing?.hasBefore) steps.push('before');
    if (!existing?.hasAfter && c.after) steps.push('wait', 'after');
    steps.push('comment', 'close');
    return steps;
  }
  const steps = [];
  if (!existing) steps.push('create');
  if (!existing?.hasBefore) steps.push('before');
  return steps;
}

/**
 * Full install plan: history first (so a live "came back" ticket is created after the ticket it
 * repeats was closed), then live cases.
 * @returns {Array<{case, issueKey:string|null, steps:string[], existing:object|null}>}
 */
export function planInstall(cases, existingIssues = [], { history = true, live = true } = {}) {
  const byCase = new Map();
  for (const it of existingIssues || []) if (it?.caseId && !byCase.has(it.caseId)) byCase.set(it.caseId, it);
  const pick = (kind) => cases.filter((c) => c.kind === kind);
  const selected = [...(history ? pick('history') : []), ...(live ? pick('live') : [])];
  return selected.map((c) => {
    const existing = byCase.get(c.id) || null;
    return { case: c, issueKey: existing?.issueKey || null, existing, steps: planCase(c, existing) };
  });
}

export function planTotals(plan) {
  const steps = plan.reduce((n, p) => n + p.steps.length, 0);
  const skipped = plan.filter((p) => p.steps.length === 0).length;
  return { cases: plan.length, steps, skipped, toDo: plan.length - skipped };
}

/** Errors worth retrying: network blips, rate limits, timeouts, Jira 5xx. */
export function isTransient(err) {
  const m = String(err?.message || err || '').toLowerCase();
  if (/permission|not a ghostline sample|invalid|required|administrator|pick an existing|too large/.test(m)) return false;
  return /\b(timeout|timed out|rate[- ]limit(ed)?|429|too many requests|50[0234]|network|failed to fetch|econnreset|socket hang up|temporarily)\b|could not reach ghostline/.test(m);
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Retries `fn` on transient errors with backoff. */
export async function withRetry(fn, { attempts = 3, delays = [1500, 4000, 8000], wait = sleep, onRetry } = {}) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn(i);
    } catch (err) {
      lastErr = err;
      if (i === attempts - 1 || !isTransient(err)) break;
      onRetry?.(err, i + 1);
      await wait(delays[Math.min(i, delays.length - 1)]);
    }
  }
  throw lastErr;
}

/** Runs `fn` over `items` with at most `limit` in flight; stops picking new items once `shouldStop()`. */
export async function runPool(items, limit, fn, shouldStop = () => false) {
  let next = 0;
  const worker = async () => {
    while (next < items.length && !shouldStop()) {
      const i = next++;
      await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
}

export function formatElapsed(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Bytes -> base64 without blowing the call stack on large arrays. */
export function bytesToBase64(bytes) {
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  return typeof btoa === 'function' ? btoa(binary) : Buffer.from(binary, 'binary').toString('base64');
}

/** Valid Jira project key (2-10 chars, starts with a letter). */
export function validProjectKey(key) {
  return /^[A-Z][A-Z0-9]{1,9}$/.test(String(key || ''));
}
