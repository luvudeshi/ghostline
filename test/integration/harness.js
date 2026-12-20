/**
 * Shared harness for the e2e suites under test/integration/ (same mechanics as the inline harness
 * of ghostline.e2e.test.js): deliver Jira events to the real triggers (ignoreSelf), drain queues
 * into the real consumers, invoke resolvers the way Forge does, and check after every test that the
 * fakes saw no unhandled routes, contract anomalies or leftover queue work.
 *
 * Import it with `await import('./harness.js')` AFTER the vi.mock(...) calls of the test file:
 *
 *   vi.mock('@forge/api', () => import('./fakes/forge.js').then((m) => m.forgeApiModule()));
 *   ... (kvs, sql, events, teamwork-graph)
 *   const h = await import('./harness.js');
 *   h.installLifecycle();
 */
import { expect, beforeAll, beforeEach, afterEach, afterAll } from 'vitest';
import { world, resetWorld, asUserContext } from './fakes/forge.js';
import { photoSet, SAFE_SEEDS } from './fakes/images.js';
import * as app from '../../src/index.js';
import { clientConfig } from '../../src/pipeline/claude.js';
import { _resetSettingsMemo } from '../../src/settings.js';

export { world, asUserContext, app, SAFE_SEEDS };

export const REPORTER = 'u-reporter';
export const TECH = 'u-tech';
export const REVIEWER = 'u-reviewer';
export const ADMIN = 'u-admin';
export const FAKE_KEY = 'sk-ant-test-e2e-fake';
export const DAY = 24 * 3600 * 1000;
const INSTALL = { installContext: 'ari:cloud:jira::site/fake' };

export const CONSUMERS = {
  'ghostline-baseline': (e) => app.baselineJob(e, INSTALL),
  'ghostline-verify': (e) => app.verifyJob(e, INSTALL),
  'ghostline-audit': (e) => app.auditJob(e, INSTALL),
};

export async function withNoUser(fn) {
  const prev = world.currentUser;
  world.currentUser = null;
  try {
    return await fn();
  } finally {
    world.currentUser = prev;
  }
}

/** Deliver pending product events (ignoreSelf) and drain queued jobs until everything settles. */
export async function drain({ max = 800 } = {}) {
  const log = [];
  for (let i = 0; i < max; i++) {
    if (world.jira.events.length) {
      const ev = world.jira.events.shift();
      if (ev.selfGenerated) continue; // manifest: filter.ignoreSelf = true
      if (ev.eventType === 'avi:jira:created:issue' || ev.eventType === 'avi:jira:created:attachment') {
        log.push({ trigger: ev.eventType, result: await withNoUser(() => app.onIssueCreated(ev, INSTALL)) });
      } else if (ev.eventType === 'avi:jira:updated:issue') {
        log.push({ trigger: ev.eventType, result: await withNoUser(() => app.onIssueUpdated(ev, INSTALL)) });
      }
      continue;
    }
    if (world.queue.length) {
      const job = world.queue.shift();
      const handler = CONSUMERS[job.queueKey];
      if (!handler) throw new Error(`no consumer for queue ${job.queueKey}`);
      const event = { body: job.body, queueName: job.queueKey, jobId: job.jobId, retryContext: { retryCount: 0 } };
      log.push({ queue: job.queueKey, body: job.body, result: await withNoUser(() => handler(event)) });
      continue;
    }
    return log;
  }
  throw new Error('drain did not settle');
}

/** Invoke a Custom UI resolver function exactly like Forge does (getDefinitions() shape). */
export async function invoke(resolver, functionKey, payload = {}, { issueKey = null, accountId = TECH, moduleKey = 'ghostline-panel', extensionType = 'jira:globalPage' } = {}) {
  const issue = issueKey ? world.jira.issue(issueKey) : null;
  const context = {
    cloudId: 'fake-cloud',
    moduleKey,
    localId: `ari:${moduleKey}`,
    extension: issue
      ? { type: 'jira:issuePanel', issue: { id: issue.id, key: issue.key, type: 'Task', typeId: '10001' }, project: { id: issue.fields.project.id, key: issue.fields.project.key, type: 'software' } }
      : { type: extensionType },
  };
  return asUserContext(accountId, () =>
    resolver({ call: { functionKey, payload, jobId: undefined }, context }, { principal: { accountId }, installContext: INSTALL.installContext }),
  );
}

