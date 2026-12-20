/**
 * E2E: "Reset live samples" (src/resolvers/sampleReset.js on the audit resolver). A live sample is
 * installed like SampleDataInstaller does it, verified through the panel's "Use the sample after photo"
 * (real triggers, verify job, verdict effects), closed, then reset; the same photo then verifies again
 * with the same verdict and no reused-photo flag. Guards: history / non-sample work items, a check in
 * flight, permissions; nothing is deleted when refused. Fake Jira + KVS + Claude (test/integration/fakes).
 */
import { describe, it, expect, vi } from 'vitest';
import { scaled } from '../support/timing.js'; // time limits stretch on a busy machine: test/README.md
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

vi.mock('@forge/api', () => import('./fakes/forge.js').then((m) => m.forgeApiModule()));
vi.mock('@forge/kvs', () => import('./fakes/forge.js').then((m) => m.forgeKvsModule()));
vi.mock('@forge/sql', () => import('./fakes/forge.js').then((m) => m.forgeSqlModule()));
vi.mock('@forge/events', () => import('./fakes/forge.js').then((m) => m.forgeEventsModule()));
vi.mock('@forge/teamwork-graph', () => import('./fakes/forge.js').then((m) => m.forgeTeamworkGraphModule()));

const h = await import('./harness.js');
const { world, audit, panel, drain, gate, state, labels, ADMIN, TECH } = h;
const { APP_ACCOUNT_ID } = await import('./fakes/jira.js');
const plan = await import('../../static/audit/src/lib/samplePlan.js');
const { readStateSeal, sealMatches } = await import('../../src/security/stateSeal.js');

h.installLifecycle();

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.resolve(HERE, '../../static/audit/public');
const MANIFEST = plan.parseManifest(JSON.parse(readFileSync(path.join(PUBLIC, 'sample/manifest.json'), 'utf8')));
const CASE = Object.fromEntries(MANIFEST.cases.map((c) => [c.id, c]));
// The fake model reads "crack = dark region", which the photographic sample scenes don't follow: the
// cases keep their ids, labels and file names, with the synthetic scenes of fakes/images.js as photos.
const SEED = { 'history-01': h.SAFE_SEEDS[3], 'live-01': h.SAFE_SEEDS[0], 'live-02': h.SAFE_SEEDS[1], 'live-07': h.SAFE_SEEDS[2] };
const BROKEN = new Set(['live-02']);
async function photo(id, which) {
  const set = await h.photosFor(SEED[id]);
  const bytes = which === 'before' ? set.before : BROKEN.has(id) ? set.afterBroken : set.afterFixed;
  return { bytes, base64: Buffer.from(bytes).toString('base64'), mimeType: 'image/jpeg' };
}

async function call(name, payload, accountId = ADMIN) {
  const res = await audit(name, payload, accountId);
  if (res && typeof res === 'object' && typeof res.error === 'string' && res.error) throw new Error(res.error);
  return res;
}

/** The installer's steps for a few cases (sampleCreateProject -> create -> before [-> after, comment, close]). */
async function install(ids) {
  await call('sampleCreateProject', { projectKey: 'GHST', name: 'Ghostline Sample' });
  const keys = {};
  for (const id of ids) {
    const c = CASE[id];
    const { issueKey } = await call('sampleCreateIssue', { projectKey: 'GHST', caseId: id, kind: c.kind, meta: c.meta });
    keys[id] = issueKey;
    const b = await photo(id, 'before');
    await call('sampleAttach', { issueKey, filename: plan.sampleFilename(id, 'before', c.before), base64: b.base64, mimeType: b.mimeType });
    if (c.kind === 'history') {
      const a = await photo(id, 'after');
      await new Promise((r) => setTimeout(r, 3));
      await call('sampleAttach', { issueKey, filename: plan.sampleFilename(id, 'after', c.after), base64: a.base64, mimeType: a.mimeType, asTechnician: true });
      await call('sampleComment', { issueKey, text: c.meta.resolutionComment });
      await call('sampleClose', { issueKey });
    }
  }
  await drain();
  return keys;
}

