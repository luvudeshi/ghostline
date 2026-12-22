// Human-facing formatting for Rovo actions / MCP tools: one-line verdicts, 2-5 line summaries,
// Jira browse links, ranked audit views and the plain-language explanation of a verdict.
// Pure except resolveSiteBase (GET /serverInfo as the user, cached per cloudId).
import api, { route } from '@forge/api';
import { STATUS, GATE_ALLOWED_STATUSES, THRESHOLDS } from '../contracts.js';
import { assigneeRows } from '../confluence/report.js';
import { VISUAL_CHECK_UNAVAILABLE, certaintyText } from '../pipeline/verdict.js';
import { cleanUserText, quoteUserText, cleanStateText } from './untrusted.js';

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
  after_identical_to_before: "the after photo matches the before photo's fingerprint, so it can't show a change",
  after_reused_from_other_issue: 'the after photo matches a photo already attached to another work item',
  after_similar_to_other_issue: 'the after photo closely resembles a photo on another work item',
  after_captured_before_ticket: 'the after photo was taken before this work item was reported',
  after_captured_before_before: 'the after photo was taken earlier than the before photo',
  gps_mismatch: 'the two photos were taken far apart',
  no_exif: "the after photo has no capture time or location, so Ghostline can't date it",
  low_alignment: 'the after photo did not line up with the ghost of the before photo',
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
  // Codes and details live in the issue property, which Jira users can edit: one clean line only.
  if (!detail) return cleanUserText(base, 300);
  return cleanUserText(/^[A-Z][^\s]*\s+\S+\s+\S+/.test(detail) ? detail : `${base} (${detail})`, 300);
}

/** True when the flag is the soft "after photo resembles a photo on another work item" partner of the reuse flag. */
const isSimilarFlag = (f) => f?.code === 'after_similar_to_other_issue';

const STATUS_WORD = {
  [STATUS.PASS]: 'Verified',
  [STATUS.FAIL]: 'Not fixed',
  [STATUS.UNCERTAIN]: 'Needs review',
  [STATUS.OVERRIDDEN_PASS]: 'Approved by a reviewer',
  [STATUS.OVERRIDDEN_FAIL]: 'Rejected by a reviewer',
  [STATUS.VERIFYING]: 'Verifying fix',
  [STATUS.BASELINED]: 'Ready for after photo',
  [STATUS.NONE]: 'Not checked yet (no before photo read)',
};

/** Verdict word from the design system glossary (Verified / Not fixed / Needs review ...). */
export function statusWord(status) {
  return STATUS_WORD[status] ?? String(status ?? STATUS.NONE);
}

/** "sure, 95%" (design system microcopy rule 5: certainty in words first); null without a number. */
export function certainty(n) {
  return n == null || !Number.isFinite(Number(n)) ? null : certaintyText(Math.round(Number(n)));
}

const OVERRIDE_OR_SETTLED = new Set([STATUS.PASS, STATUS.FAIL, STATUS.UNCERTAIN, STATUS.OVERRIDDEN_PASS, STATUS.OVERRIDDEN_FAIL]);

/**
 * True when an action left the stored record out of its answer, because Ghostline's own seal did not
 * back it (`recordChanged`) or could not be read (`recordUnchecked`): src/rovo/trust.js. Such an answer
 * has status `none` and a `message` with the reason; there is no result to put into words.
 */
export const recordWithheld = (c) => Boolean(c?.recordChanged || c?.recordUnchecked);

