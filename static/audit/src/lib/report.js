/**
 * Pure helpers that turn resolver payloads into what the audit page renders.
 * No React, no @forge/bridge: unit-tested from the repo root (test/ui-audit.report.test.js).
 */
import { FLAGS, STATUS, THRESHOLDS } from '../../../../src/contracts.js';
import { normalizeEvidence } from './regions.js';
import { dateWords } from './dates.js';
import { agoWords } from '../components/copy.js';

export const WINDOWS = [30, 90, 180, 365];
export const DEFAULT_WINDOW = 180;
export const POLL_MS = 3000;
export const ACTIVE_RUN_STATES = ['queued', 'running'];

/** Display metadata per normalised verdict. `tone` maps to CSS classes. */
export const VERDICT_META = {
  fail: { label: 'Not fixed', short: 'Not fixed', tone: 'danger', rank: 0 },
  uncertain: { label: 'Needs review', short: 'Review', tone: 'warning', rank: 1 },
  pass: { label: 'Verified fixed', short: 'Fixed', tone: 'success', rank: 2 },
  skipped: { label: 'Skipped', short: 'Skipped', tone: 'neutral', rank: 3 },
};

/** Human copy for each forensic flag code from contracts FLAGS. */
export const FLAG_COPY = {
  [FLAGS.AFTER_IDENTICAL_TO_BEFORE.code]: {
    label: 'Same photo',
    explain: 'The after photo is the same picture as the before photo.',
  },
  [FLAGS.AFTER_REUSED_FROM_OTHER_ISSUE.code]: {
    label: 'Reused photo',
    explain: 'The after photo is already attached to another work item.',
  },
  after_similar_to_other_issue: {
    label: 'Similar photo',
    explain: 'The after photo closely resembles a photo on another work item. It may be the same thing photographed again, or a recycled photo.',
  },
  [FLAGS.AFTER_CAPTURED_BEFORE_TICKET.code]: {
    label: 'Taken before the report',
    explain: 'The after photo was taken before this work item was reported.',
  },
  [FLAGS.AFTER_CAPTURED_BEFORE_BEFORE.code]: {
    label: 'Taken before the before photo',
    explain: 'The after photo was taken earlier than the before photo.',
  },
  [FLAGS.GPS_MISMATCH.code]: {
    label: 'GPS far from the before photo',
    explain: `The two photos were taken more than ${THRESHOLDS.GPS_MAX_METERS} m apart.`,
  },
  [FLAGS.NO_EXIF.code]: {
    label: 'No capture time',
    explain: "The after photo has no capture time or location, so Ghostline can't date it.",
  },
  [FLAGS.LOW_ALIGNMENT.code]: {
    label: 'Different angle',
    explain: 'The after photo is framed very differently from the before photo.',
  },
};

const HARD_CODES = new Set(Object.values(FLAGS).filter((f) => f.hard).map((f) => f.code));

/** Map any stored status/verdict (including reviewer overrides) onto pass/fail/uncertain/skipped. */
export function normalizeVerdict(v) {
  const s = String(v || '').toLowerCase();
  if (s === STATUS.PASS || s === STATUS.OVERRIDDEN_PASS) return 'pass';
  if (s === STATUS.FAIL || s === STATUS.OVERRIDDEN_FAIL) return 'fail';
  if (s === STATUS.UNCERTAIN) return 'uncertain';
  return 'skipped';
}

/** True when a reviewer, not the model, decided this verdict. */
export function isOverride(v) {
  return v === STATUS.OVERRIDDEN_PASS || v === STATUS.OVERRIDDEN_FAIL;
}

/** Flags may arrive as {code, hard, detail}, as bare code strings, or as a JSON string (SQL column). */
export function normalizeFlags(flags) {
  let list = flags;
  if (typeof list === 'string') {
    try {
      list = JSON.parse(list);
    } catch {
      list = list ? list.split(',').map((s) => s.trim()).filter(Boolean) : [];
    }
  }
  if (!Array.isArray(list)) return [];
  return list
    .map((f) => {
      if (!f) return null;
      if (typeof f === 'string') return { code: f, hard: HARD_CODES.has(f), detail: '' };
      const code = f.code || '';
      // contracts decide hardness by code; a stored `hard: true` is also honoured
      return { code, hard: f.hard === true || HARD_CODES.has(code), detail: f.detail || '' };
    })
    .filter((f) => f && f.code);
}

export function flagLabel(code) {
  return FLAG_COPY[code]?.label || String(code).replace(/_/g, ' ');
}

