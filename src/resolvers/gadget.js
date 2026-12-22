// Dashboard gadget resolver ("Ghostline — Real fix rate"): contrasts Jira's reported resolution rate
// ("Done") with the share of Done work items Ghostline actually verified as fixed.
//
// Sources, all read-only and cheap enough for the 25s resolver budget:
//   - JQL over the project's Done items resolved in the window (resolution date + assignee),
//   - live Ghostline issue-property statuses via the indexed `ghostlineStatus` JQL alias,
//   - the latest retroactive audit run (Forge SQL) for Done items that were audited but never live-verified.
// The live issue property wins over the audit verdict (it is newer and includes reviewer overrides).
//
// `worst` lists up to 3 still-broken items (highest certainty first) that the user can see: audit FAILs, plus
// live FAILs from the issue panel that no audit covers (read from their issue property), so the photo strip
// agrees with the "N work items ... still show the problem" count. `getWorstThumb` renders each one's
// after-photo crop with the still-visible box, one call per tile, so the numbers never wait on image decoding.
// Audit verdicts come from the newest FINISHED run, overlaid with a newer run's items while it runs (or
// after it failed part-way), so starting a re-audit never empties the gadget.
import ResolverModule from '@forge/resolver';
import { STATUS, VERDICT, FLAGS, THRESHOLDS, NOT_LIVECHECK_JQL } from '../contracts.js';
import { searchJql, requestJiraRaw, route, getState } from '../pipeline/jira.js';
import { ensureSchema, getLatestAuditRun, listAuditItems, getAuditItem } from '../store/sql.js';
import { dedupeItems, assertProjectKey, reusedFromKeys, buildItemEvidence, SKIPPED } from '../jobs/audit.js';
import { closedBy } from '../pipeline/contractor.js';
import { isLivecheckIssue } from '../pipeline/livecheck.js';
import { downloadAttachmentDecodable } from '../pipeline/photoSource.js';
import { normalize, crop, toDataUrl } from '../pipeline/image.js';
import { assertProjectAccess, handleFindProject, handleListProjects, normalizeItem } from './audit.js';
import { safe, UserError, userHasPermissions, userCanSeeAttachment } from './panel.js';
import { createAccessCache, visibleIssueKeys, redactInvisibleKeys } from '../security/access.js';

export const WINDOW_OPTIONS = [30, 90, 180];
export const DEFAULT_WINDOW_DAYS = 90;
export const MAX_WINDOW_DAYS = 365;
/** searchJql caps at 1000 issues; beyond that counts come from the approximate-count endpoint. */
export const SEARCH_CAP = 1000;
export const OFFENDER_LIMIT = 3;
/** Offenders need at least this many photo-checked tickets, unless nobody qualifies. */
export const OFFENDER_MIN_JUDGED = 2;
/** Still-broken items shown as photo tiles under the bars (DESIGN_SYSTEM 10c). */
export const WORST_LIMIT = 3;
/** Long edge of a worst-item thumbnail (JPEG, about 10 KB; three stay far below the 5 MB resolver limit). */
export const THUMB_EDGE = 240;
export const THUMB_ASPECT = 4 / 3;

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

/**
 * Every query leaves out live-check work items (tools/live-check): they are deployment tests, not fixes.
 * `statusCategory = done` is the category's key, which is the same on every site language (its name,
 * "Done", is translated).
 */
