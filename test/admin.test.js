import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => ({
  kv: new Map(),
  requestJira: vi.fn(),
  appRequestJira: vi.fn(),
  fetch: vi.fn(),
  recentReviews: vi.fn(async () => []),
  searchJql: vi.fn(async () => []),
}));

vi.mock('@forge/kvs', () => {
  // Prefix query with real paging semantics (sorted keys, limit, opaque cursor).
  const query = () => {
    const q = { prefix: '', limit: 10, start: 0 };
    const b = {
      where: (_p, cond) => ((q.prefix = cond.value), b),
      limit: (n) => ((q.limit = n), b),
      cursor: (c) => ((q.start = Number(c)), b),
      getMany: async () => {
        const keys = [...m.kv.keys()].filter((k) => k.startsWith(q.prefix)).sort();
        const page = keys.slice(q.start, q.start + q.limit);
        const next = q.start + q.limit < keys.length ? String(q.start + q.limit) : undefined;
        return { results: page.map((key) => ({ key, value: m.kv.get(key) })), ...(next ? { nextCursor: next } : {}) };
      },
    };
    return b;
  };
  const kvs = {
    get: async (k) => m.kv.get(k),
    set: async (k, v) => void m.kv.set(k, JSON.parse(JSON.stringify(v))),
    delete: async (k) => void m.kv.delete(k),
    query,
  };
  return { kvs, default: kvs, WhereConditions: { beginsWith: (value) => ({ condition: 'BEGINS_WITH', value }) } };
});
vi.mock('@forge/api', () => {
  const route = (strings, ...vals) => ({
    value: strings.reduce((acc, s, i) => acc + s + (i < vals.length ? (vals[i] instanceof URLSearchParams ? vals[i].toString() : encodeURIComponent(vals[i])) : ''), ''),
  });
  const api = { asUser: () => ({ requestJira: m.requestJira }), asApp: () => ({ requestJira: m.appRequestJira }) };
  return { default: api, route, fetch: m.fetch };
});
vi.mock('../src/store/sql.js', async () => {
  // Real pure calibration rule, mocked I/O.
  const isAgreement = ({ modelVerdict, decision }) => (decision === 'approve' && modelVerdict === 'pass') || (decision === 'reject' && modelVerdict === 'fail');
  const computeCalibration = (decisions = []) => {
    const total = decisions.length;
    if (!total) return { threshold: 70, agreementRate: null, total: 0 };
    const agreementRate = Math.round((decisions.filter(isAgreement).length / total) * 1000) / 1000;
    if (total < 3) return { threshold: 70, agreementRate, total };
    return { threshold: Math.round(Math.min(90, Math.max(55, 70 + (0.8 - agreementRate) * 50))), agreementRate, total };
  };
  return { recentReviews: m.recentReviews, computeCalibration };
});
vi.mock('../src/pipeline/jira.js', () => ({ searchJql: m.searchJql }));

import {
  DEFAULT_SETTINGS,
  normalizeSettings,
  withDefaults,
  getSettings,
  saveSettings,
  resetProjectCalibration,
  isEnforcedFor,
  applyGatePolicy,
  modelForMode,
  forensicThresholds,
  applyThresholdSettings,
  addUsage,
  costOf,
  incrementUsage,
  withUsageScope,
  mergeUsage,
  recurrenceMaxDistance,
  getCalibrationReset,
  SettingsConflictError,
  summarizeUsage,
  getUsage,
  monthKey,
  SettingsValidationError,
  _resetSettingsMemo,
} from '../src/settings.js';
import { decisionsSince, effectiveCalibration } from '../src/settingsCalibration.js';
import {
  isJiraAdmin,
  adminOnly,
  adminResolver,
  handleTestConnection,
  handleGetCalibrations,
  handleGetSetupStatus,
  handleSaveSettings,
  SAMPLE_DATA_JQL,
  effectiveModels,
  summarizeValidatorRules,
} from '../src/resolvers/admin.js';

const ok = (body, status = 200) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) });
const asAdmin = (yes = true) => m.requestJira.mockImplementation(async (r) => {
  if (String(r.value).includes('mypermissions')) return ok({ permissions: { ADMINISTER: { havePermission: yes } } });
  if (String(r.value).includes('project/search')) return ok({ values: [{ key: 'FAC', name: 'Facilities' }], isLast: true });
  return ok({});
});

