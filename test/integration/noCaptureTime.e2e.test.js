/**
 * E2E (#490): "an uploaded after photo with no capture time goes to Needs review" is an opt-in setting
 * (enforcement.holdNoCaptureTime, off by default). Off: such a photo carries one soft flag and can still
 * pass. On: a live check sends it to review. Audits never follow the setting.
 * The harness photos carry no EXIF, like a screenshot or a photo sent through a messaging app.
 */
import { describe, it, expect, vi } from 'vitest';
import { scaled } from '../support/timing.js'; // time limits stretch on a busy machine: test/README.md

vi.mock('@forge/api', () => import('./fakes/forge.js').then((m) => m.forgeApiModule()));
vi.mock('@forge/kvs', () => import('./fakes/forge.js').then((m) => m.forgeKvsModule()));
vi.mock('@forge/sql', () => import('./fakes/forge.js').then((m) => m.forgeSqlModule()));
vi.mock('@forge/events', () => import('./fakes/forge.js').then((m) => m.forgeEventsModule()));
vi.mock('@forge/teamwork-graph', () => import('./fakes/forge.js').then((m) => m.forgeTeamworkGraphModule()));

const h = await import('./harness.js');
const { world, audit, drain, photosFor, baselinedIssue, uploadAfter, state, SAFE_SEEDS, REPORTER, TECH, DAY } = h;
const { SETTINGS_KEY, DEFAULT_SETTINGS, _resetSettingsMemo } = await import('../../src/settings.js');

h.installLifecycle();

const setHold = async (holdNoCaptureTime) => {
  await world.kvs.set(SETTINGS_KEY, { ...DEFAULT_SETTINGS, enforcement: { ...DEFAULT_SETTINGS.enforcement, holdNoCaptureTime } });
  _resetSettingsMemo();
};

async function liveVerdict(projectKey, seed) {
  const issue = await baselinedIssue(projectKey, seed);
  world.jira.addCommentAs(issue.key, TECH, 'Replaced the cracked panel and sealed the edges.');
  await uploadAfter(issue.key, (await photosFor(seed)).afterFixed);
  await drain();
  return state(issue.key);
}

async function auditVerdict(projectKey, seed) {
  const now = Date.now();
  const p = await photosFor(seed);
  const created = new Date(now - 20 * DAY).toISOString();
  const issue = world.jira.createIssue({
    projectKey,
    summary: 'Cracked panel',
    reporter: REPORTER,
    assignee: TECH,
    status: 'done',
    created,
    resolutiondate: new Date(now - 10 * DAY).toISOString(),
    attachments: [
      { filename: 'IMG_7000.jpg', bytes: p.before, created },
      { filename: 'IMG_7100.jpg', bytes: p.afterFixed, author: TECH, created: new Date(now - 11 * DAY).toISOString() },
    ],
    comments: [{ author: TECH, text: 'Replaced the cracked panel.', created: new Date(now - 11 * DAY).toISOString() }],
  });
  world.jira.events.length = 0; // historical data: no live triggers
  expect((await audit('startAudit', { projectKey, days: 180 })).error).toBeUndefined();
  await drain();
  const report = await audit('getAuditReport', { projectKey });
  return report.items.find((i) => i.issueKey === issue.key);
}

describe('no capture time (#490), opt-in hold', () => {
  it('off (the default): a live check of an upload with no capture time can still pass, with one soft flag', async () => {
    const s = await liveVerdict('NC1', SAFE_SEEDS[1]);
    expect(s.status).toBe('pass');
    expect(s.verdict.flags.map((f) => f.code)).toEqual(['no_exif']);
  }, scaled(60000));

  it('on: a live check of an upload with no capture time goes to Needs review', async () => {
    await setHold(true);
    const s = await liveVerdict('NC2', SAFE_SEEDS[2]);
    expect(s.status).toBe('uncertain');
    expect(s.verdict.reasons).toContain('A reviewer should confirm when the after photo was taken');
  }, scaled(60000));

  it('audits give the same verdict with the setting on and off', async () => {
    const off = await auditVerdict('NC3', SAFE_SEEDS[3]);
    await setHold(true);
    const on = await auditVerdict('NC4', SAFE_SEEDS[4]);
    expect(off.verdict).toBe('pass');
    expect(on.verdict).toBe(off.verdict);
    expect(on.flags.map((f) => f.code)).toEqual(off.flags.map((f) => f.code));
  }, scaled(90000));

  it('an audit of a work item a live check held for no capture time gives the same verdict as with the setting off', async () => {
    await setHold(true);
    const issue = await baselinedIssue('NC5', SAFE_SEEDS[5]);
    world.jira.addCommentAs(issue.key, TECH, 'Replaced the cracked panel and sealed the edges.');
    await uploadAfter(issue.key, (await photosFor(SAFE_SEEDS[5])).afterFixed);
    await drain();
    expect((await state(issue.key)).status).toBe('uncertain');
    const f = world.jira.issue(issue.key).fields; // Done, resolved now
    f.status = { ...f.status, name: 'Done', statusCategory: { id: 3, key: 'done', name: 'Done' } };
    f.resolutiondate = new Date().toISOString();
    world.jira.events.length = 0;
    expect((await audit('startAudit', { projectKey: 'NC5', days: 180 })).error).toBeUndefined();
    await drain();
    const row = (await audit('getAuditReport', { projectKey: 'NC5' })).items.find((i) => i.issueKey === issue.key);
    expect(row.verdict).toBe('pass');
  }, scaled(90000));
});