export function flagExplain(flag) {
  const base = FLAG_COPY[flag.code]?.explain || '';
  return flag.detail ? `${base}${base ? ' ' : ''}${flag.detail}`.trim() : base;
}

/** Reasons may be an array or a JSON-encoded array (SQL column). */
export function normalizeReasons(reasons) {
  if (Array.isArray(reasons)) return reasons.filter(Boolean).map(String);
  if (typeof reasons === 'string' && reasons) {
    try {
      const parsed = JSON.parse(reasons);
      if (Array.isArray(parsed)) return parsed.filter(Boolean).map(String);
    } catch {
      /* plain text reason */
    }
    return [reasons];
  }
  return [];
}

/** Assignee can be a display name, a Jira user object or empty. */
export function assigneeName(a) {
  if (!a) return 'Unassigned';
  if (typeof a === 'string') return a.trim() || 'Unassigned';
  return a.displayName || a.name || a.emailAddress || 'Unassigned';
}

/** Confidence as an integer 0-100, or null. Accepts 0-1 fractions too. */
export function toPercent(n) {
  if (n === null || n === undefined || n === '' || Number.isNaN(Number(n))) return null;
  const x = Number(n);
  return Math.round(x <= 1 && x > 0 && !Number.isInteger(x) ? x * 100 : x);
}

/** Rates may be fractions (0.23) or percents (23). Returns 0-100 float or null. */
export function rateToPercent(r) {
  if (r === null || r === undefined || Number.isNaN(Number(r))) return null;
  const x = Number(r);
  return x <= 1 ? x * 100 : x;
}

export function formatPct(p, digits = 0) {
  if (p === null || p === undefined || !Number.isFinite(p)) return '–';
  return `${p.toFixed(digits)}%`;
}

/**
 * What the technician wrote when closing the work item (`claim`, from AuditItemEvidence.claim), and whether the
 * audit recorded it at all (`claimRecorded`): rows written before claims were stored have no `claim` key, so the
 * page leaves the row out rather than saying there was no comment.
 */
export function itemClaim(raw) {
  const ev = raw?.evidence && typeof raw.evidence === 'object' ? raw.evidence : null;
  const text = [raw?.claim, ev?.claim].find((c) => typeof c === 'string' && c.trim());
  const claim = text ? text.replace(/\s+/g, ' ').trim() : null;
  return { claim, claimRecorded: Boolean(claim) || Boolean(ev && 'claim' in ev) };
}

/** Normalise one audit item row into the shape the UI uses. */
export function normalizeItem(raw) {
  const flags = normalizeFlags(raw.flags);
  const reasons = normalizeReasons(raw.reasons);
  let recurrenceOf = raw.recurrenceOf ?? null;
  if (typeof recurrenceOf === 'string' && recurrenceOf.startsWith('[')) {
    try {
      recurrenceOf = JSON.parse(recurrenceOf);
    } catch {
      /* keep string */
    }
  }
  if (Array.isArray(recurrenceOf)) {
    recurrenceOf = recurrenceOf.map((r) => (typeof r === 'string' ? r : r?.issueKey)).filter(Boolean);
  } else if (recurrenceOf && typeof recurrenceOf === 'object') {
    recurrenceOf = [recurrenceOf.issueKey].filter(Boolean);
  } else if (typeof recurrenceOf === 'string' && recurrenceOf) {
    recurrenceOf = [recurrenceOf];
  } else {
    recurrenceOf = [];
  }
  return {
    issueKey: raw.issueKey,
    summary: raw.summary || '',
    assignee: assigneeName(raw.assignee),
    rawVerdict: raw.verdict,
    verdict: normalizeVerdict(raw.verdict),
    override: raw.override === true || isOverride(raw.verdict),
    confidence: toPercent(raw.confidence),
    flags,
    reasons,
    topReason: reasons[0] || (flags[0] ? flagExplain(flags[0]) : ''),
    beforeId: raw.beforeId ? String(raw.beforeId) : null,
    afterId: raw.afterId ? String(raw.afterId) : null,
    recurrenceOf,
    // Answers, region boxes and analysed sizes (null for rows written before evidence was stored).
    evidence: normalizeEvidence(raw.evidence),
    ...itemClaim(raw),
    // When Jira closed it as Done (ISO), or null when the report could not read it.
    resolvedAt: typeof raw.resolvedAt === 'string' && !Number.isNaN(Date.parse(raw.resolvedAt)) ? raw.resolvedAt : null,
  };
}

export function countVerdicts(items) {
  const counts = { pass: 0, fail: 0, uncertain: 0, skipped: 0 };
  for (const it of items) counts[it.verdict] = (counts[it.verdict] || 0) + 1;
  return counts;
}

