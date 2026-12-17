// Ghostline app settings (Jira admin page) + usage counters, stored in Forge KVS.
//
// Keys
//   settings:v1          -> Settings (see DEFAULT_SETTINGS); written only by the admin resolver
//   usage:<YYYY-MM>      -> monthly usage counters (verifications, model calls, latency, tokens, cost)
//
// Every reader degrades gracefully: when KVS is unavailable or the stored value is malformed, the
// app behaves exactly as it did before settings existed (contracts.js THRESHOLDS / MODELS).
import { kvs } from '@forge/kvs';
import { MODELS, THRESHOLDS, STATUS } from './contracts.js';

export const SETTINGS_KEY = 'settings:v1';
export const USAGE_PREFIX = 'usage:';

/** Models an admin may pick. Prices are USD per million tokens (Anthropic first-party list prices). */
export const MODEL_OPTIONS = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', tier: 'Most accurate', inputPerMTok: 4, outputPerMTok: 20 },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', tier: 'Balanced', inputPerMTok: 2, outputPerMTok: 10 },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', tier: 'Fastest / cheapest', inputPerMTok: 0.1, outputPerMTok: 0.5 },
];
const MODEL_IDS = new Set(MODEL_OPTIONS.map((m) => m.id));

export const UNCERTAIN_POLICY = { BLOCK: 'block', ALLOW: 'allow' };
export const DEFAULT_EXEMPT_LABEL = 'ghostline-exempt';

/** Bounds for each editable number: [min, max]. */
export const LIMITS = {
  passMinConfidence: [50, 99],
  dhashIdentical: [0, 16],
  dhashReused: [0, 24],
  dhashRecurrence: [4, 32],
  gpsMaxMeters: [10, 5000],
};

export const DEFAULT_SETTINGS = Object.freeze({
  version: 1,
  enforcement: {
    allProjects: true, // true: every project's validator enforces proof-of-fix
    projects: [], // used when allProjects is false
    uncertainPolicy: UNCERTAIN_POLICY.BLOCK,
    exemptLabel: DEFAULT_EXEMPT_LABEL,
  },
  thresholds: {
    passMinConfidence: THRESHOLDS.PASS_MIN_CONFIDENCE,
    dhashIdentical: THRESHOLDS.DHASH_IDENTICAL,
    dhashReused: THRESHOLDS.DHASH_REUSED,
    dhashRecurrence: THRESHOLDS.DHASH_RECURRENCE_CANDIDATE,
    gpsMaxMeters: THRESHOLDS.GPS_MAX_METERS,
  },
  models: { live: MODELS.LIVE, audit: MODELS.AUDIT },
  calibrationResets: {}, // projectKey -> ISO time; reviewer decisions before it are ignored
  updatedAt: null,
  updatedBy: null,
});

const PROJECT_KEY_RE = /^[A-Z][A-Z0-9_]{0,31}$/;
const LABEL_RE = /^[^\s,]{1,255}$/; // Jira labels cannot contain spaces
const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const clone = (v) => JSON.parse(JSON.stringify(v));

export class SettingsValidationError extends Error {
  constructor(errors) {
    super(`Invalid settings: ${errors.join(' ')}`);
    this.name = 'SettingsValidationError';
    this.errors = errors;
  }
}

/**
 * Pure: merge a (possibly partial, possibly stored-by-an-older-version) value over the defaults.
 * Never throws; unknown or malformed fields fall back to defaults. Used for reads.
 */
export function withDefaults(stored) {
  const d = clone(DEFAULT_SETTINGS);
  if (!isObj(stored)) return d;
  try {
    return normalizeSettings(stored, { base: d, strict: false }).settings;
  } catch {
    return d;
  }
}

function intIn(value, [min, max]) {
  const n = Number(value);
  if (value === '' || value == null || !Number.isFinite(n)) return null;
  const r = Math.round(n);
  return r >= min && r <= max ? r : null;
}

