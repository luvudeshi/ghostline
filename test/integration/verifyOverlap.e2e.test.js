/**
 * E2E: a check's effects stop once the record holds a newer verdict (#366).
 *
 * The verify lock is let go when the verdict is settled (#358), so "Verify fix again" queues a new check
 * while the first job is still rendering its evidence card, and a new after photo never shared the lock.
 * If the second check settles in that window, the first job's remaining effects used to write what it
 * knew: its whole verdict back into the record, then its comment and its labels. The record ended half
 * old and half new: status Not fixed, with the Verified verdict, label and newest comment.
 *
 * The tests run a real second check at chosen points inside the first job's effects: after its card
 * upload, inside and after the write that stores the card's id, after its comment and after its labels.
 */
import { describe, it, expect, vi } from 'vitest';
import { scaled } from '../support/timing.js'; // time limits stretch on a busy machine: test/README.md

vi.mock('@forge/api', () => import('./fakes/forge.js').then((m) => m.forgeApiModule()));
vi.mock('@forge/kvs', () => import('./fakes/forge.js').then((m) => m.forgeKvsModule()));
vi.mock('@forge/sql', () => import('./fakes/forge.js').then((m) => m.forgeSqlModule()));
vi.mock('@forge/events', () => import('./fakes/forge.js').then((m) => m.forgeEventsModule()));
vi.mock('@forge/teamwork-graph', () => import('./fakes/forge.js').then((m) => m.forgeTeamworkGraphModule()));

const h = await import('./harness.js');
const { world, panel, drain, state, gate, baselinedIssue, photosFor, uploadAfter, SAFE_SEEDS, TECH, REVIEWER } = h;
h.installLifecycle();

const STILL_THERE = { compare: { defectResolved: 'no', resolvedConfidence: 91, observation: 'The damage is still visible.' } };
const labelsOf = (key) => [...(world.jira.issue(key).fields.labels ?? [])];
const verifyRuns = (log) => log.filter((l) => l.queue === 'ghostline-verify');

/** A baselined work item whose first check is queued: the after photo shows the fix. */
async function firstCheckQueued(marker) {
  const seed = SAFE_SEEDS[3];
  const p = await photosFor(seed);
  world.claude.when(marker, {}); // the baseline carries the marker into every later prompt
  const issue = await baselinedIssue('VOV', seed, { summary: `Cracked panel ${marker}` });
  const att = world.jira.addAttachment(issue.key, { filename: 'IMG_20261217_1030.jpg', bytes: p.afterFixed, author: TECH });
  await drain();
  const afterId = String(att.id);
  expect(await panel('requestVerify', { afterAttachmentId: afterId }, issue.key)).toEqual({ queued: true });
  return { issue, afterId, photos: p };
}

/** Where the first job is when the second check runs: after one of its own calls to Jira came back. */
const POINTS = {
  // The card is uploaded; its id, the comment and the labels are still to be written.
  card: (method, path) => method === 'POST' && /\/attachments$/.test(path),
  // The card's id is in the record; the comment and the labels are still to come.
  cardIdStored: (method, path, seen) => method === 'PUT' && /\/properties\/ghostline$/.test(path) && seen.card,
  // The comment is posted; the labels are still to come.
  comment: (method, path, seen) => method === 'POST' && /\/comment$/.test(path) && seen.card,
  // Inside the write that stores the card's id: its read of the record is back, its write is still to come.
  storeRead: (method, path, seen) => method === 'GET' && /\/properties\/ghostline$/.test(path) && seen.card,
  // The labels are written; only the Teamwork Graph publish is still to come.
  labels: (method, path, seen, body) => method === 'PUT' && /\/issue\/[^/]+$/.test(path) && seen.card && /"add"/.test(body),
};

/**
 * Drains the queues and runs `during` once, right after the first call matching `point` came back
 * (counted from the app's first evidence card upload, the only POST to /attachments it makes).
 */
async function drainWithOverlap(during, point = 'card') {
  const jira = world.jira;
  const real = jira.handle;
  const seen = { card: false };
  let armed = true;
  jira.handle = async function (req) {
    const res = await real.call(this, req);
    const method = String(req?.init?.method || 'GET').toUpperCase();
    const path = String(req?.path).split('?')[0];
    if (armed && POINTS[point](method, path, seen, String(req?.init?.body ?? ''))) {
      armed = false;
      await during();
    }
    if (POINTS.card(method, path)) seen.card = true;
    return res;
  };
  try {
    return await drain();
  } finally {
    jira.handle = real;
  }
}