/**
 * Headline numbers. Items (if any) are the source of truth because they reflect reviewer overrides;
 * otherwise fall back to the run counters and the server summary.
 */
export function computeHeadline({ run, items = [], summary = {} }) {
  const fromItems = items.length > 0;
  const counts = fromItems ? countVerdicts(items) : { pass: 0, fail: 0, uncertain: 0, skipped: 0, ...(run?.counts || {}) };
  const audited = counts.pass + counts.fail + counts.uncertain;

  let stillBroken = audited > 0 ? (counts.fail / audited) * 100 : null;
  if (stillBroken === null && summary?.stillBrokenRate != null) stillBroken = rateToPercent(summary.stillBrokenRate);
  const upTo = audited > 0 ? ((counts.fail + counts.uncertain) / audited) * 100 : stillBroken;

  const reusedFromFlags = items.filter(isReusedPhoto).length;
  const reusedPhotos =
    summary?.reusedPhotos != null && !fromItems ? Number(summary.reusedPhotos) : Math.max(reusedFromFlags, fromItems ? 0 : Number(run?.reusedPhotos) || 0);
  const recurrences = Math.max(
    Number(run?.recurrences) || 0,
    (summary?.recurrences || []).length,
    items.filter((it) => it.recurrenceOf.length > 0).length,
  );

  return {
    counts,
    audited,
    stillBroken,
    upTo,
    reusedPhotos,
    recurrences,
  };
}

/** The after photo was recycled: reused from another work item, or identical to the before photo. */
export function isReusedPhoto(it) {
  return it.flags.some((f) => f.code === FLAGS.AFTER_REUSED_FROM_OTHER_ISSUE.code || f.code === FLAGS.AFTER_IDENTICAL_TO_BEFORE.code);
}

/** Run progress 0-100 (processed / eligible, falling back to total). */
export function runProgress(run) {
  if (!run) return 0;
  if (run.state === 'done') return 100;
  const denom = Number(run.eligible) || Number(run.total) || 0;
  if (!denom) return run.state === 'running' ? 3 : 0;
  return Math.max(0, Math.min(100, ((Number(run.processed) || 0) / denom) * 100));
}

/** A queued/running run whose progress has not moved for this long is treated as stalled. */
export const RUN_STALL_MS = 20 * 60 * 1000;
/** A run still 'queued' (nothing scanned yet) is replaced by the backend after this long (QUEUED_REUSE_MS). */
export const QUEUED_STALL_MS = 5 * 60 * 1000;

/** How long this run may go without moving before it counts as stalled. */
export function runStallMs(run) {
  return run?.state === 'queued' ? QUEUED_STALL_MS : RUN_STALL_MS;
}

/**
 * Which work items the run covered, when that is not simply every one closed as Done: how many had both
 * photos, that only the most recent were audited (`truncatedFrom`, the admin's cap), or that the search
 * itself stopped at its limit (`scanLimit`). Null when there is nothing to add.
 */
export function scopeSentences(run) {
  const eligible = Number(run?.eligible) || 0;
  const total = Number(run?.total) || 0;
  const scanLimit = Number(run?.scanLimit) || 0;
  const paired = Number(run?.truncatedFrom) > eligible ? Number(run.truncatedFrom) : eligible;
  const out = [];
  if (scanLimit > 0) out.push(`Only the ${scanLimit.toLocaleString('en-US')} most recently resolved work items were looked at.`);
  if (eligible > 0 && total > paired) out.push(`${total} closed as Done, ${paired} had both photos.`);
  if (eligible > 0 && paired > eligible) out.push(`Audited the ${eligible} most recent of ${paired} Done work items with both photos.`);
  return out.length ? out.join(' ') : null;
}

/**
 * The run says queued/running but nothing has moved for runStallMs(run) (a consumer died). It last moved when
 * it started, when it last recorded a work item (`run.lastItemAt`, which getAuditReport sends for a long
 * run) or when this page last saw `processed` change (`lastChangeAt`, ms), whichever is latest. The first
 * two are what the backend goes by before it starts a new run (src/resolvers/audit.js activeRun, the same
 * 20 minutes, or 5 while queued), so "Run a new audit" is only offered once it would really start one.
 */
export function isRunStalled(run, lastChangeAt = 0, now = Date.now()) {
  if (!run || !ACTIVE_RUN_STATES.includes(run.state)) return false;
  const ms = (iso) => {
    const t = Date.parse(iso || '');
    return Number.isFinite(t) ? t : 0;
  };
  const since = Math.max(ms(run.startedAt), ms(run.lastItemAt), Number(lastChangeAt) || 0);
  return since > 0 && now - since > runStallMs(run);
}

