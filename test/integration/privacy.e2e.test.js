/**
 * #128 privacy hardening, end to end (real handlers, fake Forge + Jira + Claude):
 *  - the `ghostline` issue property never stores account IDs or GPS coordinates, only the distance;
 *  - the location check itself is unchanged (it still reads GPS from the photos);
 *  - the weekly personal data report erases closed accounts from SQL and KVS;
 *  - deleting a work item removes what Ghostline kept about it outside Jira.
 */
import { describe, it, expect, vi } from 'vitest';
import { scaled } from '../support/timing.js'; // time limits stretch on a busy machine: test/README.md

vi.mock('@forge/api', () => import('./fakes/forge.js').then((m) => m.forgeApiModule()));
vi.mock('@forge/kvs', () => import('./fakes/forge.js').then((m) => m.forgeKvsModule()));
vi.mock('@forge/sql', () => import('./fakes/forge.js').then((m) => m.forgeSqlModule()));
vi.mock('@forge/events', () => import('./fakes/forge.js').then((m) => m.forgeEventsModule()));
vi.mock('@forge/teamwork-graph', () => import('./fakes/forge.js').then((m) => m.forgeTeamworkGraphModule()));

const h = await import('./harness.js');
const { world, app, audit, admin, drain, state, photosFor, uploadAfter, SAFE_SEEDS, REPORTER, TECH, REVIEWER, ADMIN } = h;
const { buildExifSegment, insertExif } = await import('../../static/panel/src/lib/jpeg.js');
const { forensicChecks } = await import('../../src/rovo/format.js');
const { reportPersonalData, REPORT_STATE_KEY } = await import('../../src/privacy/personalData.js');

h.installLifecycle();

const HOME = { lat: 51.5007, lon: -0.1246 };
const NEARBY = { lat: 51.501, lon: -0.1246 }; // ~33 m north
const FAR = { lat: 51.51, lon: -0.1246 }; // ~1 km north

const withGps = (bytes, gps, capturedAt) => Buffer.from(insertExif(new Uint8Array(bytes), buildExifSegment({ capturedAt, gps })));

/** Work item whose BEFORE photo carries GPS, baselined through the real trigger -> queue -> consumer path. */
async function gpsIssue(projectKey, seed, { beforeGps = HOME, summary = null } = {}) {
  const p = await photosFor(seed);
  const created = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
  const issue = world.jira.createIssue({
    projectKey,
    summary: summary || `Cracked wall panel in plant room ${seed}`,
    description: 'Dark crack across the panel next to the conduit.',
    reporter: REPORTER,
    assignee: TECH,
    status: 'inprogress',
    created,
    attachments: [{ filename: `IMG_${1000 + seed}.jpg`, bytes: withGps(p.before, beforeGps, created), mimeType: 'image/jpeg', created }],
  });
  await drain();
  expect(state(issue.key)?.status).toBe('baselined');
  return issue;
}

/** Nothing in the stored value names an account or a coordinate. */
function expectNoPersonalData(value) {
  const json = JSON.stringify(value);
  for (const id of [REPORTER, TECH, REVIEWER, ADMIN]) expect(json).not.toContain(id);
  expect(json).not.toMatch(/"gps"|authorAccountId|reviewerAccountId/);
  // Strip ISO timestamps first: '02:17:51.503Z' also contains '51.50'.
  const noTimes = json.replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, '');
  expect(noTimes).not.toMatch(/51\.5|-0\.1246/);
}

