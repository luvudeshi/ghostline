// Admin settings page resolver (jira:adminPage "Ghostline settings").
// Every handler first checks that the calling user is a Jira administrator (ADMINISTER global
// permission) — admin pages are only listed for admins, but resolvers are callable by anyone who can
// load the iframe, so the check is enforced server-side. Handlers never throw to the UI: errors
// become `{ error }` (plus `errors: string[]` for validation failures).
import ResolverModule from '@forge/resolver';
import api, { route, fetch } from '@forge/api';
import { MODELS } from '../contracts.js';
import {
  getSettings,
  saveSettings,
  resetProjectCalibration,
  getUsage,
  MODEL_OPTIONS,
  DEFAULT_SETTINGS,
  LIMITS,
  SettingsValidationError,
} from '../settings.js';
import { effectiveCalibration } from '../settingsCalibration.js';
import { searchJql } from '../pipeline/jira.js';
import { budgetStatus } from '../pipeline/budget.js';

export const ANTHROPIC_MODELS_URL = 'https://api.anthropic.com/v1/models';
const ANTHROPIC_VERSION = '2023-06-01';
const CONNECTION_TIMEOUT_MS = 8000;
const MAX_CALIBRATION_PROJECTS = 30;
/**
 * Labels that mark sample work items: the in-app installer (src/resolvers/sampleData.js SAMPLE_LABEL)
 * and the CLI seeder (scripts/seed-demo.mjs). Kept as literals so this resolver does not pull the
 * installer's dependencies into the admin bundle; test/admin.test.js guards against drift.
 */
export const SAMPLE_DATA_LABELS = ['ghostline-sample', 'ghostline-seed'];
export const SAMPLE_DATA_JQL = `labels in (${SAMPLE_DATA_LABELS.map((l) => `"${l}"`).join(', ')})`;
const PROJECT_KEY_RE = /^[A-Z][A-Z0-9_]{0,31}$/;

export class AdminError extends Error {
  constructor(message, { code = 'error', errors } = {}) {
    super(message);
    this.code = code;
    if (errors) this.errors = errors;
  }
}

// ---------------------------------------------------------------------------------------------
// Admin check
// ---------------------------------------------------------------------------------------------

/** True when the calling user holds the global ADMINISTER permission (Jira admin). */
export async function isJiraAdmin() {
  const params = new URLSearchParams({ permissions: 'ADMINISTER' });
  const res = await api.asUser().requestJira(route`/rest/api/3/mypermissions?${params}`, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) return false;
  const body = await res.json().catch(() => null);
  return body?.permissions?.ADMINISTER?.havePermission === true;
}

/**
 * Forge's "the user has not granted access yet" error. It must leave the resolver as a throw: the
 * platform answers it with the "Allow access" consent screen. Swallowed into `{ error }` (or a
 * forbidden result) it would lock a real admin out with no way to consent.
 */
export function isConsentError(err) {
  return Boolean(err) && (err.name === 'NeedsAuthenticationError' || err.name === 'NEEDS_AUTHENTICATION_ERR' || err.code === 'NEEDS_AUTHENTICATION_ERR');
}

/**
 * Wraps a handler: admin check first, then the handler; any error becomes `{ error }`, except Forge's
 * consent error, which is rethrown so the user is asked to allow access.
 * Non-admins get `{ error, code: 'forbidden' }` so the UI can show a friendly screen.
 */
export const adminOnly = (name, fn) => async (req) => {
  try {
    let admin = false;
    try {
      admin = await isJiraAdmin();
    } catch (e) {
      if (isConsentError(e)) throw e;
      console.warn(`[ghostline] admin check failed: ${e?.message || e}`);
    }
    if (!admin) {
      return { error: 'Only Jira administrators can view or change Ghostline settings.', code: 'forbidden' };
    }
    return await fn(req);
  } catch (err) {
    if (isConsentError(err)) throw err;
    console.error(`[ghostline] admin resolver ${name} failed:`, err);
    const out = { error: err?.message ? String(err.message) : "Ghostline couldn't finish that. Try again in a moment." };
    if (err instanceof SettingsValidationError) {
      out.code = 'invalid';
      out.errors = err.errors;
      out.error = err.errors.join(' ');
    } else if (err?.code) out.code = err.code;
    return out;
  }
};