/**
 * The report to show once "Run audit" has answered with `run`. The backend answers with the run that is
 * still active instead of starting a second one: when that is the run already on screen, its results stay.
 */
export function reportAfterStart(report, run) {
  if (run?.id && report?.run?.id === run.id) return { ...report, run };
  return { run, items: [], summary: {} };
}

/** Queued/running and not stalled. Without `opts` only the state is checked. */
export function isRunActive(run, opts = null) {
  if (!run || !ACTIVE_RUN_STATES.includes(run.state)) return false;
  return opts ? !isRunStalled(run, opts.lastChangeAt, opts.now) : true;
}

/**
 * Per-assignee (vendor / technician) breakdown, worst real-fix-rate first.
 * "Real fix rate" = verified fixed / audited. Items win; summary.byAssignee is the fallback.
 */
export function assigneeBreakdown(items = [], byAssignee = []) {
  const map = new Map();
  if (items.length) {
    for (const it of items) {
      if (it.verdict === 'skipped') continue;
      const row = map.get(it.assignee) || { name: it.assignee, total: 0, pass: 0, fail: 0, uncertain: 0 };
      row.total += 1;
      row[it.verdict] += 1;
      map.set(it.assignee, row);
    }
  } else {
    for (const r of byAssignee || []) {
      const total = Number(r.total) || 0;
      const fail = Number(r.fail) || 0;
      const uncertain = Number(r.uncertain) || 0;
      const pass = r.pass != null ? Number(r.pass) : Math.max(0, total - fail - uncertain);
      map.set(assigneeName(r.name), { name: assigneeName(r.name), total, pass, fail, uncertain });
    }
  }
  return [...map.values()]
    .filter((r) => r.total > 0)
    .map((r) => ({ ...r, fixRate: (r.pass / r.total) * 100, brokenRate: (r.fail / r.total) * 100 }))
    .sort((a, b) => a.fixRate - b.fixRate || b.fail - a.fail || b.total - a.total || a.name.localeCompare(b.name));
}

/** Sort: still broken first, then needs review, then verified; lower confidence first within a group. */
export function sortItems(items) {
  return [...items].sort((a, b) => {
    const r = VERDICT_META[a.verdict].rank - VERDICT_META[b.verdict].rank;
    if (r) return r;
    return (b.confidence ?? -1) - (a.confidence ?? -1) || String(a.issueKey).localeCompare(String(b.issueKey), undefined, { numeric: true });
  });
}

export function filterItems(items, { verdict = 'all', query = '', assignee = null } = {}) {
  const q = query.trim().toLowerCase();
  return items.filter((it) => {
    if (verdict === 'flagged') {
      if (!it.flags.length) return false;
    } else if (verdict === 'reused') {
      if (!isReusedPhoto(it)) return false;
    } else if (verdict === 'recurring') {
      if (!it.recurrenceOf.length) return false;
    } else if (verdict !== 'all' && it.verdict !== verdict) return false;
    if (assignee && it.assignee !== assignee) return false;
    if (!q) return true;
    return (
      String(it.issueKey).toLowerCase().includes(q) ||
      it.summary.toLowerCase().includes(q) ||
      it.assignee.toLowerCase().includes(q)
    );
  });
}

/**
 * Turn pairwise recurrences [{issueKey, of}] into chains oldest -> newest: e.g. FAC-3 -> FAC-9 -> FAC-17.
 * `of` may be a key, a {issueKey} object or an array of either. Items' recurrenceOf is merged in.
 */
export function buildRecurrenceChains(recurrences = [], items = []) {
  const parentsOf = new Map(); // newer -> Set(older)
  const add = (newer, older) => {
    if (!newer || !older || newer === older) return;
    if (!parentsOf.has(newer)) parentsOf.set(newer, new Set());
    parentsOf.get(newer).add(older);
  };
  const keysOf = (of) => (Array.isArray(of) ? of : [of]).map((o) => (typeof o === 'string' ? o : o?.issueKey)).filter(Boolean);
  for (const r of recurrences || []) for (const older of keysOf(r.of)) add(r.issueKey, older);
  for (const it of items) for (const older of it.recurrenceOf) add(it.issueKey, older);

  const childrenOf = new Map();
  for (const [newer, olds] of parentsOf) {
    for (const o of olds) {
      if (!childrenOf.has(o)) childrenOf.set(o, new Set());
      childrenOf.get(o).add(newer);
    }
  }
  const roots = [...childrenOf.keys()].filter((k) => !parentsOf.has(k));
  const chains = [];
  const walk = (key, path, seen) => {
    const kids = [...(childrenOf.get(key) || [])].filter((k) => !seen.has(k));
    if (!kids.length) {
      chains.push(path);
      return;
    }
    for (const k of kids.sort(cmpKey)) walk(k, [...path, k], new Set([...seen, k]));
  };
  for (const root of roots.sort(cmpKey)) walk(root, [root], new Set([root]));
  // Cycles with no root (shouldn't happen, but be defensive): emit each pair once.
  if (!chains.length && parentsOf.size) {
    for (const [newer, olds] of parentsOf) for (const o of olds) chains.push([o, newer]);
  }
  return chains.sort((a, b) => b.length - a.length || cmpKey(a[0], b[0]));
}

