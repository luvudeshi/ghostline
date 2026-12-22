// Ghostline app settings (Jira admin page) + usage counters, stored in Forge KVS.
//
// Keys
//   settings:v1                 -> Settings (see DEFAULT_SETTINGS); written only by the admin resolver
//   calibrationReset:<PROJECT>  -> ISO time of the project's last calibration reset (own key, so a
//                                  settings Save can never revert a reset made in between)
//   usage:<YYYY-MM>             -> legacy monthly usage counters (read-only now; still summed)
//   usage:<YYYY-MM>:<shard>     -> usage of one job invocation (verify / baseline / audit item) or one
//                                  stand-alone model call. Each shard is written once by its owner, so
//                                  concurrent jobs never overwrite each other's counts; getUsage sums them.
//   spendlog:<YYYY-MM>:<shard>  -> { costUsd } one immutable ledger entry per finished job, written once
//                                  next to its usage shard. The budget guard (pipeline/budget.js) sums the
//                                  month's entries, so two jobs finishing together cannot lose a cost.
//   spend:<YYYY-MM>             -> { costUsd } legacy running total from before the ledger. Read-only now:
//                                  it is added to the ledger sum, and nothing writes it any more.
//
// Every reader degrades gracefully: when KVS is unavailable or the stored value is malformed, the
// app behaves exactly as it did before settings existed (contracts.js THRESHOLDS / MODELS).
import { AsyncLocalStorage } from 'node:async_hooks';
import { kvs, WhereConditions } from '@forge/kvs';
import { MODELS, THRESHOLDS, STATUS } from './contracts.js';

export const SETTINGS_KEY = 'settings:v1';
export const USAGE_PREFIX = 'usage:';
export const SPEND_PREFIX = 'spend:';
export const SPENDLOG_PREFIX = 'spendlog:';
/**
 * In-flight spend reservations (see pipeline/budget.js): spendres:<YYYY-MM>:<jobId> holds a job's settled
 * cost, spendres:<YYYY-MM>:<jobId>:<callId> one call's estimate while it is in flight.
 */
export const RESERVE_PREFIX = 'spendres:';
/** A reservation expires on its own, so a job killed by the platform cannot hold budget for the rest of the month. */
export const RESERVE_TTL = { value: 20, unit: 'MINUTES' };
/** Ledger entries outlive the month window (31 days at most) so old months clean themselves up. */
export const SPENDLOG_TTL = { value: 40, unit: 'DAYS' };
export const CALIBRATION_RESET_PREFIX = 'calibrationReset:';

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
  monthlyBudgetUsd: [0, 10000], // whole USD per calendar month (UTC) for this site; 0 = no limit
  maxAuditItems: [1, 1000], // most work items one audit run checks (the most recent ones)
};

/** Spend guard defaults: every install shares one Anthropic key, so each site gets a monthly cap. */
export const DEFAULT_MONTHLY_BUDGET_USD = 40;
export const DEFAULT_MAX_AUDIT_ITEMS = 150;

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
    monthlyBudgetUsd: DEFAULT_MONTHLY_BUDGET_USD,
    maxAuditItems: DEFAULT_MAX_AUDIT_ITEMS,
  },
  // null = "not chosen here": the Forge variable (GHOSTLINE_MODEL_LIVE / _AUDIT) or the Ghostline default.
  models: { live: null, audit: null },
  calibrationResets: {}, // legacy (pre calibrationReset:<KEY> keys); projectKey -> ISO time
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

