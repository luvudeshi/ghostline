// Human-facing formatting for Rovo actions / MCP tools: one-line verdicts, 2-5 line summaries,
// Jira browse links, ranked audit views and the plain-language explanation of a verdict.
// Pure except resolveSiteBase (GET /serverInfo as the user, cached per cloudId).
import api, { route } from '@forge/api';
import { STATUS, GATE_ALLOWED_STATUSES, THRESHOLDS } from '../contracts.js';
import { assigneeRows } from '../confluence/report.js';

/** Assignees with fewer audited items than this are ranked after everyone else ("low sample"). */
export const MIN_ASSIGNEE_SAMPLE = 3;
export const MAX_LINKS = 15;

// ---------------------------------------------------------------------------------------------
// Site URL and links
// ---------------------------------------------------------------------------------------------

/** cloudId -> { base, at }. Keyed per site so a warm container never mixes up installations. */
const siteBaseCache = new Map();
/** A failed /serverInfo lookup is remembered this long, so calls without context do not retry each time. */
const SITE_BASE_FAILURE_TTL_MS = 60 * 1000;

/** Test hook. */
export function _resetSiteBaseCache() {
  siteBaseCache.clear();
}

/** "https://x.atlassian.net/anything" -> "https://x.atlassian.net"; null for gateway or non-https URLs. */
export function siteOrigin(url) {
  if (typeof url !== 'string' || !/^https:\/\//i.test(url)) return null;
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  if (host === 'api.atlassian.com' || host.endsWith('.api.atlassian.com')) return null;
  return `${u.protocol}//${u.host}`;
}

/** Site base from an issue `self` link ("https://x.atlassian.net/rest/api/3/issue/1"); null for gateway links. */
export function siteFromSelf(self) {
  if (typeof self !== 'string') return null;
  const m = self.match(/^(https:\/\/[^/]+)\/rest\/api\//i);
  return m ? siteOrigin(m[1]) : null;
}

/**
 * Browsable Jira site base URL, in order: the invocation context (Rovo passes the page URL), the
 * issue's `self` link, then /rest/api/3/serverInfo `baseUrl` (cached per site cloudId; never cached
 * without one, and failures are remembered for a minute).
 * Returns null when none is known; links are then omitted rather than guessed.
 */
export async function resolveSiteBase(payload, issue) {
  const ctx = payload?.context ?? {};
  const fromContext = siteOrigin(ctx.siteUrl) ?? siteOrigin(ctx.jira?.url) ?? siteOrigin(ctx.confluence?.url);
  if (fromContext) return fromContext;
  const fromSelf = siteFromSelf(issue?.self);
  if (fromSelf) return fromSelf;
  const cloudId = typeof ctx.cloudId === 'string' && ctx.cloudId ? ctx.cloudId : null;
  const hit = cloudId ? siteBaseCache.get(cloudId) : null;
  if (hit && (hit.base || Date.now() - hit.at < SITE_BASE_FAILURE_TTL_MS)) return hit.base;
  let base = null;
  try {
    const res = await api.asUser().requestJira(route`/rest/api/3/serverInfo`, { headers: { Accept: 'application/json' } });
    if (res?.ok) base = siteOrigin((await res.json())?.baseUrl);
  } catch {
    // No site URL: links are left out.
  }
  if (cloudId) siteBaseCache.set(cloudId, { base, at: Date.now() });
  return base;
}

export function browseUrl(base, issueKey) {
  return base && issueKey ? `${base}/browse/${encodeURIComponent(issueKey)}` : null;
}

/** `{ "FAC-12": "https://site/browse/FAC-12", ... }` for the given keys (deduped, capped); `{}` without a base. */
export function linksFor(base, keys, max = MAX_LINKS) {
  const out = {};
  if (!base) return out;
  for (const k of keys) {
    if (!k || out[k]) continue;
    if (Object.keys(out).length >= max) break;
    out[k] = browseUrl(base, k);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Single work item
// ---------------------------------------------------------------------------------------------

export const FLAG_TEXT = {
  after_identical_to_before: 'the AFTER photo is the same image as the BEFORE photo (nothing was re-photographed)',
  after_reused_from_other_issue: 'the AFTER photo matches a photo already attached to another work item',
  after_similar_to_other_issue: 'the AFTER photo closely resembles a photo on another work item',
  after_captured_before_ticket: 'the AFTER photo was taken before the work item was even created',
  after_captured_before_before: 'the AFTER photo was taken before the BEFORE photo',
  gps_mismatch: 'the two photos were taken far apart (GPS)',
  no_exif: 'the AFTER photo has no camera metadata, so its time and place cannot be checked',
  low_alignment: 'the AFTER capture did not line up with the ghost overlay of the BEFORE photo',
};

/**
 * Plain words for a forensic flag, without trailing punctuation (callers add their own). The pipeline's
 * details are full sentences ("The after photo matches a photo already attached to FAC-7 (...)."), so
 * those are used on their own; a short detail ("FAC-7") is appended to the canned text in parentheses.
 */
export function flagText(flag) {
  const code = typeof flag === 'string' ? flag : flag?.code;
  const base = FLAG_TEXT[code] ?? String(code ?? 'unknown check').replace(/_/g, ' ');
  const detail = typeof flag === 'object' && flag?.detail ? String(flag.detail).trim().replace(/[\s.;:]+$/, '') : '';
  if (!detail) return base;
  return /^[A-Z][^\s]*\s+\S+\s+\S+/.test(detail) ? detail : `${base} (${detail})`;
}

/** True when the flag is the soft "after photo resembles a photo on another work item" partner of the reuse flag. */
const isSimilarFlag = (f) => f?.code === 'after_similar_to_other_issue';

const STATUS_WORD = {
  [STATUS.PASS]: 'PASS (verified fixed)',
  [STATUS.FAIL]: 'FAIL (not fixed)',
  [STATUS.UNCERTAIN]: 'UNCERTAIN (needs human review)',
  [STATUS.OVERRIDDEN_PASS]: 'PASS by reviewer override',
  [STATUS.OVERRIDDEN_FAIL]: 'FAIL by reviewer override',
  [STATUS.VERIFYING]: 'VERIFYING (check in progress)',
  [STATUS.BASELINED]: 'NOT VERIFIED (waiting for an AFTER photo)',
  [STATUS.NONE]: 'NOT VERIFIED (no photo evidence analysed yet)',
};

export function statusWord(status) {
  return STATUS_WORD[status] ?? String(status ?? STATUS.NONE).toUpperCase();
}

const pctText = (n) => (n == null || !Number.isFinite(Number(n)) ? null : `${Math.round(Number(n))}%`);

const OVERRIDE_OR_SETTLED = new Set([STATUS.PASS, STATUS.FAIL, STATUS.UNCERTAIN, STATUS.OVERRIDDEN_PASS, STATUS.OVERRIDDEN_FAIL]);

/** "FAC-12: FAIL (not fixed), 95% confidence. Defect: water leak." */
export function verdictLine(c) {
  const conf = pctText(c?.confidence);
  const hasVerdict = c?.verdict || OVERRIDE_OR_SETTLED.has(c?.status);
  const parts = [`${c.issueKey}: ${statusWord(c?.status)}${hasVerdict && conf ? `, ${conf} confidence` : ''}.`];
  if (c?.defect?.label) parts.push(`Defect: ${c.defect.label}.`);
  return parts.join(' ');
}

/**
 * Whether the resolution-comment question applies. With no resolution comment the pipeline leaves
 * claimSupported at 'uncertain' as a placeholder; that is "not applicable", not an answer.
 * Accepts a compact state (claimApplicable / resolutionComment) or a stored verdict (analysis.claimReason).
 */
export function claimApplies(c) {
  if (!c) return false;
  if (typeof c.claimApplicable === 'boolean') return c.claimApplicable;
  if (c.analysis?.claimReason === NO_RESOLUTION_COMMENT || NOT_ASSESSED.test(c.analysis?.claimReason ?? '')) return false;
  if ('resolutionComment' in c) return Boolean(c.resolutionComment);
  return true;
}

/** One recommended next step for a compact state. */
export function nextStep(c) {
  const flags = c?.flags ?? [];
  const hard = flags.find((f) => f.hard);
  switch (c?.status) {
    case STATUS.PASS:
    case STATUS.OVERRIDDEN_PASS:
      return 'Next: the work item can be closed; the annotated evidence image is attached to it.';
    case STATUS.OVERRIDDEN_FAIL:
      return 'Next: a reviewer rejected this fix. Reopen or reassign it and capture a new AFTER photo after the real repair.';
    case STATUS.FAIL:
      if (hard?.code === 'after_reused_from_other_issue')
        return 'Next: ask for a new AFTER photo taken on site with the Ghostline panel, and have a manager compare it with the work item the photo came from.';
      if (hard) return 'Next: ask for a new AFTER photo taken on site with the Ghostline panel; a manager should review the history.';
      if (c.samePlace === 'no') return 'Next: re-capture the AFTER photo at the same spot using the ghost overlay in the Ghostline panel.';
      return 'Next: reopen or reassign the work item, then capture a new AFTER photo once it is really fixed.';
    case STATUS.UNCERTAIN:
      if (flags.some(isSimilarFlag))
        return 'Next: a reviewer should open the work item named in the photo-similarity flag, compare its photo with this AFTER photo, then decide in Ghostline Audit > Review queue.';
      if (c.samePlace && c.samePlace !== 'yes')
        return 'Next: re-capture from the same angle with the ghost overlay, or let a reviewer decide in Ghostline Audit > Review queue.';
      if (claimApplies(c) && (c.claimSupported === 'no' || c.claimSupported === 'uncertain'))
        return 'Next: ask the technician to clarify the resolution comment, or let a reviewer decide in Ghostline Audit > Review queue.';
      return 'Next: a reviewer should approve or reject it in Ghostline Audit > Review queue (use explain-verdict for what to check).';
    case STATUS.VERIFYING:
      return 'Next: the check is still running; ask again in a minute.';
    case STATUS.BASELINED:
      return 'Next: the technician captures an AFTER photo from the Ghostline panel on the work item.';
    default:
      return 'Next: attach a BEFORE photo (reporter) and an AFTER photo (technician), then run verify-fix.';
  }
}

const ANSWER_WORD = { yes: 'yes', no: 'NO', uncertain: 'unclear' };
/** analyze.js's claimReason when there was no resolution comment to check (kept literal: no pipeline import here). */
const NO_RESOLUTION_COMMENT = 'no resolution comment';
/** analyze.js marks the crop comparison and claim "Not assessed: ..." when the AFTER photo clearly shows another place. */
const NOT_ASSESSED = /^Not assessed\b/i;

/**
 * True when the AI stopped after "same place? no" (decisive), so the defect crops and the claim were
 * never compared. Accepts a stored verdict (analysis.observation) or a compact state (defectAssessed).
 */
export function defectNotAssessed(v) {
  if (!v || v.samePlace !== 'no') return false;
  if (typeof v.defectAssessed === 'boolean') return !v.defectAssessed;
  return NOT_ASSESSED.test(v.analysis?.observation ?? '') || NOT_ASSESSED.test(v.analysis?.claimReason ?? '');
}

/** 2-5 line human summary of one work item's Ghostline state (verdict, key evidence, next step). */
export function issueSummary(c, { title } = {}) {
  const lines = [verdictLine(c)];
  if (title) lines[0] = lines[0].replace(`${c.issueKey}:`, () => `${c.issueKey} (${title}):`);
  if (c?.verdict) {
    const qs = [
      ['same place', c.samePlace],
      ['defect gone', defectNotAssessed(c) ? null : c.defectResolved],
      ['matches resolution comment', claimApplies(c) ? c.claimSupported : null],
    ]
      .filter(([, v]) => v)
      .map(([q, v]) => `${q}: ${ANSWER_WORD[v] ?? v}`);
    if (qs.length) lines.push(`Checks: ${qs.join('; ')}.`);
    const lead = (c.flags ?? []).find((f) => f.hard) ?? (c.flags ?? []).find(isSimilarFlag);
    const evidence = lead ? `Forensics: ${flagText(lead)}.` : c.reasons?.[0] ? `Evidence: ${c.reasons[0]}` : null;
    if (evidence) lines.push(evidence.replace(/\.?$/, '.'));
  } else if (c?.message) {
    lines.push(c.message);
  }
  if (c?.review?.decision) {
    lines.push(`Reviewer ${c.review.decision === 'approve' ? 'approved' : 'rejected'} it${c.review.note ? `: "${String(c.review.note).slice(0, 120)}"` : '.'}`);
  }
  lines.push(nextStep(c));
  return lines.slice(0, 5).join('\n');
}

// ---------------------------------------------------------------------------------------------
// Audit report
// ---------------------------------------------------------------------------------------------

const pct1 = (x) => Math.round((Number(x) || 0) * 1000) / 10;
const UNASSIGNED = 'Unassigned';

/** Rankable as a contractor: a named assignee with enough audited items. */
const isRankable = (r) => r && !r.lowSample && !r.unassigned;

/**
 * The contractor with the worst real fix rate, by the same rule as the headline: a named assignee
 * with enough audited items and a real fix rate below 100%. Null when nobody qualifies.
 */
export function worstContractor(ranked = []) {
  return ranked.find((r) => isRankable(r) && r.realFixRatePercent < 100) ?? null;
}

/**
 * Per-assignee ranking, worst real fix rate first. Real fix rate = verified fixed / audited
 * (uncertain counts as not verified). Assignees with fewer than MIN_ASSIGNEE_SAMPLE audited items
 * are flagged lowSample and ranked after the others; work items with no assignee ("Unassigned") are
 * flagged `unassigned` and ranked last, since they are not a contractor.
 */
export function rankAssignees(byAssignee = [], { minSample = MIN_ASSIGNEE_SAMPLE } = {}) {
  const rows = assigneeRows(byAssignee).map((r) => ({
    name: r.name,
    audited: r.total,
    verifiedFixed: r.pass,
    stillBroken: r.fail,
    needsReview: r.uncertain,
    realFixRatePercent: pct1(r.realFixRate),
    stillBrokenPercent: pct1(r.stillBrokenRate),
    lowSample: r.total < minSample,
    unassigned: r.name === UNASSIGNED,
  }));
  const named = rows.filter((r) => !r.unassigned);
  const ranked = [...named.filter((r) => !r.lowSample), ...named.filter((r) => r.lowSample), ...rows.filter((r) => r.unassigned)];
  return ranked.map((r, i) => ({ rank: i + 1, ...r }));
}

/**
 * Recurrence pairs ({issueKey, of}) linked into chains, oldest first:
 * FAC-40 of FAC-22 and FAC-22 of FAC-9 -> ["FAC-9", "FAC-22", "FAC-40"].
 */
export function recurrenceChains(pairs = []) {
  const parentOf = new Map();
  for (const p of pairs) if (p?.issueKey && p?.of && p.issueKey !== p.of) parentOf.set(p.issueKey, p.of);
  const parents = new Set(parentOf.values());
  const chains = [];
  for (const leaf of parentOf.keys()) {
    if (parents.has(leaf)) continue; // not the newest in its chain
    const chain = [leaf];
    const seen = new Set(chain);
    let cur = leaf;
    while (parentOf.has(cur) && !seen.has(parentOf.get(cur))) {
      cur = parentOf.get(cur);
      chain.push(cur);
      seen.add(cur);
    }
    chains.push(chain.reverse());
  }
  // Pure cycles have no leaf; report each once.
  const covered = new Set(chains.flat());
  for (const k of parentOf.keys()) {
    if (covered.has(k)) continue;
    const cycle = [k];
    let cur = parentOf.get(k);
    while (cur && cur !== k && !cycle.includes(cur)) {
      cycle.push(cur);
      cur = parentOf.get(cur);
    }
    cycle.forEach((x) => covered.add(x));
    chains.push(cycle.reverse());
  }
  const num = (k) => Number(String(k).split('-').pop()) || 0;
  return chains.sort((a, b) => b.length - a.length || num(a[0]) - num(b[0]));
}

const itemIndex = (items = []) => new Map(items.map((i) => [i.issueKey, i]));
const uniq = (xs) => [...new Set(xs.filter(Boolean))];
const codesOf = (flags) => (flags ?? []).map((f) => (typeof f === 'string' ? f : f?.code)).filter(Boolean);

/** Still-broken items with the reason, assignee and forensic flags, highest confidence first. */
export function worstOffenders(summary, items = [], max = 5) {
  const byKey = itemIndex(items);
  return (summary?.worst ?? []).slice(0, max).map((w) => {
    const item = byKey.get(w.issueKey);
    const flags = codesOf(item?.flags);
    const hard = (item?.flags ?? []).find((f) => typeof f === 'object' && f?.hard);
    return {
      issueKey: w.issueKey,
      title: w.summary ?? item?.summary ?? null,
      assignee: w.assignee ?? item?.assignee ?? 'Unassigned',
      confidence: w.confidence ?? null,
      reason: hard ? `Forensics: ${flagText(hard)}` : (w.reason ?? null),
      flags,
    };
  });
}

/** Reused-photo clusters with the assignees involved. */
export function reusedPhotoClusters(summary, items = [], max = 5) {
  const byKey = itemIndex(items);
  return (summary?.reusedClusters ?? []).slice(0, max).map((keys) => ({
    issueKeys: keys,
    size: keys.length,
    assignees: uniq(keys.map((k) => byKey.get(k)?.assignee)),
  }));
}

/** Recurrence chains with the assignee of each link. */
export function recurrenceView(summary, items = [], max = 5) {
  const byKey = itemIndex(items);
  return recurrenceChains(summary?.recurrences ?? [])
    .slice(0, max)
    .map((chain) => ({
      chain,
      times: chain.length,
      latest: chain[chain.length - 1],
      assignees: uniq(chain.map((k) => byKey.get(k)?.assignee)),
    }));
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** One-line headline. Keeps the "<rate>% of <n> audited Done work items still show the problem" lead. */
export function auditHeadline(projectKey, run, summary, ranked = []) {
  if (!summary?.judged) {
    if (run?.state === 'error') return `The audit stopped with an error before any work item was judged (${run.processed ?? 0} of ${run.eligible ?? 0} processed).`;
    return run && run.state !== 'done'
      ? `Audit ${run.state}, no work items judged yet (${run.processed ?? 0} of ${run.eligible ?? 0} processed).`
      : 'No audited work items yet.';
  }
  const counts = summary.counts ?? {};
  let line = `${pct1(summary.stillBrokenRate)}% of ${summary.judged} audited Done work items still show the problem`;
  if (counts.uncertain) line += ` (up to ${pct1(summary.stillBrokenUpperBound)}% including ${counts.uncertain} needing review)`;
  const worst = worstContractor(ranked);
  if (worst) line += `; worst real fix rate: ${worst.name} ${worst.realFixRatePercent}% (${worst.verifiedFixed} of ${worst.audited})`;
  line += '.';
  if (run?.state === 'error') line += ` Partial: the audit stopped with an error after ${run.processed ?? 0} of ${run.eligible ?? 0}; run it again for the full picture.`;
  else if (run && run.state !== 'done') line += ` Partial: ${run.processed ?? 0} of ${run.eligible ?? 0} processed so far.`;
  return line;
}

/** 2-5 line human summary of an audit. */
export function auditSummaryText({ projectKey, run, summary, ranked, worst, clusters, chains }) {
  const lines = [`${projectKey}${run?.days ? `, last ${run.days} days` : ''}: ${auditHeadline(projectKey, run, summary, ranked)}`];
  if (!summary?.judged) {
    lines.push(run?.state === 'error' ? 'Next: start a fresh audit with run-fix-audit.' : 'Next: ask for the report again in a few minutes.');
    return lines.join('\n');
  }
  const top = ranked.filter(isRankable).slice(0, 3);
  if (top.length) lines.push(`Worst real fix rates: ${top.map((r) => `${r.name} ${r.realFixRatePercent}% (${r.verifiedFixed}/${r.audited})`).join(', ')}.`);
  if (worst.length) lines.push(`Still broken: ${worst.slice(0, 3).map((w) => `${w.issueKey} (${w.assignee}${w.reason ? `: ${truncate(w.reason, 70)}` : ''})`).join('; ')}.`);
  const extra = [];
  if (clusters.length) extra.push(`${plural(clusters.length, 'reused-photo cluster')} (${clusters.map((c) => c.issueKeys.join('+')).slice(0, 2).join(', ')})`);
  if (chains.length) extra.push(`${plural(chains.length, 'recurrence chain')} (${chains.map((c) => c.chain.join(' > ')).slice(0, 2).join(', ')})`);
  if (extra.length) lines.push(`Patterns: ${extra.join('; ')}.`);
  lines.push(
    worst.length
      ? `Next: reopen ${worst[0].issueKey}${worst.length > 1 ? ' and the other still-broken items' : ''}, then raise the pattern with the worst contractor.`
      : 'Next: no still-broken items; clear the review queue to firm up the number.',
  );
  return lines.slice(0, 5).join('\n');
}

function truncate(s, n) {
  const str = String(s ?? '');
  return str.length > n ? `${str.slice(0, n - 1)}…` : str;
}

// ---------------------------------------------------------------------------------------------
// Review queue and recurrences
// ---------------------------------------------------------------------------------------------

/** Orders review items by how fast a reviewer can decide: one clear soft flag or claim issue first. */
export function reviewEase(item) {
  const flags = item.flags ?? [];
  if (item.samePlace === 'no' || item.defectResolved === 'uncertain') return 2;
  if (flags.length === 1 || item.claimSupported === 'no') return 0;
  return 1;
}

export function reviewQueueSummary(projectKey, items) {
  if (!items.length) return `Nothing is waiting for review${projectKey ? ` in ${projectKey}` : ''}.`;
  const lines = [`${plural(items.length, 'verification')} waiting for a human reviewer${projectKey ? ` in ${projectKey}` : ''}.`];
  const top = items.slice(0, 3).map((i) => `${i.issueKey}${i.confidence != null ? ` (${Math.round(i.confidence)}%)` : ''}${i.topReason ? `: ${truncate(i.topReason, 70)}` : ''}`);
  lines.push(`Quickest first: ${top.join('; ')}.`);
  lines.push('Next: approve or reject in Ghostline Audit > Review queue; each decision recalibrates the project threshold.');
  return lines.join('\n');
}

export function recurrenceSummary(issueKey, recurrences) {
  if (!recurrences.length) return `${issueKey}: no earlier Done work items with a similar photo were found.\nNext: treat it as a first occurrence.`;
  const confirmed = recurrences.filter((r) => r.confirmed);
  const lines = [
    `${issueKey}: this problem has been closed as Done before: ${recurrences.slice(0, 4).map((r) => `${r.issueKey}${r.status ? ` (${r.status})` : ''}`).join(', ')}.`,
    `${confirmed.length} confirmed at baseline time, ${recurrences.length - confirmed.length} photo-similarity candidate(s) (lower distance = more similar).`,
    `Next: run get-fix-evidence on ${recurrences[0].issueKey} to see whether that fix was ever verified (verified = root-cause problem; unverified = the fix may never have happened).`,
  ];
  return lines.join('\n');
}

// ---------------------------------------------------------------------------------------------
// explain-verdict
// ---------------------------------------------------------------------------------------------

function hamming(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || !/^[0-9a-f]+$/i.test(a + b)) return null;
  let d = 0;
  for (let i = 0; i < a.length; i++) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (x) {
      d += x & 1;
      x >>= 1;
    }
  }
  return d;
}

function meters(a, b) {
  if (!a || !b || ![a.lat, a.lon, b.lat, b.lon].every((v) => Number.isFinite(Number(v)))) return null;
  const rad = (d) => (Number(d) * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return Math.round(2 * 6371000 * Math.asin(Math.sqrt(h)));
}

const QUESTION_TEXT = {
  samePlace: 'Is the AFTER photo of the same asset or spot as the BEFORE photo?',
  defectResolved: 'Is the defect gone? (judged on zoomed crops of the defect region in both photos)',
  claimSupported: "Does the photo evidence support the technician's resolution comment?",
};

/**
 * Deterministic checks that ran, in plain words, each with passed / flagged / flagged (soft) /
 * not checkable. `capture` (the panel capture record) only counts when it is for this AFTER photo.
 */
export function forensicChecks(verdict, capture) {
  const flags = verdict?.flags ?? [];
  const has = (code) => flags.find((f) => f?.code === code);
  const before = verdict?.before ?? null;
  const after = verdict?.after ?? {};
  const checks = [];
  const identical = has('after_identical_to_before');
  const dist = hamming(before?.dhash, after?.dhash);
  checks.push({
    check: 'Same image as BEFORE (perceptual hash)',
    result: identical ? 'flagged' : 'passed',
    detail: identical ? flagText(identical) : dist != null ? `hash distance ${dist} of 64 (identical is ${THRESHOLDS.DHASH_IDENTICAL} or less)` : 'the AFTER photo is a different image',
  });
  const reused = has('after_reused_from_other_issue');
  const similar = has('after_similar_to_other_issue');
  checks.push({
    check: 'Reused from another work item (perceptual hash vs the project photo index)',
    result: reused ? 'flagged' : similar ? 'flagged (soft)' : 'passed',
    detail: reused ? flagText(reused) : similar ? flagText(similar) : 'no matching photo on any other work item',
  });
  const ticket = has('after_captured_before_ticket');
  const order = has('after_captured_before_before');
  const noExif = has('no_exif');
  checks.push({
    check: 'Capture time (EXIF) after the ticket and after the BEFORE photo',
    result: ticket || order ? 'flagged' : noExif || !after?.capturedAt ? 'not checkable' : 'passed',
    detail: ticket ? flagText(ticket) : order ? flagText(order) : noExif || !after?.capturedAt ? 'the AFTER photo has no capture time' : `taken ${after.capturedAt}`,
  });
  const gps = has('gps_mismatch');
  const m = meters(before?.gps, after?.gps);
  checks.push({
    check: `Location (GPS within ${THRESHOLDS.GPS_MAX_METERS} m)`,
    result: gps ? 'flagged' : m != null ? 'passed' : 'not checkable',
    detail: gps ? flagText(gps) : m != null ? `${m} m apart` : 'one or both photos have no GPS position',
  });
  const align = has('low_alignment');
  // Same rule as verify.js captureInfoFor: a capture recorded for a different AFTER photo says nothing about this one.
  const sameCapture = capture && after?.attachmentId != null && String(capture.attachmentId) === String(after.attachmentId);
  const score = sameCapture ? capture.alignmentScore : null;
  checks.push({
    check: 'Ghost-overlay alignment of the panel capture',
    result: align ? 'flagged' : Number.isFinite(Number(score)) && score != null ? 'passed' : 'not checkable',
    detail: align ? flagText(align) : score != null && Number.isFinite(Number(score)) ? `${Math.round(Number(score) * 100)}% aligned` : 'the photo was not captured through the Ghostline panel',
  });
  return checks;
}

/** Which decision rule produced the verdict, in plain words. */
export function decisionRule(state) {
  const v = state?.verdict ?? {};
  const flags = v.flags ?? [];
  const threshold = v.analysis?.threshold ?? THRESHOLDS.PASS_MIN_CONFIDENCE;
  if (state?.status === STATUS.OVERRIDDEN_PASS || state?.status === STATUS.OVERRIDDEN_FAIL) {
    return `A human reviewer ${state.status === STATUS.OVERRIDDEN_PASS ? 'approved' : 'rejected'} the fix; a reviewer decision outranks the model (the model had said ${String(v.verdict ?? 'n/a').toUpperCase()}).`;
  }
  if (flags.some((f) => f.hard)) return 'A hard forensic flag forces FAIL without asking the AI (rule 1).';
  if ((v.reasons ?? []).some((r) => /AI analysis unavailable/i.test(r))) return 'The AI was unavailable, so only forensics ran and the verdict defaults to UNCERTAIN.';
  if (v.verdict === 'fail' && v.samePlace === 'no') return 'The AI judged that the AFTER photo shows a different place, which fails the check.';
  if (v.verdict === 'fail' && v.defectResolved === 'no') return 'The AI judged that the defect is still visible in the zoomed crops, which fails the check.';
  if (v.verdict === 'pass') {
    return `All applicable questions were answered "yes" with confidence at or above the project's pass threshold (${threshold}%), with at most one soft flag.`;
  }
  if (v.verdict === 'uncertain') {
    const why = [];
    // Without a resolution comment the claim is never asked (it stays 'uncertain') and does not block PASS.
    const noComment = !v.resolutionComment || v.analysis?.claimReason === 'no resolution comment';
    for (const q of ['samePlace', 'defectResolved', 'claimSupported']) {
      if (q === 'claimSupported' && noComment && v[q] !== 'no') continue;
      if (v[q] && v[q] !== 'yes') why.push(`${q} = ${v[q]}`);
    }
    if (flags.filter((f) => !f.hard).length > 1) why.push('more than one soft flag');
    if (!why.length) why.push(`confidence below the ${threshold}% pass threshold`);
    return `Not every condition for PASS was met (${why.join(', ')}), so it went to a human reviewer instead of guessing.`;
  }
  return 'No verdict has been reached yet.';
}

/** Concrete things a human reviewer should look at for this verdict. */
export function reviewerChecklist(state) {
  const v = state?.verdict ?? {};
  const label = state?.baseline?.defectLabel ?? 'the defect';
  const out = [];
  if (v.evidenceAttachmentId) out.push('Open the Ghostline evidence image on the work item: red box = defect in BEFORE, green/amber box = same region in AFTER.');
  else out.push('Open the BEFORE and AFTER photos side by side in the Ghostline panel.');
  for (const f of v.flags ?? []) {
    if (f.code === 'after_reused_from_other_issue') out.push(`Open the other work item named in the flag (${f.detail || 'see detail'}) and compare its photo with this AFTER photo.`);
    else if (f.code === 'after_similar_to_other_issue') {
      const other = String(f.detail ?? '').match(/\b[A-Z][A-Z0-9_]+-\d+\b/)?.[0];
      out.push(`Open ${other ?? 'the other work item named in the flag'} and compare its photo with this AFTER photo: the same asset photographed again for another ticket, or a recycled photo?`);
    }
    else if (f.code === 'after_identical_to_before') out.push('Confirm the AFTER photo is just the BEFORE photo again: nothing new was photographed.');
    else if (f.code === 'after_captured_before_ticket' || f.code === 'after_captured_before_before') out.push("Check the AFTER photo's capture time against the ticket and BEFORE photo; ask the technician where the photo came from.");
    else if (f.code === 'gps_mismatch') out.push('Check whether the GPS difference is plausible (indoor drift) or a different site.');
    else if (f.code === 'no_exif') out.push('Ask the technician for the original camera photo (messaging apps and screenshots strip the metadata).');
    else if (f.code === 'low_alignment') out.push('The capture did not line up with the ghost overlay: confirm the angle shows the same spot.');
  }
  if (v.samePlace && v.samePlace !== 'yes') out.push('Look for fixed landmarks (labels, fixtures, wall marks) to confirm both photos show the same asset.');
  if (v.defectResolved && v.defectResolved !== 'yes' && !defectNotAssessed(v)) out.push(`Zoom into the boxed region: is the ${label} still visible?`);
  if (v.claimSupported && v.claimSupported !== 'yes' && v.resolutionComment && claimApplies(v)) out.push('Read the resolution comment and check each claim against the AFTER photo.');
  if ((v.verdict === 'pass' || state?.status === STATUS.OVERRIDDEN_PASS) && out.length === 1) out.push('Nothing stands out: a spot-check of the evidence image is enough.');
  return uniq(out).slice(0, 6);
}

/**
 * Plain-language account of how a verdict was reached. `state` is the stored GhostlineIssueState.
 * Returns structured parts plus a short `narrative` paragraph list.
 */
export function explainVerdict(issueKey, state, { title } = {}) {
  const status = state?.status ?? STATUS.NONE;
  const v = state?.verdict ?? null;
  const baseline = state?.baseline ?? null;
  if (!v) {
    const why =
      status === STATUS.VERIFYING
        ? 'A verification is running right now; there is nothing to explain yet.'
        : baseline
          ? `The BEFORE photo was analysed (defect: ${baseline.defectLabel ?? 'unknown'}), but no AFTER photo has been verified yet.`
          : 'Ghostline has not analysed any photos on this work item yet.';
    return { issueKey, status, verdict: null, narrative: [why], decisionRule: decisionRule(state), forensics: [], questions: [], compared: null, reviewerChecklist: [] };
  }
  const a = v.analysis ?? {};
  const forensics = forensicChecks({ ...v, before: baseline?.before ?? null }, state?.capture);
  const hardFired = (v.flags ?? []).some((f) => f.hard);
  const noComment = !v.resolutionComment || a.claimReason === NO_RESOLUTION_COMMENT;
  // "Same place? no" at decisive confidence: analyze.js skipped the crop comparison and the claim check.
  const elsewhere = !hardFired && defectNotAssessed(v);
  const skipped = { answer: 'not assessed', confidence: null, reason: 'Not assessed: the AFTER photo shows a different place.', asked: false };
  const questions = [
    { key: 'samePlace', answer: v.samePlace ?? null, confidence: a.samePlaceConfidence ?? null, reason: a.samePlaceReason || null },
    elsewhere
      ? { key: 'defectResolved', ...skipped }
      : { key: 'defectResolved', answer: v.defectResolved ?? null, confidence: a.resolvedConfidence ?? null, reason: a.observation || null },
    elsewhere
      ? { key: 'claimSupported', ...skipped, claims: [] }
      : {
          key: 'claimSupported',
          answer: noComment ? 'not applicable' : (v.claimSupported ?? null),
          confidence: noComment ? null : (a.claimConfidence ?? null),
          reason: noComment ? 'There is no resolution comment to check.' : a.claimReason || null,
          claims: (a.claims ?? []).slice(0, 5).map((c) => ({ claim: c.claim, assessment: c.assessment })),
        },
  ].map((q) => ({ question: QUESTION_TEXT[q.key], ...q, asked: hardFired ? false : (q.asked ?? true) }));
  const compared = {
    before: baseline?.before ? { attachmentId: baseline.before.attachmentId ?? null, filename: baseline.before.filename ?? null, capturedAt: baseline.before.capturedAt ?? null } : null,
    after: v.after ? { attachmentId: v.after.attachmentId ?? null, filename: v.after.filename ?? null, capturedAt: v.after.capturedAt ?? null } : null,
    defect: baseline ? { label: baseline.defectLabel ?? null, description: baseline.defectDescription ?? null, located: Boolean(baseline.defectBox || a.beforeBox) } : null,
    zoomedCrops: Boolean(a.beforeCropRegion && a.afterCropRegion),
    resolutionComment: v.resolutionComment ? String(v.resolutionComment).slice(0, 300) : null,
    models: a.models?.length ? a.models : v.model ? [v.model] : [],
    passThreshold: a.threshold ?? THRESHOLDS.PASS_MIN_CONFIDENCE,
  };

  const narrative = [];
  const flagged = forensics.filter((f) => f.result.startsWith('flagged'));
  const unchecked = forensics.filter((f) => f.result === 'not checkable');
  const flagDetail = (f) => (f.result === 'flagged' ? f.detail : `${f.detail} (soft flag: lowers confidence, a reviewer should check it)`);
  narrative.push(
    `1. Forensics first (deterministic, no AI): ${flagged.length ? `${plural(flagged.length, 'check')} flagged: ${flagged.map(flagDetail).join('; ')}.` : 'no check flagged anything.'}` +
      (unchecked.length ? ` Not checkable: ${unchecked.map((f) => f.check.split(' (')[0].toLowerCase()).join(', ')}.` : ''),
  );
  if (hardFired) {
    narrative.push('2. Because a hard forensic flag fired, the AI comparison was skipped: the photo evidence cannot prove this fix.');
  } else if (elsewhere) {
    narrative.push('2. Claude compared the full photos and judged that the AFTER photo shows a different place, so the defect crops and the resolution comment were not assessed.');
    const sp = questions[0];
    narrative.push(`3. Answers: same place: ${sp.answer ?? 'n/a'}${sp.confidence != null ? ` (${Math.round(sp.confidence)}%)` : ''}; defect gone: not assessed; claim supported: not assessed.`);
  } else {
    const def = compared.defect?.label ? `the ${compared.defect.label}` : 'the defect';
    narrative.push(
      `2. Claude located ${def} in the BEFORE photo${compared.defect?.located ? ' (boxed)' : ''}, found the same spot in the AFTER photo, ` +
        `${compared.zoomedCrops ? 'and compared zoomed crops of that region' : 'and compared the two photos'}.`,
    );
    const qline = questions
      .map((q) => `${q.key === 'samePlace' ? 'same place' : q.key === 'defectResolved' ? 'defect gone' : 'claim supported'}: ${q.answer ?? 'n/a'}${q.confidence != null ? ` (${Math.round(q.confidence)}%)` : ''}`)
      .join('; ');
    narrative.push(`3. Answers: ${qline}.`);
  }
  narrative.push(`${hardFired ? 3 : 4}. Decision: ${decisionRule(state)} Final: ${statusWord(status)}${v.confidence != null ? `, ${Math.round(v.confidence)}% confidence` : ''}.`);
  if (state?.review?.decision && (status === STATUS.OVERRIDDEN_PASS || status === STATUS.OVERRIDDEN_FAIL)) {
    narrative.push(`Reviewer note: ${state.review.note ? `"${String(state.review.note).slice(0, 200)}"` : '(none)'}.`);
  }

  return {
    issueKey,
    title: title ?? null,
    status,
    verdict: v.verdict ?? null,
    confidence: v.confidence ?? null,
    gateOpen: GATE_ALLOWED_STATUSES.includes(status),
    narrative,
    decisionRule: decisionRule(state),
    forensics,
    questions,
    compared,
    reasons: (v.reasons ?? []).slice(0, 6),
    reviewerChecklist: reviewerChecklist(state),
    verifiedAt: v.createdAt ?? null,
  };
}