describe('a second check settles while the first one is still applying its effects', () => {
  const CASES = [
    // [where the first job is, what it had done by then, what it must not do after]
    ['card', ['evidence'], ['store-evidence-id', 'comment', 'public-reply', 'remove-labels', 'add-labels']],
    ['cardIdStored', ['evidence', 'store-evidence-id'], ['comment', 'public-reply', 'remove-labels', 'add-labels']],
    ['comment', ['evidence', 'store-evidence-id', 'comment'], ['remove-labels', 'add-labels']],
  ];
  it.each(CASES)('"Verify fix again" on the same photo, first job at "%s": the newer verdict, comment and labels stand', async (point, had, never) => {
    const marker = `mkoverlap1${point.toLowerCase()}`;
    const { issue, afterId } = await firstCheckQueued(marker);

    let second = null;
    let firstAt = null;
    const log = await drainWithOverlap(async () => {
      expect(state(issue.key).status).toBe('pass'); // the panel already shows Verified and "Verify fix again"
      firstAt = state(issue.key).verdict.createdAt;
      world.claude.when(marker, STILL_THERE); // this time the visual check sees the problem
      await new Promise((r) => setTimeout(r, 5)); // a later createdAt
      expect(await panel('requestVerify', { afterAttachmentId: afterId }, issue.key, REVIEWER)).toEqual({ queued: true });
      const inner = await drain(); // the second check runs to its end, effects included
      expect(verifyRuns(inner)).toHaveLength(1);
      second = { status: state(issue.key).status, at: state(issue.key).verdict.createdAt, evidence: state(issue.key).verdict.evidenceAttachmentId };
      expect(second.status).toBe('fail');
      expect(second.at).not.toBe(firstAt);
    }, point);

    // The first job noticed and stopped: nothing of its own after that point.
    const first = verifyRuns(log)[0].result;
    expect(first.effects.superseded).toBe(true);
    for (const done of had) expect(first.effects.actions).toContain(done);
    for (const skipped of never) expect(first.effects.actions).not.toContain(skipped);
    if (point === 'card') expect(first.effects.evidenceAttachmentId).toBeNull();

    // The record is the second check's, whole.
    const s = state(issue.key);
    expect(s.status).toBe('fail');
    expect(s.verdict.verdict).toBe('fail');
    expect(s.verdict.createdAt).toBe(second.at);
    expect(s.verdict.evidenceAttachmentId).toBe(second.evidence);
    expect(labelsOf(issue.key)).toEqual(['ghostline-fail']);
    const comments = world.jira.commentTexts(issue.key);
    // The first job's Verified comment exists only where it was posted before the second check ran.
    expect(comments.filter((c) => /^Verified\./.test(c))).toHaveLength(point === 'comment' ? 1 : 0);
    expect(comments[comments.length - 1]).toMatch(/^Not fixed\./);
    expect((await gate(issue.key)).result).toBe(false);
  }, scaled(120000));

  it('Teamwork Graph connected, first job past its labels: the published evidence stays the newer verdict', async () => {
    const connected = await world.withNoUser(() => h.app.twgConnectionChange({ action: 'CREATED', connectionId: 'conn-overlap', name: 'Ghostline' }));
    expect(connected.success).toBe(true);
    const marker = 'mkoverlapgraph';
    const { issue, afterId } = await firstCheckQueued(marker);
    const published = () => JSON.stringify([...world.graph.objects.values()].filter((o) => JSON.stringify(o).includes(issue.key)));

    let overlapped = false;
    const log = await drainWithOverlap(async () => {
      overlapped = true;
      expect(labelsOf(issue.key)).toEqual(['ghostline-verified']); // the first job's labels are in
      world.claude.when(marker, STILL_THERE);
      await new Promise((r) => setTimeout(r, 5));
      expect(await panel('requestVerify', { afterAttachmentId: afterId }, issue.key, REVIEWER)).toEqual({ queued: true });
      await drain();
      expect(state(issue.key).status).toBe('fail');
      expect(published()).toMatch(/: Not fixed"/);
    }, 'labels');

    expect(overlapped).toBe(true);
    const first = verifyRuns(log)[0].result;
    expect(first.effects.superseded).toBe(true);
    expect(first.effects.actions).toEqual(expect.arrayContaining(['evidence', 'store-evidence-id', 'comment', 'remove-labels', 'add-labels']));
    // The first job did not publish its Verified evidence over the newer one.
    expect(published()).toMatch(/: Not fixed"/);
    expect(published()).not.toMatch(/: Verified"/);
    expect(labelsOf(issue.key)).toEqual(['ghostline-fail']);
    expect(state(issue.key).status).toBe('fail');
  }, scaled(120000));

  it('second check settles inside the record write itself: record, comment, labels and gate still agree', async () => {
    // The one window left. Jira has no compare-and-set on a property, so a write that has already read
    // the record replaces whatever landed since, whole. Everything else then follows that record.
    const marker = 'mkoverlapwrite';
    const { issue, afterId } = await firstCheckQueued(marker);
    let overlapped = false;
    await drainWithOverlap(async () => {
      overlapped = true;
      world.claude.when(marker, STILL_THERE);
      await new Promise((r) => setTimeout(r, 5));
      expect(await panel('requestVerify', { afterAttachmentId: afterId }, issue.key, REVIEWER)).toEqual({ queued: true });
      await drain();
      expect(state(issue.key).status).toBe('fail');
    }, 'storeRead');
    expect(overlapped).toBe(true);

    // Whichever check the record ends with, everything says the same thing.
    const s = state(issue.key);
    expect(['pass', 'fail']).toContain(s.status);
    expect(s.verdict.verdict).toBe(s.status);
    expect(s.confidence).toBe(s.verdict.confidence);
    expect(labelsOf(issue.key)).toEqual([{ pass: 'ghostline-verified', fail: 'ghostline-fail' }[s.status]]);
    const comments = world.jira.commentTexts(issue.key);
    expect(comments[comments.length - 1]).toMatch({ pass: /^Verified\./, fail: /^Not fixed\./ }[s.status]);
    expect((await gate(issue.key)).result).toBe(s.status === 'pass');
  }, scaled(120000));

  it('a new after photo captured in that window: its verdict stands too', async () => {
    const marker = 'mkoverlap2';
    const { issue, afterId, photos } = await firstCheckQueued(marker);

    let secondAfterId = null;
    const log = await drainWithOverlap(async () => {
      world.claude.when(marker, STILL_THERE);
      await new Promise((r) => setTimeout(r, 5));
      const up = await uploadAfter(issue.key, photos.afterBroken);
      expect(up?.error).toBeUndefined();
      await drain();
      secondAfterId = String(state(issue.key).verdict.after.attachmentId);
      expect(secondAfterId).not.toBe(afterId);
      expect(state(issue.key).status).toBe('fail');
    });

    expect(verifyRuns(log)[0].result.effects.superseded).toBe(true);
    const s = state(issue.key);
    expect(s.status).toBe('fail');
    expect(s.verdict.verdict).toBe('fail');
    expect(String(s.verdict.after.attachmentId)).toBe(secondAfterId);
    expect(labelsOf(issue.key)).toEqual(['ghostline-fail']);
    expect(world.jira.commentTexts(issue.key).filter((c) => /^Verified\./.test(c))).toEqual([]);
  }, scaled(120000));

  it('no second check: every effect is applied and nothing is marked superseded', async () => {
    const { issue } = await firstCheckQueued('mkoverlap3');
    const log = await drain();
    const { effects } = verifyRuns(log)[0].result;
    expect(effects.superseded).toBeUndefined();
    for (const done of ['evidence', 'store-evidence-id', 'comment', 'remove-labels', 'add-labels']) expect(effects.actions).toContain(done);
    expect(state(issue.key).verdict.evidenceAttachmentId).toBe(effects.evidenceAttachmentId);
    expect(labelsOf(issue.key)).toEqual(['ghostline-verified']);
  }, scaled(120000));

  it("a record that can't be read just then does not drop the comment or the labels", async () => {
    const { issue } = await firstCheckQueued('mkoverlap4');
    const jira = world.jira;
    const real = jira.handle;
    let card = false;
    let failing = false;
    let failed = 0;
    jira.handle = async function (req) {
      const method = String(req?.init?.method || 'GET').toUpperCase();
      const path = String(req?.path).split('?')[0];
      // Once the card's id is stored, the next read of the record fails once: the "newer verdict?" check
      // before the comment.
      if (failing && method === 'GET' && /\/properties\/ghostline$/.test(path)) {
        failing = false;
        failed++;
        throw new Error('socket hang up');
      }
      const res = await real.call(this, req);
      if (method === 'POST' && /\/attachments$/.test(path)) card = true;
      if (card && method === 'PUT' && /\/properties\/ghostline$/.test(path) && failed === 0) failing = true;
      return res;
    };
    let log;
    try {
      log = await drain();
    } finally {
      jira.handle = real;
    }
    expect(failed).toBe(1);
    const { effects } = verifyRuns(log)[0].result;
    expect(effects.superseded).toBeUndefined();
    for (const done of ['store-evidence-id', 'comment', 'add-labels']) expect(effects.actions).toContain(done);
    expect(labelsOf(issue.key)).toEqual(['ghostline-verified']);
    expect(world.jira.commentTexts(issue.key).some((c) => /^Verified\./.test(c))).toBe(true);
  }, scaled(120000));
});
