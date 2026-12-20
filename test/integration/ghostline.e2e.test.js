/**
 * Ghostline END-TO-END suite: the real handlers from src/index.js running together on an
 * in-memory Forge platform (fakes/forge.js), an in-memory Jira site (fakes/jira.js) and a
 * deterministic, pixel-reading fake of the Anthropic API (fakes/claude.js).
 *
 * Nothing in src/ is mocked: only the @forge/* platform packages are replaced. Product events
 * (created/updated issue, created attachment) are delivered to the app's triggers honouring the
 * manifest's `ignoreSelf: true`, queue pushes are drained into the exported consumers, resolvers
 * are invoked the way Forge does (getDefinitions() handler with {call:{functionKey,payload},context}),
 * and Jira runs the app's own workflow validator (doneGate) on every transition to Done.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach, afterAll } from 'vitest';
import { scaled } from '../support/timing.js'; // time limits stretch on a busy machine: test/README.md
import { Jimp } from 'jimp';

vi.mock('@forge/api', () => import('./fakes/forge.js').then((m) => m.forgeApiModule()));
vi.mock('@forge/kvs', () => import('./fakes/forge.js').then((m) => m.forgeKvsModule()));
vi.mock('@forge/sql', () => import('./fakes/forge.js').then((m) => m.forgeSqlModule()));
vi.mock('@forge/events', () => import('./fakes/forge.js').then((m) => m.forgeEventsModule()));
vi.mock('@forge/teamwork-graph', () => import('./fakes/forge.js').then((m) => m.forgeTeamworkGraphModule()));

const { world, resetWorld, asUserContext } = await import('./fakes/forge.js');
const { APP_ACCOUNT_ID, attachmentMediaId } = await import('./fakes/jira.js');
const { photoSet, scene, decodeBitmap, darkRegion, crackBox, SAFE_SEEDS } = await import('./fakes/images.js');
const app = await import('../../src/index.js');
const { clientConfig } = await import('../../src/pipeline/claude.js');
const { AUDIT_BATCH_SIZE } = await import('../../src/jobs/enqueue.js');

const REPORTER = 'u-reporter';
const TECH = 'u-tech';
const REVIEWER = 'u-reviewer';
const FAKE_KEY = 'sk-ant-test-e2e-fake';
const DAY = 24 * 3600 * 1000;

// ---------------------------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------------------------

const CONSUMERS = {
  'ghostline-baseline': (e) => app.baselineJob(e, { installContext: 'ari:cloud:jira::site/fake' }),
  'ghostline-verify': (e) => app.verifyJob(e, { installContext: 'ari:cloud:jira::site/fake' }),
  'ghostline-audit': (e) => app.auditJob(e, { installContext: 'ari:cloud:jira::site/fake' }),
};

/**
 * Deliver pending Jira product events to the triggers (ignoreSelf: app-generated events are dropped)
 * and drain queued jobs into the consumers until everything settles.
 */
async function drain({ max = 500 } = {}) {
  const log = [];
  for (let i = 0; i < max; i++) {
    if (world.jira.events.length) {
      const ev = world.jira.events.shift();
      if (ev.selfGenerated) continue; // manifest: filter.ignoreSelf = true
      const ctx = { installContext: 'ari:cloud:jira::site/fake' };
      if (ev.eventType === 'avi:jira:created:issue' || ev.eventType === 'avi:jira:created:attachment') {
        log.push({ trigger: ev.eventType, result: await world.withNoUser(() => app.onIssueCreated(ev, ctx)) });
      } else if (ev.eventType === 'avi:jira:updated:issue') {
        log.push({ trigger: ev.eventType, result: await world.withNoUser(() => app.onIssueUpdated(ev, ctx)) });
      }
      continue;
    }
    if (world.queue.length) {
      const job = world.queue.shift();
      const handler = CONSUMERS[job.queueKey];
      if (!handler) throw new Error(`no consumer for queue ${job.queueKey}`);
      const event = { body: job.body, queueName: job.queueKey, jobId: job.jobId, retryContext: { retryCount: 0 } };
      log.push({ queue: job.queueKey, body: job.body, result: await world.withNoUser(() => handler(event)) });
      continue;
    }
    return log;
  }
  throw new Error('drain did not settle');
}

/** Invoke a Custom UI resolver function exactly like Forge does (getDefinitions() shape). */
async function invoke(resolver, functionKey, payload = {}, { issueKey = null, accountId = TECH, moduleKey = 'ghostline-panel' } = {}) {
  const issue = issueKey ? world.jira.issue(issueKey) : null;
  const context = {
    cloudId: 'fake-cloud',
    moduleKey,
    localId: `ari:${moduleKey}`,
    extension: issue
      ? { type: 'jira:issuePanel', issue: { id: issue.id, key: issue.key, type: 'Task', typeId: '10001' }, project: { id: issue.fields.project.id, key: issue.fields.project.key, type: 'software' } }
      : { type: 'jira:globalPage' },
  };
  return asUserContext(accountId, () =>
    resolver({ call: { functionKey, payload, jobId: undefined }, context }, { principal: { accountId }, installContext: 'ari:cloud:jira::site/fake' }),
  );
}

const panel = (fn, payload, issueKey, accountId = TECH) => invoke(app.panelResolver, fn, payload, { issueKey, accountId });
const audit = (fn, payload, accountId = REVIEWER) => invoke(app.auditResolver, fn, payload, { accountId, moduleKey: 'ghostline-audit' });
const rovo = (moduleKey, payload, accountId = REVIEWER) =>
  asUserContext(accountId, () => app.rovoActions({ ...payload, context: { cloudId: 'fake-cloud', moduleKey } }, { moduleKey, principal: { accountId } }));

/** The workflow validator as Jira invokes it (no user principal). */
const gate = (issueKey) =>
  world.withNoUser(() =>
    app.doneGate({ issue: { key: issueKey }, transition: { from: { id: '3' }, to: { id: '10001' } }, context: { cloudId: 'fake-cloud', moduleKey: 'ghostline-done-gate' } }),
  );

const photos = new Map();
async function photosFor(seed) {
  if (!photos.has(seed)) photos.set(seed, await photoSet(seed));
  return photos.get(seed);
}

/** Reporter files a work item with a BEFORE photo (as a user, through Jira). */
async function fileIssue(projectKey, seed, { summary, comments = [] } = {}) {
  const p = await photosFor(seed);
  const created = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
  return world.jira.createIssue({
    projectKey,
    summary: summary || `Cracked wall panel in plant room ${seed}`,
    description: 'Dark crack across the panel next to the conduit.',
    reporter: REPORTER,
    assignee: TECH,
    status: 'inprogress',
    created,
    attachments: [{ filename: `IMG_${1000 + seed}.jpg`, bytes: p.before, mimeType: 'image/jpeg', created }],
    comments,
  });
}

