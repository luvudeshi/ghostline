/**
 * E2E: the "Ghostline settings" admin page (src/resolvers/admin.js + src/settings.js) and the places
 * that honour its settings — the workflow validator (enforced projects, exempt label, uncertain
 * policy), the verify/baseline/audit jobs (model choice, PASS minimum) — all through the real
 * handlers on the fake Forge/Jira/Claude platform.
 */
import { describe, it, expect, vi } from 'vitest';
import { scaled } from '../support/timing.js'; // time limits stretch on a busy machine: test/README.md

vi.mock('@forge/api', () => import('./fakes/forge.js').then((m) => m.forgeApiModule()));
vi.mock('@forge/kvs', () => import('./fakes/forge.js').then((m) => m.forgeKvsModule()));
vi.mock('@forge/sql', () => import('./fakes/forge.js').then((m) => m.forgeSqlModule()));
vi.mock('@forge/events', () => import('./fakes/forge.js').then((m) => m.forgeEventsModule()));
vi.mock('@forge/teamwork-graph', () => import('./fakes/forge.js').then((m) => m.forgeTeamworkGraphModule()));

const h = await import('./harness.js');
const { world, admin, audit, drain, gate, state, labels, photosFor, baselinedIssue, uploadAfter, SAFE_SEEDS, ADMIN, REVIEWER, TECH, REPORTER, FAKE_KEY } = h;
const { SETTINGS_KEY, DEFAULT_SETTINGS } = await import('../../src/settings.js');
const { MODELS } = await import('../../src/contracts.js');

h.installLifecycle();

const ADMIN_FUNCTIONS = ['getSettings', 'saveSettings', 'testConnection', 'getUsage', 'listProjects', 'getCalibrations', 'resetCalibration', 'getSetupStatus'];

async function save(patch, { accountId = ADMIN, expectedUpdatedAt } = {}) {
  const payload = { settings: patch };
  if (expectedUpdatedAt !== undefined) payload.expectedUpdatedAt = expectedUpdatedAt;
  return admin('saveSettings', payload, accountId);
}

async function saveOk(patch) {
  const cur = await admin('getSettings', {});
  const res = await save(patch, { expectedUpdatedAt: cur.settings.updatedAt });
  expect(res.error, JSON.stringify(res.errors ?? res.error)).toBeUndefined();
  expect(res.ok).toBe(true);
  return res.settings;
}

const openIssue = (projectKey, extra = {}) =>
  world.jira.createIssue({ projectKey, summary: `Loose handrail in ${projectKey}`, reporter: REPORTER, assignee: TECH, status: 'inprogress', ...extra });

/** Live issue verified to `uncertain` (the model is unsure). */
async function uncertainIssue(projectKey, seed, marker) {
  world.claude.when(marker, { compare: { defectResolved: 'yes', resolvedConfidence: 55 } });
  const issue = await baselinedIssue(projectKey, seed, { summary: `Cracked panel ${marker}` });
  await uploadAfter(issue.key, (await photosFor(seed)).afterFixed);
  await drain();
  expect(state(issue.key).status).toBe('uncertain');
  return issue;
}

