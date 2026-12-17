// Dashboard gadget resolver ("Ghostline — Real fix rate"): contrasts Jira's reported resolution rate
// ("Done") with the share of Done work items Ghostline actually verified as fixed.
//
// Sources, all read-only and cheap enough for the 25s resolver budget:
//   - JQL over the project's Done items resolved in the window (resolution date + assignee),
//   - live Ghostline issue-property statuses via the indexed `ghostlineStatus` JQL alias,
//   - the latest retroactive audit run (Forge SQL) for Done items that were audited but never live-verified.
// The live issue property wins over the audit verdict (it is newer and includes reviewer overrides).
import ResolverModule from '@forge/resolver';
import { STATUS, VERDICT } from '../contracts.js';
import { searchJql, requestJiraRaw, route } from '../pipeline/jira.js';
import { ensureSchema, getLatestAuditRun, listAuditItems } from '../store/sql.js';
import { dedupeItems, assertProjectKey } from '../jobs/audit.js';
import { assertProjectAccess, handleListProjects } from './audit.js';
import { safe } from './panel.js';

export const WINDOW_OPTIONS = [30, 90, 180];
export const DEFAULT_WINDOW_DAYS = 90;
export const MAX_WINDOW_DAYS = 365;
/** searchJql caps at 1000 issues; beyond that counts come from the approximate-count endpoint. */
export const SEARCH_CAP = 1000;
export const OFFENDER_LIMIT = 3;
/** Offenders need at least this many photo-checked tickets, unless nobody qualifies. */
export const OFFENDER_MIN_JUDGED = 2;

/** Bucket for each Done work item. */
export const BUCKET = { VERIFIED: 'verified', BROKEN: 'broken', REVIEW: 'review', UNVERIFIED: 'unverified' };

/** Issue-property statuses (JQL `ghostlineStatus`) per bucket. */
export const STATUS_GROUPS = {
  [BUCKET.VERIFIED]: [STATUS.PASS, STATUS.OVERRIDDEN_PASS],
  [BUCKET.BROKEN]: [STATUS.FAIL, STATUS.OVERRIDDEN_FAIL],
  [BUCKET.REVIEW]: [STATUS.UNCERTAIN],
};

const AUDIT_VERDICT_BUCKET = {
  [VERDICT.PASS]: BUCKET.VERIFIED,
  [VERDICT.FAIL]: BUCKET.BROKEN,
  [VERDICT.UNCERTAIN]: BUCKET.REVIEW,
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const round = (x, digits = 4) => Math.round(x * 10 ** digits) / 10 ** digits;
const ratio = (n, d) => (d > 0 ? round(n / d) : null);

export function normalizeWindow(days) {
  const n = Math.round(Number(days ?? DEFAULT_WINDOW_DAYS));
  if (!Number.isFinite(n) || n < 1) return DEFAULT_WINDOW_DAYS;
  return Math.min(n, MAX_WINDOW_DAYS);
}

// ---------------------------------------------------------------------------------------------
// JQL (pure)
// ---------------------------------------------------------------------------------------------

export function fixRateJql(projectKey, days) {
  const scope = `project = "${assertProjectKey(projectKey)}"`;
  const d = normalizeWindow(days);
  const done = `${scope} AND statusCategory = Done AND resolved >= -${d}d`;
  return {
    /** Numerator of the reported rate: items Jira calls resolved in the window. */
    done: `${done} ORDER BY resolved DESC`,
    /** Denominator: every item active in the window (opened or resolved in it). */
    active: `${scope} AND (created >= -${d}d OR resolved >= -${d}d)`,
    status: Object.fromEntries(
      Object.entries(STATUS_GROUPS).map(([bucket, statuses]) => [bucket, `${done} AND ghostlineStatus in (${statuses.join(', ')})`]),
    ),
  };
}

// ---------------------------------------------------------------------------------------------
// Aggregation (pure)
// ---------------------------------------------------------------------------------------------

export function monthKey(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Month keys (oldest first) covering the window that ends at `now`. */
export function windowMonths(days, now = new Date()) {
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const start = new Date(now.getTime() - normalizeWindow(days) * 86400000);
  const cur = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1));
  const out = [];
  while (cur <= end && out.length < 24) {
    out.push(monthKey(cur.toISOString()));
    cur.setUTCMonth(cur.getUTCMonth() + 1);
  }
  return out;
}