describe('#128 the ghostline issue property keeps no account IDs or GPS coordinates', () => {
  it('stores the before/after distance instead of coordinates; the location check still runs', async () => {
    const seed = SAFE_SEEDS[3];
    const issue = await gpsIssue('PRV', seed);
    expectNoPersonalData(state(issue.key));

    await uploadAfter(issue.key, withGps((await photosFor(seed)).afterFixed, NEARBY, new Date().toISOString()));
    await drain();
    const s = state(issue.key);
    expect(s.verdict).toBeTruthy();
    expectNoPersonalData(s);
    expect(s.verdict.gpsDistanceMeters).toBeGreaterThan(25);
    expect(s.verdict.gpsDistanceMeters).toBeLessThan(45);
    expect(s.verdict.flags.map((f) => f.code)).not.toContain('gps_mismatch');
    // The Rovo / MCP evidence explains the location check from the stored distance.
    const location = forensicChecks({ ...s.verdict, before: s.baseline.before }, s.capture).find((c) => c.check.startsWith('Location'));
    expect(location).toMatchObject({ result: 'passed', detail: `${s.verdict.gpsDistanceMeters} m apart` });
  }, scaled(60000));

  it('a far-away after photo is still flagged (verdict logic unchanged), without storing where either was taken', async () => {
    const seed = SAFE_SEEDS[5];
    const issue = await gpsIssue('PRF', seed);
    await uploadAfter(issue.key, withGps((await photosFor(seed)).afterFixed, FAR, new Date().toISOString()));
    await drain();
    const s = state(issue.key);
    expectNoPersonalData(s);
    expect(s.verdict.flags.map((f) => f.code)).toContain('gps_mismatch');
    expect(s.verdict.gpsDistanceMeters).toBeGreaterThan(900);
    const location = forensicChecks({ ...s.verdict, before: s.baseline.before }, s.capture).find((c) => c.check.startsWith('Location'));
    expect(location.result).toBe('flagged');
  }, scaled(60000));

  it('a property written before #128 is cleaned on its next write, keeping its location result', async () => {
    const seed = SAFE_SEEDS[9];
    const issue = await gpsIssue('PRL', seed);
    const prop = world.jira.issue(issue.key).properties;
    // Simulate a legacy value: raw coordinates and account IDs as older versions stored them.
    prop.ghostline = {
      ...prop.ghostline,
      baseline: { ...prop.ghostline.baseline, before: { ...prop.ghostline.baseline.before, authorAccountId: REPORTER, gps: HOME } },
      verdict: { verdict: 'uncertain', confidence: 50, flags: [], reasons: [], after: { attachmentId: '999', authorAccountId: TECH, gps: NEARBY } },
      review: null,
    };
    const { setState } = await import('../../src/pipeline/jira.js');
    await setState(issue.key, { status: 'uncertain' });
    const s = state(issue.key);
    expectNoPersonalData(s);
    expect(s.verdict.gpsDistanceMeters).toBeGreaterThan(25);
    expect(s.verdict.gpsDistanceMeters).toBeLessThan(45);
  }, scaled(60000));
});