beforeEach(() => {
  m.kv.clear();
  _resetSettingsMemo();
  vi.clearAllMocks();
  m.recentReviews.mockResolvedValue([]);
  m.searchJql.mockResolvedValue([]);
  delete process.env.GHOSTLINE_MODEL_LIVE;
  delete process.env.GHOSTLINE_MODEL_AUDIT;
  process.env.ANTHROPIC_API_KEY = 'test-key';
});

describe('settings defaults and validation', () => {
  it('defaults mirror contracts thresholds and models', () => {
    const s = withDefaults(null);
    expect(s.thresholds.passMinConfidence).toBe(70);
    expect(s.thresholds.dhashIdentical).toBe(4);
    // null = not chosen on the admin page: Forge variable or contracts default applies.
    expect(s.models).toEqual({ live: null, audit: null });
    expect(s.enforcement).toMatchObject({ allProjects: true, uncertainPolicy: 'block', exemptLabel: 'ghostline-exempt' });
  });

  it('merges partial stored data and ignores garbage on read', () => {
    const s = withDefaults({ thresholds: { passMinConfidence: 82, dhashReused: 'lots' }, models: { live: 'gpt-x' }, enforcement: 7 });
    expect(s.thresholds.passMinConfidence).toBe(82);
    expect(s.thresholds.dhashReused).toBe(8);
    expect(s.models.live).toBeNull();
    expect(s.enforcement.allProjects).toBe(true);
    expect(withDefaults({ models: { live: 'claude-haiku-5-5', audit: null } }).models).toEqual({ live: 'claude-haiku-5-5', audit: null });
  });

  it('collects every validation error in strict mode', () => {
    const { errors } = normalizeSettings({
      enforcement: { allProjects: false, projects: ['fac', 'bad key!'], uncertainPolicy: 'maybe', exemptLabel: 'has space' },
      thresholds: { passMinConfidence: 120, dhashIdentical: 10, dhashReused: 6 },
      models: { live: 'claude-haiku-5-5', audit: 'nope' },
    });
    expect(errors.join(' ')).toMatch(/Invalid project key/);
    expect(errors.join(' ')).toMatch(/uncertainPolicy/);
    expect(errors.join(' ')).toMatch(/exempt label/);
    expect(errors.join(' ')).toMatch(/passMinConfidence/);
    expect(errors.join(' ')).toMatch(/identical/);
    expect(errors.join(' ')).toMatch(/Unknown audit model/);
  });

  it('requires at least one project when not enforcing all', () => {
    const { errors } = normalizeSettings({ enforcement: { allProjects: false, projects: [] } });
    expect(errors[0]).toMatch(/at least one project/);
  });

  it('normalises project keys to upper case and dedupes', () => {
    const { settings, errors } = normalizeSettings({ enforcement: { allProjects: false, projects: ['fac', 'FAC', 'ops'] } });
    expect(errors).toEqual([]);
    expect(settings.enforcement.projects).toEqual(['FAC', 'OPS']);
  });

  it('saveSettings persists, stamps and rejects invalid patches', async () => {
    const saved = await saveSettings({ thresholds: { passMinConfidence: 80 }, models: { live: 'claude-sonnet-5-5' } }, { accountId: 'acc-1' });
    expect(saved.thresholds.passMinConfidence).toBe(80);
    expect(saved.updatedBy).toBe('acc-1');
    expect(m.kv.get('settings:v1').models.live).toBe('claude-sonnet-5-5');
    await expect(saveSettings({ thresholds: { passMinConfidence: 10 } })).rejects.toBeInstanceOf(SettingsValidationError);
    expect(m.kv.get('settings:v1').thresholds.passMinConfidence).toBe(80);
    // calibrationResets cannot be written through saveSettings
    const again = await saveSettings({ calibrationResets: { FAC: '2020-01-01T00:00:00Z' } });
    expect(again.calibrationResets).toEqual({});
  });

  it('getSettings falls back to defaults when KVS throws', async () => {
    const { kvs } = await import('@forge/kvs');
    const spy = vi.spyOn(kvs, 'get').mockRejectedValueOnce(new Error('down'));
    const s = await getSettings({ fresh: true });
    expect(s).toEqual(JSON.parse(JSON.stringify(DEFAULT_SETTINGS)));
    spy.mockRestore();
  });
});