describe('Admin settings e2e', () => {
  it('A1. non-admins are refused by every admin resolver function; nothing is read or changed', async () => {
    world.jira.addProject('FAC');
    for (const fn of ADMIN_FUNCTIONS) {
      const res = await admin(fn, fn === 'saveSettings' ? { settings: { enforcement: { allProjects: false, projects: ['FAC'] } } } : { projectKey: 'FAC', projectKeys: ['FAC'] }, REVIEWER);
      expect(res, fn).toEqual({ error: 'Only Jira administrators can view or change Ghostline settings.', code: 'forbidden' });
    }
    expect(await world.kvs.get(SETTINGS_KEY)).toBeUndefined();
    expect([...world.kvs.store.keys()].filter((k) => k.startsWith('calibrationReset:'))).toEqual([]);
    expect(world.claude.modelLookups).toEqual([]);
    // Only the permission check reached Jira, always as the calling user.
    const paths = world.jira.requests.map((r) => `${r.principal} ${r.path.split('?')[0]}`);
    expect(new Set(paths)).toEqual(new Set(['user /rest/api/3/mypermissions']));
    // An unauthenticated call (no user consent yet) fails closed too: the consent error propagates, so Forge
    // shows its "Allow access" screen instead of a forbidden page a real admin could never get past.
    await expect(h.withNoUser(() => app_adminCall('getSettings'))).rejects.toMatchObject({ name: 'NeedsAuthenticationError' });
  });

  it('A2. getSettings defaults; saveSettings validates every field, rejects stale saves, persists only valid settings', async () => {
    const got = await admin('getSettings', {});
    expect(got.error).toBeUndefined();
    expect(got.settings).toEqual({ ...JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) });
    expect(got.apiKeyConfigured).toBe(true);
    expect(got.effectiveModels).toMatchObject({ live: { model: MODELS.LIVE, source: 'default' }, audit: { model: MODELS.AUDIT, source: 'default' } });
    expect(got.modelOptions.map((m) => m.id)).toContain('claude-haiku-5-5');

    const bad = await save({
      enforcement: { allProjects: 'yes', projects: ['ok', 'bad key!'], uncertainPolicy: 'maybe', exemptLabel: 'has space' },
      thresholds: { passMinConfidence: 120, dhashIdentical: 10, dhashReused: 5, gpsMaxMeters: 'far' },
      models: { live: 'gpt-4o' },
    });
    expect(bad.code).toBe('invalid');
    expect(bad.ok).toBeUndefined();
    const errs = bad.errors.join('\n');
    for (const re of [/allProjects/, /Invalid project key\(s\): BAD KEY!/, /uncertainPolicy/, /exempt label/, /passMinConfidence/, /gpsMaxMeters/, /identical photo/, /Unknown live model "gpt-4o"/]) {
      expect(errs).toMatch(re);
    }
    expect(bad.error).toBe(bad.errors.join(' '));
    expect(await world.kvs.get(SETTINGS_KEY)).toBeUndefined();

    const none = await save({ enforcement: { allProjects: false, projects: [] } });
    expect(none.code).toBe('invalid');
    expect(none.errors).toEqual(['Choose at least one project to enforce, or enforce all projects.']);

    // Valid save: keys normalised, audit trail, effective models from settings.
    const saved = await save(
      { enforcement: { allProjects: false, projects: ['fac', 'ops', 'FAC'], uncertainPolicy: 'allow', exemptLabel: 'no-photo-needed' }, thresholds: { passMinConfidence: 85 }, models: { live: 'claude-haiku-5-5' } },
      { expectedUpdatedAt: null },
    );
    expect(saved.error).toBeUndefined();
    expect(saved.settings.enforcement).toEqual({ allProjects: false, projects: ['FAC', 'OPS'], uncertainPolicy: 'allow', exemptLabel: 'no-photo-needed', holdNoCaptureTime: false });
    expect(saved.settings.thresholds.passMinConfidence).toBe(85);
    expect(saved.settings.updatedBy).toBe(ADMIN);
    expect(saved.effectiveModels.live).toEqual({ model: 'claude-haiku-5-5', source: 'settings' });
    expect(saved.effectiveModels.audit).toEqual({ model: MODELS.AUDIT, source: 'default' });
    const reread = await admin('getSettings', {});
    expect(reread.settings).toEqual(saved.settings);
    expect(await world.kvs.get(SETTINGS_KEY)).toEqual(saved.settings);

    // Another admin's page still holds the old updatedAt: its save is refused, nothing overwritten.
    const stale = await save({ enforcement: { allProjects: true } }, { expectedUpdatedAt: null });
    expect(stale.code).toBe('conflict');
    expect((await admin('getSettings', {})).settings.enforcement.allProjects).toBe(false);
    // A partial save keeps the other fields (deep merge), and calibrationResets can't be smuggled in.
    const partial = await save({ thresholds: { gpsMaxMeters: 250 }, calibrationResets: { FAC: '2026-01-01T00:00:00Z' }, updatedBy: 'mallory' }, { expectedUpdatedAt: reread.settings.updatedAt });
    expect(partial.error).toBeUndefined();
    expect(partial.settings.thresholds).toMatchObject({ passMinConfidence: 85, gpsMaxMeters: 250 });
    expect(partial.settings.enforcement.projects).toEqual(['FAC', 'OPS']);
    expect(partial.settings.calibrationResets).toEqual({});
    expect(partial.settings.updatedBy).toBe(ADMIN);
    // Clearing the model goes back to the Forge variable / default.
    process.env.GHOSTLINE_MODEL_LIVE = 'claude-sonnet-5-5';
    const cleared = await save({ models: { live: null } });
    expect(cleared.effectiveModels.live).toEqual({ model: 'claude-sonnet-5-5', source: 'forge-variable' });
  });

  it('A3. enforced projects: only listed projects are gated; others close freely (validator still runs)', async () => {
    const free = openIssue('FREE');
    const enf = openIssue('ENF');
    // Default: every project is enforced.
    expect((await gate(free.key)).result).toBe(false);
    await saveOk({ enforcement: { allProjects: false, projects: ['ENF'] } });
    expect(await gate(free.key)).toEqual({ result: true });
    const blocked = await gate(enf.key);
    expect(blocked.result).toBe(false);
    expect(blocked.errorMessage).toBe(
      'Ghostline: Done is blocked because there is no before photo yet. Attach a photo of the problem, then capture an after photo of the repair in the Ghostline panel.',
    );
    expect((await world.jira.transitionAs(TECH, free.key, 'done')).status).toBe(204);
    const t = await world.jira.transitionAs(TECH, enf.key, 'done');
    expect(t.status).toBe(400);
    expect(t.body.errorMessages[0]).toMatch(/Ghostline/);
    expect(world.jira.issue(enf.key).fields.status.name).toBe('In Progress');
    await drain();
  });

  it('A4. exempt label: the configured label lets an un-photographed item through; others do not', async () => {
    await saveOk({ enforcement: { exemptLabel: 'no-photo-needed' } });
    const custom = openIssue('FAC', { labels: ['no-photo-needed'] });
    const builtin = openIssue('FAC', { labels: ['ghostline-exempt'] });
    const other = openIssue('FAC', { labels: ['ghostline-skip'] });
    expect(await gate(custom.key)).toEqual({ result: true });
    expect(await gate(builtin.key)).toEqual({ result: true }); // the documented default keeps working
    expect((await gate(other.key)).result).toBe(false);
    // Added later in the UI by a reviewer: the next transition goes through. (The assignee adding it
    // themselves is refused, see test/integration/security.e2e.test.js SEC-3.)
    world.jira.setLabelsAs(REVIEWER, other.key, ['no-photo-needed']);
    expect((await world.jira.transitionAs(TECH, other.key, 'done')).status).toBe(204);
    await drain();
  });

  it('A5. uncertain policy: block (default) holds the item for review; allow lets it close and keeps it in the review queue', async () => {
    const issue = await uncertainIssue('UNC', SAFE_SEEDS[40], 'mka5unsure');
    const blocked = await gate(issue.key);
    expect(blocked.result).toBe(false);
    expect(blocked.errorMessage).toBe('Ghostline: Done is blocked because the fix is waiting for a reviewer. It is in the review queue on the Ghostline audit page.');
    // FAIL is never relaxed by the uncertain policy.
    await saveOk({ enforcement: { uncertainPolicy: 'allow' } });
    expect(await gate(issue.key)).toEqual({ result: true });
    const queue = await audit('listReviewQueue', { projectKey: 'UNC' });
    expect(queue.error).toBeUndefined();
    expect(queue.map((i) => i.issueKey)).toContain(issue.key);
    expect((await world.jira.transitionAs(TECH, issue.key, 'done')).status).toBe(204);
    await drain();
    expect(state(issue.key).status).toBe('uncertain');
    // Switching back blocks the next one again.
    await saveOk({ enforcement: { uncertainPolicy: 'block' } });
    const next = await uncertainIssue('UNC', SAFE_SEEDS[41], 'mka5unsure2');
    expect((await gate(next.key)).result).toBe(false);
  }, scaled(60000));

  it('A6. FAIL stays blocked under every relaxed policy except a non-enforced project', async () => {
    const seed = SAFE_SEEDS[42];
    const issue = await baselinedIssue('BRK', seed);
    await uploadAfter(issue.key, (await photosFor(seed)).afterBroken);
    await drain();
    expect(state(issue.key).status).toBe('fail');
    await saveOk({ enforcement: { uncertainPolicy: 'allow', exemptLabel: 'no-photo-needed' } });
    expect((await gate(issue.key)).result).toBe(false);
    expect(labels(issue.key)).toContain('ghostline-fail');
    await saveOk({ enforcement: { allProjects: false, projects: ['OTHER'] } });
    expect(await gate(issue.key)).toEqual({ result: true });
  }, scaled(60000));

  it('A7. model override: baseline + verify use the admin-chosen live model; audit uses the audit model; null falls back to the Forge variable', async () => {
    process.env.GHOSTLINE_MODEL_LIVE = 'claude-sonnet-5-5';
    await saveOk({ thresholds: { passMinConfidence: 70 } }); // unrelated save: models stay null
    const s1 = SAFE_SEEDS[43];
    const i1 = await baselinedIssue('MOD', s1);
    expect(new Set(world.claude.calls.map((c) => c.model))).toEqual(new Set(['claude-sonnet-5-5']));

    world.claude.calls.length = 0;
    await saveOk({ models: { live: 'claude-haiku-5-5', audit: 'claude-opus-5-5' } });
    await uploadAfter(i1.key, (await photosFor(s1)).afterFixed);
    await drain();
    expect(state(i1.key).status).toBe('pass');
    expect(world.claude.calls.length).toBeGreaterThan(0);
    expect(new Set(world.claude.calls.map((c) => c.model))).toEqual(new Set(['claude-haiku-5-5']));
    expect(state(i1.key).baseline.model).toBe('claude-sonnet-5-5');

    // Retro audit of a historical ticket (never verified live) runs on the audit model.
    const s2 = SAFE_SEEDS[38];
    const p2 = await photosFor(s2);
    const now = Date.now();
    world.jira.createIssue({
      projectKey: 'HIST',
      summary: 'Cracked panel (closed last week)',
      reporter: REPORTER,
      assignee: TECH,
      status: 'done',
      created: new Date(now - 9 * h.DAY).toISOString(),
      resolutiondate: new Date(now - 7 * h.DAY).toISOString(),
      attachments: [
        { filename: 'IMG_7001.jpg', bytes: p2.before, created: new Date(now - 9 * h.DAY).toISOString() },
        { filename: 'IMG_7002.jpg', bytes: p2.afterFixed, author: TECH, created: new Date(now - 8 * h.DAY).toISOString() },
      ],
      comments: [{ author: TECH, text: 'Replaced the panel.', created: new Date(now - 8 * h.DAY).toISOString() }],
    });
    world.jira.events.length = 0; // historical data: no live triggers
    world.claude.calls.length = 0;
    const started = await audit('startAudit', { projectKey: 'HIST', days: 30 });
    expect(started.run).toMatchObject({ eligible: 1 });
    await drain();
    expect(world.claude.calls.length).toBeGreaterThan(0);
    expect(new Set(world.claude.calls.map((c) => c.model))).toEqual(new Set(['claude-opus-5-5']));
    expect((await audit('getAuditReport', { projectKey: 'HIST' })).items[0].verdict).toBe('pass');

    // Usage is counted per model and shows up on the admin page.
    const usage = await admin('getUsage', {});
    expect(usage.error).toBeUndefined();
    expect(usage.current.verifications).toBeGreaterThanOrEqual(1);
    expect(usage.current.auditItems).toBe(1);
    expect(usage.current.byModel.map((m) => m.model).sort()).toEqual(['claude-haiku-5-5', 'claude-opus-5-5', 'claude-sonnet-5-5']);
    expect(usage.current.calls).toBe(usage.current.byModel.reduce((n, m) => n + m.calls, 0));
  }, scaled(90000));

  it('A8. PASS minimum: the same 80%-confident "fixed" answer passes at 70 and goes to review at 90', async () => {
    const marker = 'mka8conf';
    world.claude.when(marker, { compare: { defectResolved: 'yes', resolvedConfidence: 80 } });
    const s1 = SAFE_SEEDS[44];
    const a = await baselinedIssue('THR', s1, { summary: `Cracked panel ${marker} A` });
    await uploadAfter(a.key, (await photosFor(s1)).afterFixed);
    await drain();
    expect(state(a.key).status).toBe('pass');

    await saveOk({ thresholds: { passMinConfidence: 90 } });
    const cal = await admin('getCalibrations', { projectKeys: ['THR', 'bad key'] });
    expect(cal.passMinConfidence).toBe(90);
    expect(cal.calibrations).toEqual([expect.objectContaining({ projectKey: 'THR', threshold: 90 })]);
    const s2 = SAFE_SEEDS[45];
    const b = await baselinedIssue('THR', s2, { summary: `Cracked panel ${marker} B` });
    await uploadAfter(b.key, (await photosFor(s2)).afterFixed);
    await drain();
    expect(state(b.key).status, JSON.stringify(state(b.key).verdict?.reasons)).toBe('uncertain');
    expect((await gate(b.key)).result).toBe(false);

    // The audit page's calibration view agrees with the admin page.
    const auditCal = await audit('getCalibration', { projectKey: 'THR' });
    expect(auditCal.threshold).toBe(90);
    const reset = await admin('resetCalibration', { projectKey: 'thr' });
    expect(reset).toMatchObject({ ok: true, projectKey: 'THR' });
    expect(await world.kvs.get('calibrationReset:THR')).toMatchObject({ by: ADMIN });
    expect((await admin('resetCalibration', { projectKey: 'not a key' })).code).toBe('invalid');
  }, scaled(90000));

  it('A9. test connection, setup checklist and project list', async () => {
    let conn = await admin('testConnection', {});
    expect(conn).toMatchObject({ ok: true, keyConfigured: true, message: 'Connected to Claude.' });
    expect(conn.checks.map((c) => c.model).sort()).toEqual([...new Set([MODELS.LIVE, MODELS.AUDIT, MODELS.FALLBACK])].sort());
    expect(conn.checks.find((c) => c.model === MODELS.LIVE).roles).toContain('live');
    expect(world.claude.count).toBe(0); // no tokens spent

    await saveOk({ models: { audit: 'claude-haiku-5-5' } });
    world.claude.unavailableModels.add('claude-haiku-5-5');
    conn = await admin('testConnection', {});
    expect(conn.ok).toBe(false);
    expect(conn.checks.find((c) => c.model === 'claude-haiku-5-5')).toMatchObject({ ok: false, status: 404, roles: ['audit'] });
    expect(conn.message).toBe("Some models couldn't be reached. The rows below say which.");
    world.claude.rejectedKeys.add(FAKE_KEY);
    conn = await admin('testConnection', {});
    expect(conn.ok).toBe(false);
    expect(conn.message).toMatch(/rejected \(401\)/);
    delete process.env.ANTHROPIC_API_KEY;
    conn = await admin('testConnection', {});
    expect(conn).toMatchObject({ ok: false, keyConfigured: false, checks: [] });
    process.env.ANTHROPIC_API_KEY = FAKE_KEY;

    // Setup checklist: nothing configured yet.
    let setup = await admin('getSetupStatus', {});
    expect(setup.items.apiKey).toEqual({ ok: true });
    expect(setup.items.validator).toEqual({ ok: false, draftOnly: false, workflows: [] });
    expect(setup.items.sampleData).toEqual({ ok: false, seeded: false, hasVerifications: false });
    expect(setup.items.mcp).toEqual({ ok: null, manual: true });
    // Validator on a published workflow + installed sample data.
    world.jira.workflowRules = [
      { workflowId: { name: 'GHST workflow', draft: true }, validators: [{ id: 'v0', transition: { id: 31, name: 'Done' } }] },
      { workflowId: { name: 'FAC workflow', draft: false }, validators: [{ id: 'v1', transition: { id: 31, name: 'Done' } }, { id: 'v2', transition: { id: 41, name: 'Close' } }] },
    ];
    openIssue('GHST', { labels: ['ghostline-sample', 'ghostline-sample-live-01'] });
    setup = await admin('getSetupStatus', {});
    expect(setup.items.validator).toEqual({ ok: true, draftOnly: false, workflows: [{ name: 'GHST workflow', draft: true, transitions: ['Done'], rules: 1 }, { name: 'FAC workflow', draft: false, transitions: ['Done', 'Close'], rules: 2 }] });
    expect(setup.items.sampleData).toEqual({ ok: true, seeded: true, hasVerifications: false });

    world.jira.addProject('ZED', 'Zeta site');
    world.jira.addProject('ALP', 'Alpha site');
    world.jira.deny(ADMIN, 'BROWSE_PROJECTS', 'ZED');
    const projects = await admin('listProjects', {});
    expect(projects.map((p) => p.key)).toEqual(['ALP', 'GHST']);
    await drain();
  });
});

/** Admin resolver call without any user principal (e.g. a stale iframe after logout). */
function app_adminCall(fn) {
  return h.app.adminResolver({ call: { functionKey: fn, payload: {} }, context: { cloudId: 'fake-cloud', moduleKey: 'ghostline-admin' } }, { installContext: 'x' });
}
