// Recurrence coverage beyond the live baseline check:
//
// 1. indexClosedIssue: when a work item is closed as Done (issue-updated trigger, sample installer),
//    its classified BEFORE/AFTER photos are hashed (download + dHash, no AI) into the KVS photo
//    index, so a later ticket's BEFORE photo can be matched against the "fixed" AFTER photo even if
//    no live verification ever ran (tickets closed before Ghostline, exempt or app-closed tickets).
// 2. sweepRecurrences: after a retroactive audit has (re)indexed a project's closed history, every
//    OPEN work item with a baseline is checked again against the now larger index; new recurrences
//    are recorded on the issue property (recurrenceOf), linked in Jira ('Relates', once) and logged
//    in KVS so the audit report's recurrence chains include open work items that came back.
//
// Confirmation is the same as the live baseline check (pipeline/recurrence.js confirmRecurrences):
// near-identical hashes count outright, looser ones only with a Claude same-place "yes".
import { STATUS, THRESHOLDS } from '../contracts.js';
import { getIssue, getState, setState, linkIssues } from '../pipeline/jira.js';
import { addTeamComment } from '../pipeline/teamComment.js';
import { historyComment, siteBaseUrl } from '../pipeline/historyComment.js';
import { markRestricted, nameable } from '../security/restricted.js';
import { listImageAttachments, classifyPhotos } from '../pipeline/attachments.js';
import { judgedAfterOf } from './status.js';
import { downloadAttachmentDecodable } from '../pipeline/photoSource.js';
import { normalize } from '../pipeline/image.js';
import { dhash } from '../pipeline/hash.js';
import { hasApiKey } from '../pipeline/claude.js';
import {
  INDEX_STATUS_CLOSED,
  RECURRENCE_SOURCE_STATUSES,
  DONE_LOOKUP_FIELDS,
  findRecurrenceCandidates,
  rankCandidates,
  confirmRecurrences,
  modelSamePlaceConfirmer,
  baselineShowsDefect,
} from '../pipeline/recurrence.js';
import { indexPhoto, getIndexedPhoto, listPhotoIndex, recordRecurrenceLinks, projectOf } from '../store/kvs.js';
import { recurrenceMaxDistance } from '../settings.js';
import { isLivecheckIssue } from '../pipeline/livecheck.js';

const errMsg = (e) => (e && e.message ? e.message : String(e));
const CLOSE_FIELDS = ['attachment', 'reporter', 'created', 'project', 'status', 'labels'];
/** Open work items checked per sweep (newest first). */
export const SWEEP_MAX_ISSUES = 40;
/** A sweep stops starting new work items with less than this left before its deadline. */
export const SWEEP_MIN_MS_LEFT = 45 * 1000;

const keyOf = (r) => (typeof r === 'string' ? r : r?.issueKey);
const numericKeyDesc = (a, b) => b.localeCompare(a, 'en', { numeric: true });

/** Index status of a closed work item's AFTER photo: its live verdict when it judged this photo. */
export function closedAfterStatus(state, attachmentId) {
  const judged = state?.verdict?.after?.attachmentId != null && String(state.verdict.after.attachmentId) === String(attachmentId);
  return judged && RECURRENCE_SOURCE_STATUSES.has(state?.status) ? state.status : INDEX_STATUS_CLOSED;
}

/**
 * Hash a closed work item's BEFORE/AFTER photos into the project's photo index (no AI). Photos
 * already in the index are left alone (their verdict status is kept). Never throws.
 * @param {{issueKey:string, issue?:object, state?:object|null}} args `issue` must carry CLOSE_FIELDS
 * @returns {Promise<{issueKey:string, indexed:{role:string, attachmentId:string, status:string}[], skipped?:string, errors?:string[]}>}
 */
export async function indexClosedIssue({ issueKey, issue: given, state: givenState } = {}) {
  try {
    const issue = given?.fields?.attachment ? given : await getIssue(issueKey, CLOSE_FIELDS);
    if (!issue) return { issueKey, indexed: [], skipped: 'issue-not-found' };
    const key = issue.key || issueKey;
    // Live-check work items (tools/live-check) never become a recurrence source.
    if (isLivecheckIssue(issue)) return { issueKey: key, indexed: [], skipped: 'livecheck' };
    const projectKey = issue.fields?.project?.key || projectOf(key);
    const state = givenState !== undefined ? givenState : await getState(key).catch(() => null);
    const { before, after } = classifyPhotos({
      attachments: listImageAttachments(issue),
      reporterAccountId: issue.fields?.reporter?.accountId ?? null,
      issueCreated: issue.fields?.created ?? null,
      judgedAfter: judgedAfterOf(state),
    });
    if (!after) return { issueKey: key, indexed: [], skipped: 'no-after-photo' };
    const indexed = [];
    const errors = [];
    for (const [role, meta] of [
      ['after', after],
      ['before', before],
    ]) {
      if (!meta || (role === 'before' && String(meta.id) === String(after.id))) continue;
      try {
        const existing = await getIndexedPhoto(projectKey, key, meta.id).catch(() => null);
        if (existing?.dhash) continue;
        const src = await downloadAttachmentDecodable(meta, { decode: (buf) => normalize(buf) });
        const hash = await dhash(src.decoded.buffer);
        const status = role === 'after' ? closedAfterStatus(state, meta.id) : state?.status && state.status !== STATUS.NONE ? state.status : INDEX_STATUS_CLOSED;
        await indexPhoto({ projectKey, issueKey: key, attachmentId: String(meta.id), role, dhash: hash, status, created: meta.created });
        indexed.push({ role, attachmentId: String(meta.id), status });
      } catch (e) {
        errors.push(`${role}: ${errMsg(e)}`);
      }
    }
    if (errors.length) console.warn(`[ghostline] could not index closed ${key}: ${errors.join('; ')}`);
    return { issueKey: key, indexed, ...(errors.length ? { errors } : {}) };
  } catch (e) {
    console.warn(`[ghostline] could not index closed ${issueKey}: ${errMsg(e)}`);
    return { issueKey, indexed: [], skipped: `error: ${errMsg(e)}` };
  }
}