/**
 * Pure: validate a settings patch on top of `base`.
 * strict=true collects errors for every bad field (used by saveSettings);
 * strict=false silently keeps the base value (used when reading stored data).
 * @returns {{settings:object, errors:string[]}}
 */
export function normalizeSettings(input, { base = clone(DEFAULT_SETTINGS), strict = true } = {}) {
  const errors = [];
  const out = clone(base);
  const bad = (msg) => strict && errors.push(msg);
  if (!isObj(input)) {
    bad('Settings must be an object.');
    return { settings: out, errors };
  }

  // Enforcement
  const e = input.enforcement;
  if (e !== undefined) {
    if (!isObj(e)) bad('enforcement must be an object.');
    else {
      if (e.allProjects !== undefined) {
        if (typeof e.allProjects === 'boolean') out.enforcement.allProjects = e.allProjects;
        else bad('enforcement.allProjects must be true or false.');
      }
      if (e.projects !== undefined) {
        if (!Array.isArray(e.projects)) bad('enforcement.projects must be a list of project keys.');
        else {
          const keys = [...new Set(e.projects.map((k) => String(k ?? '').trim().toUpperCase()).filter(Boolean))];
          const invalid = keys.filter((k) => !PROJECT_KEY_RE.test(k));
          if (invalid.length) bad(`Invalid project key(s): ${invalid.slice(0, 5).join(', ')}.`);
          if (keys.length > 500) bad('At most 500 enforced projects are supported.');
          out.enforcement.projects = keys.filter((k) => PROJECT_KEY_RE.test(k)).slice(0, 500);
        }
      }
      if (e.uncertainPolicy !== undefined) {
        if (Object.values(UNCERTAIN_POLICY).includes(e.uncertainPolicy)) out.enforcement.uncertainPolicy = e.uncertainPolicy;
        else bad("enforcement.uncertainPolicy must be 'block' or 'allow'.");
      }
      if (e.exemptLabel !== undefined) {
        const label = String(e.exemptLabel ?? '').trim();
        if (LABEL_RE.test(label)) out.enforcement.exemptLabel = label;
        else bad('The exempt label must be 1-255 characters with no spaces or commas.');
      }
    }
  }
  if (strict && out.enforcement.allProjects === false && out.enforcement.projects.length === 0) {
    errors.push('Choose at least one project to enforce, or enforce all projects.');
  }

  // Thresholds
  const t = input.thresholds;
  if (t !== undefined) {
    if (!isObj(t)) bad('thresholds must be an object.');
    else {
      for (const [field, range] of Object.entries(LIMITS)) {
        if (t[field] === undefined) continue;
        const v = intIn(t[field], range);
        if (v == null) bad(`${field} must be a whole number between ${range[0]} and ${range[1]}.`);
        else out.thresholds[field] = v;
      }
      const th = out.thresholds;
      if (th.dhashIdentical > th.dhashReused) {
        bad('The "identical photo" hash distance must not exceed the "reused photo" distance.');
        if (!strict) th.dhashIdentical = Math.min(th.dhashIdentical, th.dhashReused);
      }
    }
  }

  // Models
  const m = input.models;
  if (m !== undefined) {
    if (!isObj(m)) bad('models must be an object.');
    else {
      for (const mode of ['live', 'audit']) {
        if (m[mode] === undefined) continue;
        if (MODEL_IDS.has(m[mode])) out.models[mode] = m[mode];
        else bad(`Unknown ${mode} model "${String(m[mode]).slice(0, 60)}".`);
      }
    }
  }

  // Calibration resets (written by resetCalibration; accepted on read for round-trips)
  const r = input.calibrationResets;
  if (isObj(r)) {
    const next = {};
    for (const [k, at] of Object.entries(r)) {
      if (PROJECT_KEY_RE.test(k) && typeof at === 'string' && Number.isFinite(Date.parse(at))) next[k] = at;
    }
    out.calibrationResets = next;
  }

  if (typeof input.updatedAt === 'string') out.updatedAt = input.updatedAt;
  if (typeof input.updatedBy === 'string') out.updatedBy = input.updatedBy;
  out.version = 1;
  return { settings: out, errors };
}