describe('settings helpers used by the pipeline', () => {
  it('isEnforcedFor', () => {
    expect(isEnforcedFor(withDefaults(null), 'FAC')).toBe(true);
    const s = withDefaults({ enforcement: { allProjects: false, projects: ['FAC'] } });
    expect(isEnforcedFor(s, 'FAC')).toBe(true);
    expect(isEnforcedFor(s, 'ops')).toBe(false);
    expect(isEnforcedFor(s, null)).toBe(true);
  });

  it('modelForMode: saved settings > Forge variable > default', async () => {
    process.env.GHOSTLINE_MODEL_LIVE = 'claude-env-model';
    const envFallback = (mode) => (mode === 'audit' ? 'claude-sonnet-5-5' : process.env.GHOSTLINE_MODEL_LIVE);
    expect(await modelForMode('live', envFallback)).toBe('claude-env-model');
    await saveSettings({ models: { live: 'claude-haiku-5-5' } });
    expect(await modelForMode('live', envFallback)).toBe('claude-haiku-5-5');
    expect(await modelForMode('audit')).toBe('claude-sonnet-5-5');
    // Back to "Use Forge variable / Ghostline default".
    await saveSettings({ models: { live: null } });
    expect(await modelForMode('live', envFallback)).toBe('claude-env-model');
  });

  it('modelForMode: saving an unrelated setting keeps the Forge variable model', async () => {
    process.env.GHOSTLINE_MODEL_LIVE = 'claude-env-model';
    process.env.GHOSTLINE_MODEL_AUDIT = 'claude-env-audit';
    const envFallback = (mode) => (mode === 'audit' ? process.env.GHOSTLINE_MODEL_AUDIT : process.env.GHOSTLINE_MODEL_LIVE);
    // What the admin page sends when only the exempt label changed (draft built from loaded settings).
    const loaded = await getSettings({ fresh: true });
    await saveSettings({ enforcement: { ...loaded.enforcement, exemptLabel: 'storm-damage' }, thresholds: loaded.thresholds, models: loaded.models });
    _resetSettingsMemo();
    expect(await modelForMode('live', envFallback)).toBe('claude-env-model');
    expect(await modelForMode('audit', envFallback)).toBe('claude-env-audit');
    const eff = effectiveModels(await getSettings({ fresh: true }));
    expect(eff.live).toEqual({ model: 'claude-env-model', source: 'forge-variable' });
    expect(eff.audit).toEqual({ model: 'claude-env-audit', source: 'forge-variable' });
  });

  it('recurrenceMaxDistance returns the saved admin value', async () => {
    expect(await recurrenceMaxDistance()).toBe(18);
    await saveSettings({ thresholds: { dhashRecurrence: 9 } });
    expect(await recurrenceMaxDistance()).toBe(9);
  });

  it('forensicThresholds maps to the contracts shape', () => {
    const t = forensicThresholds(withDefaults({ thresholds: { dhashIdentical: 2, dhashReused: 6 } }));
    expect(t).toMatchObject({ DHASH_IDENTICAL: 2, DHASH_REUSED: 6, DHASH_RECURRENCE_CANDIDATE: 18, GPS_MAX_METERS: 75 });
  });

  it('applyThresholdSettings uses the admin minimum until calibrated, then shifts', () => {
    const s = withDefaults({ thresholds: { passMinConfidence: 80 } });
    expect(applyThresholdSettings({ threshold: 70, total: 1 }, s).threshold).toBe(80);
    expect(applyThresholdSettings({ threshold: 75, total: 10 }, s)).toMatchObject({ threshold: 85, calibrated: true });
    expect(applyThresholdSettings({ threshold: 90, total: 10 }, withDefaults({ thresholds: { passMinConfidence: 99 } })).threshold).toBe(99);
  });

  it('calibration ignores decisions before a reset', async () => {
    const old = { modelVerdict: 'pass', decision: 'reject', at: '2026-01-01T00:00:00.000Z' };
    const recent = { modelVerdict: 'pass', decision: 'approve', at: '2099-01-01T00:00:00.000Z' };
    expect(decisionsSince([old, recent], '2026-06-01T00:00:00Z')).toEqual([recent]);
    m.recentReviews.mockResolvedValue([recent, old, old, old]);
    const before = await effectiveCalibration('FAC');
    expect(before.total).toBe(4);
    expect(before.calibrated).toBe(true);
    await resetProjectCalibration('fac');
    const after = await effectiveCalibration('FAC');
    expect(after.total).toBe(1);
    expect(after.threshold).toBe(70);
    expect(after.resetAt).toBeTruthy();
  });

  it('a calibration reset lives in its own key and survives a settings save made from an older page', async () => {
    const loaded = await getSettings({ fresh: true }); // admin A opens the page
    const { resetAt } = await resetProjectCalibration('FAC'); // admin B resets FAC
    expect(m.kv.get('calibrationReset:FAC')).toMatchObject({ at: resetAt });
    expect(m.kv.get('settings:v1')).toBeUndefined(); // a reset is not a settings change
    await saveSettings({ thresholds: { ...loaded.thresholds, passMinConfidence: 81 } }, { expectedUpdatedAt: loaded.updatedAt });
    expect(await getCalibrationReset('FAC', await getSettings({ fresh: true }))).toBe(resetAt);
    // The later of the legacy in-document value and the own key wins.
    expect(await getCalibrationReset('FAC', { calibrationResets: { FAC: '2099-01-01T00:00:00.000Z' } })).toBe('2099-01-01T00:00:00.000Z');
  });

  it('saveSettings rejects a save based on stale settings (conflict)', async () => {
    const first = await saveSettings({ thresholds: { passMinConfidence: 75 } }, { expectedUpdatedAt: null });
    await expect(saveSettings({ thresholds: { passMinConfidence: 90 } }, { expectedUpdatedAt: null })).rejects.toBeInstanceOf(SettingsConflictError);
    expect(m.kv.get('settings:v1').thresholds.passMinConfidence).toBe(75);
    const ok2 = await saveSettings({ thresholds: { passMinConfidence: 90 } }, { expectedUpdatedAt: first.updatedAt });
    expect(ok2.thresholds.passMinConfidence).toBe(90);
  });
});