/** indexClosedIssue bounded in time (callers with a hard limit: triggers, resolvers). Never throws. */
export async function indexClosedIssueWithin(ms, args) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ issueKey: args?.issueKey, indexed: [], skipped: 'timeout' }), ms);
  });
  try {
    return await Promise.race([indexClosedIssue(args), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Issue keys this work item is already linked to in Jira (either direction). */
function linkedKeys(issue) {
  const out = new Set();
  for (const l of issue?.fields?.issuelinks || []) {
    for (const k of [l?.outwardIssue?.key, l?.inwardIssue?.key]) if (k) out.add(k);
  }
  return out;
}

async function announce(issue, issueKey, keys, linked = true, { unnamed = [], unchecked = false } = {}) {
  // For the team: an internal note on a service project (pipeline/teamComment.js). `unnamed` are the
  // keys that are linked but not named: behind a security level this work item doesn't share (#448),
  // or, with `unchecked`, stored as unchecked because the lookup failed (#457).
  await addTeamComment(issueKey, historyComment({ kind: 'came-back', keys, base: await siteBaseUrl(issue), linked, unnamed, unchecked }), { issue });
}

/** A model same-place check is only started with at least this long left before the deadline. */
export const SWEEP_MODEL_CALL_MS = 60 * 1000;

/**
 * Re-check the project's OPEN work items that have a baseline against the photo index and link any
 * new recurrences. Idempotent: earlier work items already in recurrenceOf (re-read right before the
 * write) are not linked or announced again, and Jira links that already exist are not re-created.
 * The earlier work item must be Done in Jira and resolved before this one was reported (the shared
 * rule of findRecurrenceCandidates). Never throws.
 * @param {{projectKey:string, deadline?:number, announce?:boolean, onlyIssueKeys?:string[]}} args
 * @returns {Promise<{projectKey:string, checked:number, linked:{issueKey:string, of:string, distance:number, method:string}[],
 *          truncated?:boolean, remaining?:string[], error?:string}>} `remaining`: work items a truncated
 *          sweep did not finish (pass them back as onlyIssueKeys).
 */
export async function sweepRecurrences({ projectKey, deadline = Infinity, announce: announceNew = true, onlyIssueKeys = null } = {}) {
  const result = { projectKey, checked: 0, linked: [] };
  if (!projectKey) return { ...result, error: 'projectKey is required' };
  try {
    const index = await listPhotoIndex(projectKey);
    if (!index.some((p) => p.role === 'after' && RECURRENCE_SOURCE_STATUSES.has(p.status))) return result;
    const maxDistance = await recurrenceMaxDistance();

    // Work items with an indexed BEFORE photo that resembles some Done AFTER photo (in memory).
    // Work items whose BEFORE was indexed at their Done transition (or with a passing verdict) are
    // usually closed: they go last, so they never crowd the open ones out of SWEEP_MAX_ISSUES.
    const beforeOf = new Map();
    for (const p of index) if (p.role === 'before' && p.dhash && !beforeOf.has(p.issueKey)) beforeOf.set(p.issueKey, p);
    const only = onlyIssueKeys ? new Set(onlyIssueKeys) : null;
    const likelyClosed = new Set([INDEX_STATUS_CLOSED, STATUS.PASS, STATUS.OVERRIDDEN_PASS]);
    const closedLast = (k) => (likelyClosed.has(beforeOf.get(k)?.status) ? 1 : 0);
    const todo = [...beforeOf.entries()]
      .filter(([k, p]) => (!only || only.has(k)) && rankCandidates(index, { beforeHash: p.dhash, excludeIssueKey: k, maxDistance }).length > 0)
      .map(([k]) => k)
      .sort((a, b) => closedLast(a) - closedLast(b) || numericKeyDesc(a, b))
      .slice(0, SWEEP_MAX_ISSUES);

    const doneInfo = new Map(); // earlier issue key -> Promise<issue|null> (status + resolutiondate)
    const lookupDone = (k) => {
      if (!doneInfo.has(k)) doneInfo.set(k, getIssue(k, DONE_LOOKUP_FIELDS).catch(() => null));
      return doneInfo.get(k);
    };

    const log = [];
    for (let i = 0; i < todo.length; i++) {
      const issueKey = todo[i];
      if (Date.now() > deadline - SWEEP_MIN_MS_LEFT) {
        result.truncated = true;
        result.remaining = todo.slice(i);
        break;
      }
      try {
        const issue = await getIssue(issueKey, ['status', 'created', 'summary', 'issuelinks', 'project', 'labels']);
        if (!issue || issue.fields?.status?.statusCategory?.key === 'done') continue; // closed: audit items carry theirs
        if (isLivecheckIssue(issue)) continue; // live-check work items are never linked or announced
        const state = await getState(issueKey);
        const beforeHash = state?.baseline?.before?.dhash;
        if (!beforeHash) continue;
        result.checked++;
        const existing = normalizeRecurrences(state.recurrenceOf);
        const known = new Set(existing.map(keyOf));
        for (const r of existing) log.push({ issueKey, of: r.issueKey, distance: r.distance, method: r.method || 'baseline' });

        const candidates = await findRecurrenceCandidates({
          projectKey,
          beforeHash,
          excludeIssueKey: issueKey,
          maxDistance,
          index,
          reportedAt: issue.fields?.created ?? null,
          lookup: lookupDone,
        });
        const fresh = candidates.filter((c) => !known.has(c.issueKey));
        if (!fresh.length) continue;

        const defectPresent = baselineShowsDefect(state.baseline);
        const needsModel = (c) => c.distance > THRESHOLDS.DHASH_REUSED || (defectPresent && c.distance <= THRESHOLDS.DHASH_IDENTICAL);
        let confirm;
        if (hasApiKey() && fresh.some(needsModel) && state.baseline.before.attachmentId) {
          const beforeImage = await downloadAttachmentDecodable(state.baseline.before, { decode: (buf) => normalize(buf) })
            .then((s) => s.decoded)
            .catch(() => null);
          confirm = modelSamePlaceConfirmer({ issue, baseline: state.baseline, beforeImage, mode: 'audit' });
        }
        const confirmed = await confirmRecurrences(fresh, confirm, { deadline: deadline - SWEEP_MODEL_CALL_MS, defectPresent });
        if (confirmed.incomplete) {
          // Out of time for a model check: finish this work item in a follow-up sweep.
          result.truncated = true;
          result.remaining = todo.slice(i);
        }
        if (confirmed.length) {
          // #448: matches behind a security level this work item doesn't share are stored with
          // `restricted: true`; one whose level could not be read, with `unchecked: true` (#457).
          // Looked up before the re-read below, so that read stays right before the write.
          const marked = await markRestricted(issueKey, confirmed.map(({ issueKey: k, distance }) => ({ issueKey: k, distance })));
          // Re-read right before the write: a live baseline/verify may have changed recurrenceOf
          // since the read above (several model calls ago). Pairs already there are not re-added.
          const latest = normalizeRecurrences((await getState(issueKey))?.recurrenceOf);
          const present = new Set(latest.map(keyOf));
          const added = confirmed.filter((c) => !present.has(c.issueKey));
          if (added.length) {
            const stored = marked.filter((m) => !present.has(m.issueKey));
            await setState(issueKey, { recurrenceOf: [...latest, ...stored] });
            const linked = linkedKeys(issue);
            let allLinked = true;
            for (const c of added) {
              if (!linked.has(c.issueKey)) {
                await linkIssues(issueKey, c.issueKey, 'Relates').catch((e) => {
                  allLinked = false;
                  console.warn(`[ghostline] could not link ${issueKey} to ${c.issueKey}: ${errMsg(e)}`);
                });
              }
              const entry = { issueKey, of: c.issueKey, distance: c.distance, method: c.method };
              result.linked.push(entry);
              log.push(entry);
            }
            if (announceNew) {
              await announce(
                issue,
                issueKey,
                added.map((c) => c.issueKey),
                allLinked,
                nameable(stored),
              ).catch((e) => console.warn(`[ghostline] could not announce recurrence on ${issueKey}: ${errMsg(e)}`));
            }
          }
        }
        if (confirmed.incomplete) break;
      } catch (e) {
        console.warn(`[ghostline] recurrence sweep skipped ${issueKey}: ${errMsg(e)}`);
      }
    }
    if (log.length) await recordRecurrenceLinks(projectKey, log);
    return result;
  } catch (e) {
    console.error(`[ghostline] recurrence sweep of ${projectKey} failed: ${errMsg(e)}`);
    return { ...result, error: errMsg(e) };
  }
}

/** recurrenceOf entries as {issueKey, distance, ...} (legacy string entries included). */
function normalizeRecurrences(list) {
  return (list || []).map((r) => (typeof r === 'string' ? { issueKey: r, distance: null } : r)).filter((r) => r?.issueKey);
}