/** "FAC-12: Not fixed (sure, 95%). Reported problem: water leak." */
export function verdictLine(c) {
  if (recordWithheld(c)) return `${c.issueKey}: No result reported.`;
  const conf = certainty(c?.confidence);
  const hasVerdict = c?.verdict || OVERRIDE_OR_SETTLED.has(c?.status);
  const parts = [`${c.issueKey}: ${statusWord(c?.status)}${hasVerdict && conf ? ` (${conf})` : ''}.`];
  if (c?.defect?.label) parts.push(`Reported problem: ${cleanUserText(c.defect.label, 120)}.`);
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

/**
 * What a reviewer's decision means, in the words of decide-review and the review comment. `closed`: the
 * work item is already Done (an audited item from the review queue), so the gate has nothing to block.
 * `doneBlocked`: applyReview's answer for a rejection; only `false` (Jira does not block Done here)
 * drops the "Done stays blocked" claim, so an unknown gate keeps the usual wording.
 */
export function reviewOutcome(decision, closed = false, { doneBlocked = null } = {}) {
  if (decision === 'approve') {
    return closed ? 'Fix approved by reviewer. The work item is already closed; the audit now counts it as fixed.' : 'Fix approved by reviewer. Done is allowed.';
  }
  if (closed) return 'Fix rejected by reviewer. The work item is already closed: reopen it so the work is redone.';
  return doneBlocked === false
    ? 'Fix rejected by reviewer. A new after photo is needed to show the fix.'
    : 'Fix rejected by reviewer. Done stays blocked until a new after photo shows the fix.';
}

/**
 * One recommended next step for a compact state. `c.closed` (or an audit answer, which only describes
 * Done work items) means the work item is already closed.
 */
export function nextStep(c) {
  if (c?.recordUnchecked) return 'Next: ask again in a moment.';
  if (c?.recordChanged) return 'Next: verify the fix again with a new after photo from the Ghostline panel, or ask Ghostline to verify it again and force a new check. A fresh check replaces the changed record.';
  const flags = c?.flags ?? [];
  const hard = flags.find((f) => f.hard);
  const closed = c?.closed ?? c?.source === 'audit';
  switch (c?.status) {
    case STATUS.PASS:
    case STATUS.OVERRIDDEN_PASS:
      if (closed) return 'Next: nothing to do; the work item is closed and the audit counts it as fixed.';
      return `Next: the work item can be closed${c?.evidenceAttachmentId ? '; the annotated evidence image is attached to it' : ''}.`;
    case STATUS.OVERRIDDEN_FAIL:
      return 'Next: a reviewer rejected this fix. Reopen or reassign it and capture a new after photo after the real repair.';
    case STATUS.FAIL:
      if (hard?.code === 'after_reused_from_other_issue')
        return 'Next: ask for a new after photo taken on site with the Ghostline panel, and have a manager compare it with the work item the photo came from.';
      if (hard) return 'Next: ask for a new after photo taken on site with the Ghostline panel; a manager should review the history.';
      if (c.samePlace === 'no') return 'Next: capture the after photo again at the same spot, lined up with the ghost in the Ghostline panel.';
      return 'Next: reopen or reassign the work item, then capture a new after photo once it is really fixed.';
    case STATUS.UNCERTAIN:
      // An audit-only result (no live check on the work item) is not in the review queue: there is nothing to decide there.
      if (c?.source === 'audit') return "Next: the photos can't settle it; a person would need to look at both photos (explain-verdict says what to check).";
      if (flags.some(isSimilarFlag))
        return 'Next: a reviewer should open the work item named in the reused-photo check, compare its photo with this after photo, then decide in Ghostline Audit > Review queue.';
      if (c.samePlace && c.samePlace !== 'yes')
        return 'Next: capture again from the same angle, lined up with the ghost, or let a reviewer decide in Ghostline Audit > Review queue.';
      if (claimApplies(c) && (c.claimSupported === 'no' || c.claimSupported === 'uncertain'))
        return 'Next: ask the technician to clarify the resolution comment, or let a reviewer decide in Ghostline Audit > Review queue.';
      return 'Next: a reviewer should approve or reject it in Ghostline Audit > Review queue (use explain-verdict for what to check).';
    case STATUS.VERIFYING:
      return 'Next: the check is still running; ask again in a minute.';
    case STATUS.BASELINED:
      return 'Next: the technician captures an after photo from the Ghostline panel on the work item.';
    default:
      return 'Next: attach a before photo (reporter) and an after photo (technician), then run verify-fix.';
  }
}

const ANSWER_WORD = { yes: 'yes', no: 'no', uncertain: 'unclear' };
/** The three questions in the glossary's words (Same place? / Fixed? / Matches the comment?). */
const QUESTION_LABEL = { samePlace: 'same place', defectResolved: 'fixed', claimSupported: 'matches the comment' };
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
  // User-written text is cleaned (one line, no control characters) and titles are quoted, so a title
  // can never add a line, such as a fake "Next:", to the summary (src/rovo/untrusted.js).
  if (title) lines[0] = lines[0].replace(`${c.issueKey}:`, () => `${c.issueKey} ${quoteUserText(title, 120)}:`);
  if (c?.verdict) {
    const qs = [
      [QUESTION_LABEL.samePlace, c.samePlace],
      [QUESTION_LABEL.defectResolved, defectNotAssessed(c) ? null : c.defectResolved],
      [QUESTION_LABEL.claimSupported, claimApplies(c) ? c.claimSupported : null],
    ]
      .filter(([, v]) => v)
      .map(([q, v]) => `${q}: ${ANSWER_WORD[v] ?? v}`);
    if (qs.length) lines.push(`Checks: ${qs.join('; ')}.`);
    const lead = (c.flags ?? []).find((f) => f.hard) ?? (c.flags ?? []).find(isSimilarFlag);
    const evidence = lead ? `Photo check: ${flagText(lead)}.` : c.reasons?.[0] ? `Reason: ${cleanUserText(c.reasons[0], 200)}` : null;
    if (evidence) lines.push(evidence.replace(/\.?$/, '.'));
  } else if (c?.message) {
    lines.push(c.message);
  }
  if (c?.review?.decision) {
    lines.push(`Reviewer ${c.review.decision === 'approve' ? 'approved' : 'rejected'} it${c.review.note ? `: ${quoteUserText(c.review.note, 120)}` : '.'}`);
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
      reason: hard ? `Photo check: ${flagText(hard)}` : (w.reason ?? null),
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

/**
 * What each audit count means, for the agent (issue #59). An audit's uncertain rows are results the
 * photos can't settle, not the live review queue: only list-review-queue says what is waiting for review.
 */
export const AUDIT_COUNTS_MEANING = Object.freeze({
  pass: 'the photos show the fix',
  fail: 'the photos still show the problem',
  uncertain: "the photos can't settle it; a person would need to look. These are audit results, not the review queue: only list-review-queue says what is waiting for review now.",
  skipped: 'could not be checked (the reasons are on each row)',
});

/** One-line headline. Keeps the "<rate>% of <n> audited Done work items still show the problem" lead. */
export function auditHeadline(projectKey, run, summary, ranked = []) {
  if (!summary?.judged) {
    if (run?.state === 'error') return `The audit stopped with an error before any work item was judged (${run.processed ?? 0} of ${run.eligible ?? 0} processed).`;
    // A finished run that judged nothing will not change: say why, never "no results yet".
    if (run?.state === 'done') {
      const skipped = summary?.counts?.skipped ?? 0;
      return skipped
        ? `The audit finished but judged nothing: ${skipped === 1 ? 'the one work item with photos was' : `all ${skipped} work items with photos were`} skipped (the reasons are on each row).`
        : `The audit finished: none of the ${run.total ?? 0} Done work items${run.days ? ` in the last ${run.days} days` : ''} had a before and an after photo to judge.`;
    }
    return run && run.state !== 'done'
      ? `Audit ${run.state}, no work items judged yet (${run.processed ?? 0} of ${run.eligible ?? 0} processed).`
      : 'No audited work items yet.';
  }
  const counts = summary.counts ?? {};
  let line = `${pct1(summary.stillBrokenRate)}% of ${summary.judged} audited Done work items still show the problem`;
  if (counts.uncertain) line += ` (up to ${pct1(summary.stillBrokenUpperBound)}% counting ${counts.uncertain} the photos can't settle)`;
  const worst = worstContractor(ranked);
  if (worst) line += `; worst real fix rate: ${cleanUserText(worst.name, 80)} ${worst.realFixRatePercent}% (${worst.verifiedFixed} of ${worst.audited})`;
  line += '.';
  if (run?.state === 'error') line += ` Partial: the audit stopped with an error after ${run.processed ?? 0} of ${run.eligible ?? 0}; run it again for the full picture.`;
  else if (run && run.state !== 'done') line += ` Partial: ${run.processed ?? 0} of ${run.eligible ?? 0} processed so far.`;
  return line;
}

/**
 * One sentence when the run was capped at the admin's "most work items per audit" (src/jobs/audit.js
 * stores truncatedFrom = the eligible count before the cap), else ''.
 */
export function auditTruncationText(run) {
  const of = Number(run?.truncatedFrom);
  const audited = Number(run?.eligible);
  if (!Number.isInteger(of) || !Number.isInteger(audited) || audited <= 0 || of <= audited) return '';
  return `Audited the ${audited} most recent of ${of} Done work items with a before and an after photo.`;
}

/** 2-5 line human summary of an audit. */
export function auditSummaryText({ projectKey, run, summary, ranked, worst, clusters, chains }) {
  const capped = auditTruncationText(run);
  const lines = [`${projectKey}${run?.days ? `, last ${run.days} days` : ''}: ${auditHeadline(projectKey, run, summary, ranked)}${capped ? ` ${capped}` : ''}`];
  if (!summary?.judged) {
    lines.push(
      run?.state === 'error'
        ? 'Next: start a fresh audit with run-fix-audit.'
        : run?.state === 'done'
          ? 'Next: capture before and after photos in the Ghostline panel on work items, or run-fix-audit with a longer days window and ask Ghostline to run a new audit.'
          : 'Next: ask for the report again in a few minutes.',
    );
    return lines.join('\n');
  }
  const top = ranked.filter(isRankable).slice(0, 3);
  if (top.length) lines.push(`Worst real fix rates: ${top.map((r) => `${cleanUserText(r.name, 80)} ${r.realFixRatePercent}% (${r.verifiedFixed}/${r.audited})`).join(', ')}.`);
  if (worst.length) lines.push(`Not fixed: ${worst.slice(0, 3).map((w) => `${w.issueKey} (${cleanUserText(w.assignee, 80)}${w.reason ? `: ${cleanUserText(w.reason, 70)}` : ''})`).join('; ')}.`);
  const extra = [];
  if (clusters.length) extra.push(`${plural(clusters.length, 'reused photo')} (${clusters.map((c) => c.issueKeys.join('+')).slice(0, 2).join(', ')})`);
  if (chains.length) extra.push(`${plural(chains.length, 'problem that came back', 'problems that came back')} (${chains.map((c) => c.chain.join(' > ')).slice(0, 2).join(', ')})`);
  if (extra.length) lines.push(`Patterns: ${extra.join('; ')}.`);
  lines.push(
    worst.length
      ? `Next: reopen ${worst[0].issueKey}${worst.length > 1 ? ' and the other still-broken items' : ''}, then raise the pattern with the worst contractor.`
      : summary.counts?.uncertain
        ? `Next: no still-broken items; the photos can't settle ${summary.counts.uncertain}, so a person would need to look at ${summary.counts.uncertain === 1 ? 'it' : 'them'} to firm up the number.`
        : 'Next: no still-broken items to reopen.',
  );
  return lines.slice(0, 5).join('\n');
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

/**
 * "Not listed: FAC-9, because its Ghostline record was changed outside Ghostline. ..." for review queue
 * rows whose stored record Ghostline's seal did not back (`notListed`, src/rovo/trust.js); null for none.
 */
export function notListedLine(notListed = []) {
  const named = (rows) => {
    const keys = rows.map((n) => String(n?.issueKey ?? '')).filter((k) => VISIT_KEY_RE.test(k));
    return keys.length > 5 ? `${keys.slice(0, 5).join(', ')} and ${keys.length - 5} more` : keys.join(', ');
  };
  const unchecked = notListed.filter((n) => n?.reason === 'unchecked');
  const changed = notListed.filter((n) => n?.reason !== 'unchecked');
  const parts = [];
  if (named(changed)) {
    const one = changed.length === 1;
    parts.push(`Not listed: ${named(changed)}, because ${one ? 'its Ghostline record was' : 'their Ghostline records were'} changed outside Ghostline. Verify ${one ? 'it' : 'them'} again from the Ghostline panel.`);
  }
  if (named(unchecked)) {
    const one = unchecked.length === 1;
    parts.push(`Not listed: ${named(unchecked)}, because Ghostline could not check ${one ? 'its own record of it' : 'its own records of them'} just now. Ask again in a moment.`);
  }
  return parts.length ? parts.join(' ') : null;
}

export function reviewQueueSummary(projectKey, items, notListed = [], count = items.length) {
  const left = notListedLine(notListed);
  if (!items.length) {
    const lines = [`Nothing is waiting for review${projectKey ? ` in ${projectKey}` : ''}.`];
    lines.push(left ?? 'Work items whose check lands on Needs review show up here for a reviewer to approve or reject.');
    lines.push('Next: ask for the audit report to see which Done work items are still broken.');
    return lines.join('\n');
  }
  // `count` is every row Ghostline's seal backs; `items` is the part of them this answer lists.
  const total = Number.isSafeInteger(count) && count > items.length ? count : items.length;
  const lines = [`${plural(total, 'verification')} waiting for a human reviewer${projectKey ? ` in ${projectKey}` : ''}.${total > items.length ? ` This answer lists the first ${items.length}.` : ''}`];
  const top = items.slice(0, 3).map((i) => `${i.issueKey}${i.confidence != null ? ` (${Math.round(i.confidence)}%)` : ''}${i.topReason ? `: ${cleanUserText(i.topReason, 70)}` : ''}`);
  lines.push(`Quickest first: ${top.join('; ')}.`);
  if (left) lines.push(left);
  lines.push('Next: a project admin approves or rejects each one in Ghostline Audit > Review queue (or with decide-review); each decision recalibrates the project threshold.');
  return lines.join('\n');
}

const HISTORY_DAY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const historyDay = (iso) => {
  const t = Date.parse(iso ?? '');
  return Number.isFinite(t) ? HISTORY_DAY.format(t) : null;
};
const VISIT_KEY_RE = /^[A-Z][A-Z0-9_]*-\d+$/;

/** The earlier visits of a repair history that can be named: a real work item key each. */
function historyVisits(history) {
  return (Array.isArray(history?.visits) ? history.visits : []).filter((v) => v && VISIT_KEY_RE.test(String(v.issueKey ?? '')));
}

/** True when a find-recurrences result carries a repair history worth saying (a visit, shown or hidden). */
export function hasRepairHistory(history) {
  return Boolean(history && (historyVisits(history).length || Number(history.hiddenCount) > 0));
}

/** "held 6 days", "held 1 day", "held under a day"; null when the repair's dates are unknown. */
export function heldWords(days) {
  if (days == null || !Number.isFinite(Number(days)) || Number(days) < 0) return null;
  const d = Math.floor(Number(days));
  return d === 0 ? 'held under a day' : `held ${plural(d, 'day')}`;
}

/**
 * How Ghostline judged an earlier visit, in the glossary's words; "never verified" without a settled
 * verdict. A visit the audit judged after it was closed (no live check) says so: "Verified in the audit".
 */
function visitVerdict(v) {
  if (!OVERRIDE_OR_SETTLED.has(v?.verdictStatus)) return 'never verified';
  return `${statusWord(v.verdictStatus)}${v.verdictSource === 'audit' ? ' in the audit' : ''}`;
}

/** The technician's words as one quoted line, or null. The value comes cleaned and quoted; it is cleaned again here. */
function visitClaim(claim) {
  const s = cleanUserText(claim, 220);
  const inner = s.length >= 2 && s.startsWith('"') && s.endsWith('"') ? s.slice(1, -1) : s;
  return /[^\s"']/.test(inner) ? quoteUserText(inner, 200) : null;
}

/**
 * One earlier visit on one line:
 * `FAC-7 (Verified), closed Dec 12, 2026 by Marco Ruiz, held 6 days: "Fitted a repair clamp over the joint."`
 * The name and the quote are user text: cleaned to one line, the quote kept inside double quotes.
 */
export function visitLine(v) {
  const day = historyDay(v.resolvedAt);
  const who = cleanUserText(v.assignee, 60);
  const parts = [`${v.issueKey} (${visitVerdict(v)})`, `closed${day ? ` ${day}` : ' as fixed'}${who ? ` by ${who}` : ''}`];
  const held = heldWords(v.heldDays);
  if (held) parts.push(held);
  const claim = visitClaim(v.claim);
  return `${parts.join(', ')}: ${claim ?? 'no technician comment on record.'}`;
}

/** The root-cause work item of a repair history in one sentence, or null when none is linked. */
function rootCauseLine(rootCause) {
  if (!rootCause) return null;
  if (rootCause.hidden || !VISIT_KEY_RE.test(String(rootCause.issueKey ?? ''))) return "Root cause is tracked on a linked work item you can't see.";
  const status = cleanUserText(rootCause.statusName, 40);
  return rootCause.done
    ? `Root cause ${rootCause.issueKey} was closed${status ? ` (${status})` : ''}, and the problem came back.`
    : `Root cause is tracked on ${rootCause.issueKey}${status ? ` (${status})` : ''}.`;
}

/**
 * The find-recurrences summary when the work item has a repair history (#283), five lines at most:
 * which visit this is, the latest earlier visits in the technician's own words, the root-cause work
 * item when one is linked, and the next step. An earlier visit the user can't browse is counted and
 * never named. Possible matches by photo similarity alone are named after the count.
 */
function repairHistorySummary(issueKey, recurrences, history) {
  const visits = historyVisits(history);
  const hidden = Number(history.hiddenCount) > 0 ? Math.floor(Number(history.hiddenCount)) : 0;
  const n = Number.isInteger(history.visitNumber) && history.visitNumber > 1 ? history.visitNumber : visits.length + hidden + 1;
  const span = Number(history.spanDays);
  // The panel's headline words (#437): the days run from the first report, not from the last repair. Left out
  // under a day, when unknown, and when a visit is hidden (the first report may be on it).
  const within =
    !hidden && history.spanDays != null && Number.isFinite(span) && span >= 1
      ? `, ${plural(Math.floor(span), 'day')} after the ${history.truncated ? 'earliest report found' : 'first report'}`
      : '';
  let head = `${issueKey}: visit ${n}${history.truncated ? ' or more' : ''} to this spot${within}. It was closed as fixed ${history.truncated ? 'at least ' : ''}${plural(n - 1, 'time')} before.`;
  if (hidden) head += hidden === 1 ? " 1 earlier repair is on a work item you can't see." : ` ${hidden} earlier repairs are on work items you can't see.`;
  const named = new Set(visits.map((v) => v.issueKey));
  const possible = recurrences.filter((r) => !r.confirmed && !named.has(r.issueKey));
  if (possible.length) head += ` ${plural(possible.length, 'more possible match', 'more possible matches')} by photo similarity: ${possible.slice(0, 3).map((r) => r.issueKey).join(', ')}.`;
  const root = rootCauseLine(history.rootCause);
  const rootKey = root && !history.rootCause.hidden && VISIT_KEY_RE.test(String(history.rootCause.issueKey ?? '')) ? history.rootCause.issueKey : null;
  let next;
  if (rootKey && history.rootCause.done) next = `Next: reopen ${rootKey}, or open a new root-cause work item from the Ghostline panel on ${issueKey}.`;
  else if (rootKey) next = `Next: follow ${rootKey} for the cause before ${issueKey} is closed again.`;
  else if (root) next = `Next: ask where the root-cause work item stands before ${issueKey} is closed again.`;
  else {
    // No root cause tracked yet. A verified repair that did not hold points at the cause; one that was
    // never verified may not have happened at all.
    const last = visits[visits.length - 1];
    const open = `"Open a root-cause work item" in the Ghostline panel on ${issueKey} creates one linked to these repairs.`;
    if (!last) next = `Next: find the cause before ${issueKey} is closed again. ${open}`;
    else if (GATE_ALLOWED_STATUSES.includes(last.verdictStatus)) next = `Next: the last repair (${last.issueKey}) was verified and still did not hold, so find the cause before ${issueKey} is closed again. ${open}`;
    else next = `Next: run get-fix-evidence on ${last.issueKey}: that repair was not verified, so it may never have happened. Then find the cause before ${issueKey} is closed again.`;
  }
  // Five lines: the count, the latest visits (what was tried last), the root cause, the next step.
  const room = 5 - 2 - (root ? 1 : 0);
  return [head, ...visits.slice(-room).map(visitLine), ...(root ? [root] : []), next].join('\n');
}

/**
 * 2-5 line summary of a find-recurrences result. With a repair history (`history`, from the action) it
 * says which visit this is and what each technician wrote; without one it lists the matches.
 */
export function recurrenceSummary(issueKey, recurrences, history = null) {
  if (hasRepairHistory(history)) return repairHistorySummary(issueKey, recurrences ?? [], history);
  if (!recurrences.length) return `${issueKey}: no earlier Done work items with a similar photo were found.\nNext: treat it as a first occurrence.`;
  const confirmed = recurrences.filter((r) => r.confirmed);
  const lines = [
    `${issueKey}: this problem has been closed as Done before: ${recurrences.slice(0, 4).map((r) => `${r.issueKey}${r.status ? ` (${cleanUserText(r.status, 40)})` : ''}`).join(', ')}.`,
    `${confirmed.length} confirmed when the before photo was read, ${recurrences.length - confirmed.length} possible match(es) by photo similarity (lower distance = more similar).`,
    `Next: run get-fix-evidence on ${recurrences[0].issueKey} to see whether that fix was ever verified (verified = root-cause problem; unverified = the fix may never have happened).`,
  ];
  return lines.join('\n');
}

/**
 * 2-5 line summary of a decide-review result: the reviewer's decision, the note, what Ghostline had
 * said before, and the next step. `c` is the compact state after the decision.
 */
export function decideReviewSummary(c, { title, decision, alreadyDecided = false, priorStatus = null, priorConfidence = null, closed = false, doneBlocked = null, calibrated = true } = {}) {
  const who = `${c.issueKey}${title ? ` ${quoteUserText(title, 120)}` : ''}`;
  const approved = decision === 'approve';
  const lines = [
    alreadyDecided
      ? `${who}: a reviewer already ${approved ? 'approved' : 'rejected'} this fix; nothing changed.`
      : `${who}: ${reviewOutcome(decision, closed, { doneBlocked })}`,
  ];
  if (c?.review?.note) lines.push(`Reviewer note: ${quoteUserText(c.review.note, 160)}.`);
  if (!alreadyDecided && priorStatus) {
    const conf = certainty(priorConfidence);
    lines.push(`Before the review, Ghostline's verdict was ${statusWord(priorStatus)}${conf ? ` (${conf})` : ''}. The decision is recorded on the work item${calibrated ? " and counts toward the project's calibration" : "; it does not change the project's calibration, because the AI never judged these photos"}.`);
  }
  lines.push(nextStep({ ...c, closed }));
  return lines.slice(0, 5).join('\n');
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
  samePlace: 'Same place? Is the after photo of the same asset or spot as the before photo?',
  defectResolved: 'Fixed? Is the reported problem gone? (judged on close-ups of the reported area in both photos)',
  claimSupported: "Matches the comment? Do the photos support the technician's resolution comment?",
};

/**
 * Deterministic checks that ran, in plain words, each with passed / flagged / flagged (soft) /
 * not checkable. `capture` (the panel capture record) only counts when it is for this AFTER photo.
 * `T`: the photo-check thresholds in force (forensicThresholds of the admin settings), so the limits
 * named here are the ones the verdict used.
 */
export function forensicChecks(verdict, capture, T = THRESHOLDS) {
  const flags = verdict?.flags ?? [];
  const has = (code) => flags.find((f) => f?.code === code);
  const before = verdict?.before ?? null;
  const after = verdict?.after ?? {};
  const checks = [];
  const identical = has('after_identical_to_before');
  const dist = hamming(before?.dhash, after?.dhash);
  checks.push({
    check: 'Same photo as the before photo (photo fingerprint)',
    result: identical ? 'flagged' : 'passed',
    detail: identical ? flagText(identical) : dist != null ? `fingerprint difference ${dist} of 64 (the same photo is ${T.DHASH_IDENTICAL} or less)` : 'the after photo is a different photo',
  });
  const reused = has('after_reused_from_other_issue');
  const similar = has('after_similar_to_other_issue');
  checks.push({
    check: 'Reused photo (compared with photos on other work items in the project)',
    result: reused ? 'flagged' : similar ? 'flagged (soft)' : 'passed',
    detail: reused ? flagText(reused) : similar ? flagText(similar) : 'no matching photo on any other work item',
  });
  // A verdict rebuilt from an audit row keeps its flags but not the photo details (capture time, GPS):
  // "nothing flagged" is all that is known, and it is what the audit checked.
  const fromAudit = verdict?.source === 'audit';
  const ticket = has('after_captured_before_ticket');
  const order = has('after_captured_before_before');
  const noExif = has('no_exif');
  checks.push({
    check: 'Capture time (after the report and after the before photo)',
    result: ticket || order ? 'flagged' : noExif || (!after?.capturedAt && !fromAudit) ? 'not checkable' : 'passed',
    detail: ticket
      ? flagText(ticket)
      : order
        ? flagText(order)
        : noExif || (!after?.capturedAt && !fromAudit)
          ? 'the after photo has no capture time'
          : after?.capturedAt
            ? `taken ${after.capturedAt}`
            : 'checked during the audit: nothing flagged',
  });
  const gps = has('gps_mismatch');
  // New verdicts store only the distance (src/privacy/minimize.js); older ones still carry coordinates.
  const stored = verdict?.gpsDistanceMeters;
  const m = stored != null && Number.isFinite(Number(stored)) ? Math.round(Number(stored)) : meters(before?.gps, after?.gps);
  checks.push({
    check: `Location (GPS within ${T.GPS_MAX_METERS} m)`,
    result: gps ? 'flagged' : m != null || fromAudit ? 'passed' : 'not checkable',
    detail: gps ? flagText(gps) : m != null ? `${m} m apart` : fromAudit ? 'checked during the audit: nothing flagged' : 'one or both photos have no GPS position',
  });
  const align = has('low_alignment');
  // Same rule as verify.js captureInfoFor: a capture recorded for a different AFTER photo says nothing about this one.
  const sameCapture = capture && after?.attachmentId != null && String(capture.attachmentId) === String(after.attachmentId);
  const score = sameCapture ? capture.alignmentScore : null;
  checks.push({
    check: 'Alignment with the ghost (panel capture)',
    result: align ? 'flagged' : Number.isFinite(Number(score)) && score != null ? 'passed' : 'not checkable',
    detail: align ? flagText(align) : score != null && Number.isFinite(Number(score)) ? `${Math.round(Number(score) * 100)}% aligned` : 'the photo was not captured through the Ghostline panel',
  });
  return checks;
}

/** Legacy (before the glossary rewrite) reason text for "the visual check could not run"; old verdicts still carry it. */
const LEGACY_UNAVAILABLE = /AI analysis unavailable/i;

/** True when the verdict's reasons say the visual check could not run (new and legacy wording). */
export function visualCheckUnavailable(v) {
  return (v?.reasons ?? []).some((r) => typeof r === 'string' && (r.startsWith(VISUAL_CHECK_UNAVAILABLE) || LEGACY_UNAVAILABLE.test(r)));
}

/** Which decision rule produced the verdict, in plain words. */
export function decisionRule(state) {
  const v = state?.verdict ?? {};
  const flags = v.flags ?? [];
  const threshold = v.analysis?.threshold ?? THRESHOLDS.PASS_MIN_CONFIDENCE;
  if (state?.status === STATUS.OVERRIDDEN_PASS || state?.status === STATUS.OVERRIDDEN_FAIL) {
    return `A reviewer ${state.status === STATUS.OVERRIDDEN_PASS ? 'approved' : 'rejected'} the fix; a reviewer's decision outranks the visual check (it had said ${v.verdict ? statusWord(v.verdict) : 'nothing yet'}).`;
  }
  if (flags.some((f) => f.hard)) return 'A photo check failed, so the result is Not fixed without running the visual check.';
  if (visualCheckUnavailable(v)) return 'The visual check was unavailable, so only the photo checks ran and the result defaults to Needs review.';
  if (v.verdict === 'fail' && v.samePlace === 'no') return 'The visual check found that the after photo shows a different place, so the result is Not fixed.';
  if (v.verdict === 'fail' && v.defectResolved === 'no') return 'The visual check found the reported problem still visible in the close-ups, so the result is Not fixed.';
  if (v.verdict === 'pass') {
    return `All applicable questions were answered "yes" with certainty at or above the project's pass threshold (${threshold}%), with at most one minor photo-check warning.`;
  }
  if (v.verdict === 'uncertain') {
    const why = [];
    // Without a resolution comment the claim is never asked (it stays 'uncertain') and does not block PASS.
    const noComment = !v.resolutionComment || v.analysis?.claimReason === 'no resolution comment';
    for (const q of ['samePlace', 'defectResolved', 'claimSupported']) {
      if (q === 'claimSupported' && noComment && v[q] !== 'no') continue;
      if (v[q] && v[q] !== 'yes') why.push(`${QUESTION_LABEL[q]}: ${ANSWER_WORD[v[q]] ?? v[q]}`);
    }
    if (flags.filter((f) => !f.hard).length > 1) why.push('more than one photo-check warning');
    if (!why.length) why.push(`certainty below the ${threshold}% pass threshold`);
    return `Not every condition for Verified was met (${why.join(', ')}), so it went to a reviewer instead of guessing.`;
  }
  return 'No verdict has been reached yet.';
}

/** Concrete things a human reviewer should look at for this verdict. */
export function reviewerChecklist(state) {
  const v = state?.verdict ?? {};
  const label = state?.baseline?.defectLabel ? `the ${state.baseline.defectLabel}` : 'the reported problem';
  const out = [];
  if (v.evidenceAttachmentId) out.push('Open the Ghostline evidence image on the work item: the red box marks the reported problem in the before photo, the green or amber box the same area in the after photo.');
  else out.push('Open the before and after photos side by side in the Ghostline panel.');
  for (const f of v.flags ?? []) {
    if (f.code === 'after_reused_from_other_issue') out.push(`Open the other work item named in the photo check (${f.detail || 'see detail'}) and compare its photo with this after photo.`);
    else if (f.code === 'after_similar_to_other_issue') {
      const other = String(f.detail ?? '').match(/\b[A-Z][A-Z0-9_]+-\d+\b/)?.[0];
      out.push(`Open ${other ?? 'the other work item named in the photo check'} and compare its photo with this after photo: is it the same asset photographed again for another work item, or the same photo used twice?`);
    }
    else if (f.code === 'after_identical_to_before') out.push("Compare the two photos: the after photo matches the before photo's fingerprint, so it can't show a change.");
    else if (f.code === 'after_captured_before_ticket' || f.code === 'after_captured_before_before') out.push("Check the after photo's capture time against the work item and the before photo; ask the technician where the photo came from.");
    else if (f.code === 'gps_mismatch') out.push('Check whether the distance between the two photos is plausible (indoor location drift) or a different site.');
    else if (f.code === 'no_exif') out.push('Ask the technician for the original camera photo (messaging apps and screenshots remove the capture time and location).');
    else if (f.code === 'low_alignment') out.push('The after photo did not line up with the ghost: confirm the angle shows the same spot.');
  }
  if (v.samePlace && v.samePlace !== 'yes') out.push('Look for fixed landmarks (labels, fixtures, wall marks) to confirm both photos show the same asset.');
  if (v.defectResolved && v.defectResolved !== 'yes' && !defectNotAssessed(v)) out.push(`Zoom into the boxed area: is ${label} still visible?`);
  if (v.claimSupported && v.claimSupported !== 'yes' && v.resolutionComment && claimApplies(v)) out.push('Read the resolution comment and check each claim against the after photo.');
  if ((v.verdict === 'pass' || state?.status === STATUS.OVERRIDDEN_PASS) && out.length === 1) out.push('Nothing stands out: a spot-check of the evidence image is enough.');
  return uniq(out).slice(0, 6);
}

/**
 * Plain-language account of how a verdict was reached. `state` is the stored GhostlineIssueState.
 * Returns structured parts plus a short `narrative` paragraph list. `thresholds`: the admin's photo-check
 * thresholds (forensicThresholds); the built-in ones when not given.
 */
export function explainVerdict(issueKey, rawState, { title, thresholds } = {}) {
  // Every user-written or photo-derived string is cleaned before it is quoted in the narrative.
  const state = cleanStateText(rawState);
  const status = state?.status ?? STATUS.NONE;
  // While a check runs, the stored verdict is the previous photo's: there is nothing to explain yet.
  const v = status === STATUS.VERIFYING ? null : (state?.verdict ?? null);
  const baseline = state?.baseline ?? null;
  if (!v) {
    const why =
      status === STATUS.VERIFYING
        ? 'A verification is running right now; there is nothing to explain yet.'
        : baseline
          ? `The before photo was read (reported problem: ${baseline.defectLabel ?? 'unknown'}), but no after photo has been verified yet.`
          : 'Ghostline has not read any photos on this work item yet.';
    return { issueKey, status, verdict: null, narrative: [why], decisionRule: decisionRule(state), forensics: [], questions: [], compared: null, reviewerChecklist: [] };
  }
  const a = v.analysis ?? {};
  const forensics = forensicChecks({ ...v, before: baseline?.before ?? null }, state?.capture, thresholds ?? THRESHOLDS);
  const hardFired = (v.flags ?? []).some((f) => f.hard);
  const noComment = !v.resolutionComment || a.claimReason === NO_RESOLUTION_COMMENT;
  // "Same place? no" at decisive confidence: analyze.js skipped the crop comparison and the claim check.
  const elsewhere = !hardFired && defectNotAssessed(v);
  const skipped = { answer: 'not assessed', confidence: null, reason: 'Not assessed: the after photo shows a different place.', asked: false };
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
  const flagDetail = (f) => (f.result === 'flagged' ? f.detail : `${f.detail} (minor warning: lowers certainty, a reviewer should check it)`);
  const answerText = (q) => `${QUESTION_LABEL[q.key]}: ${ANSWER_WORD[q.answer] ?? q.answer ?? 'n/a'}${q.confidence != null ? ` (${certainty(q.confidence)})` : ''}`;
  narrative.push(
    `1. Photo checks first (they need no visual check): ${flagged.length ? `${plural(flagged.length, 'check')} flagged: ${flagged.map(flagDetail).join('; ')}.` : 'no check flagged anything.'}` +
      (unchecked.length ? ` Not checkable: ${unchecked.map((f) => f.check.split(' (')[0].toLowerCase()).join(', ')}.` : ''),
  );
  if (hardFired) {
    narrative.push('2. Because a photo check failed, the visual check was skipped: these photos cannot prove this fix.');
  } else if (elsewhere) {
    narrative.push('2. Claude compared the full photos and found that the after photo shows a different place, so the close-ups of the reported area and the resolution comment were not assessed.');
    narrative.push(`3. Answers: ${answerText(questions[0])}; ${QUESTION_LABEL.defectResolved}: not assessed; ${QUESTION_LABEL.claimSupported}: not assessed.`);
  } else {
    const def = compared.defect?.label ? `the ${compared.defect.label}` : 'the reported problem';
    narrative.push(
      `2. Claude located ${def} in the before photo${compared.defect?.located ? ' (boxed)' : ''}, found the same spot in the after photo, ` +
        `${compared.zoomedCrops ? 'and compared close-ups of that area' : 'and compared the two photos'}.`,
    );
    narrative.push(`3. Answers: ${questions.map(answerText).join('; ')}.`);
  }
  narrative.push(`${hardFired ? 3 : 4}. Decision: ${decisionRule(state)} Final: ${statusWord(status)}${v.confidence != null ? ` (${certainty(v.confidence)})` : ''}.`);
  if (state?.review?.decision && (status === STATUS.OVERRIDDEN_PASS || status === STATUS.OVERRIDDEN_FAIL)) {
    narrative.push(`Reviewer note: ${state.review.note ? quoteUserText(state.review.note, 200) : '(none)'}.`);
  }

  return {
    issueKey,
    title: title ? cleanUserText(title, 200) : null,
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