// ---------------------------------------------------------------------------------------------
// KVS access
// ---------------------------------------------------------------------------------------------

/** Per-invocation memo so the validator / jobs read settings once. */
let memo = null;
const MEMO_MS = 30 * 1000;

/** Test hook. */
export function _resetSettingsMemo() {
  memo = null;
}

/** Current settings merged over defaults. Never throws. */
export async function getSettings({ fresh = false } = {}) {
  if (!fresh && memo && Date.now() - memo.at < MEMO_MS) return memo.value;
  let value;
  try {
    value = withDefaults(await kvs.get(SETTINGS_KEY));
  } catch (e) {
    console.warn(`[ghostline] settings unavailable, using defaults: ${e?.message || e}`);
    return clone(DEFAULT_SETTINGS); // not memoised: try again next time
  }
  memo = { at: Date.now(), value };
  return value;
}

/**
 * Validate and persist a settings patch (deep-merged over the current settings).
 * @throws {SettingsValidationError}
 */
export async function saveSettings(patch, { accountId = null } = {}) {
  const current = await getSettings({ fresh: true });
  // calibrationResets are only changed through resetCalibration().
  const { calibrationResets, updatedAt, updatedBy, version, ...editable } = isObj(patch) ? patch : {};
  const { settings, errors } = normalizeSettings(editable, { base: current, strict: true });
  if (errors.length) throw new SettingsValidationError(errors);
  settings.updatedAt = new Date().toISOString();
  settings.updatedBy = accountId;
  await kvs.set(SETTINGS_KEY, settings);
  memo = { at: Date.now(), value: settings };
  return settings;
}

/** Record a calibration reset for a project: reviewer decisions before now stop counting. */
export async function resetProjectCalibration(projectKey, { accountId = null } = {}) {
  const key = String(projectKey || '').toUpperCase();
  if (!PROJECT_KEY_RE.test(key)) throw new SettingsValidationError([`Invalid project key "${String(projectKey).slice(0, 40)}".`]);
  const current = await getSettings({ fresh: true });
  const at = new Date().toISOString();
  const settings = { ...current, calibrationResets: { ...current.calibrationResets, [key]: at }, updatedAt: at, updatedBy: accountId };
  await kvs.set(SETTINGS_KEY, settings);
  memo = { at: Date.now(), value: settings };
  return { projectKey: key, resetAt: at };
}

// ---------------------------------------------------------------------------------------------
// Helpers the rest of the app calls (each is safe: defaults on any problem)
// ---------------------------------------------------------------------------------------------

/** Pure: is proof-of-fix enforced for this project? */
export function isEnforcedFor(settings, projectKey) {
  const e = settings?.enforcement;
  if (!e || e.allProjects !== false) return true;
  if (!projectKey) return true; // unknown project: fail closed
  return (e.projects || []).includes(String(projectKey).toUpperCase());
}

/**
 * Pure: refine a workflow-validator decision with the admin settings. Only ever turns a block into
 * an allow (never the reverse), so a settings failure (settings = null) keeps the default behaviour.
 *   - project not in the enforced list            -> allow
 *   - work item carries the configured exempt label -> allow (the default label keeps working too)
 *   - verdict uncertain and policy is 'allow'      -> allow (it stays in the review queue)
 * @param {{result:boolean, errorMessage?:string}} decision
 * @param {{settings:object|null, projectKey?:string|null, issueKey?:string|null, labels?:string[], state?:object|null}} ctx
 */