// ---------------------------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------------------------

/** Forge variable overrides, so the UI can explain precedence (settings > variable > default). */
export function envModels(env = process.env) {
  const clean = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  return { live: clean(env.GHOSTLINE_MODEL_LIVE), audit: clean(env.GHOSTLINE_MODEL_AUDIT) };
}

export function apiKeyConfigured(env = process.env) {
  return typeof env.ANTHROPIC_API_KEY === 'string' && env.ANTHROPIC_API_KEY.trim().length > 0;
}

/**
 * Models the pipeline will actually use given the stored settings. Mirrors settings.js modelForMode:
 * only a model explicitly chosen on the admin page (non-null) overrides the Forge variable.
 */
export function effectiveModels(settings, env = process.env) {
  const ev = envModels(env);
  const known = new Set(MODEL_OPTIONS.map((o) => o.id));
  const pick = (mode, def) => {
    const chosen = settings?.models?.[mode];
    if (chosen != null && known.has(chosen)) return { model: chosen, source: 'settings' };
    if (ev[mode]) return { model: ev[mode], source: 'forge-variable' };
    return { model: def, source: 'default' };
  };
  return { live: pick('live', MODELS.LIVE), audit: pick('audit', MODELS.AUDIT), fallback: MODELS.FALLBACK };
}

/** Pure: summary of the workflow transition rule configurations that contain our validator. */
export function summarizeValidatorRules(pages) {
  const workflows = [];
  for (const page of pages || []) {
    for (const wf of page?.values || []) {
      const validators = (wf?.validators || []).filter(Boolean);
      if (!validators.length) continue;
      workflows.push({
        name: wf?.workflowId?.name || 'Unnamed workflow',
        draft: Boolean(wf?.workflowId?.draft),
        transitions: [...new Set(validators.map((v) => v?.transition?.name).filter(Boolean))],
        rules: validators.length,
      });
    }
  }
  const published = workflows.filter((w) => !w.draft);
  return { added: published.length > 0, draftOnly: !published.length && workflows.length > 0, workflows };
}

function friendlyAnthropicError(status, detail) {
  if (status === 401) return "The API key was rejected (401). The key is set by the publisher of this app; contact Ghostline support at https://github.com/luvudeshi/ghostline/issues.";
  if (status === 403) return "The API key isn't allowed to use this model (403). Use a key with access to it, or select another model.";
  if (status === 404) return "This model isn't available to this API key (404). Select another model.";
  if (status === 429) return 'Anthropic is limiting requests for this key right now (429). The key works. Try again in a minute.';
  if (status >= 500) return `The Anthropic API is having trouble (HTTP ${status}). Try again shortly.`;
  return `Anthropic gave an unexpected answer (HTTP ${status})${detail ? `: ${detail}` : ''}. Try again shortly.`;
}

// ---------------------------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------------------------

export async function handleGetSettings() {
  const settings = await getSettings({ fresh: true });
  return {
    settings,
    defaults: DEFAULT_SETTINGS,
    limits: LIMITS,
    modelOptions: MODEL_OPTIONS,
    contractModels: { live: MODELS.LIVE, audit: MODELS.AUDIT, fallback: MODELS.FALLBACK },
    envModels: envModels(),
    effectiveModels: effectiveModels(settings),
    apiKeyConfigured: apiKeyConfigured(),
  };
}

export async function handleSaveSettings(req) {
  const patch = req?.payload?.settings ?? req?.payload ?? {};
  // The page sends the updatedAt it loaded; a different stored value means another admin saved since.
  const expected = req?.payload && Object.prototype.hasOwnProperty.call(req.payload, 'expectedUpdatedAt') ? req.payload.expectedUpdatedAt ?? null : undefined;
  const settings = await saveSettings(patch, { accountId: req?.context?.accountId ?? null, expectedUpdatedAt: expected });
  return { ok: true, settings, effectiveModels: effectiveModels(settings) };
}

