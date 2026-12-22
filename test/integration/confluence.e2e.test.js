/**
 * E2E: publishing the audit as a Confluence "Fix quality report", through the audit page resolver
 * (listConfluenceSpaces / publishReport, src/resolvers/confluence.js) and the Rovo action
 * `publish-audit-report` (src/rovo/publishReport.js) — onto an in-memory Confluence v2 site
 * (fakes/confluence.js) after a real retroactive audit on the fake Jira.
 */
import { describe, it, expect, vi } from 'vitest';
import { scaled } from '../support/timing.js'; // time limits stretch on a busy machine: test/README.md

vi.mock('@forge/api', () => import('./fakes/forge.js').then((m) => m.forgeApiModule()));
vi.mock('@forge/kvs', () => import('./fakes/forge.js').then((m) => m.forgeKvsModule()));
vi.mock('@forge/sql', () => import('./fakes/forge.js').then((m) => m.forgeSqlModule()));
vi.mock('@forge/events', () => import('./fakes/forge.js').then((m) => m.forgeEventsModule()));
vi.mock('@forge/teamwork-graph', () => import('./fakes/forge.js').then((m) => m.forgeTeamworkGraphModule()));

const h = await import('./harness.js');
const { world, audit, rovo, drain, photosFor, SAFE_SEEDS, REVIEWER, REPORTER, TECH, DAY } = h;
const { WIKI_BASE, assertWellFormedXhtml } = await import('./fakes/confluence.js');

h.installLifecycle();

const SITE = 'https://fake-site.atlassian.net';
const today = () => new Date().toISOString().slice(0, 10);
const TITLE = (key) => `Ghostline fix quality report: ${key}, ${today()}`;

/**
 * Closed historical tickets with before/after photos: `fixed` genuinely repaired, `broken` still
 * showing the crack. Returns their keys in creation order. Summaries carry XHTML-hostile text.
 */
async function closedTickets(projectKey, { fixed, broken, seedOffset = 0 }) {
  world.jira.addUser({ accountId: 'u-contractor', displayName: 'Acme Repairs & Sons' });
  const now = Date.now();
  const keys = { fixed: [], broken: [] };
  const n = fixed + broken;
  for (let i = 0; i < n; i++) {
    const seed = SAFE_SEEDS[seedOffset + i];
    const p = await photosFor(seed);
    const isBroken = i >= fixed;
    const created = new Date(now - 20 * DAY + i * 3600e3).toISOString();
    const issue = world.jira.createIssue({
      projectKey,
      summary: `Panel #${i + 1} <cracked> & "patched" by Tom's crew`,
      reporter: REPORTER,
      assignee: i % 2 ? TECH : 'u-contractor',
      status: 'done',
      created,
      resolutiondate: new Date(now - 5 * DAY + i * 3600e3).toISOString(),
      attachments: [
        { filename: `IMG_${4000 + i}.jpg`, bytes: p.before, created },
        { filename: `IMG_${5000 + i}.jpg`, bytes: isBroken ? p.afterBroken : p.afterFixed, author: TECH, created: new Date(now - 6 * DAY + i * 3600e3).toISOString() },
      ],
      comments: [{ author: TECH, text: 'Replaced the cracked panel.', created: new Date(now - 6 * DAY + i * 3600e3).toISOString() }],
    });
    keys[isBroken ? 'broken' : 'fixed'].push(issue.key);
  }
  world.jira.events.length = 0; // historical data: no live triggers
  return keys;
}

async function auditedProject(projectKey, spec) {
  world.jira.addProject(projectKey, `${projectKey} Facilities & Grounds`);
  const keys = await closedTickets(projectKey, spec);
  const started = await audit('startAudit', { projectKey, days: 30 });
  expect(started.error).toBeUndefined();
  await drain();
  const report = await audit('getAuditReport', { projectKey });
  expect(report.run.state).toBe('done');
  return { keys, report };
}

function spaces() {
  const c = world.confluence;
  return {
    ops: c.addSpace({ key: 'OPS', name: 'Operations' }),
    ro: c.addSpace({ key: 'RO', name: 'Read-only handbook', writers: ['someone-else'] }),
    hidden: c.addSpace({ key: 'HR', name: 'HR', readers: ['someone-else'] }),
    mine: c.addSpace({ key: `~${REVIEWER}`, name: 'Vera Reviewer', type: 'personal', authorId: REVIEWER }),
    theirs: c.addSpace({ key: `~${TECH}`, name: 'Tom Technician', type: 'personal', authorId: TECH }),
  };
}

const storageOf = (spaceKey) => {
  const pages = world.confluence.pagesIn(spaceKey);
  expect(pages).toHaveLength(1);
  return pages[0];
};