/** Panel capture of an AFTER photo (base64 JPEG, like the Custom UI sends it). */
const uploadAfter = (issueKey, bytes, { alignmentScore = 0.82 } = {}) =>
  panel('uploadAfterPhoto', { base64: Buffer.from(bytes).toString('base64'), mimeType: 'image/jpeg', alignmentScore, source: 'camera' }, issueKey);

const state = (key) => world.jira.property(key, 'ghostline');
const labels = (key) => world.jira.issue(key).fields.labels;

function iou(a, b) {
  const ix = Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1));
  const iy = Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
  const inter = ix * iy;
  const area = (r) => (r.x2 - r.x1) * (r.y2 - r.y1);
  return inter / (area(a) + area(b) - inter);
}

/** Issue filed + baseline built through the real trigger -> queue -> consumer path. */
async function baselinedIssue(projectKey, seed, opts) {
  const issue = await fileIssue(projectKey, seed, opts);
  await drain();
  expect(state(issue.key)?.status).toBe('baselined');
  return issue;
}

// ---------------------------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------------------------

let savedKey;
beforeAll(() => {
  savedKey = process.env.ANTHROPIC_API_KEY;
  clientConfig.retryBaseMs = 0;
  world.withNoUser = async (fn) => {
    const prev = world.currentUser;
    world.currentUser = null;
    try {
      return await fn();
    } finally {
      world.currentUser = prev;
    }
  };
});

afterAll(() => {
  if (savedKey === undefined) delete process.env.ANTHROPIC_API_KEY;
  else process.env.ANTHROPIC_API_KEY = savedKey;
});

beforeEach(() => {
  resetWorld();
  process.env.ANTHROPIC_API_KEY = FAKE_KEY;
  delete process.env.GHOSTLINE_MODEL_LIVE;
  delete process.env.GHOSTLINE_MODEL_AUDIT;
  world.jira.addUser({ accountId: REPORTER, displayName: 'Rita Reporter' });
  world.jira.addUser({ accountId: TECH, displayName: 'Tom Technician' });
  world.jira.addUser({ accountId: REVIEWER, displayName: 'Vera Reviewer' });
  // Jira runs the app's workflow validator on every transition to Done.
  world.jira.validators.push(({ issue }) => gate(issue.key));
});

afterEach(() => {
  // Gaps in the fakes or contract violations must never pass silently.
  expect(world.jira.unhandled).toEqual([]);
  expect(world.claude.anomalies).toEqual([]);
  expect(world.queue).toEqual([]);
});

// ---------------------------------------------------------------------------------------------
// Scenarios
// ---------------------------------------------------------------------------------------------