async function checkModel(model) {
  const started = Date.now();
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), CONNECTION_TIMEOUT_MS) : null;
  try {
    const res = await fetch(`${ANTHROPIC_MODELS_URL}/${encodeURIComponent(model)}`, {
      method: 'GET',
      headers: { 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': ANTHROPIC_VERSION },
      ...(controller ? { signal: controller.signal } : {}),
    });
    const latencyMs = Date.now() - started;
    if (!res.ok) {
      let detail = '';
      try {
        const j = await res.json();
        detail = j?.error?.message ? String(j.error.message).slice(0, 160) : '';
      } catch {
        /* ignore */
      }
      return { model, ok: false, status: res.status, latencyMs, message: friendlyAnthropicError(res.status, detail) };
    }
    const body = await res.json().catch(() => ({}));
    return { model, ok: true, status: res.status, latencyMs, displayName: body?.display_name || model, message: 'Reachable' };
  } catch (e) {
    const aborted = e?.name === 'AbortError';
    return {
      model,
      ok: false,
      status: null,
      latencyMs: Date.now() - started,
      message: aborted ? `No answer within ${CONNECTION_TIMEOUT_MS / 1000} seconds. Try again.` : `Ghostline couldn't reach Anthropic (${e?.message || e}). Try again.`,
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Checks the Anthropic connection without spending tokens: GET /v1/models/{id} for each model the
 * pipeline will use. Validates the key, model access and latency from Forge to api.anthropic.com.
 */
export async function handleTestConnection() {
  const checkedAt = new Date().toISOString();
  if (!apiKeyConfigured()) {
    return {
      ok: false,
      keyConfigured: false,
      checkedAt,
      checks: [],
      message: 'No Claude API key is set yet. The key is set by the publisher of this app. Contact Ghostline support at https://github.com/luvudeshi/ghostline/issues. Until then Ghostline still runs its photo checks, and every result goes to a reviewer.',
    };
  }
  const settings = await getSettings({ fresh: true });
  const models = effectiveModels(settings);
  const ids = [...new Set([models.live.model, models.audit.model, models.fallback].filter(Boolean))];
  const checks = await Promise.all(ids.map(checkModel));
  const roles = (id) => [id === models.live.model && 'live', id === models.audit.model && 'audit', id === models.fallback && 'fallback'].filter(Boolean);
  const withRoles = checks.map((c) => ({ ...c, roles: roles(c.model) }));
  const primaryOk = withRoles.filter((c) => c.roles.includes('live') || c.roles.includes('audit')).every((c) => c.ok);
  const auth = withRoles.find((c) => c.status === 401);
  return {
    ok: primaryOk,
    keyConfigured: true,
    checkedAt,
    checks: withRoles,
    message: auth ? auth.message : primaryOk ? 'Connected to Claude.' : "Some models couldn't be reached. The rows below say which.",
  };
}

/** Usage counters plus `budget`: this month's spend against the site's monthly AI budget (never throws). */
export async function handleGetUsage() {
  const [usage, budget] = await Promise.all([getUsage(), budgetStatus()]);
  return { ...usage, budget };
}

export async function handleListProjects() {
  const projects = [];
  let startAt = 0;
  for (let page = 0; page < 10; page++) {
    const params = new URLSearchParams({ startAt: String(startAt), maxResults: '50', orderBy: 'name' });
    const res = await api.asUser().requestJira(route`/rest/api/3/project/search?${params}`, {
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) throw new AdminError(`Jira didn't return the project list (HTTP ${res.status}). Try again in a moment.`);
    const body = await res.json();
    const values = body?.values ?? [];
    projects.push(...values.map((p) => ({ key: p.key, name: p.name, style: p.style ?? null })));
    if (body?.isLast !== false || values.length === 0) break;
    startAt += values.length;
  }
  return projects;
}

/** Effective (settings-aware) calibration for up to 30 projects. */
export async function handleGetCalibrations(req) {
  const requested = Array.isArray(req?.payload?.projectKeys) ? req.payload.projectKeys : [];
  const keys = [...new Set(requested.map((k) => String(k || '').toUpperCase()).filter((k) => PROJECT_KEY_RE.test(k)))].slice(
    0,
    MAX_CALIBRATION_PROJECTS,
  );
  const settings = await getSettings({ fresh: true });
  const out = [];
  // Small concurrency: each one is a SQL query with a 5s budget.
  for (let i = 0; i < keys.length; i += 5) {
    const batch = await Promise.all(
      keys.slice(i, i + 5).map(async (projectKey) => {
        try {
          const cal = await effectiveCalibration(projectKey, { settings });
          // Unreadable reviewer history is an error row, not a healthy "no decisions yet" project.
          if (cal.unavailable) return { projectKey, error: cal.error, passMinConfidence: cal.passMinConfidence };
          const { exemplars, decisions, ...rest } = cal;
          return { projectKey, ...rest };
        } catch (e) {
          return { projectKey, error: e?.message || "Ghostline couldn't read this project's reviewer decisions. Try again in a moment." };
        }
      }),
    );
    out.push(...batch);
  }
  return { calibrations: out, passMinConfidence: settings.thresholds.passMinConfidence };
}

export async function handleResetCalibration(req) {
  const result = await resetProjectCalibration(req?.payload?.projectKey, { accountId: req?.context?.accountId ?? null });
  const cal = await effectiveCalibration(result.projectKey).catch(() => null);
  const calibration = cal ? (({ exemplars, decisions, ...rest }) => rest)(cal) : null;
  return { ok: true, ...result, calibration };
}

/** Setup checklist: API key, validator in a published workflow, sample data, MCP (manual). */
export async function handleGetSetupStatus() {
  const items = {};
  items.apiKey = { ok: apiKeyConfigured() };

  try {
    const pages = [];
    let startAt = 0;
    for (let page = 0; page < 5; page++) {
      const params = new URLSearchParams({ types: 'validator', expand: 'transition', maxResults: '50', startAt: String(startAt) });
      const res = await api.asApp().requestJira(route`/rest/api/3/workflow/rule/config?${params}`, {
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      pages.push(body);
      const n = body?.values?.length ?? 0;
      if (body?.isLast !== false || n === 0) break;
      startAt += n;
    }
    const s = summarizeValidatorRules(pages);
    items.validator = { ok: s.added, draftOnly: s.draftOnly, workflows: s.workflows };
  } catch (e) {
    items.validator = { ok: null, error: `Ghostline couldn't read the workflow rules (${e?.message || e}).` };
  }

  try {
    // A JQL/permission failure must read as "could not check" (ok:null), never as a false "to do".
    // One search finding work items is enough for "done" even when the other one failed.
    const [seededR, verifiedR] = await Promise.allSettled([
      searchJql(SAMPLE_DATA_JQL, ['summary'], 1),
      searchJql('ghostlineStatus IS NOT EMPTY', ['summary'], 1),
    ]);
    const found = (r) => r.status === 'fulfilled' && Array.isArray(r.value) && r.value.length > 0;
    const failed = [seededR, verifiedR].find((r) => r.status === 'rejected');
    const seeded = found(seededR);
    const hasVerifications = found(verifiedR);
    if (seeded || hasVerifications) items.sampleData = { ok: true, seeded, hasVerifications };
    else if (failed) throw failed.reason;
    else items.sampleData = { ok: false, seeded: false, hasVerifications: false };
  } catch (e) {
    items.sampleData = { ok: null, error: `Ghostline couldn't search work items (${e?.message || e}).` };
  }

  // MCP tool enablement lives in Atlassian Administration; there is no API for apps to read it.
  items.mcp = { ok: null, manual: true };
  return { items, checkedAt: new Date().toISOString() };
}

// @forge/resolver is CommonJS: native Node ESM sees `{ default: Resolver }`, bundlers see the class.
const Resolver = ResolverModule.default ?? ResolverModule;
const resolver = new Resolver();
resolver.define('getSettings', adminOnly('getSettings', handleGetSettings));
resolver.define('saveSettings', adminOnly('saveSettings', handleSaveSettings));
resolver.define('testConnection', adminOnly('testConnection', handleTestConnection));
resolver.define('getUsage', adminOnly('getUsage', handleGetUsage));
resolver.define('listProjects', adminOnly('listProjects', handleListProjects));
resolver.define('getCalibrations', adminOnly('getCalibrations', handleGetCalibrations));
resolver.define('resetCalibration', adminOnly('resetCalibration', handleResetCalibration));
resolver.define('getSetupStatus', adminOnly('getSetupStatus', handleGetSetupStatus));

export const adminResolver = resolver.getDefinitions();