const emptyCounts = () => ({ verified: 0, broken: 0, review: 0, unverified: 0 });
const judgedOf = (c) => c.verified + c.broken + c.review;

/**
 * Buckets every Done item and derives the headline numbers.
 * @param {object} p
 * @param {object[]} p.doneIssues   Jira issues ({key, fields:{resolutiondate, assignee}}) resolved in the window
 * @param {number} [p.doneCount]    true Done count when the search was capped (defaults to doneIssues.length)
 * @param {number} p.activeCount    items opened or resolved in the window (reported-rate denominator)
 * @param {Record<string, Set<string>|string[]>} p.live  issue keys per bucket from the ghostlineStatus JQL
 * @param {object[]} p.auditItems   rows of the latest audit run
 */
export function aggregateFixRate({ doneIssues = [], doneCount, activeCount, live = {}, auditItems = [], days, now = new Date() }) {
  const liveBucket = new Map();
  for (const bucket of [BUCKET.REVIEW, BUCKET.BROKEN, BUCKET.VERIFIED]) {
    for (const key of live[bucket] ?? []) liveBucket.set(key, bucket); // verified written last wins a stale overlap
  }
  const auditByKey = new Map(dedupeItems(auditItems).map((i) => [i.issueKey, i]));

  const done = Math.max(Number(doneCount) || 0, doneIssues.length);
  const active = Math.max(Number(activeCount) || 0, done);
  const counts = emptyCounts();
  const months = new Map(windowMonths(days, now).map((m) => [m, emptyCounts()]));
  const people = new Map();
  let fromLive = 0;
  let fromAudit = 0;

  for (const issue of doneIssues) {
    const audit = auditByKey.get(issue.key);
    let bucket = liveBucket.get(issue.key);
    if (bucket) fromLive++;
    else if (audit && AUDIT_VERDICT_BUCKET[audit.verdict]) {
      bucket = AUDIT_VERDICT_BUCKET[audit.verdict];
      fromAudit++;
    } else bucket = BUCKET.UNVERIFIED;
    counts[bucket]++;

    const mk = monthKey(issue.fields?.resolutiondate);
    if (mk && months.has(mk)) months.get(mk)[bucket]++;

    const name = issue.fields?.assignee?.displayName || audit?.assignee || 'Unassigned';
    const row = people.get(name) ?? { name, done: 0, ...emptyCounts() };
    row.done++;
    row[bucket]++;
    people.set(name, row);
  }
  // Done items past the search cap were not inspected individually.
  counts.unverified += done - doneIssues.length;

  const judged = judgedOf(counts);
  const reportedRate = ratio(done, active);
  const passShare = ratio(counts.verified, judged);
  // Projected real fix rate: the reported rate times the share of photo-checked Done items that passed.
  const rawReported = active > 0 ? done / active : null;
  const rawVerified = rawReported != null && judged > 0 ? rawReported * (counts.verified / judged) : null;
  const verifiedRate = rawVerified != null ? round(rawVerified) : null;
  const gapPts = rawVerified != null ? Math.round((rawReported - rawVerified) * 100) : null;

  const trend = [...months.entries()].map(([month, c]) => {
    const j = judgedOf(c);
    const share = ratio(c.verified, j);
    return {
      month,
      label: MONTHS[Number(month.slice(5)) - 1],
      done: j + c.unverified,
      ...c,
      judged: j,
      passShare: share,
      verifiedRate: j > 0 && rawReported != null ? round(rawReported * (c.verified / j)) : null,
    };
  });

  const ranked = [...people.values()]
    .map((r) => ({ ...r, judged: judgedOf(r), verifiedRate: ratio(r.verified, judgedOf(r)) }))
    .filter((r) => r.judged > 0 && r.name !== 'Unassigned');
  const qualified = ranked.filter((r) => r.judged >= OFFENDER_MIN_JUDGED);
  const offenders = (qualified.length ? qualified : ranked)
    .filter((r) => r.verifiedRate < 1)
    .sort((a, b) => a.verifiedRate - b.verifiedRate || b.broken - a.broken || b.judged - a.judged || a.name.localeCompare(b.name))
    .slice(0, OFFENDER_LIMIT);

  return {
    reported: { done, active, rate: reportedRate },
    verified: { rate: verifiedRate, passShare, judged, coverage: ratio(judged, done), fromLive, fromAudit },
    gapPts,
    breakdown: counts,
    trend,
    offenders,
  };
}