export function fixRateJql(projectKey, days) {
  const scope = `project = "${assertProjectKey(projectKey)}"`;
  const d = normalizeWindow(days);
  const done = `${scope} AND statusCategory = done AND resolved >= -${d}d AND ${NOT_LIVECHECK_JQL}`;
  return {
    /** Numerator of the reported rate: items Jira calls resolved in the window. */
    done: `${done} ORDER BY resolved DESC`,
    /** Denominator: every item active in the window (opened or resolved in it). */
    active: `${scope} AND (created >= -${d}d OR resolved >= -${d}d) AND ${NOT_LIVECHECK_JQL}`,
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
function liveBucketMap(live = {}) {
  const liveBucket = new Map();
  for (const bucket of [BUCKET.REVIEW, BUCKET.BROKEN, BUCKET.VERIFIED]) {
    for (const key of live[bucket] ?? []) liveBucket.set(key, bucket); // verified written last wins a stale overlap
  }
  return liveBucket;
}

export function aggregateFixRate({ doneIssues = [], doneCount, activeCount, live = {}, auditItems = [], days, now = new Date() }) {
  const liveBucket = liveBucketMap(live);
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

    // Same rule as the audit and the still-broken tiles (closedBy: contractor label, then assignee), so a row opens
    // the audit filtered to the same name. Fall back to the audit's name when the work item names nobody.
    const byClose = issue.fields ? closedBy(issue.fields) : 'Unassigned';
    const name = byClose !== 'Unassigned' ? byClose : audit?.assignee || 'Unassigned';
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
  // Taken from the two rounded percentages the bars print, so the chip always equals their difference.
  const gapPts = verifiedRate != null && reportedRate != null ? Math.round(reportedRate * 100) - Math.round(verifiedRate * 100) : null;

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
// Worst still-broken items (pure)
// ---------------------------------------------------------------------------------------------

const HARD_FLAG_SHORT = {
  [FLAGS.AFTER_IDENTICAL_TO_BEFORE.code]: 'Same photo',
  [FLAGS.AFTER_CAPTURED_BEFORE_TICKET.code]: 'Taken before the report',
  [FLAGS.AFTER_CAPTURED_BEFORE_BEFORE.code]: 'Taken before the before photo',
};

/** Drops a trailing "(certainty)" / "(detail)" and the final period from a verdict reason. */
function cleanReason(text) {
  return String(text ?? '')
    .trim()
    .replace(/\s*\([^()]*\)\s*\.?$/, '')
    .replace(/\.$/, '')
    .trim();
}

/** The note a reviewer's rejection puts first in an item's reasons (liveWorstItem, audit.js recordReviewOnAudit). */
const REVIEWER_REJECTED = /^Reviewer rejected this fix/;

/**
 * A few words (it sits under a ~120px tile, the photo is the after photo) saying what is wrong with a still-broken item, in the order the verdict rules decide a fail:
 * hard photo checks, then a different place, then the problem still visible; otherwise the first stored reason.
 */
export function worstReason(item) {
  const ev = item?.evidence ?? null;
  const flags = Array.isArray(item?.flags) ? item.flags : [];
  const hard = flags.find((f) => f?.hard);
  if (hard) {
    if (hard.code === FLAGS.AFTER_REUSED_FROM_OTHER_ISSUE.code) {
      const other = reusedFromKeys(item)[0];
      return other ? `Photo reused from ${other}` : 'Photo reused from another work item';
    }
    if (HARD_FLAG_SHORT[hard.code]) return HARD_FLAG_SHORT[hard.code];
  }
  // A reviewer's rejection outranks the model's reason, which may be uncertain or even say the fix is shown.
  if (REVIEWER_REJECTED.test(String(item?.reasons?.[0] ?? ''))) return 'Rejected by a reviewer';
  if (ev?.answers?.samePlace === 'no') return 'Photo shows a different place';
  if (ev?.answers?.defectResolved === 'no') return 'Problem still visible';
  const first = worstDetail(item);
  if (/still visible/i.test(first)) return 'Problem still visible';
  if (/different place/i.test(first)) return 'Photo shows a different place';
  return first || 'Fix not shown in the photo';
}

/** The item's first stored reason (a reviewer's rejection note first), without the certainty suffix (the tile's accessible description). */
export function worstDetail(item) {
  const r0 = (item?.reasons ?? [])[0];
  if (REVIEWER_REJECTED.test(String(r0 ?? ''))) return cleanReason(r0);
  return cleanReason((item?.evidence?.reasons ?? [])[0] ?? r0);
}

const DAY_MS = 86400000;

/**
 * The still-broken Done items to show as photo tiles: audit FAILs in the window whose live status (when there
 * is one) still says broken, highest certainty first, then the most recently closed.
 * @returns {object[]} up to `limit` rows: { issueKey, summary, assignee, confidence, reason, detail, resolvedAt, doneDaysAgo, hasPhoto }
 */
export function pickWorst({ doneIssues = [], live = {}, auditItems = [], liveItems = [], now = new Date(), limit = WORST_LIMIT }) {
  const liveBucket = liveBucketMap(live);
  const resolvedAt = new Map(doneIssues.map((i) => [i.key, i.fields?.resolutiondate ?? null]));
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(now);
  const fromAudit = dedupeItems(auditItems);
  const audited = new Set(fromAudit.filter((i) => i.verdict === VERDICT.FAIL).map((i) => i.issueKey));
  return [...fromAudit, ...liveItems.filter((i) => !audited.has(i.issueKey))]
    .filter((i) => i.verdict === VERDICT.FAIL && resolvedAt.has(i.issueKey))
    .filter((i) => (liveBucket.get(i.issueKey) ?? BUCKET.BROKEN) === BUCKET.BROKEN)
    .map((raw) => {
      const item = normalizeItem(raw);
      const done = resolvedAt.get(item.issueKey);
      const doneMs = Date.parse(done ?? '');
      return {
        issueKey: item.issueKey,
        summary: item.summary ?? null,
        assignee: item.assignee ?? null,
        confidence: item.confidence,
        reason: worstReason(item),
        detail: worstDetail(item) || null,
        resolvedAt: done,
        doneDaysAgo: Number.isFinite(doneMs) ? Math.max(0, Math.floor((nowMs - doneMs) / DAY_MS)) : null,
        hasPhoto: Boolean(item.evidence?.after?.attachmentId || item.afterId),
      };
    })
    .sort(
      (a, b) =>
        (b.confidence ?? -1) - (a.confidence ?? -1) ||
        (Date.parse(b.resolvedAt ?? '') || 0) - (Date.parse(a.resolvedAt ?? '') || 0) ||
        a.issueKey.localeCompare(b.issueKey, 'en', { numeric: true }),
    )
    .slice(0, limit);
}

/** Which after photo to crop and which box to mark, from an audit item and its evidence. */
export function thumbTarget(item) {
  const ev = item?.evidence ?? null;
  const attachmentId = String(ev?.after?.attachmentId ?? item?.afterId ?? '');
  if (!/^\d{1,20}$/.test(attachmentId)) return null;
  const remaining = ev?.after?.remainingDefectBox ?? null;
  const region = ev?.after?.afterRegionBox ?? null;
  const size = ev?.after?.analysedSize ?? null;
  const box = size?.width > 0 && size?.height > 0 ? remaining ?? region : null;
  return { attachmentId, box, analysedSize: box ? size : null, mark: box ? (remaining ? 'still-visible' : 'reported-area') : null };
}

/**
 * Crop rectangle (integer pixels) around `box` with the thumbnail's aspect ratio: the box plus padding, at least
 * `minFrac` of the photo's short edge (context), shrunk to fit the photo. No box: the largest centered rectangle.
 */
export function thumbRegion(box, width, height, { aspect = THUMB_ASPECT, pad = 0.3, minFrac = 0.4 } = {}) {
  let w;
  let cx = width / 2;
  let cy = height / 2;
  if (box) {
    const bw = Math.max(1, box.x2 - box.x1);
    const bh = Math.max(1, box.y2 - box.y1);
    cx = (box.x1 + box.x2) / 2;
    cy = (box.y1 + box.y2) / 2;
    w = Math.max(bw * (1 + 2 * pad), bh * (1 + 2 * pad) * aspect, Math.min(width, height) * minFrac * aspect);
  } else w = width;
  let h = w / aspect;
  if (w > width) [w, h] = [width, width / aspect];
  if (h > height) [w, h] = [height * aspect, height];
  const x = Math.min(Math.max(0, cx - w / 2), width - w);
  const y = Math.min(Math.max(0, cy - h / 2), height - h);
  return { x1: Math.round(x), y1: Math.round(y), x2: Math.round(x + w), y2: Math.round(y + h) };
}

/** `box` relative to `region`, as fractions 0..1 of the region (clamped); null when they do not overlap. */
export function boxInThumb(box, region) {
  if (!box || !region) return null;
  const rw = region.x2 - region.x1;
  const rh = region.y2 - region.y1;
  if (rw <= 0 || rh <= 0) return null;
  const c = (v) => Math.round(Math.min(1, Math.max(0, v)) * 1e4) / 1e4;
  const out = { x1: c((box.x1 - region.x1) / rw), y1: c((box.y1 - region.y1) / rh), x2: c((box.x2 - region.x1) / rw), y2: c((box.y2 - region.y1) / rh) };
  return out.x2 > out.x1 && out.y2 > out.y1 ? out : null;
}

/** Downloads the after photo (photoSource rules), crops around the marked box and downsizes to THUMB_EDGE. */
export async function renderThumb({ attachmentId, box, analysedSize, mark }) {
  if (!(await userCanSeeAttachment(attachmentId))) throw new UserError("The photo wasn't found, or you don't have access to it.");
  // Decode at the analysed size so the stored boxes line up (same rule as the audit overlays).
  const edge = analysedSize ? Math.max(analysedSize.width, analysedSize.height) : THRESHOLDS.MAX_IMAGE_EDGE;
  const src = await downloadAttachmentDecodable(attachmentId, { decode: (buf) => normalize(buf, { maxEdge: edge }) });
  const img = src.decoded ?? (await normalize(src.buffer, { maxEdge: edge }));
  const sx = analysedSize ? img.width / analysedSize.width : 1;
  const sy = analysedSize ? img.height / analysedSize.height : 1;
  const scaled = box ? { x1: box.x1 * sx, y1: box.y1 * sy, x2: box.x2 * sx, y2: box.y2 * sy } : null;
  const region = thumbRegion(scaled, img.width, img.height);
  const out = await crop(img.buffer, region, { pad: 0, minRegion: 0, size: THUMB_EDGE, quality: 72 });
  return {
    dataUrl: toDataUrl(out.buffer, 'image/jpeg'),
    width: out.width,
    height: out.height,
    box: boxInThumb(scaled, region),
    mark: scaled ? mark : null,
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

/**
 * Audit items for the gadget: the newest finished run's, with a newer run's items laid over them (a
 * re-audit in progress, or one that stopped with an error). `run` is the newest run (its state tells the
 * UI an audit is running / failed), `completed` the newest finished one.
 */
export async function latestAudit(projectKey) {
  try {
    await ensureSchema();
    const run = await getLatestAuditRun(projectKey);
    if (!run) return { run: null, completed: null, items: [] };
    const completed = run.state === 'done' ? run : await getLatestAuditRun(projectKey, { state: 'done' });
    const [doneItems, newerItems] = await Promise.all([
      completed ? listAuditItems(completed.id) : [],
      completed?.id === run.id ? [] : listAuditItems(run.id),
    ]);
    return { run, completed: completed ?? null, items: overlayAuditItems(doneItems ?? [], newerItems ?? []) };
  } catch (err) {
    console.warn('[ghostline] gadget could not read audit run:', err?.message);
    return { run: null, completed: null, items: [] };
  }
}

/** Newer run's verdicts win per work item; a newer "skipped" never hides an older real verdict. */
export function overlayAuditItems(older = [], newer = []) {
  const byKey = new Map(dedupeItems(older).map((i) => [i.issueKey, i]));
  for (const i of dedupeItems(newer)) if (i.verdict !== SKIPPED || !byKey.has(i.issueKey)) byKey.set(i.issueKey, i);
  return [...byKey.values()];
}

/** Live still-broken work items looked up per getFixRate (one issue-property read each). */
export const LIVE_WORST_LOOKUPS = WORST_LIMIT * 2;

/**
 * A live FAIL / reviewer-rejected work item as an audit-item-shaped row, from its issue property, so the
 * tiles and thumbnails treat it like an audit FAIL. null when the property holds no verdict.
 */
export function liveWorstItem(issueKey, state, issue = null) {
  const v = state?.verdict;
  if (!v || typeof v !== 'object') return null;
  const rejected = state.status === STATUS.OVERRIDDEN_FAIL;
  const note = rejected ? `Reviewer rejected this fix${state.review?.note ? `: "${state.review.note}"` : '.'}` : null;
  return {
    issueKey,
    summary: issue?.fields?.summary ?? null,
    assignee: issue?.fields ? closedBy(issue.fields) : null,
    verdict: VERDICT.FAIL,
    confidence: Number.isFinite(Number(state.confidence ?? v.confidence)) ? Number(state.confidence ?? v.confidence) : null,
    flags: Array.isArray(v.flags) ? v.flags : [],
    reasons: [...(note ? [note] : []), ...(Array.isArray(v.reasons) ? v.reasons : [])],
    afterId: v.after?.attachmentId ? String(v.after.attachmentId) : null,
    evidence: buildItemEvidence({ verdict: v, baseline: state.baseline ?? null }),
    source: 'live',
  };
}

/** Live BROKEN Done items in the window that no audit FAIL row covers, newest closed first, as rows. */
async function liveWorstItems({ doneIssues, live, auditItems }) {
  const auditFails = new Set(dedupeItems(auditItems).filter((i) => i.verdict === VERDICT.FAIL).map((i) => i.issueKey));
  const byKey = new Map(doneIssues.map((i) => [i.key, i]));
  const keys = [...(live?.[BUCKET.BROKEN] ?? [])]
    .filter((k) => byKey.has(k) && !auditFails.has(k))
    .sort((a, b) => (Date.parse(byKey.get(b)?.fields?.resolutiondate ?? '') || 0) - (Date.parse(byKey.get(a)?.fields?.resolutiondate ?? '') || 0))
    .slice(0, LIVE_WORST_LOOKUPS);
  const rows = await Promise.all(keys.map(async (k) => liveWorstItem(k, await Promise.resolve().then(() => getState(k)).catch(() => null), byKey.get(k))));
  return rows.filter(Boolean);
}

/** Keeps only work items the calling user can see (issue security), up to WORST_LIMIT. */
async function visibleWorst(candidates) {
  const seen = await Promise.all(
    candidates.map((w) => userHasPermissions({ issueKey: w.issueKey }, ['BROWSE_PROJECTS']).catch(() => false)),
  );
  return candidates.filter((_, i) => seen[i]).slice(0, WORST_LIMIT);
}

export async function buildFixRate(projectKey, days) {
  const window = normalizeWindow(days);
  const jql = fixRateJql(projectKey, window);
  const [doneIssues, activeCount, live, audit] = await Promise.all([
    // The label check backs up the JQL exclusion while Jira's index catches up with a new label.
    searchJql(jql.done, ['resolutiondate', 'assignee', 'summary', 'labels'], SEARCH_CAP).then((r) => (r ?? []).filter((i) => !isLivecheckIssue(i))),
    countJql(jql.active),
    liveStatusKeys(jql.status),
    latestAudit(projectKey),
  ]);
  // Searched and read as the app: only the Done work items the caller can see (issue security) are
  // counted, named or quoted, as on the audit page (audit.js visibleAuditView). Every number below is
  // per Done work item, so the live and audit rows of hidden ones are never looked up.
  const cache = createAccessCache();
  const visible = await visibleIssueKeys(doneIssues.map((i) => i.key), cache);
  const shownDone = doneIssues.filter((i) => visible.has(String(i.key ?? '').toUpperCase()));
  const hiddenDone = doneIssues.length - shownDone.length;
  const shownAudit = audit.items.filter((i) => visible.has(String(i?.issueKey ?? '').toUpperCase()));
  // The project-wide counts run as the app too: the Done count is only used when nothing read was hidden.
  const doneCount = doneIssues.length >= SEARCH_CAP && !hiddenDone ? await countJql(jql.done) : shownDone.length;
  const shownActive = Math.max(0, (Number(activeCount) || 0) - hiddenDone);
  const agg = aggregateFixRate({ doneIssues: shownDone, doneCount, activeCount: shownActive, live, auditItems: shownAudit, days: window });
  const liveItems = await liveWorstItems({ doneIssues: shownDone, live, auditItems: shownAudit });
  const picked = await visibleWorst(pickWorst({ doneIssues: shownDone, live, auditItems: shownAudit, liveItems, limit: WORST_LIMIT * 2 }));
  // A tile's words can name another work item ("Photo reused from SEC-12"): hidden ones are not named.
  const worst = await redactInvisibleKeys(picked, { allow: picked.map((w) => w.issueKey), cache });
  const run = audit.run;
  const completed = audit.completed;
  return {
    projectKey,
    days: window,
    ...agg,
    worst,
    // The newest run (state: queued | running | done | error) and the newest finished one ("last audit").
    auditRun: run ? { id: run.id, state: run.state, startedAt: run.startedAt, finishedAt: run.finishedAt ?? null } : null,
    lastCompletedAudit: completed ? { id: completed.id, startedAt: completed.startedAt, finishedAt: completed.finishedAt ?? null } : null,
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

/**
 * Thumbnail for one still-broken tile: a crop of the after photo around the marked box, ~240px JPEG.
 * Payload { projectKey, issueKey }; the item, photo and box come from the latest audit run, never the client.
 * @returns {{ thumb: null | { dataUrl, width, height, box: {x1,y1,x2,y2} in 0..1 of the thumb | null, mark: 'still-visible'|'reported-area'|null } }}
 */
export async function handleGetWorstThumb(req) {
  const { projectKey, issueKey } = req.payload ?? {};
  const key = await assertProjectAccess(projectKey);
  const ik = String(issueKey ?? '').toUpperCase();
  if (!ik.startsWith(`${key}-`) || !/^\d+$/.test(ik.slice(key.length + 1))) throw new UserError("That isn't a work item key.");
  if (!(await userHasPermissions({ issueKey: ik }, ['BROWSE_PROJECTS']))) {
    throw new UserError("Work item wasn't found, or you don't have access to it.");
  }
  await ensureSchema();
  // Same sources as the tiles: a newer (running / failed) run's row, else the newest finished run's,
  // else the work item's own live verdict (a FAIL from the issue panel that no audit covers).
  const run = await getLatestAuditRun(key);
  const completed = run && run.state !== 'done' ? await getLatestAuditRun(key, { state: 'done' }) : null;
  let item = run ? await getAuditItem(run.id, ik) : null;
  if ((!item || item.verdict === SKIPPED) && completed) item = (await getAuditItem(completed.id, ik)) ?? item;
  if (!item || item.verdict !== VERDICT.FAIL) {
    const state = await Promise.resolve().then(() => getState(ik)).catch(() => null);
    if (state && [STATUS.FAIL, STATUS.OVERRIDDEN_FAIL].includes(state.status)) item = liveWorstItem(ik, state);
  }
  const target = item && item.verdict === VERDICT.FAIL ? thumbTarget(item) : null;
  if (!target) return { thumb: null };
  return { thumb: await renderThumb(target) };
}

// @forge/resolver is CommonJS: native Node ESM sees `{ default: Resolver }`, bundlers see the class.
const Resolver = ResolverModule.default ?? ResolverModule;
const resolver = new Resolver();
resolver.define('getFixRate', safe('getFixRate', handleGetFixRate));
resolver.define('getWorstThumb', safe('getWorstThumb', handleGetWorstThumb));
resolver.define('listProjects', safe('listProjects', handleListProjects));
resolver.define('findProject', safe('findProject', handleFindProject));

export const gadgetResolver = resolver.getDefinitions();
