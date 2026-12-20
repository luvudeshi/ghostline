/**
 * E2E: the verify enqueue lock is let go as soon as the verdict is settled (#334 follow-up).
 *
 * The verify job writes its job record 'done' and the final status before the slow post-verdict
 * effects (evidence card render and upload, comment, labels, Teamwork Graph). The panel already shows
 * the verdict and 'Verify fix again' then. The lock used to be released only when the whole job ended,
 * so a click in that window was answered alreadyQueued and nothing was queued: the panel waited 4
 * minutes for a check that never ran. Now the click queues a new check.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('@forge/api', () => import('./fakes/forge.js').then((m) => m.forgeApiModule()));
vi.mock('@forge/kvs', () => import('./fakes/forge.js').then((m) => m.forgeKvsModule()));
vi.mock('@forge/sql', () => import('./fakes/forge.js').then((m) => m.forgeSqlModule()));
vi.mock('@forge/events', () => import('./fakes/forge.js').then((m) => m.forgeEventsModule()));
vi.mock('@forge/teamwork-graph', () => import('./fakes/forge.js').then((m) => m.forgeTeamworkGraphModule()));
// Hook into the post-verdict effects phase (job record already 'done').
vi.mock('../../src/jobs/effects.js', async (orig) => {
  const m = await orig();
  return {
    ...m,
    applyVerdictEffects: async (...args) => {
      if (globalThis.__duringEffects) await globalThis.__duringEffects(args[0]);
      return m.applyVerdictEffects(...args);
    },
  };
});

const h = await import('./harness.js');
const { world, panel, drain, state, baselinedIssue, photosFor, SAFE_SEEDS, TECH, REVIEWER } = h;
const { getJob } = await import('../../src/store/kvs.js');
h.installLifecycle();

const lockKeys = () => [...world.kvs.store.keys()].filter((k) => k.startsWith('lock:verify:'));

describe('verify lock window after the verdict', () => {
  it('"Verify fix again" while the verdict effects still run queues a new check', async () => {
    const seed = SAFE_SEEDS[3];
    const p = await photosFor(seed);
    const issue = await baselinedIssue('VLW', seed);
    const att = world.jira.addAttachment(issue.key, { filename: 'IMG_20261217_1030.jpg', bytes: p.afterFixed, author: TECH });
    await drain();
    const afterId = String(att.id);
    expect(await panel('requestVerify', { afterAttachmentId: afterId }, issue.key)).toEqual({ queued: true });

    let answer = null;
    let jobSeen = null;
    let statusSeen = null;
    globalThis.__duringEffects = async (key) => {
      if (answer || key !== issue.key) return;
      jobSeen = (await getJob(issue.key))?.state; // what the panel's poll sees
      statusSeen = state(issue.key).status;
      answer = await panel('requestVerify', { afterAttachmentId: afterId }, issue.key, REVIEWER);
    };
    let runs;
    try {
      const log = await drain();
      runs = log.filter((l) => l.queue === 'ghostline-verify').length;
    } finally {
      globalThis.__duringEffects = null;
    }
    expect(jobSeen).toBe('done');
    expect(statusSeen).toBe('pass');
    // The click is queued, not dropped as alreadyQueued.
    expect(answer).toEqual({ queued: true });
    // Both checks ran: the first one and the one asked for in the window.
    expect(runs).toBe(2);
    expect(state(issue.key).status).toBe('pass');
    expect((await getJob(issue.key))?.state).toBe('done');
    // No lock is left behind by either job.
    expect(lockKeys()).toEqual([]);
  }, 120000);
});