describe('Ghostline e2e (real handlers, fake Forge + Jira + Claude)', () => {
  it('1. issue created with a BEFORE photo -> onIssueCreated -> baseline job -> baselined with defectBox', async () => {
    const seed = SAFE_SEEDS[0];
    const issue = await fileIssue('BASE', seed);
    const log = await drain();

    // Both product events reached the trigger; only one baseline was queued (de-dup on the KVS job).
    const triggers = log.filter((l) => l.trigger);
    expect(triggers.map((t) => t.result.reason).sort()).toEqual(['baseline-queued', 'job-in-flight']);
    const jobs = log.filter((l) => l.queue === 'ghostline-baseline');
    expect(jobs).toHaveLength(1);
    expect(jobs[0].body).toEqual({ issueKey: issue.key });
    expect(jobs[0].result.ok).toBe(true);
    expect(world.claude.byKind.baseline).toBe(1);

    const s = state(issue.key);
    expect(s.status).toBe('baselined');
    const beforeId = issue.fields.attachment[0].id;
    expect(s.baseline.before.attachmentId).toBe(beforeId);
    expect(s.baseline.before.dhash).toMatch(/^[0-9a-f]{16}$/);
    expect(s.baseline.before.analysedSize).toEqual({ width: 640, height: 480 });
    expect(s.baseline.defectLabel).toMatch(/crack/);
    expect(s.baseline.defectBox).toBeTruthy();
    // The model's box is on the real crack (normalized 640x480 == original pixel space).
    expect(iou(s.baseline.defectBox, crackBox(seed))).toBeGreaterThan(0.5);

    // Photo indexed for reuse/recurrence forensics; job record finished.
    const idx = await world.kvs.get(`hash:BASE:${issue.key}:${beforeId}`);
    expect(idx).toMatchObject({ role: 'before', status: 'baselined', dhash: s.baseline.before.dhash });
    expect((await world.kvs.get(`job:${issue.key}`)).state).toBe('done');

    // Panel + lozenge read the same state.
    const gs = await panel('getState', {}, issue.key);
    expect(gs.error).toBeUndefined();
    expect(gs.state.status).toBe('baselined');
    expect(gs.photos.before.id).toBe(beforeId);
    expect(gs.photos.after).toBeNull();
    expect(gs.hasApiKey).toBe(true);
    const img = await panel('getImage', { attachmentId: beforeId, maxEdge: 512 }, issue.key);
    expect(img.dataUrl).toMatch(/^data:image\/jpeg;base64,/);
    expect(Math.max(img.width, img.height)).toBe(512);
    const loz = await world.withNoUser(() => app.statusLozenge({ extension: { issue: { key: issue.key } } }));
    expect(loz.status.value).toEqual({ label: 'Ready for after photo', type: 'new' });

    // Gate blocks with guidance until an AFTER photo is verified.
    const g = await gate(issue.key);
    expect(g.result).toBe(false);
    expect(g.errorMessage).toBe(
      'Ghostline: Done is blocked because no after photo has been verified yet. Open the Ghostline panel to capture an after photo of the repair, or to verify one that is already attached.',
    );
  }, scaled(60000));

  it('2. panel uploadAfterPhoto -> verify job -> PASS: property, evidence comment + PNG, labels; doneGate allows; closeAsVerified transitions', async () => {
    const seed = SAFE_SEEDS[1];
    const p = await photosFor(seed);
    const issue = await baselinedIssue('PASS', seed);
    world.jira.addCommentAs(issue.key, TECH, 'Replaced the cracked panel and sealed the edges.');
    const callsBefore = { ...world.claude.byKind };

    const up = await uploadAfter(issue.key, p.afterFixed);
    expect(up.error).toBeUndefined();
    expect(up.queued).toBe(true);
    expect(up.attachmentId).toMatch(/^\d+$/);
    expect(state(issue.key).status).toBe('verifying');
    expect(state(issue.key).capture).toMatchObject({ attachmentId: up.attachmentId, alignmentScore: 0.82, source: 'camera' });
    expect(world.queue).toHaveLength(1);
    expect(world.queue[0]).toMatchObject({ queueKey: 'ghostline-verify', body: { issueKey: issue.key, mode: 'live', afterAttachmentId: up.attachmentId, alignmentScore: 0.82, captureSource: 'camera' } });
    expect(world.queue[0].concurrency).toMatchObject({ limit: 1 });
    // Gate refuses while verifying.
    expect((await gate(issue.key)).errorMessage).toBe(
      'Ghostline: Done is blocked while Ghostline verifies the fix, which usually takes under a minute. Try again shortly.',
    );

    const log = await drain();
    const verify = log.find((l) => l.queue === 'ghostline-verify');
    expect(verify.result.ok).toBe(true);
    expect(verify.result.effects.errors).toEqual([]);

    const s = state(issue.key);
    expect(s.status).toBe('pass');
    expect(s.confidence).toBeGreaterThanOrEqual(70);
    expect(s.verdict).toMatchObject({ verdict: 'pass', samePlace: 'yes', defectResolved: 'yes', claimSupported: 'yes' });
    expect(s.verdict.after.attachmentId).toBe(up.attachmentId);
    expect(s.verdict.resolutionComment).toMatch(/Replaced the cracked panel/);
    expect(s.verdict.flags.filter((f) => f.hard)).toEqual([]);
    expect(s.verdict.afterRegionBox).toBeTruthy();
    expect(s.verdict.remainingDefectBox).toBeNull();
    expect(world.claude.byKind.pair - callsBefore.pair).toBe(1);
    expect(world.claude.byKind.compare - callsBefore.compare).toBe(1);
    expect(world.claude.byKind.claim - callsBefore.claim).toBe(1);

    // Evidence PNG uploaded to the issue and its id stored on the property.
    const evidence = world.jira.issue(issue.key).fields.attachment.filter((a) => a.filename.startsWith('ghostline-evidence-'));
    expect(evidence).toHaveLength(1);
    expect(evidence[0].mimeType).toBe('image/png');
    expect(evidence[0].author.accountId).toBe(APP_ACCOUNT_ID);
    expect(s.verdict.evidenceAttachmentId).toBe(evidence[0].id);
    const png = world.jira.attachmentBytes(evidence[0].id);
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    const card = await Jimp.fromBuffer(png);
    expect(card.bitmap.width).toBeGreaterThan(640);

    // Comment + labels.
    const verdictComment = world.jira
      .comments(issue.key)
      .map((c) => c.body)
      .find((body) => body.content[0]?.attrs?.panelType === 'success');
    expect(verdictComment).toBeTruthy();
    expect(verdictComment.content[0].content[0].content[0]).toMatchObject({ type: 'text', text: 'Verified.' });
    expect(verdictComment.content[1]).toMatchObject({
      type: 'mediaSingle',
      attrs: { layout: 'center' },
      content: [{ type: 'media', attrs: { type: 'file', id: attachmentMediaId(evidence[0].id), collection: '' } }],
    });
    expect(verdictComment.content[2].content.filter((n) => n.type === 'status').map((n) => n.attrs)).toEqual([
      { text: 'Yes', color: 'green' },
      { text: 'Yes', color: 'green' },
      { text: 'Yes', color: 'green' },
    ]);
    expect(verdictComment.content.at(-1).content[0].text).toMatch(
      /^Sure, \d+%\. Checked by Ghostline with photo checks and Claude vision, .+ UTC\.$/,
    );
    expect(world.jira.comments(issue.key).at(-1).author.accountId).toBe(APP_ACCOUNT_ID);
    expect(labels(issue.key)).toContain('ghostline-verified');
    expect(labels(issue.key)).not.toContain('ghostline-fail');

    // KVS index of the AFTER photo carries the verdict status (recurrence candidates need it).
    const idx = await world.kvs.get(`hash:PASS:${issue.key}:${up.attachmentId}`);
    expect(idx).toMatchObject({ role: 'after', status: 'pass' });

    // The issue property must stay well inside Jira's 32 KB limit.
    expect(Buffer.byteLength(JSON.stringify(s))).toBeLessThan(24 * 1024);

    // Gate + lozenge + close.
    expect(await gate(issue.key)).toEqual({ result: true });
    const loz = await world.withNoUser(() => app.statusLozenge({ extension: { issue: { key: issue.key } } }));
    expect(loz.status.value).toMatchObject({ type: 'success' });
    const closed = await panel('closeAsVerified', {}, issue.key);
    expect(closed).toEqual({ ok: true });
    expect(world.jira.issue(issue.key).fields.status.statusCategory.key).toBe('done');
    expect(world.jira.issue(issue.key).fields.resolutiondate).toBeTruthy();
    // The app's own transition must not re-trigger anything (ignoreSelf), and nothing is queued.
    const after = await drain();
    expect(after.filter((l) => l.queue)).toEqual([]);
  }, scaled(60000));

  it('2b. Teamwork Graph connected -> a PASS verdict is published as an evidence object', async () => {
    const connected = await world.withNoUser(() => app.twgConnectionChange({ action: 'CREATED', connectionId: 'conn-e2e', name: 'Ghostline' }));
    expect(connected.success).toBe(true);
    const seed = SAFE_SEEDS[9];
    const issue = await baselinedIssue('TWG', seed);
    await uploadAfter(issue.key, (await photosFor(seed)).afterFixed);
    await drain();
    expect(state(issue.key).status).toBe('pass');
    const sent = world.graph.calls.filter((c) => c.op === 'setObjects');
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every((c) => c.request.connectionId === 'conn-e2e')).toBe(true);
    const objects = [...world.graph.objects.values()];
    const mine = objects.find((o) => JSON.stringify(o).includes(issue.key));
    expect(mine, JSON.stringify(objects).slice(0, 500)).toBeTruthy();
    expect(JSON.stringify(mine)).toMatch(new RegExp(`"displayName":"Proof-of-fix evidence ${issue.key} [^"]*: Verified"`));
    expect(JSON.stringify(mine)).toContain('Result: Verified (the visual check said Verified, ');
  }, scaled(60000));

  it('3. FAIL: defect still visible -> doneGate blocks with an actionable message, ghostline-fail label; a new good photo then passes', async () => {
    const seed = SAFE_SEEDS[2];
    const p = await photosFor(seed);
    const issue = await baselinedIssue('FAIL', seed);
    world.jira.addCommentAs(issue.key, TECH, 'Fixed.');
    world.jira.rejectNotifyUsersFalse = true; // label edits must fall back to a plain PUT

    await uploadAfter(issue.key, p.afterBroken);
    await drain();
    const s = state(issue.key);
    expect(s.status).toBe('fail');
    expect(s.verdict).toMatchObject({ verdict: 'fail', samePlace: 'yes', defectResolved: 'no' });
    expect(s.verdict.reasons[0]).toMatch(/^The reported problem is still visible in the after photo \((sure|fairly sure), \d+%\)$/);
    // The remaining-defect box, mapped back from crop coordinates, lands on the real crack.
    const truth = darkRegion(await decodeBitmap(p.afterBroken)).box;
    expect(s.verdict.remainingDefectBox).toBeTruthy();
    expect(iou(s.verdict.remainingDefectBox, truth)).toBeGreaterThan(0.5);

    expect(labels(issue.key)).toContain('ghostline-fail');
    expect(labels(issue.key)).not.toContain('ghostline-verified');
    expect(world.jira.comments(issue.key).some((c) => c.body.content[0]?.attrs?.panelType === 'error')).toBe(true);
    expect(world.jira.issue(issue.key).fields.attachment.some((a) => a.filename.startsWith('ghostline-evidence-'))).toBe(true);

    const g = await gate(issue.key);
    expect(g.result).toBe(false);
    expect(g.errorMessage).toMatch(
      /^Ghostline: Done is blocked because the after photo doesn't show the fix yet\. The reported problem is still visible in the after photo \((sure|fairly sure), \d+%\)\. Open the Ghostline panel to capture a new after photo\.$/,
    );
    expect(g.errorMessage.length).toBeLessThanOrEqual(300);

    // Neither the panel nor a user can close it: Jira runs the validator and shows its message.
    expect((await panel('closeAsVerified', {}, issue.key)).ok).toBe(false);
    const t = await world.jira.transitionAs(TECH, issue.key, 'done');
    expect(t.status).toBe(400);
    expect(t.body.errorMessages[0]).toBe(g.errorMessage);
    expect(world.jira.issue(issue.key).fields.status.statusCategory.key).not.toBe('done');

    // Re-verification with a real fix flips the outcome and the labels.
    await uploadAfter(issue.key, p.afterFixed);
    await drain();
    expect(state(issue.key).status).toBe('pass');
    expect(labels(issue.key)).toContain('ghostline-verified');
    expect(labels(issue.key)).not.toContain('ghostline-fail');
    expect((await gate(issue.key)).result).toBe(true);
  }, scaled(90000));

  it('3b. FAIL: AFTER photo of a different place', async () => {
    const seed = SAFE_SEEDS[3];
    const p = await photosFor(seed);
    const issue = await baselinedIssue('WRONG', seed);
    await uploadAfter(issue.key, p.wrongScene);
    await drain();
    const s = state(issue.key);
    expect(s.status).toBe('fail');
    expect(s.verdict.samePlace).toBe('no');
    expect(s.verdict.reasons[0]).toMatch(/^The after photo shows a different place \((sure|fairly sure), \d+%\)$/);
    expect(world.claude.byKind.compare).toBe(0); // no point zooming into a different place
    expect((await gate(issue.key)).result).toBe(false);
  }, scaled(60000));

  it('4. reused photo across issues -> hard-flag FAIL without calling Claude', async () => {
    const [sa, sb, sc] = [SAFE_SEEDS[4], SAFE_SEEDS[5], SAFE_SEEDS[6]];
    const pa = await photosFor(sa);
    const a = await baselinedIssue('REUSE', sa);
    await uploadAfter(a.key, pa.afterFixed);
    await drain();
    expect(state(a.key).status).toBe('pass');

    const b = await baselinedIssue('REUSE', sb);
    const calls = world.claude.count;
    await uploadAfter(b.key, pa.afterFixed); // the very same photo, re-uploaded on another work item
    await drain();
    const s = state(b.key);
    expect(s.status).toBe('fail');
    expect(s.confidence).toBe(95);
    const reused = s.verdict.flags.find((f) => f.code === 'after_reused_from_other_issue');
    expect(reused).toMatchObject({ hard: true });
    expect(reused.detail).toContain(a.key);
    expect(world.claude.count).toBe(calls); // forensics decided; no model call
    expect(labels(b.key)).toContain('ghostline-fail');
    expect((await gate(b.key)).result).toBe(false);
    // The honest original stays verified, even when it is re-verified after the copy was indexed.
    expect(state(a.key).status).toBe('pass');
    const again = await panel('requestVerify', { afterAttachmentId: state(a.key).verdict.after.attachmentId }, a.key);
    expect(again).toEqual({ queued: true });
    await drain();
    expect(state(a.key).status, state(a.key).verdict.reasons.join(' | ')).toBe('pass');
    expect(state(a.key).verdict.flags.map((f) => f.code)).not.toContain('after_reused_from_other_issue');

    // Same issue: the BEFORE photo re-uploaded as the AFTER photo.
    const pc = await photosFor(sc);
    const c = await baselinedIssue('REUSE', sc);
    const calls2 = world.claude.count;
    await uploadAfter(c.key, pc.before);
    await drain();
    expect(state(c.key).status).toBe('fail');
    expect(state(c.key).verdict.flags.map((f) => f.code)).toContain('after_identical_to_before');
    expect(world.claude.count).toBe(calls2);
  }, scaled(90000));

  it('5. UNCERTAIN -> review queue -> submitReview approve -> override_pass -> doneGate allows; calibration records it', async () => {
    const seed = SAFE_SEEDS[7];
    const p = await photosFor(seed);
    const marker = 'mk5lowconf';
    world.claude.when(marker, { compare: { defectResolved: 'yes', resolvedConfidence: 55 } });
    const issue = await baselinedIssue('REV', seed, { summary: `Cracked panel ${marker}` });
    world.jira.addCommentAs(issue.key, TECH, 'Replaced the panel.');
    await uploadAfter(issue.key, p.afterFixed);
    await drain();

    const s = state(issue.key);
    expect(s.status).toBe('uncertain');
    expect(s.verdict.verdict).toBe('uncertain');
    expect(s.verdict.reasons).toContain('Ghostline is unsure (55%), but this project needs 70% to verify a fix');
    expect(labels(issue.key)).toContain('ghostline-review');
    // #96: a Needs review verdict gets the evidence card too, shown inline in the comment.
    const evidence = world.jira.issue(issue.key).fields.attachment.filter((a) => a.filename.startsWith('ghostline-evidence-'));
    expect(evidence).toHaveLength(1);
    expect(s.verdict.evidenceAttachmentId).toBe(evidence[0].id);
    const reviewComment = world.jira
      .comments(issue.key)
      .map((c) => c.body)
      .find((body) => body.content[0]?.attrs?.panelType === 'warning');
    expect(reviewComment.content[0].content[0].content[0]).toMatchObject({ type: 'text', text: 'Needs review.' });
    expect(reviewComment.content[1]).toMatchObject({
      type: 'mediaSingle',
      content: [{ type: 'media', attrs: { type: 'file', id: attachmentMediaId(evidence[0].id), collection: '' } }],
    });
    const g = await gate(issue.key);
    expect(g.result).toBe(false);
    expect(g.errorMessage).toBe('Ghostline: Done is blocked because the fix is waiting for a reviewer. It is in the review queue on the Ghostline audit page.');

    const queue = await audit('listReviewQueue', { projectKey: 'REV' });
    expect(queue.error).toBeUndefined();
    expect(queue.map((q) => q.issueKey)).toEqual([issue.key]);
    expect(queue[0]).toMatchObject({ projectKey: 'REV', verdict: 'uncertain', beforeId: s.baseline.before.attachmentId, afterId: s.verdict.after.attachmentId });
    const all = await audit('listReviewQueue', {});
    expect(all.map((q) => q.issueKey)).toContain(issue.key);

    const r = await audit('submitReview', { issueKey: issue.key, decision: 'approve', note: 'Panel replaced; crack gone on site.' });
    expect(r).toEqual({ ok: true, status: 'override_pass' });
    const s2 = state(issue.key);
    expect(s2.status).toBe('override_pass');
    expect(s2.review).toMatchObject({ decision: 'approve', note: 'Panel replaced; crack gone on site.' });
    // #128: who reviewed stays in Forge SQL (reportable), never in the user-readable property.
    expect(s2.review).not.toHaveProperty('reviewerAccountId');
    expect(labels(issue.key)).not.toContain('ghostline-review');
    expect(world.jira.commentTexts(issue.key).some((t) => t.startsWith('Ghostline review:'))).toBe(true);
    expect(await gate(issue.key)).toEqual({ result: true });
    expect((await world.kvs.get(`hash:REV:${issue.key}:${s.verdict.after.attachmentId}`)).status).toBe('override_pass');

    const cal = await audit('getCalibration', { projectKey: 'REV' });
    expect(cal.error).toBeUndefined();
    expect(cal.total).toBe(1);
    expect(cal.threshold).toBe(70);
    expect(cal.recent[0]).toMatchObject({ issueKey: issue.key, projectKey: 'REV', modelVerdict: 'uncertain', decision: 'approve' });
    // The calibration page never shows who reviewed: the account id stays in SQL, not in the answer.
    expect(cal.recent[0]).not.toHaveProperty('reviewerAccountId');
    expect(await audit('listReviewQueue', { projectKey: 'REV' })).toEqual([]);

    // The reviewer decision is fed back as a few-shot exemplar on the next verification.
    const seed2 = SAFE_SEEDS[8];
    const issue2 = await baselinedIssue('REV', seed2);
    await uploadAfter(issue2.key, (await photosFor(seed2)).afterFixed);
    await drain();
    const lastCompare = world.claude.calls.filter((c) => c.kind === 'compare').at(-1);
    expect(lastCompare.text).toContain('Panel replaced; crack gone on site.');
  }, scaled(90000));

  it('6. audit: 12 closed issues -> startAudit -> drain -> getAuditReport stillBrokenRate', async () => {
    const seeds = SAFE_SEEDS.slice(10, 22);
    const now = Date.now();
    const keys = [];
    for (let i = 0; i < 12; i++) {
      const p = await photosFor(seeds[i]);
      const created = new Date(now - 40 * DAY + i * 3600e3).toISOString();
      // 0-7 genuinely fixed, 8-10 still broken, 11 "fixed" with AUD-1's after photo recycled (later).
      const afterBytes = i <= 7 ? p.afterFixed : i <= 10 ? p.afterBroken : (await photosFor(seeds[0])).afterFixed;
      const issue = world.jira.createIssue({
        projectKey: 'AUD',
        summary: `Cracked panel ${i + 1}`,
        reporter: REPORTER,
        assignee: i % 2 ? TECH : 'u-tech2',
        status: 'done',
        created,
        resolutiondate: new Date(now - 10 * DAY + i * 3600e3).toISOString(),
        attachments: [
          { filename: `IMG_${2000 + i}.jpg`, bytes: p.before, created },
          { filename: `IMG_${3000 + i}.jpg`, bytes: afterBytes, author: i % 2 ? TECH : 'u-tech2', created: new Date(now - 11 * DAY + i * 3600e3).toISOString() },
        ],
        comments: [{ author: i % 2 ? TECH : 'u-tech2', text: 'Replaced the cracked panel.', created: new Date(now - 11 * DAY + i * 3600e3).toISOString() }],
      });
      keys.push(issue.key);
    }
    world.jira.addUser({ accountId: 'u-tech2', displayName: 'Tia Tech' });
    // Noise: a Done issue without photos, an open issue, and an issue resolved outside the window.
    world.jira.createIssue({ projectKey: 'AUD', summary: 'No photos', reporter: REPORTER, status: 'done', created: new Date(now - 5 * DAY).toISOString(), resolutiondate: new Date(now - 4 * DAY).toISOString() });
    await fileIssue('AUD', SAFE_SEEDS[30]);
    world.jira.events.length = 0; // historical data: no live triggers
    const commentsBefore = keys.map((k) => world.jira.comments(k).length);

    const started = await audit('startAudit', { projectKey: 'AUD', days: 180 });
    expect(started.error).toBeUndefined();
    expect(started.run).toMatchObject({ projectKey: 'AUD', state: 'running', total: 13, eligible: 12 });
    // Every eligible key is queued exactly once, in events of at most AUDIT_BATCH_SIZE keys, oldest AFTER photo first.
    const queuedKeys = world.queue.flatMap((q) => q.body.issueKeys);
    expect([...queuedKeys].sort()).toEqual([...keys].sort());
    expect(world.queue.every((q) => q.queueKey === 'ghostline-audit' && q.body.issueKeys.length <= AUDIT_BATCH_SIZE)).toBe(true);
    expect(queuedKeys.indexOf(keys[0])).toBeLessThan(queuedKeys.indexOf(keys[11]));

    await drain();
    const report = await audit('getAuditReport', { projectKey: 'AUD' });
    expect(report.error).toBeUndefined();
    expect(report.run).toMatchObject({ state: 'done', total: 13, eligible: 12, processed: 12 });
    expect(report.run.finishedAt).toBeTruthy();
    const byKey = Object.fromEntries(report.items.map((i) => [i.issueKey, i]));
    expect(Object.keys(byKey).sort()).toEqual([...keys].sort());
    for (let i = 0; i <= 7; i++) expect(byKey[keys[i]].verdict, `${keys[i]} genuinely fixed: ${byKey[keys[i]].reasons.join(' | ')}`).toBe('pass');
    for (let i = 8; i <= 10; i++) expect(byKey[keys[i]].verdict, `${keys[i]} still broken: ${byKey[keys[i]].reasons.join(' | ')}`).toBe('fail');
    expect(byKey[keys[11]].verdict).toBe('fail');
    // The recycled copy (uploaded later) is the one flagged, never the honest original.
    expect(byKey[keys[11]].flags.map((f) => f.code)).toContain('after_reused_from_other_issue');
    expect(byKey[keys[0]].flags.map((f) => f.code)).not.toContain('after_reused_from_other_issue');
    expect(report.summary.reusedClusters).toEqual([[keys[0], keys[11]]]);
    expect(report.summary.counts).toEqual({ pass: 8, fail: 4, uncertain: 0, skipped: 0 });
    expect(report.summary.stillBrokenRate).toBeCloseTo(4 / 12, 4);
    expect(report.summary.byAssignee.reduce((n, a) => n + a.total, 0)).toBe(12);
    expect(report.run.counts).toEqual({ pass: 8, fail: 4, uncertain: 0, skipped: 0 });

    // The dashboard gadget combines Jira's own numbers with the audit verdicts.
    const rate = await invoke(app.gadgetResolver, 'getFixRate', { projectKey: 'AUD', days: 90 }, { accountId: REVIEWER, moduleKey: 'ghostline-fix-rate-gadget' });
    expect(rate.error).toBeUndefined();
    expect(rate.reported).toMatchObject({ done: 13, active: 14 });
    expect(rate.breakdown).toMatchObject({ verified: 8, broken: 4, unverified: 1 });
    expect(rate.verified).toMatchObject({ judged: 12, fromAudit: 12, fromLive: 0 });
    expect(rate.verified.passShare).toBeCloseTo(8 / 12, 4);
    expect(rate.auditRun.id).toBe(report.run.id);

    // Audit mode is silent on historical tickets.
    expect(keys.map((k) => world.jira.comments(k).length)).toEqual(commentsBefore);
    for (const k of keys) expect(labels(k).filter((l) => l.startsWith('ghostline-'))).toEqual([]);
  }, scaled(240000));

  it('6b. audit of a reviewer-approved, closed work item never touches its live state', async () => {
    const seed = SAFE_SEEDS[31];
    const marker = 'mk6blive';
    world.claude.when(marker, { compare: { defectResolved: 'yes', resolvedConfidence: 50 } });
    const issue = await baselinedIssue('LIVE', seed, { summary: `Cracked panel ${marker}` });
    await uploadAfter(issue.key, (await photosFor(seed)).afterFixed);
    await drain();
    expect(state(issue.key).status).toBe('uncertain');
    expect((await audit('submitReview', { issueKey: issue.key, decision: 'approve', note: 'ok on site' })).ok).toBe(true);
    const t = await world.jira.transitionAs(TECH, issue.key, 'done');
    expect(t.status).toBe(204);
    await drain();
    const before = state(issue.key);
    const comments = world.jira.comments(issue.key).length;
    const lbls = [...labels(issue.key)];

    const started = await audit('startAudit', { projectKey: 'LIVE', days: 30 });
    expect(started.run).toMatchObject({ eligible: 1 });
    await drain();
    const after = state(issue.key);
    expect(after.status).toBe('override_pass');
    expect(after.review).toEqual(before.review);
    expect(after.verdict.after.attachmentId).toBe(before.verdict.after.attachmentId);
    expect(world.jira.comments(issue.key).length).toBe(comments);
    expect(labels(issue.key)).toEqual(lbls);
    expect(await gate(issue.key)).toEqual({ result: true });
    const report = await audit('getAuditReport', { projectKey: 'LIVE' });
    expect(report.items.map((i) => i.issueKey)).toEqual([issue.key]);
    expect(report.run.state).toBe('done');
  }, scaled(60000));

  it('7. Rovo actions: get-fix-evidence, run-fix-audit, get-audit-report, list-review-queue, find-recurrences', async () => {
    const [s1, s2, s3, s4] = [SAFE_SEEDS[22], SAFE_SEEDS[23], SAFE_SEEDS[24], SAFE_SEEDS[25]];
    const marker = 'mk7review';
    world.claude.when(marker, { pair: { samePlace: 'uncertain', samePlaceConfidence: 40 } });
    const passed = await baselinedIssue('ROVO', s1);
    await uploadAfter(passed.key, (await photosFor(s1)).afterFixed);
    const review = await baselinedIssue('ROVO', s2, { summary: `Cracked panel ${marker}` });
    await uploadAfter(review.key, (await photosFor(s2)).afterFixed);
    await drain();
    expect(state(passed.key).status).toBe('pass');
    expect(state(review.key).status).toBe('uncertain');

    const ev = await rovo('get-fix-evidence', { issueKey: passed.key.toLowerCase() });
    expect(ev.error).toBeUndefined();
    expect(ev).toMatchObject({ issueKey: passed.key, status: 'pass', gateOpen: true, verdict: 'pass', samePlace: 'yes', defectResolved: 'yes' });
    expect(ev.evidenceAttachmentId).toBe(state(passed.key).verdict.evidenceAttachmentId);
    expect(ev.job).toMatchObject({ kind: 'verify', state: 'done' });

    // Authorization: a user who cannot browse the project gets "not found".
    world.jira.deny('u-outsider', 'BROWSE_PROJECTS', 'ROVO');
    const denied = await rovo('get-fix-evidence', { issueKey: passed.key }, 'u-outsider');
    expect(denied.error).toMatch(/not found or you do not have permission/);

    const rq = await rovo('list-review-queue', { projectKey: 'ROVO' });
    expect(rq).toMatchObject({ projectKey: 'ROVO', count: 1 });
    expect(rq.items[0]).toMatchObject({ issueKey: review.key });

    // Two closed historical items for the audit.
    const now = Date.now();
    for (const [i, s] of [s3, s4].entries()) {
      const p = await photosFor(s);
      const created = new Date(now - 30 * DAY).toISOString();
      world.jira.createIssue({
        projectKey: 'ROVO',
        summary: `Old crack ${i}`,
        reporter: REPORTER,
        assignee: TECH,
        status: 'done',
        created,
        resolutiondate: new Date(now - 20 * DAY + i * 3600e3).toISOString(),
        attachments: [
          { filename: `IMG_old_${i}.jpg`, bytes: p.before, created },
          { filename: `IMG_fix_${i}.jpg`, bytes: i === 0 ? p.afterFixed : p.afterBroken, author: TECH, created: new Date(now - 21 * DAY).toISOString() },
        ],
      });
    }
    world.jira.events.length = 0;
    // passed.key is still In Progress (not closed), so only the two historical items are Done.
    const run = await rovo('run-fix-audit', { projectKey: 'ROVO', days: 90 });
    expect(run.error).toBeUndefined();
    expect(run).toMatchObject({ projectKey: 'ROVO', days: 90, state: 'running', total: 2, eligible: 2 });
    expect(run.runId).toBeTruthy();
    await drain();

    const rep = await rovo('get-audit-report', { projectKey: 'ROVO' });
    expect(rep.error).toBeUndefined();
    expect(rep.run).toMatchObject({ id: run.runId, state: 'done', processed: 2 });
    expect(rep.counts).toMatchObject({ pass: 1, fail: 1 });
    expect(rep.stillBrokenPercent).toBe(50);
    expect(rep.headline).toMatch(/^50% of 2 audited Done work items still show the problem/);

    const unknown = await rovo('nope', {});
    expect(unknown.error).toMatch(/Unknown Ghostline action/);
    const bad = await rovo('get-fix-evidence', { issueKey: 'not a key' });
    expect(bad.error).toMatch(/Provide a Jira work item key/);
  }, scaled(120000));

  it('7c. Rovo verify-fix enqueues, waits for the verify job and returns the verdict', async () => {
    const seed = SAFE_SEEDS[28];
    const p = await photosFor(seed);
    const issue = await baselinedIssue('RVF', seed);
    // The technician attached the AFTER photo directly in Jira (not via the panel).
    world.jira.addAttachment(issue.key, { filename: 'IMG_fixed.jpg', bytes: p.afterFixed, author: TECH });
    world.jira.events.length = 0;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const pending = rovo('verify-fix', { issueKey: issue.key });
      for (let i = 0; i < 200 && !world.queue.length; i++) await new Promise((r) => setImmediate(r));
      expect(world.queue.map((q) => q.queueKey)).toEqual(['ghostline-verify']);
      await drain();
      await vi.advanceTimersByTimeAsync(3000);
      const res = await pending;
      expect(res.error).toBeUndefined();
      expect(res).toMatchObject({ issueKey: issue.key, status: 'pass', verdict: 'pass', pending: false, gateOpen: true });
    } finally {
      vi.useRealTimers();
    }
  }, scaled(60000));

  it('7b. recurrence: a new BEFORE photo matching a verified AFTER photo is linked and found by find-recurrences', async () => {
    const seed = SAFE_SEEDS[26];
    const p = await photosFor(seed);
    const first = await baselinedIssue('REC', seed);
    await uploadAfter(first.key, p.afterFixed);
    await drain();
    expect(state(first.key).status).toBe('pass');
    // The verified fix is closed as Done (a recurrence source must be Done in Jira, resolved before
    // the new report).
    expect((await world.jira.transitionAs(TECH, first.key, 'done')).status).toBeLessThan(300);
    await drain();
    // Weeks later the same panel cracks again; the reporter shoots it from the technician's spot.
    const again = await scene(seed, { crack: true, quality: 88, shift: 18, dy: 10, light: 0.35 });
    const created = new Date().toISOString();
    const second = world.jira.createIssue({
      projectKey: 'REC',
      summary: 'Panel cracked again',
      reporter: REPORTER,
      assignee: TECH,
      status: 'todo',
      created,
      attachments: [{ filename: 'IMG_again.jpg', bytes: again, created }],
    });
    await drain();
    const s = state(second.key);
    expect(s.status).toBe('baselined');
    // A thin crack barely moves the 64-bit hash (same picture on the hash): linked only because the
    // baseline found the crack in the new BEFORE photo and the model confirmed the place.
    expect(s.recurrenceOf.map((r) => r.issueKey)).toEqual([first.key]);
    expect(world.jira.links).toEqual([expect.objectContaining({ inward: second.key, outward: first.key, type: 'Relates' })]);
    expect(world.jira.commentTexts(second.key).some((t) => t.startsWith('This problem came back.'))).toBe(true);
    // A note panel (never a verdict colour) with a smart link to the earlier work item, from /serverInfo.
    const history = world.jira.comments(second.key).find((c) => JSON.stringify(c.body).includes('This problem came back.'));
    expect(history.body.content[0]).toMatchObject({ type: 'panel', attrs: { panelType: 'note' } });
    expect(JSON.stringify(history.body)).toContain(`"type":"inlineCard","attrs":{"url":"https://fake-site.atlassian.net/browse/${first.key}"}`);
    const rec = await rovo('find-recurrences', { issueKey: second.key });
    expect(rec.error).toBeUndefined();
    expect(rec.recurrences.map((r) => r.issueKey)).toContain(first.key);
  }, scaled(90000));

  it('8. no ANTHROPIC_API_KEY -> verdict uncertain, nothing crashes, no model calls', async () => {
    delete process.env.ANTHROPIC_API_KEY;
    const seed = SAFE_SEEDS[27];
    const p = await photosFor(seed);
    const issue = await fileIssue('NOKEY', seed);
    const log = await drain();
    expect(log.find((l) => l.queue === 'ghostline-baseline').result.ok).toBe(true);
    const b = state(issue.key);
    expect(b.status).toBe('baselined');
    expect(b.baseline.defectBox).toBeNull();
    expect(b.baseline.before.dhash).toMatch(/^[0-9a-f]{16}$/);

    const gs = await panel('getState', {}, issue.key);
    expect(gs.hasApiKey).toBe(false);
    const up = await uploadAfter(issue.key, p.afterFixed);
    expect(up.error).toBeUndefined();
    const vlog = await drain();
    expect(vlog.find((l) => l.queue === 'ghostline-verify').result.ok).toBe(true);
    const s = state(issue.key);
    expect(s.status).toBe('uncertain');
    expect(s.verdict.reasons).toContain('The visual check is unavailable right now, so a reviewer will decide');
    expect(world.claude.count).toBe(0);
    expect(world.fetchLog).toEqual([]);
    expect((await world.kvs.get(`job:${issue.key}`)).state).toBe('done');
    expect(labels(issue.key)).toContain('ghostline-review');
    const g = await gate(issue.key);
    expect(g.result).toBe(false);
    expect(g.errorMessage).toBe('Ghostline: Done is blocked because the fix is waiting for a reviewer. It is in the review queue on the Ghostline audit page.');
    // The review queue still works without a key.
    expect((await audit('listReviewQueue', { projectKey: 'NOKEY' })).map((q) => q.issueKey)).toEqual([issue.key]);
  }, scaled(60000));

  it('9b. backup path: photo attached in Jira, exempt transition to Done -> onIssueUpdated verifies it', async () => {
    const seed = SAFE_SEEDS[29];
    const p = await photosFor(seed);
    const issue = await baselinedIssue('BKP', seed);
    world.jira.addCommentAs(issue.key, TECH, 'Swapped the panel for a new one.');
    // Attached from the Jira UI an hour later by the technician (no panel, no ghostline-after- name).
    world.jira.addAttachment(issue.key, { filename: 'IMG_20261217_1030.jpg', bytes: p.afterFixed, author: TECH });
    const created = await drain();
    // A non-baseline photo arriving later must not restart the baseline.
    expect(created.filter((l) => l.queue)).toEqual([]);
    expect(state(issue.key).baseline.before.attachmentId).toBe(issue.fields.attachment[0].id);

    world.jira.setLabelsAs(REVIEWER, issue.key, ['ghostline-exempt']);
    const t = await world.jira.transitionAs(TECH, issue.key, 'done');
    expect(t.status).toBe(204);
    const log = await drain();
    const upd = log.filter((l) => l.trigger === 'avi:jira:updated:issue').map((l) => l.result.reason);
    expect(upd).toContain('verify-queued');
    expect(log.filter((l) => l.queue === 'ghostline-verify')).toHaveLength(1);
    const s = state(issue.key);
    expect(s.status).toBe('pass');
    expect(s.verdict.after.filename).toBe('IMG_20261217_1030.jpg');
    expect(labels(issue.key)).toEqual(expect.arrayContaining(['ghostline-exempt', 'ghostline-verified']));
  }, scaled(60000));

  it('8b. Claude overloaded / refusing -> uncertain with a reason, fallback model tried, nothing crashes', async () => {
    const seed = SAFE_SEEDS[32];
    const p = await photosFor(seed);
    const marker = 'mk8boverload';
    world.claude.when(marker, { pair: { httpStatus: 529 } });
    const issue = await baselinedIssue('OVL', seed, { summary: `Cracked panel ${marker}` });
    await uploadAfter(issue.key, p.afterFixed);
    const log = await drain();
    expect(log.find((l) => l.queue === 'ghostline-verify').result.ok).toBe(true);
    const s = state(issue.key);
    expect(s.status).toBe('uncertain');
    expect(s.verdict.reasons).toContain('The visual check is unavailable right now, so a reviewer will decide');
    const pairs = world.claude.calls.filter((c) => c.kind === 'pair');
    // 1 + MAX_RETRIES on the live model, then the same on the fallback model.
    expect(pairs.length).toBe(6);
    expect(new Set(pairs.map((c) => c.model)).size).toBe(2);
    expect((await gate(issue.key)).result).toBe(false);

    const seed2 = SAFE_SEEDS[33];
    const marker2 = 'mk8brefuse';
    world.claude.when(marker2, { compare: { refusal: true } });
    const issue2 = await baselinedIssue('OVL', seed2, { summary: `Cracked panel ${marker2}` });
    await uploadAfter(issue2.key, (await photosFor(seed2)).afterFixed);
    await drain();
    expect(state(issue2.key).status).toBe('uncertain');
    expect(state(issue2.key).verdict.reasons).toContain('The visual check is unavailable right now, so a reviewer will decide');
  }, scaled(60000));

  it('8c. panel upload guards: oversized photo, non-image, missing permission', async () => {
    const seed = SAFE_SEEDS[34];
    const issue = await baselinedIssue('GRD', seed);
    const attachmentsBefore = world.jira.issue(issue.key).fields.attachment.length;
    const big = Buffer.alloc(600 * 1024, 7);
    const tooBig = await panel('uploadAfterPhoto', { base64: big.toString('base64'), mimeType: 'image/jpeg' }, issue.key);
    expect(tooBig.error).toMatch(/too large/);
    const notImage = await panel('uploadAfterPhoto', { base64: 'aGVsbG8=', mimeType: 'text/plain' }, issue.key);
    expect(notImage.error).toMatch(/image/);
    world.jira.deny('u-viewer', 'CREATE_ATTACHMENTS', 'GRD');
    const denied = await panel('uploadAfterPhoto', { base64: (await photosFor(seed)).afterFixed.toString('base64'), mimeType: 'image/jpeg' }, issue.key, 'u-viewer');
    expect(denied.error).toMatch(/permission/);
    expect(world.jira.issue(issue.key).fields.attachment.length).toBe(attachmentsBefore);
    expect(state(issue.key).status).toBe('baselined');
    // Closing is refused for an unverified fix and for a user without TRANSITION_ISSUES.
    expect((await panel('closeAsVerified', {}, issue.key)).ok).toBe(false);
  }, scaled(30000));

  it('9. doneGate on an issue with no photos -> blocked with guidance; ghostline-exempt label -> allowed', async () => {
    const issue = world.jira.createIssue({ projectKey: 'EXM', summary: 'Replace door closer', reporter: REPORTER, assignee: TECH, status: 'inprogress' });
    const log = await drain();
    expect(log.filter((l) => l.trigger).map((l) => l.result.reason)).toEqual(['no-images']);
    expect(log.filter((l) => l.queue)).toEqual([]);

    const g = await gate(issue.key);
    expect(g.result).toBe(false);
    expect(g.errorMessage).toBe(
      'Ghostline: Done is blocked because there is no before photo yet. Attach a photo of the problem, then capture an after photo of the repair in the Ghostline panel.',
    );
    const blocked = await world.jira.transitionAs(TECH, issue.key, 'done');
    expect(blocked.status).toBe(400);
    expect(blocked.body.errorMessages[0]).toBe(g.errorMessage);

    world.jira.setLabelsAs(REVIEWER, issue.key, ['ghostline-exempt']);
    expect(await gate(issue.key)).toEqual({ result: true });
    const ok = await world.jira.transitionAs(TECH, issue.key, 'done');
    expect(ok.status).toBe(204);
    const after = await drain();
    // The user's transition reaches onIssueUpdated, which finds nothing to verify.
    expect(after.filter((l) => l.trigger === 'avi:jira:updated:issue').map((l) => l.result.reason)).toContain('no-photo-pair');
    expect(after.filter((l) => l.queue)).toEqual([]);
  }, scaled(30000));
});