describe('Confluence fix quality report e2e', () => {
  it('C1. audit page: list spaces (writable + own personal only), publish creates the report, re-publish updates it in place', async () => {
    const { keys, report } = await auditedProject('AUD', { fixed: 3, broken: 2 });
    expect(report.summary.counts).toMatchObject({ pass: 3, fail: 2 });
    spaces();

    const listed = await audit('listConfluenceSpaces', { projectKey: 'AUD' });
    expect(listed.error).toBeUndefined();
    expect(listed.spaces.map((s) => s.key)).toEqual(['OPS', `~${REVIEWER}`]); // RO not writable, HR invisible, Tom's personal space never offered
    expect(listed.spaces.find((s) => s.key === `~${REVIEWER}`)).toMatchObject({ mine: true, canCreatePage: true });
    expect(listed.defaultSpaceKey).toBe(`~${REVIEWER}`);
    expect(listed.site).toBe(WIKI_BASE);

    const noSpace = await audit('publishReport', { projectKey: 'AUD' });
    expect(noSpace.error).toMatch(/Select the Confluence space/);
    expect(world.confluence.pages.size).toBe(0);

    const first = await audit('publishReport', { projectKey: 'AUD', spaceKey: 'OPS', timeZone: 'UTC' });
    expect(first.error).toBeUndefined();
    expect(first).toMatchObject({ created: true, version: 1, spaceKey: 'OPS', spaceName: 'Operations', title: TITLE('AUD') });
    const page = storageOf('OPS');
    expect(first.pageId).toBe(page.id);
    expect(first.url).toBe(`${WIKI_BASE}/spaces/OPS/pages/${page.id}/${encodeURIComponent(TITLE('AUD').replace(/\s+/g, '+'))}`);
    expect(page.authorId).toBe(REVIEWER); // published as the user, never as the app
    expect(world.confluence.requests.every((r) => r.principal === 'user' && r.accountId === REVIEWER)).toBe(true);

    const body = page.body;
    expect(() => assertWellFormedXhtml(body)).not.toThrow();
    // Headline: 2 of 5 audited Done work items still broken.
    expect(body).toContain('<ac:parameter ac:name="title">40% of Done work items still show the problem</ac:parameter>');
    expect(body).toContain('<strong>2 of 5</strong>');
    expect(body).toContain('AUD Facilities &amp; Grounds (AUD)');
    // Every still-broken ticket is linked to Jira; genuinely fixed ones are not listed as broken.
    for (const k of keys.broken) expect(body).toContain(`<a href="${SITE}/browse/${k}">${k}</a>`);
    const brokenSection = body.slice(body.indexOf('<h2>Not fixed'), body.indexOf('<h2>', body.indexOf('<h2>Not fixed') + 5));
    expect(body.indexOf('<h2>Not fixed')).toBeGreaterThan(-1);
    expect(body).not.toMatch(/still.broken/i); // #374
    for (const k of keys.fixed) expect(brokenSection).not.toContain(`/browse/${k}"`);
    // User text is escaped, never injected.
    expect(body).not.toContain('<cracked>');
    expect(body).toContain('&lt;cracked&gt; &amp; &quot;patched&quot;');
    expect(body).toContain('Acme Repairs &amp; Sons');
    expect(body).toContain(`audit run ${report.run.id}`);

    // Same day: the page is updated in place (new version), never duplicated.
    const second = await audit('publishReport', { projectKey: 'AUD', spaceKey: 'OPS', timeZone: 'UTC' });
    expect(second.error).toBeUndefined();
    expect(second).toMatchObject({ created: false, version: 2, pageId: page.id, title: TITLE('AUD') });
    const updated = world.confluence.page(page.id);
    expect(updated.versions.map((v) => v.number)).toEqual([1, 2]);
    expect(updated.versions[1].message).toBe(`Ghostline audit run ${report.run.id}`);
    expect(world.confluence.pagesIn('OPS')).toHaveLength(1);

    // A newer audit run is what the update publishes.
    await audit('startAudit', { projectKey: 'AUD', days: 7 });
    await drain();
    const latest = await audit('getAuditReport', { projectKey: 'AUD' });
    expect(latest.run.id).not.toBe(report.run.id);
    const third = await audit('publishReport', { projectKey: 'AUD', spaceKey: 'OPS' });
    expect(third).toMatchObject({ created: false, version: 3 });
    expect(world.confluence.page(page.id).body).toContain(`audit run ${latest.run.id}`);
  }, scaled(120000));

  it('C2. refusals: read-only space, unknown space, no audit yet, project the user cannot browse, bad parent id', async () => {
    await auditedProject('AUD', { fixed: 1, broken: 1, seedOffset: 10 });
    spaces();
    const ro = await audit('publishReport', { projectKey: 'AUD', spaceKey: 'RO' });
    expect(ro.error).toMatch(/don't have permission to create pages in the Confluence space RO/);
    const hidden = await audit('publishReport', { projectKey: 'AUD', spaceKey: 'HR' });
    expect(hidden.error).toMatch(/space HR wasn't found/);
    const bogus = await audit('publishReport', { projectKey: 'AUD', spaceKey: 'not a key!' });
    expect(bogus.error).toBe("That isn't a valid Confluence space key.");
    world.jira.addProject('NEW');
    const none = await audit('publishReport', { projectKey: 'NEW', spaceKey: 'OPS' });
    expect(none.error).toMatch(/No audit has been run for NEW yet/);
    world.jira.deny(REVIEWER, 'BROWSE_PROJECTS', 'AUD');
    const denied = await audit('publishReport', { projectKey: 'AUD', spaceKey: 'OPS' });
    expect(denied.error).toMatch(/wasn't found, or you don't have access to it\./);
    const parent = await audit('publishReport', { projectKey: 'NEW', spaceKey: 'OPS', parentId: '12; DROP' });
    expect(parent.error).toBe("The parent page isn't a Confluence page ID. Use the number from the page's address.");
    expect(world.confluence.pages.size).toBe(0);
  }, scaled(60000));

  it("C3. today's page exists but the user can't see it -> clear error; a page created concurrently is updated instead", async () => {
    await auditedProject('AUD', { fixed: 2, broken: 1, seedOffset: 20 });
    const { ops } = spaces();
    // Someone else's restricted page with today's title.
    world.confluence.pages.set('999', {
      id: '999', spaceId: ops.id, title: TITLE('AUD'), parentId: null, authorId: 'someone-else', body: '<p>x</p>', version: 4,
      versions: [{ number: 4, message: '', authorId: 'someone-else', body: '<p>x</p>' }], restrictedFrom: new Set([REVIEWER]),
    });
    const blocked = await audit('publishReport', { projectKey: 'AUD', spaceKey: 'OPS', timeZone: 'UTC' });
    expect(blocked.error).toMatch(/probably already exists there but you can't see or edit it/);
    expect(world.confluence.page('999').version).toBe(4);
    world.confluence.pages.delete('999');

    // Parent page + publish under it.
    world.confluence.pages.set('500', { id: '500', spaceId: ops.id, title: 'Facilities reports', parentId: null, authorId: REVIEWER, body: '<p/>', version: 1, versions: [{ number: 1, message: '', authorId: REVIEWER, body: '<p/>' }] });
    const res = await audit('publishReport', { projectKey: 'AUD', spaceKey: 'OPS', parentId: '500', timeZone: 'UTC' });
    expect(res).toMatchObject({ created: true, version: 1 });
    expect(world.confluence.page(res.pageId).parentId).toBe('500');
  }, scaled(60000));

  it('C4. Rovo publish-audit-report: asks for a space first (nothing published), then creates, then updates', async () => {
    const { keys } = await auditedProject('AUD', { fixed: 2, broken: 1, seedOffset: 30 });
    spaces();
    const ask = await rovo('publish-audit-report', { projectKey: 'aud' });
    expect(ask.error).toBeUndefined();
    expect(ask).toMatchObject({ projectKey: 'AUD', published: false, needsSpaceKey: true });
    expect(ask.spaces.map((s) => s.key).sort()).toEqual(['OPS', `~${REVIEWER}`].sort());
    expect(ask.spaces.find((s) => s.key === `~${REVIEWER}`)).toMatchObject({ type: 'your personal space', verifiedWritable: true });
    expect(ask.summary).toBe(ask.message);
    expect(world.confluence.pages.size).toBe(0);

    const created = await rovo('publish-audit-report', { projectKey: 'AUD', spaceKey: 'OPS' });
    expect(created.error).toBeUndefined();
    expect(created).toMatchObject({ published: true, action: 'created', version: 1, spaceKey: 'OPS', title: TITLE('AUD') });
    expect(created.links).toEqual({ 'Confluence report': created.url });
    expect(created.summary).toMatch(/^Published "Ghostline fix quality report: AUD, .*" in Confluence space Operations: https:\/\//);
    const body = storageOf('OPS').body;
    expect(body).toContain('<ac:parameter ac:name="title">33.3% of Done work items still show the problem</ac:parameter>');
    expect(body).toContain(`<a href="${SITE}/browse/${keys.broken[0]}">${keys.broken[0]}</a>`);
    expect(body).toContain('UTC'); // Rovo has no browser time zone

    const updated = await rovo('publish-audit-report', { projectKey: 'AUD', spaceKey: 'OPS' });
    expect(updated).toMatchObject({ published: true, action: 'updated', version: 2, pageId: created.pageId });
    expect(world.confluence.pagesIn('OPS')).toHaveLength(1);

    const missing = await rovo('publish-audit-report', {});
    expect(missing.error).toMatch(/project key/);
    // Confluence not connected on this site (the Jira-only install): a readable error, no crash, and no
    // "ask the user for a space key" detour, with or without a space key.
    world.confluence.handle = async () => {
      throw new Error('App is not installed in Confluence');
    };
    try {
      const offline = await rovo('publish-audit-report', { projectKey: 'AUD', spaceKey: 'OPS' });
      expect(offline.error).toMatch(/Confluence publishing is not enabled on this Jira-only install/);
      const noSpace = await rovo('publish-audit-report', { projectKey: 'AUD' });
      expect(noSpace).toEqual({ error: offline.error });
    } finally {
      delete world.confluence.handle;
    }
  }, scaled(60000));
});