/** The panel's "Use the sample after photo", then the verification it queued. */
async function useSampleAfter(issueKey, id = 'live-01') {
  const c = CASE[id];
  const a = await photo(id, 'after');
  const r = await panel('sampleUseAfterPhoto', { base64: a.base64, mimeType: a.mimeType, comment: c.meta.resolutionComment }, issueKey, ADMIN);
  expect(r.error).toBeUndefined();
  // The sample photo stands in for the sample technician's: whoever clicked is not recorded as having
  // captured it (src/security/capturer.js, #338), so a judge on one account can still review it.
  expect([...world.kvs.store.keys()].filter((k) => k.startsWith('capturer:'))).toEqual([]);
  await drain();
  return state(issueKey);
}

const files = (key) => world.jira.issue(key).fields.attachment.map((a) => a.filename);
const indexed = (key) => [...world.kvs.store.keys()].filter((k) => k.startsWith(`hash:GHST:${key}:`));
const codes = (s) => (s?.verdict?.flags ?? []).map((f) => f.code);

describe('Reset live samples e2e (audit resolver -> Jira + KVS)', () => {
  it('R1. used sample -> verdict -> Done -> reset -> before-only, resealed, reopened; the same photo verifies again the same way', async () => {
    const keys = await install(['history-01', 'live-01']);
    const k = keys['live-01'];
    expect(state(k).status).toBe('baselined');
    const baseline = state(k).baseline;

    // The audit guide's "Verify a fix live" is still to do with only the sample photos installed.
    expect((await call('sampleStatus', { projectKey: 'GHST' })).liveVerdict).toBe(null);
    const first = await useSampleAfter(k);
    expect(first.status).toBe('pass');
    const firstVerdict = first.verdict.verdict;
    // The live check finished: the guide's step is done and names the work item.
    expect((await call('sampleStatus', { projectKey: 'GHST' })).liveVerdict).toMatchObject({ issueKey: k, verdict: 'pass' });
    expect(codes(first)).not.toContain('after_reused_from_other_issue');
    expect(files(k).length).toBeGreaterThan(1);
    expect(indexed(k).length).toBe(2); // before + after
    // Done through the gate, so the reset has to reopen it.
    expect((await world.jira.transitionAs(ADMIN, k, 'done')).status).toBe(204);
    await drain();
    const commentsBefore = world.jira.comments(k).length;
    const verdictLabels = labels(k).filter((l) => /^ghostline-(verified|fail|review)$/.test(l));
    expect(verdictLabels.length).toBe(1);

    // The confirm dialog's list.
    const list = await call('sampleResetAllLive', { projectKey: 'GHST', dryRun: true });
    expect(list.items).toEqual([expect.objectContaining({ issueKey: k, caseId: 'live-01', used: true, done: true, busy: false })]);
    expect(list.items[0].removes).toEqual(expect.arrayContaining(['after-live-01.jpg']));
    expect(files(k).length).toBeGreaterThan(1); // the dry run changed nothing

    // A Teamwork Graph connection exists and the Verified evidence document was published.
    const objectId = `ghostline-evidence-${world.jira.issue(k).id}`;
    world.graph.objects.set(objectId, { id: objectId });
    await world.kvs.set('twg:connection', { connectionId: 'conn-1', name: 'Ghostline' });

    const r = await call('sampleResetLive', { issueKey: k });
    expect(r).toMatchObject({ issueKey: k, caseId: 'live-01', reset: true, reopenedTo: 'To Do' });
    // The old evidence document is gone from the graph, so Rovo no longer shows the old result.
    expect(world.graph.objects.has(objectId)).toBe(false);
    expect(r.removed).toEqual(expect.arrayContaining(['after-live-01.jpg']));
    expect(r.removed.some((f) => /^ghostline-evidence-.*\.png$/.test(f))).toBe(true);

    // Before-only: one photo, the before photo in the index only, no job record, baseline kept.
    expect(files(k)).toEqual([plan.sampleFilename('live-01', 'before', CASE['live-01'].before)]);
    expect(indexed(k)).toHaveLength(1);
    expect((await world.kvs.get(indexed(k)[0])).role).toBe('before');
    expect(await world.kvs.get(`job:${k}`)).toBeUndefined();
    // Its verdict is gone, so the audit guide no longer counts it.
    expect((await call('sampleStatus', { projectKey: 'GHST' })).liveVerdict).toBe(null);
    const s = state(k);
    expect(s).toMatchObject({ status: 'baselined', verdict: null, review: null, confidence: null, priorStatus: null, reopenedAt: null });
    expect(s.baseline).toEqual(baseline);
    expect(sealMatches(s, await readStateSeal(k))).toBe(true);
    expect(world.jira.issue(k).fields.status.name).toBe('To Do');
    expect(labels(k).filter((l) => verdictLabels.includes(l))).toEqual([]);
    // The Done gate is back to "no after photo has been verified yet".
    const g = await gate(k);
    expect(g.result).toBe(false);
    expect(g.errorMessage).toMatch(/no after photo has been verified yet/);
    // Earlier comments stay; one short note by the app names who reset it.
    const comments = world.jira.commentTexts(k);
    expect(comments).toHaveLength(commentsBefore + 1);
    expect(comments.at(-1)).toMatch(/^Ghostline: Sample reset by Ada Admin\./);
    expect(world.jira.comments(k).at(-1).author.accountId).toBe(APP_ACCOUNT_ID);
    // #279: GHST is a software project, so the note is posted as it always was.
    expect(world.jira.comments(k).at(-1).properties).toBeUndefined();
    // Panel: the baseline view with the sample offer.
    const view = await panel('getState', {}, k, ADMIN);
    expect(view).toMatchObject({ sampleCase: 'live-01', issueStatusCategory: 'new', state: { status: 'baselined' } });
    expect(view.photos.after).toBeNull();

    // Idempotent: a second reset changes nothing and says it is ready.
    const writes = () => world.jira.requests.filter((x) => x.method !== 'GET' && !/\/search\//.test(x.path)).length;
    const w0 = writes();
    expect(await call('sampleResetLive', { issueKey: k })).toMatchObject({ reset: false, alreadyReady: true, removed: [] });
    expect(writes()).toBe(w0);
    expect(world.jira.commentTexts(k)).toHaveLength(commentsBefore + 1);

    // Take two: same photo, same verdict, no reused / similar photo flag.
    const second = await useSampleAfter(k);
    expect(second.verdict.verdict).toBe(firstVerdict);
    expect(codes(second)).not.toContain('after_reused_from_other_issue');
    expect(codes(second)).not.toContain('after_similar_to_other_issue');
    expect(codes(second).sort()).toEqual(codes(first).sort());
  }, scaled(120000));

  it('R1b. #279 samples in a Jira Service Management project: the reset note is an internal note', async () => {
    // The samples were loaded into a service project (an admin picked one that exists).
    world.jira.addProject('GHST', 'Ghostline Demo', { projectTypeKey: 'service_desk' });
    const keys = await install(['history-01', 'live-01']);
    const k = keys['live-01'];
    expect(world.jira.issue(k).fields.project.projectTypeKey).toBe('service_desk');
    expect((await useSampleAfter(k)).status).toBe('pass');

    const r = await call('sampleResetLive', { issueKey: k });
    expect(r).toMatchObject({ issueKey: k, caseId: 'live-01', reset: true });

    const note = world.jira.comments(k).at(-1);
    expect(world.jira.commentTexts(k).at(-1)).toMatch(/^Ghostline: Sample reset by Ada Admin\./);
    expect(note.author.accountId).toBe(APP_ACCOUNT_ID);
    // It names an admin and the files removed: not for the requester in the portal.
    expect(note.properties).toEqual([{ key: 'sd.public.comment', value: { internal: true } }]);
    expect(note.jsdPublic).toBe(false);
  }, scaled(60000));

  it('R2. refuses history samples, non-sample and relabelled work items, and a check in flight; nothing is deleted', async () => {
    const keys = await install(['history-01', 'live-01']);
    const hist = keys['history-01'];
    const live = keys['live-01'];
    const histFiles = files(hist);

    let r = await audit('sampleResetLive', { issueKey: hist }, ADMIN);
    expect(r.error).toMatch(/closed history sample/);
    expect(files(hist)).toEqual(histFiles);
    expect(world.jira.issue(hist).fields.status.name).toBe('Done');

    const real = world.jira.createIssue({ projectKey: 'GHST', summary: 'A real work item', reporter: TECH, status: 'done', labels: ['ghostline-verified'] });
    r = await audit('sampleResetLive', { issueKey: real.key }, ADMIN);
    expect(r.error).toMatch(/not a Ghostline sample work item/);
    // Labels alone prove nothing: a real work item relabelled as a live sample has no installer record.
    world.jira.setLabelsAs(ADMIN, real.key, ['ghostline-sample', 'ghostline-sample-live-01']);
    r = await audit('sampleResetLive', { issueKey: real.key }, ADMIN);
    expect(r.error).toMatch(/not a Ghostline sample work item/);
    expect(world.jira.issue(real.key).fields.status.name).toBe('Done');

    // A check in flight: the after photo is attached and the verification is queued but not run yet.
    const a = await photo('live-01', 'after');
    expect((await panel('sampleUseAfterPhoto', { base64: a.base64, mimeType: a.mimeType }, live, ADMIN)).error).toBeUndefined();
    const during = files(live);
    r = await audit('sampleResetLive', { issueKey: live }, ADMIN);
    expect(r.error).toMatch(/wait for the check to finish/i);
    expect(files(live)).toEqual(during);
    expect((await audit('sampleResetAllLive', { projectKey: 'GHST', dryRun: true }, ADMIN)).items[0]).toMatchObject({ busy: true });
    await drain();
    expect((await call('sampleResetLive', { issueKey: live })).reset).toBe(true);
    await drain();

    // The verify job reports done before the evidence image is attached: a fresh pass with no evidence
    // image yet is still being checked (else the image and the old verdict would land after the reset).
    const v = await useSampleAfter(live);
    const { setState } = await import('../../src/pipeline/jira.js');
    await setState(live, { verdict: { ...v.verdict, evidenceAttachmentId: null } });
    const held = files(live);
    r = await audit('sampleResetLive', { issueKey: live }, ADMIN);
    expect(r.error).toMatch(/wait for the check to finish/i);
    expect(files(live)).toEqual(held);
    expect((await audit('sampleResetAllLive', { projectKey: 'GHST', dryRun: true }, ADMIN)).items[0]).toMatchObject({ busy: true });
  }, scaled(120000));

  it('R3. needs Edit work items and Administer projects', async () => {
    const keys = await install(['live-01']);
    const k = keys['live-01'];
    await useSampleAfter(k);
    const before = files(k);
    world.jira.deny(TECH, 'ADMINISTER_PROJECTS', 'GHST');
    let r = await audit('sampleResetLive', { issueKey: k }, TECH);
    expect(r.error).toMatch(/Administer Projects permission on GHST/);
    r = await audit('sampleResetAllLive', { projectKey: 'GHST', dryRun: true }, TECH);
    expect(r.error).toMatch(/Administer Projects/);
    world.jira.deny(ADMIN, 'EDIT_ISSUES', 'GHST');
    r = await audit('sampleResetLive', { issueKey: k }, ADMIN);
    expect(r.error).toMatch(/Administer Projects permission/);
    expect(files(k)).toEqual(before);
    expect(state(k).verdict).toBeTruthy();
  }, scaled(120000));

  it('R4. the app may not delete photos: falls back to the user; without Delete all attachments it stops with a clear message, then completes on retry', async () => {
    const keys = await install(['live-01', 'live-07']);
    const k1 = keys['live-01'];
    const k7 = keys['live-07'];
    await useSampleAfter(k1);
    await useSampleAfter(k7, 'live-07');
    world.jira.refuseAttachmentDeleteAsApp = 403;

    // The admin holds Delete all attachments: the user path deletes them.
    expect(await call('sampleResetLive', { issueKey: k1 })).toMatchObject({ reset: true });
    expect(files(k1)).toHaveLength(1);
    const del = world.jira.requests.filter((x) => x.method === 'DELETE');
    expect(del.some((x) => x.principal === 'user')).toBe(true);

    // Without it: refused, the verdict stays, nothing half-written to the state.
    world.jira.deny(ADMIN, 'DELETE_ALL_ATTACHMENTS', 'GHST');
    const r = await audit('sampleResetLive', { issueKey: k7 }, ADMIN);
    expect(r.error).toMatch(/Ghostline couldn't delete after-live-07\.jpg/);
    expect(r.error).toMatch(/Delete all attachments permission on GHST/);
    expect(state(k7).verdict).toBeTruthy();
    expect(files(k7)).toContain('after-live-07.jpg');
    expect(indexed(k7).length).toBeGreaterThan(1);

    // Fixed: the retry finishes the job.
    world.jira.refuseAttachmentDeleteAsApp = null;
    expect(await call('sampleResetLive', { issueKey: k7 })).toMatchObject({ reset: true });
    expect(files(k7)).toHaveLength(1);
    expect(indexed(k7)).toHaveLength(1);
  }, scaled(120000));

  it('R5. reset all: every used live sample in one call, ready ones untouched', async () => {
    const keys = await install(['live-01', 'live-02', 'live-07']);
    await useSampleAfter(keys['live-01']);
    await useSampleAfter(keys['live-07'], 'live-07');
    const ready = world.jira.commentTexts(keys['live-02']).length;
    const r = await call('sampleResetAllLive', { projectKey: 'GHST' });
    expect(r.items.map((i) => [i.caseId, i.used])).toEqual([
      ['live-01', true],
      ['live-02', false],
      ['live-07', true],
    ]);
    expect(r.results.map((x) => [x.issueKey, x.reset])).toEqual([
      [keys['live-01'], true],
      [keys['live-07'], true],
    ]);
    expect(r.pending).toBeUndefined();
    for (const id of ['live-01', 'live-07']) expect(state(keys[id]).status).toBe('baselined');
    expect(world.jira.commentTexts(keys['live-02'])).toHaveLength(ready);
    const again = await call('sampleResetAllLive', { projectKey: 'GHST', dryRun: true });
    expect(again.items.every((i) => !i.used)).toBe(true);
  }, scaled(120000));

  it('R6. the photo index forgets reset photos: a copy of a reset sample\'s after photo is no longer a reused photo', async () => {
    const keys = await install(['live-01', 'live-02', 'live-07']);
    await useSampleAfter(keys['live-01']);
    const copy = (await photo('live-01', 'after')).bytes;
    // Control: while live-01 still has it, the same photo on another work item is a reused photo.
    expect((await h.uploadAfter(keys['live-02'], copy)).error).toBeUndefined();
    await drain();
    expect(codes(state(keys['live-02']))).toContain('after_reused_from_other_issue');
    // Reset both samples that carry it: nothing in the project has that photo any more.
    const r = await call('sampleResetAllLive', { projectKey: 'GHST' });
    expect(r.results.map((x) => x.reset)).toEqual([true, true]);
    const roles = await Promise.all([...world.kvs.store.keys()].filter((key) => key.startsWith('hash:GHST:')).map(async (key) => (await world.kvs.get(key)).role));
    expect(roles.sort()).toEqual(['before', 'before', 'before']);
    expect((await h.uploadAfter(keys['live-07'], copy)).error).toBeUndefined();
    await drain();
    expect(codes(state(keys['live-07']))).not.toContain('after_reused_from_other_issue');
    expect(codes(state(keys['live-07']))).not.toContain('after_similar_to_other_issue');
  }, scaled(120000));
  it('R7. after a reset, Rovo answers from the live state, not the pre-reset audit row', async () => {
    const keys = await install(['history-01', 'live-01']);
    const k = keys['live-01'];
    expect((await useSampleAfter(k)).status).toBe('pass');
    expect((await world.jira.transitionAs(ADMIN, k, 'done')).status).toBe(204);
    await drain();
    expect((await audit('startAudit', { projectKey: 'GHST', days: 30 }, ADMIN)).error).toBeUndefined();
    await drain();
    expect((await call('sampleResetLive', { issueKey: k })).reset).toBe(true);
    expect(state(k)).toMatchObject({ status: 'baselined', verdict: null });
    const ev = await h.rovo('get-fix-evidence', { issueKey: k }, ADMIN);
    expect(ev.source).not.toBe('audit');
    expect(ev.status).toBe('baselined');
    expect(ev.summary).not.toMatch(/Verified|evidence image is attached/);
    const why = await h.rovo('explain-verdict', { issueKey: k }, ADMIN);
    expect(why.source).not.toBe('audit');
    expect(why.summary ?? '').not.toMatch(/Verified/);
  }, scaled(120000));
});