describe('workflow gate policy', () => {
  const block = { result: false, errorMessage: 'blocked' };
  it('never changes an allow and keeps blocks when settings are unavailable', () => {
    expect(applyGatePolicy({ result: true }, { settings: null })).toEqual({ result: true });
    expect(applyGatePolicy(block, { settings: null, issueKey: 'FAC-1' })).toBe(block);
    expect(applyGatePolicy(block, { settings: withDefaults(null), issueKey: 'FAC-1' })).toBe(block);
  });
  it('allows projects that are not enforced (derived from the issue key)', () => {
    const s = withDefaults({ enforcement: { allProjects: false, projects: ['FAC'] } });
    expect(applyGatePolicy(block, { settings: s, issueKey: 'OPS-9' })).toEqual({ result: true });
    expect(applyGatePolicy(block, { settings: s, issueKey: 'FAC-9' })).toBe(block);
  });
  it('honours a custom exempt label', () => {
    const s = withDefaults({ enforcement: { exemptLabel: 'no-photo-needed' } });
    expect(applyGatePolicy(block, { settings: s, issueKey: 'FAC-1', labels: ['no-photo-needed'] })).toEqual({ result: true });
  });
  it('uncertain verdicts pass only with the allow policy', () => {
    const state = { status: 'uncertain' };
    expect(applyGatePolicy(block, { settings: withDefaults(null), issueKey: 'FAC-1', state })).toBe(block);
    const allow = withDefaults({ enforcement: { uncertainPolicy: 'allow' } });
    expect(applyGatePolicy(block, { settings: allow, issueKey: 'FAC-1', state })).toEqual({ result: true });
    expect(applyGatePolicy(block, { settings: allow, issueKey: 'FAC-1', state: { status: 'fail' } })).toBe(block);
  });
});