describe('#128 personal data reporting (privacy.reportPersonalData)', () => {
  /** An UNCERTAIN work item reviewed by `reviewer`: SQL then holds the reviewer's account ID. */
  async function reviewed(projectKey, seedIdx, reviewer) {
    const seed = SAFE_SEEDS[seedIdx];
    const marker = `mkprv${seedIdx}${projectKey.toLowerCase()}`;
    world.claude.when(marker, { compare: { defectResolved: 'yes', resolvedConfidence: 55 } });
    const issue = await gpsIssue(projectKey, seed, { summary: `Cracked panel ${marker}` });
    await uploadAfter(issue.key, (await photosFor(seed)).afterFixed);
    await drain();
    expect(state(issue.key).status).toBe('uncertain');
    expect(await audit('submitReview', { issueKey: issue.key, decision: 'approve', note: 'Checked on site.' }, reviewer)).toEqual({ ok: true, status: 'override_pass' });
    expectNoPersonalData(state(issue.key));
    return issue;
  }
  const reviewerIds = () => world.sql.tables.get('review_decisions').rows.map((r) => r.reviewer_account_id);

  it('reports every stored account once a cycle and erases closed ones from SQL and KVS', async () => {
    const issue = await reviewed('PRA', 12, REVIEWER);
    // An admin saved settings and reset a project's calibration: both keep the admin's account ID.
    expect((await admin('saveSettings', { settings: { thresholds: { gpsMaxMeters: 80 } } })).error).toBeUndefined();
    expect((await admin('resetCalibration', { projectKey: 'PRA' })).error).toBeUndefined();
    expect((await world.kvs.get('settings:v1')).updatedBy).toBe(ADMIN);
    expect((await world.kvs.get('calibrationReset:PRA')).by).toBe(ADMIN);
    expect(reviewerIds()).toEqual([REVIEWER]);
    // The technician captured the after photo in the panel: app-only storage keeps who (#338).
    const captures = () => [...world.kvs.store.keys()].filter((k) => k.startsWith(`capturer:${issue.id}:`));
    expect(captures()).toHaveLength(1);
    expect((await world.kvs.get(captures()[0])).by).toBe(TECH);

    const sent = [];
    const report = vi.fn(async (accounts) => {
      sent.push(...accounts);
      return accounts.filter((a) => a.accountId === REVIEWER || a.accountId === ADMIN).map((a) => ({ accountId: a.accountId, status: a.accountId === ADMIN ? 'closed' : 'updated' }));
    });
    const r = await reportPersonalData({ report });
    expect(r).toMatchObject({ accounts: 3, reported: 3, closed: 1, updated: 1, error: null, erased: { reviews: 0, settings: 1, calibrationResets: 1, captures: 0 } });
    expect(sent.map((a) => a.accountId).sort()).toEqual([ADMIN, REVIEWER, TECH].sort());
    for (const a of sent) expect(Number.isFinite(Date.parse(a.updatedAt))).toBe(true);
    // The closed admin is gone from KVS; the (updated, still open) reviewer stays in SQL.
    expect((await world.kvs.get('settings:v1')).updatedBy).toBeNull();
    expect((await world.kvs.get('settings:v1')).thresholds.gpsMaxMeters).toBe(80);
    expect(await world.kvs.get('calibrationReset:PRA')).toMatchObject({ by: null });
    expect(reviewerIds()).toEqual([REVIEWER]);
    expect(captures()).toHaveLength(1);

    // Inside the 7-day cycle nothing is reported again.
    expect(await reportPersonalData({ report })).toMatchObject({ skipped: 'inside-cycle' });
    expect(report).toHaveBeenCalledTimes(1);

    // A week later the reviewer's and the technician's accounts are closed: the decision stays
    // (calibration), anonymous, and the record of who captured the photo is removed.
    const later = Date.now() + 8 * 24 * 3600 * 1000;
    const r2 = await reportPersonalData({ now: later, report: async (accounts) => accounts.map((a) => ({ accountId: a.accountId, status: 'closed' })) });
    expect(r2).toMatchObject({ accounts: 2, closed: 2, erased: { reviews: 1, captures: 1 } });
    expect(captures()).toEqual([]);
    expect(reviewerIds()).toEqual([null]);
    expect(world.sql.tables.get('review_decisions').rows[0]).toMatchObject({ issue_key: issue.key, decision: 'approve' });
  }, scaled(90000));

  it('without the report:personal-data scope the run is logged and retried next cycle, nothing is erased', async () => {
    await reviewed('PRS', 14, REVIEWER);
    const refused = async () => Promise.reject({ status: 403, ok: false });
    const r = await reportPersonalData({ report: refused });
    expect(r.error).toMatch(/report:personal-data/);
    expect(await world.kvs.get(REPORT_STATE_KEY)).toBeUndefined();
    expect(reviewerIds()).toEqual([REVIEWER]);
    // The scheduled handler never throws.
    await expect(app.personalDataReport()).resolves.toBeTruthy();
  }, scaled(60000));
});

