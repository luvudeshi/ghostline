/**
 * Local preview stand-in for @forge/bridge (only bundled by `npm run dev:mock`, never in the Forge build).
 * Simulates the admin resolver contract (src/resolvers/admin.js) in memory so every screen can be
 * exercised outside Jira:  http://localhost:5173/?scenario=default
 *   default | getstarted (the Get started module) | nokey | forbidden | fresh (nothing configured yet) | slow | broken (resolver errors)
 *   &module=getstarted opens the Get started module on any scenario, e.g. ?scenario=fresh&module=getstarted (a fresh install)
 *   | sqldown (reviewer history unreadable: each calibration row is an error, like the resolver reports it)
 *   | budget (this month's AI spend is past 80% of the monthly budget: the warning row in Usage)
 */

const params = new URLSearchParams(window.location.search);
const scenario = params.get('scenario') || 'default';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const delay = () => sleep(scenario === 'slow' ? 1600 : 250 + Math.random() * 250);

const MODEL_OPTIONS = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', tier: 'Most accurate', inputPerMTok: 4, outputPerMTok: 20 },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', tier: 'Balanced', inputPerMTok: 2, outputPerMTok: 10 },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', tier: 'Fastest / cheapest', inputPerMTok: 0.1, outputPerMTok: 0.5 },
];
const DEFAULTS = {
  version: 1,
  enforcement: { allProjects: true, projects: [], uncertainPolicy: 'block', exemptLabel: 'ghostline-exempt' },
  thresholds: { passMinConfidence: 70, dhashIdentical: 4, dhashReused: 8, dhashRecurrence: 18, gpsMaxMeters: 75, monthlyBudgetUsd: 40, maxAuditItems: 150 },
  models: { live: null, audit: null }, // null = Forge variable / Ghostline default
  calibrationResets: {},
  updatedAt: null,
  updatedBy: null,
};
const LIMITS = {
  passMinConfidence: [50, 99],
  dhashIdentical: [0, 16],
  dhashReused: [0, 24],
  dhashRecurrence: [4, 32],
  gpsMaxMeters: [10, 5000],
  monthlyBudgetUsd: [0, 10000],
  maxAuditItems: [1, 1000],
};
const clone = (v) => JSON.parse(JSON.stringify(v));

let settings =
  scenario === 'fresh'
    ? clone(DEFAULTS)
    : {
        ...clone(DEFAULTS),
        enforcement: { allProjects: false, projects: ['FAC', 'FLEET'], uncertainPolicy: 'block', exemptLabel: 'ghostline-exempt' },
        updatedAt: new Date(Date.now() - 3 * 86400000).toISOString(),
        updatedBy: 'mock-admin',
      };

const PROJECTS = [
  { key: 'FAC', name: 'Facilities Maintenance' },
  { key: 'FLEET', name: 'Fleet Service' },
  { key: 'BLD', name: 'Building Works' },
  { key: 'MFG', name: 'Line 3 Manufacturing' },
  { key: 'HR', name: 'People Ops' },
  // ?many=1: a large site (more projects than the calibration table loads at once).
  ...(params.get('many') ? Array.from({ length: 45 }, (_, i) => ({ key: `SITE${i + 1}`, name: `Regional site ${i + 1}` })) : []),
];
// decided = reviewer decisions on Ghostline's own pass/fail calls; uncertain* = reviews of "needs review" verdicts.
const CAL = {
  FAC: { total: 14, decided: 11, agreementRate: 0.727, uncertainReviewed: 3, uncertainApproved: 1, raw: 74 },
  FLEET: { total: 6, decided: 6, agreementRate: 0.833, uncertainReviewed: 0, uncertainApproved: 0, raw: 68 },
  BLD: { total: 2, decided: 2, agreementRate: 0.5, uncertainReviewed: 0, uncertainApproved: 0, raw: 70 },
};

const CONTRACT_MODELS = { live: 'claude-opus-5-5', audit: 'claude-sonnet-5-5', fallback: 'claude-sonnet-5-5' };
// ?env=1 simulates GHOSTLINE_MODEL_AUDIT being set as a Forge variable.
const ENV_MODELS = { live: null, audit: params.get('env') ? 'claude-haiku-5-5' : null };

function effectiveModels() {
  const pick = (mode) => {
    if (settings.models[mode]) return { model: settings.models[mode], source: 'settings' };
    if (ENV_MODELS[mode]) return { model: ENV_MODELS[mode], source: 'forge-variable' };
    return { model: CONTRACT_MODELS[mode], source: 'default' };
  };
  return { live: pick('live'), audit: pick('audit'), fallback: CONTRACT_MODELS.fallback };
}