/** Someone else saved the settings after this admin loaded them (optimistic concurrency check). */
export class SettingsConflictError extends Error {
  constructor(current) {
    const by = current?.updatedAt ? ` at ${current.updatedAt}` : '';
    super(`Another admin saved Ghostline settings${by} after you opened this page. Reload to see their changes, then apply yours again.`);
    this.name = 'SettingsConflictError';
    this.code = 'conflict';
    this.current = current || null;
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
        if (m[mode] === null || m[mode] === '') out.models[mode] = null; // Forge variable / default
        else if (MODEL_IDS.has(m[mode])) out.models[mode] = m[mode];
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
 * @param {object} patch
 * @param {{accountId?:string|null, expectedUpdatedAt?:string|null}} [opts] expectedUpdatedAt is the
 *        `updatedAt` the admin's page loaded (null = never saved). When given and the stored value
 *        differs, another admin saved in between and the save is rejected instead of overwriting them.
 * @throws {SettingsValidationError|SettingsConflictError}
 */
export async function saveSettings(patch, { accountId = null, expectedUpdatedAt } = {}) {
  const current = await getSettings({ fresh: true });
  if (expectedUpdatedAt !== undefined && (current.updatedAt ?? null) !== (expectedUpdatedAt ?? null)) {
    throw new SettingsConflictError(current);
  }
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

/**
 * Record a calibration reset for a project: reviewer decisions before now stop counting.
 * Stored under its own key (calibrationReset:<KEY>), never in settings:v1, so a concurrent settings
 * Save cannot revert it and the reset does not count as a settings change.
 */
export async function resetProjectCalibration(projectKey, { accountId = null } = {}) {
  const key = String(projectKey || '').toUpperCase();
  if (!PROJECT_KEY_RE.test(key)) throw new SettingsValidationError([`Invalid project key "${String(projectKey).slice(0, 40)}".`]);
  const at = new Date().toISOString();
  await kvs.set(`${CALIBRATION_RESET_PREFIX}${key}`, { at, by: accountId });
  return { projectKey: key, resetAt: at };
}

/**
 * Pure: the later of two ISO times (either may be missing/invalid).
 * @returns {string|null}
 */
export function laterIso(a, b) {
  const ta = typeof a === 'string' ? Date.parse(a) : NaN;
  const tb = typeof b === 'string' ? Date.parse(b) : NaN;
  if (!Number.isFinite(ta)) return Number.isFinite(tb) ? b : null;
  if (!Number.isFinite(tb)) return a;
  return tb > ta ? b : a;
}

/**
 * Last calibration reset of a project: its own key, or the legacy value inside settings:v1
 * (whichever is later). Never throws; KVS problems fall back to the legacy value.
 */
export async function getCalibrationReset(projectKey, settings = null) {
  const key = String(projectKey || '').toUpperCase();
  const legacy = settings?.calibrationResets?.[key] ?? null;
  if (!PROJECT_KEY_RE.test(key)) return legacy;
  try {
    const stored = await kvs.get(`${CALIBRATION_RESET_PREFIX}${key}`);
    return laterIso(legacy, typeof stored === 'string' ? stored : stored?.at);
  } catch (e) {
    console.warn(`[ghostline] calibration reset for ${key} unavailable: ${e?.message || e}`);
    return legacy;
  }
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

/**
 * Model for a pipeline mode: model explicitly chosen on the admin page > Forge variable > contracts
 * default. A stored null ("Use Forge variable / Ghostline default") never overrides the variable, so
 * saving an unrelated setting does not silently switch models.
 */
export async function modelForMode(mode = 'live', fallback = null) {
  const key = mode === 'audit' ? 'audit' : 'live';
  try {
    const s = await getSettings();
    const stored = s?.models?.[key];
    if (stored != null && MODEL_IDS.has(stored)) return stored;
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
 * maxDistance for findRecurrenceCandidates: the admin "Recurrence candidate (hash distance)" setting.
 * Never throws (defaults to the contracts value).
 */
export async function recurrenceMaxDistance() {
  try {
    return forensicThresholds(await getSettings()).DHASH_RECURRENCE_CANDIDATE;
  } catch {
    return THRESHOLDS.DHASH_RECURRENCE_CANDIDATE;
  }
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
  verifications: 0, // live verifications (technician-facing): latency below is only theirs
  auditItems: 0, // retro-audit items that ran the pipeline (counted separately)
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

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const round6 = (v) => Math.round(v * 1e6) / 1e6;

/** Pure: fold one event into a usage record. */
export function addUsage(record, { verifications = 0, auditItems = 0, latencyMs = null, model = null, calls = 0, usage = null } = {}, now = new Date()) {
  const r = { ...clone(EMPTY_USAGE), ...(isObj(record) ? clone(record) : {}) };
  r.month = r.month || monthKey(now);
  r.verifications += Math.max(0, Number(verifications) || 0);
  r.auditItems = num(r.auditItems) + Math.max(0, Number(auditItems) || 0);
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
  r.costUsd = round6(r.costUsd + cost);
  if (model && (c || usage)) {
    const m = r.byModel[model] || { calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 };
    m.calls += c;
    m.inputTokens += inTok;
    m.outputTokens += outTok;
    m.costUsd = round6(m.costUsd + cost);
    r.byModel[model] = m;
  }
  r.updatedAt = now.toISOString();
  return r;
}

/** Pure: sum two usage records (either may be null / malformed). */
export function mergeUsage(a, b) {
  const x = isObj(a) ? a : {};
  const y = isObj(b) ? b : {};
  const out = clone(EMPTY_USAGE);
  out.month = x.month || y.month || null;
  for (const f of ['verifications', 'auditItems', 'latencyMsTotal', 'latencySamples', 'calls', 'inputTokens', 'outputTokens']) out[f] = num(x[f]) + num(y[f]);
  out.costUsd = round6(num(x.costUsd) + num(y.costUsd));
  for (const src of [x.byModel, y.byModel]) {
    if (!isObj(src)) continue;
    for (const [model, v] of Object.entries(src)) {
      if (!isObj(v)) continue;
      const m = out.byModel[model] || { calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 };
      m.calls += num(v.calls);
      m.inputTokens += num(v.inputTokens);
      m.outputTokens += num(v.outputTokens);
      m.costUsd = round6(m.costUsd + num(v.costUsd));
      out.byModel[model] = m;
    }
  }
  const times = [x.updatedAt, y.updatedAt].filter((t) => typeof t === 'string' && Number.isFinite(Date.parse(t)));
  out.updatedAt = times.sort().pop() || null;
  return out;
}

// Per-invocation accumulation. A job (verify / baseline / audit item) runs inside withUsageScope:
// every incrementUsage in it (each Claude call, the final verification count) is folded in memory,
// and the total is written ONCE, awaited, to a shard key of its own when the job ends. No
// read-modify-write, so parallel calls in a job and concurrent jobs cannot lose each other's counts,
// and nothing is left unawaited when the Forge invocation returns.
const usageStore = new AsyncLocalStorage();

function shardId(now = new Date()) {
  const rand = Math.random().toString(36).slice(2, 10);
  return `${now.getTime().toString(36)}-${rand}`;
}

async function writeShard(record) {
  try {
    const now = new Date();
    const value = { ...record, month: monthKey(now), updatedAt: now.toISOString() };
    const id = shardId(now);
    await kvs.set(`${USAGE_PREFIX}${monthKey(now)}:${id}`, value);
    await addSpendLog(id, num(value.costUsd), now);
    return value;
  } catch (e) {
    console.warn(`[ghostline] usage counter update skipped: ${e?.message || e}`);
    return null;
  }
}

/** Key of a month's running spend total (read by the budget guard). */
export function spendKey(month = monthKey()) {
  return `${SPEND_PREFIX}${month}`;
}

/**
 * Pure: the USD amount in a stored spend:<month> value, or null when it is malformed. A missing
 * value (nothing spent yet this month) is 0.
 */
export function spendFromStored(stored) {
  if (stored === undefined || stored === null) return 0;
  if (!isObj(stored)) return null;
  const v = Number(stored.costUsd);
  return Number.isFinite(v) && v >= 0 ? v : null;
}

/** Record one job's cost as its own ledger entry (a key nobody else writes). Never throws. */
async function addSpendLog(id, costUsd, now = new Date()) {
  if (!(costUsd > 0)) return;
  try {
    await kvs.set(`${SPENDLOG_PREFIX}${monthKey(now)}:${id}`, { costUsd: round6(costUsd), updatedAt: now.toISOString() }, { ttl: SPENDLOG_TTL });
  } catch (e) {
    console.warn(`[ghostline] monthly spend ledger entry skipped: ${e?.message || e}`);
  }
}

/** The current job's usage scope (null outside withUsageScope): the budget guard caches its read on it. */
export function currentUsageScope() {
  return usageStore.getStore() || null;
}

/**
 * Run `fn` with usage collected in memory and flushed once (awaited) at the end, even when `fn`
 * throws. Nested scopes (runBaseline inside runVerify inside an audit item) join the outermost one.
 */
export async function withUsageScope(fn) {
  if (usageStore.getStore()) return fn();
  const scope = { record: null };
  try {
    return await usageStore.run(scope, fn);
  } finally {
    if (scope.record) await writeShard(scope.record);
    // The total now holds this job's cost, so its reservation can go (a moment of double count is the safe side).
    if (scope.reservationKey) await kvs.delete(scope.reservationKey).catch(() => {});
  }
}

/**
 * Count usage. Inside withUsageScope it is folded into the job's total (no I/O); outside it is
 * written immediately to its own shard. Never throws.
 * @param {{verifications?:number, auditItems?:number, latencyMs?:number, model?:string, calls?:number, usage?:object}} event
 * @returns {Promise<object|null>} the record that holds the event (null when the write failed)
 */
export async function incrementUsage(event = {}) {
  try {
    const scope = usageStore.getStore();
    if (scope) {
      scope.record = addUsage(scope.record, event);
      return scope.record;
    }
    return await writeShard(addUsage(null, event));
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
    auditItems: num(r.auditItems),
    calls: r.calls,
    avgLatencyMs: r.latencySamples ? Math.round(r.latencyMsTotal / r.latencySamples) : null,
    inputTokens: r.inputTokens,
    outputTokens: r.outputTokens,
    estimatedCostUsd: Math.round(r.costUsd * 100) / 100,
    // Spend (live + audit) per pipeline run, so audits do not make live verifications look cheaper.
    costPerVerificationUsd: r.verifications + num(r.auditItems) ? Math.round((r.costUsd / (r.verifications + num(r.auditItems))) * 1000) / 1000 : null,
    byModel: Object.entries(r.byModel || {})
      .map(([model, v]) => ({ model, ...v, costUsd: Math.round((v.costUsd || 0) * 100) / 100 }))
      .sort((a, b) => b.calls - a.calls),
    updatedAt: r.updatedAt,
  };
}

/** Upper bound on shard pages read per month (100 shards per page) so the admin page stays fast. */
export const MAX_USAGE_PAGES = 40;

/**
 * Pure-ish: total usage of one month = legacy aggregate key + every shard.
 * @returns {Promise<{record:object|null, shards:number, partial:boolean}>}
 */
async function readMonth(month) {
  let record = null;
  const legacy = await kvs.get(`${USAGE_PREFIX}${month}`);
  if (isObj(legacy)) record = mergeUsage(null, legacy);
  let shards = 0;
  let cursor;
  let partial = false;
  for (let page = 0; ; page++) {
    if (page >= MAX_USAGE_PAGES) {
      partial = true;
      break;
    }
    let q = kvs.query().where('key', WhereConditions.beginsWith(`${USAGE_PREFIX}${month}:`)).limit(100);
    if (cursor) q = q.cursor(cursor);
    const res = await q.getMany();
    for (const r of res?.results || []) {
      if (!isObj(r?.value)) continue;
      record = mergeUsage(record, r.value);
      shards++;
    }
    cursor = res?.nextCursor;
    if (!cursor) break;
  }
  if (record) record.month = month;
  return { record, shards, partial };
}

/** Usage for this month and the previous one. Never throws. */
export async function getUsage(now = new Date()) {
  const cur = monthKey(now);
  const prevDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const prev = monthKey(prevDate);
  try {
    const [a, b] = await Promise.all([readMonth(cur), readMonth(prev)]);
    const out = { current: summarizeUsage(a.record, cur), previous: summarizeUsage(b.record, prev) };
    if (a.partial) out.current.partial = true;
    if (b.partial) out.previous.partial = true;
    return out;
  } catch (e) {
    return { current: summarizeUsage(null, cur), previous: summarizeUsage(null, prev), error: `Usage counters unavailable: ${e?.message || e}` };
  }
}