export function applyGatePolicy(decision, { settings, projectKey = null, issueKey = null, labels = [], state = null } = {}) {
  if (!decision || decision.result || !settings) return decision;
  try {
    if (!projectKey && /^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(String(issueKey || ''))) projectKey = String(issueKey).replace(/-\d+$/, '');
    if (!isEnforcedFor(settings, projectKey)) return { result: true };
    const label = settings.enforcement?.exemptLabel;
    if (label && (labels || []).includes(label)) return { result: true };
    if (state?.status === STATUS.UNCERTAIN && settings.enforcement?.uncertainPolicy === UNCERTAIN_POLICY.ALLOW) return { result: true };
  } catch {
    /* keep the original decision */
  }
  return decision;
}

/** Model for a pipeline mode: admin setting > Forge variable > contracts default. */
export async function modelForMode(mode = 'live', fallback = null) {
  const key = mode === 'audit' ? 'audit' : 'live';
  try {
    const s = await getSettings();
    const stored = s?.models?.[key];
    // Only override when an admin actually saved settings (otherwise keep env var behaviour).
    if (s?.updatedAt && MODEL_IDS.has(stored)) return stored;
  } catch {
    /* fall through */
  }
  if (typeof fallback === 'function') return fallback(mode);
  if (typeof fallback === 'string' && fallback) return fallback;
  return key === 'audit' ? MODELS.AUDIT : MODELS.LIVE;
}

/** Forensic thresholds in the contracts THRESHOLDS shape, for runForensics({thresholds}). */
export function forensicThresholds(settings) {
  const t = settings?.thresholds || {};
  return {
    DHASH_IDENTICAL: t.dhashIdentical ?? THRESHOLDS.DHASH_IDENTICAL,
    DHASH_REUSED: t.dhashReused ?? THRESHOLDS.DHASH_REUSED,
    DHASH_RECURRENCE_CANDIDATE: t.dhashRecurrence ?? THRESHOLDS.DHASH_RECURRENCE_CANDIDATE,
    GPS_MAX_METERS: t.gpsMaxMeters ?? THRESHOLDS.GPS_MAX_METERS,
  };
}

/**
 * Pure: apply admin settings to a computed calibration.
 * - fewer than 3 reviewer decisions (or none since the last reset): the admin's PASS minimum
 * - otherwise: the calibrated threshold shifted by (admin minimum - 70), clamped to 50..99
 */
export function applyThresholdSettings(cal, settings) {
  const base = Number(settings?.thresholds?.passMinConfidence);
  const adminMin = Number.isFinite(base) ? base : THRESHOLDS.PASS_MIN_CONFIDENCE;
  const total = Number(cal?.total) || 0;
  if (!cal || total < 3 || !Number.isFinite(Number(cal.threshold))) {
    return { ...(cal || {}), threshold: adminMin, total, calibrated: false };
  }
  const shifted = Number(cal.threshold) + (adminMin - THRESHOLDS.PASS_MIN_CONFIDENCE);
  return { ...cal, threshold: Math.round(Math.min(99, Math.max(50, shifted))), calibrated: true };
}

// ---------------------------------------------------------------------------------------------
// Usage counters
// ---------------------------------------------------------------------------------------------