function calibrationFor(key) {
  const c = CAL[key];
  const resetAt = settings.calibrationResets[key] || null;
  const passMin = settings.thresholds.passMinConfidence;
  if (scenario === 'sqldown') return { projectKey: key, error: 'Reviewer history is unavailable right now (SQL timeout).', passMinConfidence: passMin };
  if (!c || resetAt) return { projectKey: key, threshold: passMin, agreementRate: null, total: 0, calibrated: false, resetAt, passMinConfidence: passMin };
  const counts = { decided: c.decided, uncertainReviewed: c.uncertainReviewed, uncertainApproved: c.uncertainApproved };
  if (c.total < 3) return { projectKey: key, threshold: passMin, agreementRate: c.agreementRate, total: c.total, ...counts, calibrated: false, resetAt, passMinConfidence: passMin };
  return {
    projectKey: key,
    threshold: Math.min(99, Math.max(50, c.raw + passMin - 70)),
    agreementRate: c.agreementRate,
    total: c.total,
    ...counts,
    calibrated: true,
    resetAt,
    passMinConfidence: passMin,
  };
}

function validate(next) {
  const errors = [];
  for (const [k, [min, max]] of Object.entries(LIMITS)) {
    const v = next.thresholds[k];
    if (!Number.isInteger(v) || v < min || v > max) errors.push(`${k} must be a whole number between ${min} and ${max}.`);
  }
  if (next.thresholds.dhashIdentical > next.thresholds.dhashReused) errors.push('The "identical photo" hash distance must not exceed the "reused photo" distance.');
  if (!next.enforcement.allProjects && !next.enforcement.projects.length) errors.push('Choose at least one project to enforce, or enforce all projects.');
  if (!/^[^\s,]{1,255}$/.test(next.enforcement.exemptLabel || '')) errors.push('The exempt label must be 1-255 characters with no spaces or commas.');
  return errors;
}