describe('usage counters', () => {
  it('costOf prices tokens per model', () => {
    expect(costOf('claude-opus-5-5', { input_tokens: 1_000_000, output_tokens: 0 })).toBeCloseTo(4);
    expect(costOf('claude-sonnet-5-5', { input_tokens: 0, output_tokens: 1_000_000 })).toBeCloseTo(10);
    expect(costOf('claude-haiku-5-5', { input_tokens: 1_000_000, output_tokens: 1_000_000 })).toBeCloseTo(0.6);
  });

  it('addUsage folds events and summarizeUsage averages latency', () => {
    let r = addUsage(null, { model: 'claude-opus-5-5', calls: 1, usage: { input_tokens: 2000, output_tokens: 500 } });
    r = addUsage(r, { verifications: 1, latencyMs: 4000 });
    r = addUsage(r, { verifications: 1, latencyMs: 6000 });
    const s = summarizeUsage(r);
    expect(s).toMatchObject({ verifications: 2, calls: 1, avgLatencyMs: 5000, inputTokens: 2000, outputTokens: 500 });
    expect(s.byModel[0]).toMatchObject({ model: 'claude-opus-5-5', calls: 1 });
    expect(s.estimatedCostUsd).toBeCloseTo(0.02, 2);
  });

  it('incrementUsage writes its own shard outside a job, getUsage sums shards + legacy key, never throws', async () => {
    await incrementUsage({ verifications: 1, latencyMs: 1200 });
    await incrementUsage({ verifications: 1, latencyMs: 800, model: 'claude-sonnet-5-5', calls: 2 });
    const shards = [...m.kv.keys()].filter((k) => k.startsWith(`usage:${monthKey()}:`));
    expect(shards).toHaveLength(2);
    m.kv.set(`usage:${monthKey()}`, { verifications: 3, latencyMsTotal: 0, latencySamples: 0, calls: 1, costUsd: 0.5, byModel: {} }); // legacy aggregate
    const u = await getUsage();
    expect(u.current).toMatchObject({ verifications: 5, calls: 3, avgLatencyMs: 1000 });
    const { kvs } = await import('@forge/kvs');
    const spy = vi.spyOn(kvs, 'get').mockRejectedValueOnce(new Error('down'));
    const setSpy = vi.spyOn(kvs, 'set').mockRejectedValueOnce(new Error('down'));
    await expect(incrementUsage({ verifications: 1 })).resolves.toBeNull();
    setSpy.mockRestore();
    spy.mockRestore();
  });

  it('withUsageScope folds parallel calls and writes exactly once (no lost increments)', async () => {
    const { kvs } = await import('@forge/kvs');
    const setSpy = vi.spyOn(kvs, 'set');
    const call = async (n) => {
      await new Promise((r) => setTimeout(r, n));
      await incrementUsage({ model: 'claude-opus-5-5', calls: 1, usage: { input_tokens: 1000, output_tokens: 100 } });
    };
    const result = await withUsageScope(async () => {
      await Promise.all([call(3), call(1), call(2), withUsageScope(() => call(0))]); // nested scope joins
      await incrementUsage({ verifications: 1, latencyMs: 5000 });
      return 'done';
    });
    expect(result).toBe('done');
    // One usage shard per job, plus the month's running spend total for the budget guard (#80).
    expect(setSpy.mock.calls.filter(([k]) => k.startsWith('usage:'))).toHaveLength(1);
    expect(setSpy.mock.calls.filter(([k]) => k.startsWith('spend:'))).toHaveLength(1);
    const u = await getUsage();
    expect(u.current).toMatchObject({ verifications: 1, calls: 4, inputTokens: 4000, avgLatencyMs: 5000 });
    setSpy.mockRestore();
  });

  it('withUsageScope flushes even when the job throws', async () => {
    await expect(
      withUsageScope(async () => {
        await incrementUsage({ model: 'claude-opus-5-5', calls: 1, usage: { input_tokens: 10, output_tokens: 1 } });
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect((await getUsage()).current.calls).toBe(1);
  });

  it('getUsage pages through many shards', async () => {
    for (let i = 0; i < 250; i++) m.kv.set(`usage:${monthKey()}:s${String(i).padStart(4, '0')}`, { auditItems: 1, calls: 1, costUsd: 0.01 });
    const u = await getUsage();
    expect(u.current).toMatchObject({ auditItems: 250, verifications: 0, calls: 250 });
    expect(u.current.partial).toBeUndefined();
  });

  it('audit items are counted apart from live verifications', () => {
    const r = mergeUsage(addUsage(null, { verifications: 1, latencyMs: 2000 }), addUsage(null, { auditItems: 3 }));
    const s = summarizeUsage(r);
    expect(s).toMatchObject({ verifications: 1, auditItems: 3, avgLatencyMs: 2000 });
  });
});

describe('admin resolver', () => {
  it('isJiraAdmin reads the ADMINISTER permission as the user', async () => {
    asAdmin(true);
    expect(await isJiraAdmin()).toBe(true);
    expect(String(m.requestJira.mock.calls[0][0].value)).toContain('permissions=ADMINISTER');
    asAdmin(false);
    expect(await isJiraAdmin()).toBe(false);
  });

  it('rejects non-admins without running the handler', async () => {
    asAdmin(false);
    const fn = vi.fn();
    const res = await adminOnly('x', fn)({ payload: {} });
    expect(res).toMatchObject({ code: 'forbidden' });
    expect(fn).not.toHaveBeenCalled();
  });

  it('turns permission-check failures into forbidden, not a crash', async () => {
    m.requestJira.mockRejectedValue(new Error('network'));
    const res = await adminOnly('x', vi.fn())({});
    expect(res.code).toBe('forbidden');
  });

  it('returns validation errors as {error, errors}', async () => {
    asAdmin(true);
    const res = await adminOnly('saveSettings', async () => saveSettings({ thresholds: { gpsMaxMeters: 1 } }))({});
    expect(res.code).toBe('invalid');
    expect(res.errors[0]).toMatch(/gpsMaxMeters/);
  });

  it('exposes all resolver functions', () => {
    expect(Object.keys(adminResolver).length > 0 || typeof adminResolver === 'function').toBe(true);
  });

  it('testConnection reports a missing key without calling the API', async () => {
    delete process.env.ANTHROPIC_API_KEY;
    const res = await handleTestConnection();
    expect(res).toMatchObject({ ok: false, keyConfigured: false });
    expect(m.fetch).not.toHaveBeenCalled();
    // Site admins can't set Forge variables: the text points to the publisher and support, never a CLI command.
    expect(res.message).toContain('set by the publisher of this app');
    expect(res.message).toContain('https://github.com/luvudeshi/ghostline/issues');
    expect(res.message).not.toMatch(/forge variables|ANTHROPIC_API_KEY/);
  });

  it('testConnection explains a rejected key without CLI instructions', async () => {
    m.fetch.mockImplementation(async () => ok({ error: { message: 'invalid x-api-key' } }, 401));
    const res = await handleTestConnection();
    const text = [res.message, ...res.checks.map((c) => c.message)].join(' ');
    expect(text).toMatch(/rejected \(401\).*publisher.*https:\/\/github\.com\/luvudeshi\/ghostline\/issues/);
    expect(text).not.toMatch(/forge variables/);
  });

  it('testConnection checks each effective model and reports latency', async () => {
    m.fetch.mockImplementation(async (url) => (url.endsWith('claude-sonnet-5-5') ? ok({ error: { message: 'nope' } }, 404) : ok({ id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5' })));
    const res = await handleTestConnection();
    expect(res.keyConfigured).toBe(true);
    expect(res.checks.map((c) => c.model).sort()).toEqual(['claude-opus-5-5', 'claude-sonnet-5-5']);
    const opus = res.checks.find((c) => c.model === 'claude-opus-5-5');
    expect(opus).toMatchObject({ ok: true, displayName: 'Claude Opus 5.5', roles: ['live'] });
    expect(typeof opus.latencyMs).toBe('number');
    expect(res.ok).toBe(false); // audit model unavailable
    expect(m.fetch.mock.calls[0][1].headers['x-api-key']).toBe('test-key');
  });

  it('effectiveModels explains precedence', () => {
    process.env.GHOSTLINE_MODEL_AUDIT = 'claude-haiku-5-5';
    const unsaved = effectiveModels(withDefaults(null));
    expect(unsaved.audit).toEqual({ model: 'claude-haiku-5-5', source: 'forge-variable' });
    expect(unsaved.live.source).toBe('default');
    const saved = effectiveModels(withDefaults({ updatedAt: '2026-12-01T00:00:00Z', models: { audit: 'claude-opus-5-5' } }));
    expect(saved.audit).toEqual({ model: 'claude-opus-5-5', source: 'settings' });
    // Saved, but the live model left on "Forge variable / default".
    expect(saved.live.source).toBe('default');
  });

  it('getCalibrations filters bad keys and returns settings-aware thresholds', async () => {
    await saveSettings({ thresholds: { passMinConfidence: 75 } });
    const res = await handleGetCalibrations({ payload: { projectKeys: ['fac', 'bad key', 'OPS'] } });
    expect(res.calibrations.map((c) => c.projectKey)).toEqual(['FAC', 'OPS']);
    expect(res.calibrations[0].threshold).toBe(75);
  });

  it('summarizeValidatorRules finds published workflows with the validator', () => {
    const s = summarizeValidatorRules([
      { values: [{ workflowId: { name: 'FAC workflow', draft: false }, validators: [{ id: '1', key: 'k', transition: { name: 'Done' } }] }, { workflowId: { name: 'Empty' }, validators: [] }] },
    ]);
    expect(s).toMatchObject({ added: true, workflows: [{ name: 'FAC workflow', transitions: ['Done'] }] });
    expect(summarizeValidatorRules([{ values: [{ workflowId: { name: 'D', draft: true }, validators: [{}] }] }]).draftOnly).toBe(true);
  });

  it('setup status looks for both sample-data labels', async () => {
    m.appRequestJira.mockResolvedValue(ok({ values: [], isLast: true }));
    m.searchJql.mockImplementation(async (jql) => (jql.includes('ghostline-sample') ? [{ key: 'GHST-1' }] : []));
    const res = await handleGetSetupStatus();
    expect(m.searchJql.mock.calls[0][0]).toBe('labels in ("ghostline-sample", "ghostline-seed")');
    expect(SAMPLE_DATA_JQL).toContain('ghostline-sample');
    expect(res.items.sampleData).toMatchObject({ ok: true, seeded: true, hasVerifications: false });
  });

  it('setup status sample-data label matches the in-app installer', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../src/resolvers/sampleData.js', import.meta.url), 'utf8');
    const label = src.match(/export const SAMPLE_LABEL = '([^']+)'/)?.[1];
    expect(label).toBeTruthy();
    expect(SAMPLE_DATA_JQL).toContain(`"${label}"`);
  });

  it('setup status reports "could not check" when the searches fail, not "to do"', async () => {
    m.appRequestJira.mockResolvedValue(ok({ values: [], isLast: true }));
    m.searchJql.mockRejectedValue(new Error('JQL search failed (400)'));
    const res = await handleGetSetupStatus();
    expect(res.items.sampleData.ok).toBeNull();
    expect(res.items.sampleData.error).toMatch(/400/);
    // One failing search does not hide a positive result from the other one.
    m.searchJql.mockReset();
    m.searchJql.mockImplementation(async (jql) => {
      if (jql.includes('ghostlineStatus')) throw new Error('field missing');
      return [{ key: 'GHST-1' }];
    });
    expect((await handleGetSetupStatus()).items.sampleData.ok).toBe(true);
  });

  it('saveSettings resolver passes the loaded updatedAt and reports conflicts', async () => {
    asAdmin(true);
    const save = adminOnly('saveSettings', handleSaveSettings);
    const r1 = await save({ payload: { settings: { thresholds: { passMinConfidence: 72 } }, expectedUpdatedAt: null } });
    expect(r1.ok).toBe(true);
    const r2 = await save({ payload: { settings: { thresholds: { passMinConfidence: 73 } }, expectedUpdatedAt: null } });
    expect(r2.code).toBe('conflict');
    const r3 = await save({ payload: { settings: { thresholds: { passMinConfidence: 73 } }, expectedUpdatedAt: r1.settings.updatedAt } });
    expect(r3.ok).toBe(true);
  });

  it('setup status degrades per item', async () => {
    m.appRequestJira.mockResolvedValue(ok({}, 403));
    m.searchJql.mockResolvedValueOnce([{ key: 'FAC-1' }]).mockResolvedValueOnce([]);
    const res = await handleGetSetupStatus();
    expect(res.items.apiKey.ok).toBe(true);
    expect(res.items.validator.ok).toBeNull();
    expect(res.items.validator.error).toMatch(/403/);
    expect(res.items.sampleData).toMatchObject({ ok: true, seeded: true });
    expect(res.items.mcp.manual).toBe(true);
  });
});