function cmpKey(a, b) {
  return String(a).localeCompare(String(b), undefined, { numeric: true });
}

/** Reused-photo clusters: dedupe, drop singletons, biggest first. Falls back to grouping items by reused flag detail. */
export function normalizeClusters(clusters = []) {
  const seen = new Set();
  const out = [];
  for (const c of clusters || []) {
    if (!Array.isArray(c)) continue;
    const keys = [...new Set(c.map((k) => (typeof k === 'string' ? k : k?.issueKey)).filter(Boolean))].sort(cmpKey);
    if (keys.length < 2) continue;
    const sig = keys.join('|');
    if (seen.has(sig)) continue;
    seen.add(sig);
    out.push(keys);
  }
  return out.sort((a, b) => b.length - a.length || cmpKey(a[0], b[0]));
}

/** Agreement between a reviewer decision and the model's PASS / FAIL call (mirrors the server calibration rule). */
export function decisionAgrees(d) {
  const mv = normalizeVerdict(d.modelVerdict);
  return (d.decision === 'approve' && mv === 'pass') || (d.decision === 'reject' && mv === 'fail');
}

/**
 * How a decision moves calibration: 'agreed' / 'corrected' for the model's PASS / FAIL calls;
 * 'too-cautious' (approved an uncertain verdict) / 'caution-confirmed' (rejected one) otherwise.
 */
export function decisionOutcome(d) {
  const mv = normalizeVerdict(d.modelVerdict);
  if (mv === 'pass' || mv === 'fail') return decisionAgrees(d) ? 'agreed' : 'corrected';
  return d.decision === 'approve' ? 'too-cautious' : 'caution-confirmed';
}

/**
 * Server rule (src/store/sql.js computeCalibration): 70 + (0.8 - agreement) * 50 once the model's
 * PASS / FAIL calls have ≥3 reviews, + (0.5 - approvedUncertainShare) * 20 once ≥3 uncertain verdicts
 * were reviewed, clamped to 55..90. `total` is the number of PASS / FAIL decisions.
 */
export function thresholdFor(agreementRate, total, uncertain = { reviewed: 0, approved: 0 }) {
  let t = THRESHOLDS.PASS_MIN_CONFIDENCE;
  if (total >= 3 && agreementRate != null) t += (0.8 - rateToPercent(agreementRate) / 100) * 50;
  const reviewed = Number(uncertain?.reviewed) || 0;
  if (reviewed >= 3) t += (0.5 - (Number(uncertain?.approved) || 0) / reviewed) * 20;
  return Math.max(55, Math.min(90, t));
}

/**
 * Where the project's mark goes on the calibration curve. The curve is drawn around the built-in PASS minimum, so the
 * mark takes the real threshold less the admin's shift from it (`base` is the admin minimum), kept on the drawn scale.
 */
export function curveMarkThreshold(threshold, base = THRESHOLDS.PASS_MIN_CONFIDENCE) {
  const b = base != null && Number.isFinite(Number(base)) ? Number(base) : THRESHOLDS.PASS_MIN_CONFIDENCE;
  const t = Number(threshold) - (b - THRESHOLDS.PASS_MIN_CONFIDENCE);
  if (!Number.isFinite(t)) return THRESHOLDS.PASS_MIN_CONFIDENCE;
  return Math.max(55, Math.min(90, t));
}

/** "just now", "5 minutes ago", "2 hours ago", "3 days ago"; past 30 days, the date ("Nov 2"). */
export function relativeTime(iso, now = Date.now()) {
  if (!iso) return '';
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return '';
  if (Math.round((now - t) / 86400000) >= 30) return dateWords(t, new Date(now)) || '';
  return agoWords(iso, now);
}