const handlers = {
  getSettings: () => ({
    settings: clone(settings),
    defaults: DEFAULTS,
    limits: LIMITS,
    modelOptions: MODEL_OPTIONS,
    contractModels: CONTRACT_MODELS,
    envModels: ENV_MODELS,
    effectiveModels: effectiveModels(),
    apiKeyConfigured: scenario !== 'nokey',
  }),
  saveSettings: ({ settings: patch, expectedUpdatedAt }) => {
    // ?conflict=1: pretend another admin saved after this page loaded.
    if (params.get('conflict') || (expectedUpdatedAt !== undefined && (expectedUpdatedAt ?? null) !== (settings.updatedAt ?? null))) {
      return {
        error: 'Another admin saved Ghostline settings after you opened this page. Reload to see their changes, then apply yours again.',
        code: 'conflict',
      };
    }
    const next = { ...clone(settings), ...clone(patch), calibrationResets: settings.calibrationResets };
    next.thresholds = Object.fromEntries(Object.entries(next.thresholds).map(([k, v]) => [k, Number(v)]));
    const errors = validate(next);
    if (errors.length) return { error: errors.join(' '), code: 'invalid', errors };
    settings = { ...next, updatedAt: new Date().toISOString(), updatedBy: 'mock-admin' };
    return { ok: true, settings: clone(settings), effectiveModels: effectiveModels() };
  },
  testConnection: async () => {
    if (scenario === 'nokey') {
      return {
        ok: false,
        keyConfigured: false,
        checks: [],
        checkedAt: new Date().toISOString(),
        message: 'No Claude API key is set yet. The key is set by the publisher of this app. Contact Ghostline support at https://github.com/luvudeshi/ghostline/issues.',
      };
    }
    await sleep(500);
    const m = effectiveModels();
    const ids = [...new Set([m.live.model, m.audit.model, m.fallback])];
    const label = (id) => MODEL_OPTIONS.find((o) => o.id === id)?.label || id;
    return {
      ok: true,
      keyConfigured: true,
      checkedAt: new Date().toISOString(),
      message: 'Connected to Claude.',
      checks: ids.map((id) => ({
        model: id,
        ok: true,
        status: 200,
        latencyMs: 180 + Math.round(Math.random() * 220),
        displayName: label(id),
        roles: [id === m.live.model && 'live', id === m.audit.model && 'audit', id === m.fallback && 'fallback'].filter(Boolean),
        message: 'Reachable',
      })),
    };
  },
  getUsage: () => {
    const now = new Date();
    const month = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
    const prevD = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
    const prev = `${prevD.getUTCFullYear()}-${String(prevD.getUTCMonth() + 1).padStart(2, '0')}`;
    // The spend guard's running total (src/pipeline/budget.js budgetStatus) against the saved budget.
    const budget = (spentUsd) => {
      const budgetUsd = settings.thresholds.monthlyBudgetUsd || 0;
      const fraction = budgetUsd ? Math.round((spentUsd / budgetUsd) * 1000) / 1000 : null;
      return { month, budgetUsd, spentUsd, fraction, warn: fraction != null && fraction >= 0.8, paused: fraction != null && fraction >= 1 };
    };
    if (scenario === 'fresh') {
      const empty = (mo) => ({ month: mo, verifications: 0, auditItems: 0, calls: 0, avgLatencyMs: null, inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0, costPerVerificationUsd: null, byModel: [], updatedAt: null });
      return { current: empty(month), previous: empty(prev), budget: budget(0) };
    }
    const spent = scenario === 'budget' ? 34.2 : 19.68;
    return {
      budget: budget(spent),
      current: {
        month,
        verifications: 128,
        auditItems: 42,
        calls: 471,
        avgLatencyMs: 23800,
        inputTokens: 2_910_000,
        outputTokens: 402_000,
        estimatedCostUsd: spent,
        costPerVerificationUsd: 0.154,
        byModel: [
          { model: 'claude-opus-5-5', calls: 402, inputTokens: 2_500_000, outputTokens: 350_000, costUsd: 17.0 },
          { model: 'claude-sonnet-5-5', calls: 69, inputTokens: 410_000, outputTokens: 52_000, costUsd: 1.34 },
        ],
        updatedAt: new Date().toISOString(),
      },
      previous: { month: prev, verifications: 94, calls: 350, avgLatencyMs: 26100, inputTokens: 2_100_000, outputTokens: 300_000, estimatedCostUsd: 14.4, costPerVerificationUsd: 0.153, byModel: [], updatedAt: null },
    };
  },
  listProjects: () => PROJECTS,
  getCalibrations: ({ projectKeys = [] }) => ({ calibrations: projectKeys.map(calibrationFor), passMinConfidence: settings.thresholds.passMinConfidence }),
  resetCalibration: ({ projectKey }) => {
    const at = new Date().toISOString();
    settings.calibrationResets = { ...settings.calibrationResets, [projectKey]: at };
    return { ok: true, projectKey, resetAt: at, calibration: calibrationFor(projectKey) };
  },
  getSetupStatus: () => ({
    checkedAt: new Date().toISOString(),
    items: {
      apiKey: { ok: scenario !== 'nokey' },
      validator:
        scenario === 'fresh'
          ? { ok: false, draftOnly: false, workflows: [] }
          : { ok: true, workflows: [{ name: 'FAC: Facilities workflow', draft: false, transitions: ['Done'], rules: 1 }] },
      sampleData: scenario === 'fresh' ? { ok: false, seeded: false, hasVerifications: false } : { ok: true, seeded: true, hasVerifications: true },
      mcp: { ok: null, manual: true },
    },
  }),
};

export async function invoke(name, payload = {}) {
  await delay();
  if (scenario === 'forbidden') return { error: 'Only Jira administrators can view or change Ghostline settings.', code: 'forbidden' };
  if (scenario === 'broken' && name !== 'getSettings') return { error: `Mock failure in ${name}.` };
  const fn = handlers[name];
  if (!fn) return { error: `Unknown resolver ${name}` };
  return fn(payload);
}

export const view = {
  theme: { enable: async () => {} },
  // ?scenario=getstarted, or &module=getstarted with any scenario, opens the Get started module (manifest useAsGetStarted).
  getContext: async () => ({
    moduleKey: scenario === 'getstarted' || params.get('module') === 'getstarted' ? 'ghostline-get-started' : 'ghostline-admin',
    extension: {},
  }),
};

export const router = {
  open: async (url) => {
    window.open(typeof url === 'string' ? url : '#', '_blank', 'noopener');
  },
  // Logged on window.__routerCalls so a browser check can read what the page asked Jira to open.
  navigate: async (target) => {
    (window.__routerCalls ||= []).push(target);
    console.info('[mock router.navigate]', JSON.stringify(target));
  },
};

export function showFlag(opts) {
  console.info('[mock flag]', opts?.type, opts?.title);
  throw new Error('flags unavailable in mock'); // falls back to in-page toasts
}