// ---------------------------------------------------------------------------------------------
// Jira / SQL reads
// ---------------------------------------------------------------------------------------------

/** Approximate JQL count (Jira Cloud `search/approximate-count`); falls back to a capped key search. */
export async function countJql(jql) {
  try {
    const res = await requestJiraRaw(route`/rest/api/3/search/approximate-count`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ jql }),
    });
    if (res?.ok) {
      const body = await res.json();
      if (Number.isFinite(body?.count)) return body.count;
    }
  } catch (err) {
    console.warn('[ghostline] approximate-count failed, falling back to search:', err?.message);
  }
  return ((await searchJql(jql, ['key'], SEARCH_CAP)) ?? []).length;
}

async function liveStatusKeys(jqlByBucket) {
  const entries = await Promise.all(
    Object.entries(jqlByBucket).map(async ([bucket, jql]) => {
      try {
        const issues = (await searchJql(jql, ['key'], SEARCH_CAP)) ?? [];
        return [bucket, new Set(issues.map((i) => i.key))];
      } catch (err) {
        // ghostlineStatus is unknown to JQL until the entity property index exists: treat as no live verdicts.
        console.warn(`[ghostline] gadget status JQL failed (${bucket}):`, err?.message);
        return [bucket, new Set()];
      }
    }),
  );
  return Object.fromEntries(entries);
}

async function latestAudit(projectKey) {
  try {
    await ensureSchema();
    const run = await getLatestAuditRun(projectKey);
    if (!run) return { run: null, items: [] };
    return { run, items: (await listAuditItems(run.id)) ?? [] };
  } catch (err) {
    console.warn('[ghostline] gadget could not read audit run:', err?.message);
    return { run: null, items: [] };
  }
}

export async function buildFixRate(projectKey, days) {
  const window = normalizeWindow(days);
  const jql = fixRateJql(projectKey, window);
  const [doneIssues, activeCount, live, audit] = await Promise.all([
    searchJql(jql.done, ['resolutiondate', 'assignee'], SEARCH_CAP).then((r) => r ?? []),
    countJql(jql.active),
    liveStatusKeys(jql.status),
    latestAudit(projectKey),
  ]);
  const doneCount = doneIssues.length >= SEARCH_CAP ? await countJql(jql.done) : doneIssues.length;
  const agg = aggregateFixRate({ doneIssues, doneCount, activeCount, live, auditItems: audit.items, days: window });
  const run = audit.run;
  return {
    projectKey,
    days: window,
    ...agg,
    auditRun: run ? { id: run.id, state: run.state, startedAt: run.startedAt, finishedAt: run.finishedAt ?? null } : null,
    generatedAt: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------------------------

export async function handleGetFixRate(req) {
  const { projectKey, days } = req.payload ?? {};
  const key = await assertProjectAccess(projectKey);
  return buildFixRate(key, days);
}

// @forge/resolver is CommonJS: native Node ESM sees `{ default: Resolver }`, bundlers see the class.
const Resolver = ResolverModule.default ?? ResolverModule;
const resolver = new Resolver();
resolver.define('getFixRate', safe('getFixRate', handleGetFixRate));
resolver.define('listProjects', safe('listProjects', handleListProjects));

export const gadgetResolver = resolver.getDefinitions();