export function monthKey(d = new Date()) {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

export const EMPTY_USAGE = Object.freeze({
  month: null,
  verifications: 0,
  latencyMsTotal: 0,
  latencySamples: 0,
  calls: 0,
  inputTokens: 0,
  outputTokens: 0,
  costUsd: 0,
  byModel: {},
  updatedAt: null,
});

/** Pure: USD cost of one call's token usage. Unknown models are priced as the live default. */
export function costOf(model, usage) {
  const price = MODEL_OPTIONS.find((m) => m.id === model) || MODEL_OPTIONS.find((m) => m.id === MODELS.LIVE) || MODEL_OPTIONS[0];
  const inTok =
    (Number(usage?.input_tokens) || 0) + (Number(usage?.cache_creation_input_tokens) || 0) * 1.25 + (Number(usage?.cache_read_input_tokens) || 0) * 0.1;
  const outTok = Number(usage?.output_tokens) || 0;
  return (inTok * price.inputPerMTok + outTok * price.outputPerMTok) / 1e6;
}

/** Pure: fold one event into a usage record. */
export function addUsage(record, { verifications = 0, latencyMs = null, model = null, calls = 0, usage = null } = {}, now = new Date()) {
  const r = { ...clone(EMPTY_USAGE), ...(isObj(record) ? clone(record) : {}) };
  r.month = r.month || monthKey(now);
  r.verifications += Math.max(0, Number(verifications) || 0);
  const lat = Number(latencyMs);
  if (latencyMs != null && Number.isFinite(lat) && lat >= 0) {
    r.latencyMsTotal += Math.round(lat);
    r.latencySamples += 1;
  }
  const c = Math.max(0, Number(calls) || 0);
  r.calls += c;
  const inTok = Number(usage?.input_tokens) || 0;
  const outTok = Number(usage?.output_tokens) || 0;
  r.inputTokens += inTok;
  r.outputTokens += outTok;
  const cost = usage ? costOf(model, usage) : 0;
  r.costUsd = Math.round((r.costUsd + cost) * 1e6) / 1e6;
  if (model && (c || usage)) {
    const m = r.byModel[model] || { calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 };
    m.calls += c;
    m.inputTokens += inTok;
    m.outputTokens += outTok;
    m.costUsd = Math.round((m.costUsd + cost) * 1e6) / 1e6;
    r.byModel[model] = m;
  }
  r.updatedAt = now.toISOString();
  return r;
}

/**
 * Best-effort counter update for the current month (read-modify-write; concurrent jobs can
 * occasionally lose an increment, which is acceptable for a usage dashboard). Never throws.
 * @param {{verifications?:number, latencyMs?:number, model?:string, calls?:number, usage?:object}} event
 */
export async function incrementUsage(event = {}) {
  try {
    const now = new Date();
    const key = `${USAGE_PREFIX}${monthKey(now)}`;
    const current = await kvs.get(key);
    const next = addUsage(current, event, now);
    await kvs.set(key, next);
    return next;
  } catch (e) {
    console.warn(`[ghostline] usage counter update skipped: ${e?.message || e}`);
    return null;
  }
}

/** Pure: dashboard numbers from a usage record. */
export function summarizeUsage(record, month = monthKey()) {
  const r = { ...clone(EMPTY_USAGE), ...(isObj(record) ? record : {}), month: record?.month || month };
  return {
    month: r.month,
    verifications: r.verifications,
    calls: r.calls,
    avgLatencyMs: r.latencySamples ? Math.round(r.latencyMsTotal / r.latencySamples) : null,
    inputTokens: r.inputTokens,
    outputTokens: r.outputTokens,
    estimatedCostUsd: Math.round(r.costUsd * 100) / 100,
    costPerVerificationUsd: r.verifications ? Math.round((r.costUsd / r.verifications) * 1000) / 1000 : null,
    byModel: Object.entries(r.byModel || {})
      .map(([model, v]) => ({ model, ...v, costUsd: Math.round((v.costUsd || 0) * 100) / 100 }))
      .sort((a, b) => b.calls - a.calls),
    updatedAt: r.updatedAt,
  };
}

/** Usage for this month and the previous one. Never throws. */
export async function getUsage(now = new Date()) {
  const cur = monthKey(now);
  const prevDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const prev = monthKey(prevDate);
  try {
    const [a, b] = await Promise.all([kvs.get(`${USAGE_PREFIX}${cur}`), kvs.get(`${USAGE_PREFIX}${prev}`)]);
    return { current: summarizeUsage(a, cur), previous: summarizeUsage(b, prev) };
  } catch (e) {
    return { current: summarizeUsage(null, cur), previous: summarizeUsage(null, prev), error: `Usage counters unavailable: ${e?.message || e}` };
  }
}