describe('#128 a deleted work item leaves nothing behind in Ghostline storage', () => {
  it('removes its fingerprints, close-ups, job/seal records, review and audit rows, and graph evidence', async () => {
    const issue = await reviewedDeleted();
    const key = issue.key;
    const kvsKeys = () => [...world.kvs.store.keys()].filter((k) => k.includes(key));
    expect(kvsKeys().length).toBeGreaterThan(0);
    // Who captured its after photo is kept under the work item's id, not its key (#338).
    const captureKeys = () => [...world.kvs.store.keys()].filter((k) => k.startsWith(`capturer:${issue.id}:`));
    expect(captureKeys()).toHaveLength(1);
    const guideRecord = async () => JSON.stringify((await world.kvs.get('guide:liveverdict:PRD')) ?? null);
    expect(await guideRecord()).toContain(`"${key}"`);
    expect(world.sql.tables.get('review_decisions').rows.some((r) => r.issue_key === key)).toBe(true);
    // A Teamwork Graph connection exists and the evidence was published.
    const objectId = `ghostline-evidence-${issue.id}`;
    world.graph.objects.set(objectId, { id: objectId });
    await world.kvs.set('twg:connection', { connectionId: 'conn-1', name: 'Ghostline' });
    // Another work item in the project keeps its records.
    const other = await gpsIssue('PRD', SAFE_SEEDS[20]);

    const r = await app.onIssueDeleted({ eventType: 'avi:jira:deleted:issue', issue: { id: issue.id, key, fields: { project: { key: 'PRD' } } } });
    expect(r).toMatchObject({ ok: true, issueKey: key, graph: true });
    expect(r.kvs).toBeGreaterThan(0);
    expect(kvsKeys()).toEqual([]);
    expect(captureKeys()).toEqual([]);
    expect(await guideRecord()).not.toContain(`"${key}"`);
    expect(world.sql.tables.get('review_decisions').rows.some((r2) => r2.issue_key === key)).toBe(false);
    expect(world.graph.objects.has(objectId)).toBe(false);
    expect([...world.kvs.store.keys()].some((k) => k.includes(`${other.key}:`))).toBe(true);
    // Unknown payloads are ignored, never thrown.
    expect(await app.onIssueDeleted({})).toMatchObject({ ok: false, reason: 'no-issue' });
  }, scaled(90000));

  it("takes the deleted item out of its audit runs' scope, so a running audit still finishes", async () => {
    const sqlStore = await import('../../src/store/sql.js');
    const runRow = await sqlStore.createAuditRun({ projectKey: 'PRA', days: 30 });
    await sqlStore.updateAuditRun(runRow.id, { state: 'running', total: 3, eligible: 3, reusedPhotos: 1 });
    const reused = [{ code: 'after_reused_from_other_issue', hard: true, detail: '' }];
    await sqlStore.addAuditItem({ runId: runRow.id, issueKey: 'PRA-1', summary: 's', assignee: null, verdict: 'fail', confidence: 90, flags: reused, reasons: [] });
    await sqlStore.addAuditItem({ runId: runRow.id, issueKey: 'PRA-2', summary: 's', assignee: null, verdict: 'pass', confidence: 90, flags: [], reasons: [] });
    await app.onIssueDeleted({ issue: { id: '9001', key: 'PRA-1' } });
    const after = await sqlStore.getAuditRun(runRow.id);
    // PRA-3 is still to come: 1 of 2, not 1 of 3 forever.
    expect(after).toMatchObject({ total: 2, eligible: 2, processed: 1, reusedPhotos: 0, counts: { pass: 1, fail: 0 } });
    expect((await sqlStore.listAuditItems(runRow.id)).map((i) => i.issueKey)).toEqual(['PRA-2']);
  }, scaled(30000));

  async function reviewedDeleted() {
    const seed = SAFE_SEEDS[16];
    const marker = 'mkprvdel';
    world.claude.when(marker, { compare: { defectResolved: 'yes', resolvedConfidence: 55 } });
    const issue = await gpsIssue('PRD', seed, { summary: `Cracked panel ${marker}` });
    await uploadAfter(issue.key, (await photosFor(seed)).afterFixed);
    await drain();
    expect(await audit('submitReview', { issueKey: issue.key, decision: 'approve' }, REVIEWER)).toEqual({ ok: true, status: 'override_pass' });
    return issue;
  }
});
