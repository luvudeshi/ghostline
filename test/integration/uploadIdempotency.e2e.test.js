/**
 * E2E: the panel's after-photo upload is idempotent per uploadId. A reply lost on a flaky mobile link
 * makes the panel resend the same bytes with the same uploadId ("Try again"): Jira must end up with
 * ONE after photo and Ghostline must run ONE verification.
 */
import { describe, it, expect, vi } from 'vitest';
import { scaled } from '../support/timing.js'; // time limits stretch on a busy machine: test/README.md

vi.mock('@forge/api', () => import('./fakes/forge.js').then((m) => m.forgeApiModule()));
vi.mock('@forge/kvs', () => import('./fakes/forge.js').then((m) => m.forgeKvsModule()));
vi.mock('@forge/sql', () => import('./fakes/forge.js').then((m) => m.forgeSqlModule()));
vi.mock('@forge/events', () => import('./fakes/forge.js').then((m) => m.forgeEventsModule()));
vi.mock('@forge/teamwork-graph', () => import('./fakes/forge.js').then((m) => m.forgeTeamworkGraphModule()));

const h = await import('./harness.js');
const { world, panel, drain, state, photosFor, baselinedIssue, SAFE_SEEDS } = h;

h.installLifecycle();

const UPLOAD_ID = '3f2b8c1d-4e5a-4b6c-8d7e-9f0a1b2c3d4e';
const afterPhotos = (key) => world.jira.issue(key).fields.attachment.filter((a) => a.filename.startsWith('ghostline-after-'));
const send = (key, bytes, uploadId = UPLOAD_ID) =>
  panel('uploadAfterPhoto', { base64: Buffer.from(bytes).toString('base64'), mimeType: 'image/jpeg', alignmentScore: 0.82, source: 'camera', uploadId }, key);

describe('panel after-photo upload idempotency', () => {
  it('double upload with one uploadId (reply lost, Try again) -> one attachment, one verify', async () => {
    const seed = SAFE_SEEDS[1];
    const p = await photosFor(seed);
    const issue = await baselinedIssue('IDEM', seed);
    const compareBefore = world.claude.byKind.compare ?? 0;

    const first = await send(issue.key, p.afterFixed); // the panel never sees this reply
    expect(first).toMatchObject({ queued: true, uploadId: UPLOAD_ID });
    const retry = await send(issue.key, p.afterFixed);
    expect(retry).toEqual({ attachmentId: first.attachmentId, queued: true, uploadId: UPLOAD_ID, duplicate: true });

    expect(afterPhotos(issue.key)).toHaveLength(1);
    expect(afterPhotos(issue.key)[0].filename).toContain(UPLOAD_ID);
    expect(world.queue.filter((j) => j.queueKey === 'ghostline-verify')).toHaveLength(1);

    const log = await drain();
    expect(log.filter((l) => l.queue === 'ghostline-verify')).toHaveLength(1);
    expect((world.claude.byKind.compare ?? 0) - compareBefore).toBe(1);
    expect(state(issue.key).status).toBe('pass');
    expect(state(issue.key).verdict.after.attachmentId).toBe(first.attachmentId);

    // A retry after the verdict still changes nothing.
    expect(await send(issue.key, p.afterFixed)).toMatchObject({ attachmentId: first.attachmentId, duplicate: true });
    expect(afterPhotos(issue.key)).toHaveLength(1);
    expect(world.queue).toEqual([]);
  }, scaled(60000));

  it('retry while the first call is still in flight -> { pending: true }, then one attachment, one verify', async () => {
    const seed = SAFE_SEEDS[1];
    const p = await photosFor(seed);
    const issue = await baselinedIssue('IDEP', seed);

    // Hold the first call's Jira upload until the retry has been answered.
    const handle = world.jira.handle.bind(world.jira);
    let release;
    const gate = new Promise((r) => (release = r));
    let held = false;
    world.jira.handle = async (req) => {
      if (!held && String(req.init?.method).toUpperCase() === 'POST' && /\/attachments$/.test(req.path)) {
        held = true;
        await gate;
      }
      return handle(req);
    };
    try {
      const first = send(issue.key, p.afterFixed);
      await vi.waitFor(() => expect(held).toBe(true));
      expect(await send(issue.key, p.afterFixed)).toEqual({ pending: true, uploadId: UPLOAD_ID, retryAfterMs: 25000 });
      release();
      expect(await first).toMatchObject({ queued: true, uploadId: UPLOAD_ID });
    } finally {
      world.jira.handle = handle;
    }
    // The panel polls getState: the capture is the photo the first call attached.
    const polled = await panel('getState', {}, issue.key);
    expect(polled.state.capture.attachmentId).toBe(afterPhotos(issue.key)[0].id);

    expect(afterPhotos(issue.key)).toHaveLength(1);
    const log = await drain();
    expect(log.filter((l) => l.queue === 'ghostline-verify')).toHaveLength(1);
  }, scaled(60000));

  it('the record is lost but the photo landed -> the filename carries the uploadId, nothing is attached or queued again', async () => {
    const seed = SAFE_SEEDS[1];
    const p = await photosFor(seed);
    const issue = await baselinedIssue('IDEF', seed);
    const first = await send(issue.key, p.afterFixed);
    await world.kvs.delete(`upload:${issue.key}`);

    expect(await send(issue.key, p.afterFixed)).toEqual({ attachmentId: first.attachmentId, queued: true, uploadId: UPLOAD_ID, duplicate: true });
    expect(afterPhotos(issue.key)).toHaveLength(1);
    const log = await drain();
    expect(log.filter((l) => l.queue === 'ghostline-verify')).toHaveLength(1);
  }, scaled(60000));

  it('a new photo (different uploadId) is attached and verified again', async () => {
    const seed = SAFE_SEEDS[1];
    const p = await photosFor(seed);
    const issue = await baselinedIssue('IDEN', seed);
    await send(issue.key, p.afterFixed);
    await drain();
    const second = await send(issue.key, p.afterFixed, '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d');
    expect(second).toMatchObject({ queued: true });
    expect(second.duplicate).toBeUndefined();
    expect(afterPhotos(issue.key)).toHaveLength(2);
    const log = await drain();
    expect(log.filter((l) => l.queue === 'ghostline-verify')).toHaveLength(1);
  }, scaled(60000));
});