export const panel = (fn, payload, issueKey, accountId = TECH) => invoke(app.panelResolver, fn, payload, { issueKey, accountId });
export const audit = (fn, payload, accountId = REVIEWER) => invoke(app.auditResolver, fn, payload, { accountId, moduleKey: 'ghostline-audit' });
export const admin = (fn, payload, accountId = ADMIN) =>
  invoke(app.adminResolver, fn, payload, { accountId, moduleKey: 'ghostline-admin', extensionType: 'jira:adminPage' });
export const rovo = (moduleKey, payload, accountId = REVIEWER) =>
  asUserContext(accountId, () => app.rovoActions({ ...payload, context: { cloudId: 'fake-cloud', moduleKey } }, { moduleKey, principal: { accountId } }));

/** The workflow validator as Jira invokes it (no user principal). */
export const gate = (issueKey) =>
  withNoUser(() =>
    app.doneGate({ issue: { key: issueKey }, transition: { from: { id: '3' }, to: { id: '10001' } }, context: { cloudId: 'fake-cloud', moduleKey: 'ghostline-done-gate' } }),
  );

const photos = new Map();
export async function photosFor(seed) {
  if (!photos.has(seed)) photos.set(seed, await photoSet(seed));
  return photos.get(seed);
}

/** Reporter files a work item with a BEFORE photo (as a user, through Jira). */
export async function fileIssue(projectKey, seed, { summary, comments = [], labels = [] } = {}) {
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
    labels,
    attachments: [{ filename: `IMG_${1000 + seed}.jpg`, bytes: p.before, mimeType: 'image/jpeg', created }],
    comments,
  });
}

/** Panel capture of an AFTER photo (base64 JPEG, like the Custom UI sends it). */
export const uploadAfter = (issueKey, bytes, { alignmentScore = 0.82 } = {}) =>
  panel('uploadAfterPhoto', { base64: Buffer.from(bytes).toString('base64'), mimeType: 'image/jpeg', alignmentScore, source: 'camera' }, issueKey);

export const state = (key) => world.jira.property(key, 'ghostline');
export const labels = (key) => world.jira.issue(key).fields.labels;

/** Issue filed + baseline built through the real trigger -> queue -> consumer path. */
export async function baselinedIssue(projectKey, seed, opts) {
  const issue = await fileIssue(projectKey, seed, opts);
  await drain();
  expect(state(issue.key)?.status).toBe('baselined');
  return issue;
}

/**
 * Registers the per-file lifecycle hooks (fresh world per test, gap/anomaly checks after it).
 * `once: true` builds the world once for the whole file instead, for a suite whose tests all read one
 * set of data (test/rovo.acceptance.test.js); the checks still run after every test.
 */
export function installLifecycle({ once = false } = {}) {
  let savedKey;
  beforeAll(() => {
    savedKey = process.env.ANTHROPIC_API_KEY;
    clientConfig.retryBaseMs = 0;
    world.withNoUser = withNoUser;
  });
  afterAll(() => {
    if (savedKey === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = savedKey;
  });
  (once ? beforeAll : beforeEach)(() => {
    resetWorld();
    _resetSettingsMemo(); // settings are memoised per module for 30 s; KVS was just wiped
    process.env.ANTHROPIC_API_KEY = FAKE_KEY;
    delete process.env.GHOSTLINE_MODEL_LIVE;
    delete process.env.GHOSTLINE_MODEL_AUDIT;
    world.jira.addUser({ accountId: REPORTER, displayName: 'Rita Reporter' });
    world.jira.addUser({ accountId: TECH, displayName: 'Tom Technician' });
    world.jira.addUser({ accountId: REVIEWER, displayName: 'Vera Reviewer' });
    world.jira.addUser({ accountId: ADMIN, displayName: 'Ada Admin' });
    // Only the admin holds the global ADMINISTER permission.
    for (const u of [REPORTER, TECH, REVIEWER]) world.jira.deny(u, 'ADMINISTER');
    // Jira runs the app's workflow validator on every transition to Done.
    world.jira.validators.push(({ issue }) => gate(issue.key));
  });
  afterEach(() => {
    expect(world.jira.unhandled).toEqual([]);
    expect(world.confluence.unhandled).toEqual([]);
    expect(world.claude.anomalies).toEqual([]);
    expect(world.queue).toEqual([]);
    _resetSettingsMemo();
  });
}
