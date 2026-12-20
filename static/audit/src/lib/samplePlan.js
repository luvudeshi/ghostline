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
  reused: { label: 'Reused photo', tone: 'danger', hint: 'after photo copied from another work item' },
  identical: { label: 'Same photo twice', tone: 'danger', hint: 'after photo is the before photo' },
  uncertain: { label: 'Unclear', tone: 'warning', hint: 'dark, tilted, blurry after photo' },
  recurrence: { label: 'Came back', tone: 'discovery', hint: 'same spot as an older "fixed" work item' },
};

export function scenarioMeta(scenario) {
  return SCENARIO_META[scenario] || { label: scenario || 'Sample', tone: 'neutral', hint: '' };
}

/**
 * What each sample tests, for the getting-started guide on still-open sample work items: the setup, never the
 * verdict it was built to produce, so the result comes from the check (as the panel's sample tour words it).
 */
export const SCENARIO_TESTS = {
  pass: { short: 'repair note vs. after photo', sentence: 'A repair note that says the problem is fixed, and an after photo taken after the work.' },
  fail: { short: 'repair note vs. after photo', sentence: 'A repair note that says the problem is fixed, and an after photo of the same spot.' },
  'wrong-place': { short: 'after photo vs. reported spot', sentence: 'An after photo that has to be matched to the spot in the report.' },
  reused: { short: 'photo also on another item', sentence: 'An after photo that also appears on another work item.' },
  identical: { short: 'photo already on this item', sentence: 'An after photo attached from the files already on this work item.' },
  uncertain: { short: 'photo in poor light', sentence: 'An after photo taken in poor light, at an angle.' },
  recurrence: { short: 'spot fixed once before', sentence: 'A spot that was closed as fixed once before and has been reported again.' },
};

export function scenarioTest(scenario) {
  return SCENARIO_TESTS[scenario] || null;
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
  return /\b(timeout|timed out|rate[- ]limit(ed)?|429|too many requests|50[0234]|network|failed to fetch|econnreset|socket hang up|temporarily)\b|could(?: not|n't) reach ghostline/.test(m);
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

/** EXIF wall-clock format, written in UTC without an offset tag ("2026:12:17 18:04:05"). */
export function exifTime(date) {
  const d = new Date(date);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}:${p(d.getUTCMonth() + 1)}:${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

/** Before photo: taken a few minutes before the work item was filed. The after photo: at upload. */
export const BEFORE_CAPTURE_LEAD_MS = 4 * 60 * 1000;

/**
 * Writes a capture time into a JPEG's existing EXIF date fields (DateTime, DateTimeOriginal,
 * DateTimeDigitized), in place, without changing the file's length or pixels. The bundled sample
 * photos carry these fields with an unset clock ("0000:00:00 00:00:00"), so photos stamped at
 * install time are dated like real phone photos taken now instead of before the ticket existed.
 * Returns a new Uint8Array; returns the input unchanged when there is no EXIF block to stamp.
 */
export function stampCaptureTime(bytes, date) {
  const src = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (src.length < 4 || src[0] !== 0xff || src[1] !== 0xd8) return src;
  const when = new TextEncoder().encode(exifTime(date));
  let p = 2;
  while (p + 4 <= src.length && src[p] === 0xff) {
    const marker = src[p + 1];
    const len = (src[p + 2] << 8) | src[p + 3];
    if (marker === 0xda || len < 2) break; // start of scan: no more metadata
    const isExif = marker === 0xe1 && len > 14 && String.fromCharCode(...src.subarray(p + 4, p + 10)) === 'Exif\0\0';
    if (isExif) {
      const out = new Uint8Array(src);
      const t = p + 10; // TIFF header
      const end = p + 2 + len;
      const le = out[t] === 0x49;
      const u16 = (o) => (le ? out[o] | (out[o + 1] << 8) : (out[o] << 8) | out[o + 1]);
      const u32 = (o) => (le ? (out[o] | (out[o + 1] << 8) | (out[o + 2] << 16)) + out[o + 3] * 2 ** 24 : out[o] * 2 ** 24 + ((out[o + 1] << 16) | (out[o + 2] << 8) | out[o + 3]));
      let stamped = 0;
      const walk = (ifd, depth) => {
        if (depth > 2 || t + ifd + 2 > end) return;
        const n = u16(t + ifd);
        for (let k = 0; k < n; k++) {
          const e = t + ifd + 2 + k * 12;
          if (e + 12 > end) return;
          const tag = u16(e);
          const type = u16(e + 2);
          const count = u32(e + 4);
          if ((tag === 0x0132 || tag === 0x9003 || tag === 0x9004) && type === 2 && count >= 20) {
            const at = t + u32(e + 8);
            if (at + 19 <= end) {
              out.set(when, at);
              stamped++;
            }
          } else if (tag === 0x8769 && depth === 0) {
            walk(u32(e + 8), depth + 1);
          }
        }
      };
      walk(u32(t + 4), 0);
      return stamped ? out : src;
    }
    p += 2 + len;
  }
  return src;
}
