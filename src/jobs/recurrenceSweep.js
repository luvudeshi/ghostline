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
import { getIssue, getState, setState, addComment, linkIssues, adfText } from '../pipeline/jira.js';
import { listImageAttachments, classifyPhotos } from '../pipeline/attachments.js';
import { downloadAttachmentDecodable } from '../pipeline/photoSource.js';
import { normalize } from '../pipeline/image.js';
import { dhash } from '../pipeline/hash.js';
import { hasApiKey } from '../pipeline/claude.js';
import {
  INDEX_STATUS_CLOSED,
  RECURRENCE_SOURCE_STATUSES,
  findRecurrenceCandidates,
  rankCandidates,
  confirmRecurrences,
  modelSamePlaceConfirmer,
} from '../pipeline/recurrence.js';
import { indexPhoto, getIndexedPhoto, listPhotoIndex, recordRecurrenceLinks, projectOf } from '../store/kvs.js';
import { recurrenceMaxDistance } from '../settings.js';

const errMsg = (e) => (e && e.message ? e.message : String(e));
const CLOSE_FIELDS = ['attachment', 'reporter', 'created', 'project', 'status'];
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
    const projectKey = issue.fields?.project?.key || projectOf(key);
    const { before, after } = classifyPhotos({
      attachments: listImageAttachments(issue),
      reporterAccountId: issue.fields?.reporter?.accountId ?? null,
      issueCreated: issue.fields?.created ?? null,
    });
    if (!after) return { issueKey: key, indexed: [], skipped: 'no-after-photo' };
    const state = givenState !== undefined ? givenState : await getState(key).catch(() => null);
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

async function announce(issueKey, keys) {
  await addComment(
    issueKey,
    adfText([
      [{ text: 'Ghostline: possible recurrence ↺', bold: true }],
      `The BEFORE photo on this work item matches the AFTER photo of ${keys.join(', ')}, which was closed as Done. The same problem may have come back.`,
      'The earlier work items have been linked so the history stays together.',
    ]),
  );
}

/**
 * Re-check the project's OPEN work items that have a baseline against the photo index and link any
 * new recurrences. Idempotent: earlier work items already in recurrenceOf are not linked or
 * announced again, and Jira links that already exist are not re-created. Never throws.
 * @param {{projectKey:string, deadline?:number, announce?:boolean, onlyIssueKeys?:string[]}} args
 * @returns {Promise<{projectKey:string, checked:number, linked:{issueKey:string, of:string, distance:number, method:string}[], truncated?:boolean, error?:string}>}
 */
export async function sweepRecurrences({ projectKey, deadline = Infinity, announce: announceNew = true, onlyIssueKeys = null } = {}) {
  const result = { projectKey, checked: 0, linked: [] };
  if (!projectKey) return { ...result, error: 'projectKey is required' };
  try {
    const index = await listPhotoIndex(projectKey);
    if (!index.some((p) => p.role === 'after' && RECURRENCE_SOURCE_STATUSES.has(p.status))) return result;
    const maxDistance = await recurrenceMaxDistance();

    // Work items with an indexed BEFORE photo that resembles some Done AFTER photo (in memory).
    const beforeOf = new Map();
    for (const p of index) if (p.role === 'before' && p.dhash && !beforeOf.has(p.issueKey)) beforeOf.set(p.issueKey, p.dhash);
    const only = onlyIssueKeys ? new Set(onlyIssueKeys) : null;
    const todo = [...beforeOf.entries()]
      .filter(([k, h]) => (!only || only.has(k)) && rankCandidates(index, { beforeHash: h, excludeIssueKey: k, maxDistance }).length > 0)
      .map(([k]) => k)
      .sort(numericKeyDesc)
      .slice(0, SWEEP_MAX_ISSUES);

    const doneInfo = new Map(); // earlier issue key -> Promise<{done, resolved}>
    const lookupDone = (k) => {
      if (!doneInfo.has(k)) {
        doneInfo.set(
          k,
          getIssue(k, ['status', 'resolutiondate'])
            .then((i) => ({ done: i?.fields?.status?.statusCategory?.key === 'done', resolved: Date.parse(i?.fields?.resolutiondate ?? '') }))
            .catch(() => ({ done: false, resolved: NaN })),
        );
      }
      return doneInfo.get(k);
    };

    const log = [];
    for (const issueKey of todo) {
      if (Date.now() > deadline - SWEEP_MIN_MS_LEFT) {
        result.truncated = true;
        break;
      }
      try {
        const issue = await getIssue(issueKey, ['status', 'created', 'summary', 'issuelinks', 'project']);
        if (!issue || issue.fields?.status?.statusCategory?.key === 'done') continue; // closed: audit items carry theirs
        const state = await getState(issueKey);
        const beforeHash = state?.baseline?.before?.dhash;
        if (!beforeHash) continue;
        result.checked++;
        const existing = (state.recurrenceOf || []).map((r) => (typeof r === 'string' ? { issueKey: r, distance: null } : r)).filter((r) => r?.issueKey);
        const known = new Set(existing.map(keyOf));
        for (const r of existing) log.push({ issueKey, of: r.issueKey, distance: r.distance, method: r.method || 'baseline' });

        const created = Date.parse(issue.fields?.created ?? '');
        const fresh = [];
        for (const c of await findRecurrenceCandidates({ projectKey, beforeHash, excludeIssueKey: issueKey, maxDistance, index, requireDone: false, reportedAt: issue.fields?.created ?? null })) {
          if (known.has(c.issueKey)) continue;
          const info = await lookupDone(c.issueKey);
          // The earlier work item must be Done, and closed before this one was reported.
          if (!info.done) continue;
          if (Number.isFinite(created) && Number.isFinite(info.resolved) && info.resolved > created) continue;
          fresh.push(c);
        }
        if (!fresh.length) continue;

        let confirm;
        if (hasApiKey() && fresh.some((c) => c.distance > THRESHOLDS.DHASH_REUSED) && state.baseline.before.attachmentId) {
          const beforeImage = await downloadAttachmentDecodable(state.baseline.before, { decode: (buf) => normalize(buf) })
            .then((s) => s.decoded)
            .catch(() => null);
          confirm = modelSamePlaceConfirmer({ issue, baseline: state.baseline, beforeImage, mode: 'audit' });
        }
        const confirmed = await confirmRecurrences(fresh, confirm);
        if (!confirmed.length) continue;

        const added = confirmed.map(({ issueKey: k, distance }) => ({ issueKey: k, distance }));
        await setState(issueKey, { recurrenceOf: [...existing, ...added] });
        const linked = linkedKeys(issue);
        for (const c of confirmed) {
          if (!linked.has(c.issueKey)) {
            await linkIssues(issueKey, c.issueKey, 'Relates').catch((e) => console.warn(`[ghostline] could not link ${issueKey} to ${c.issueKey}: ${errMsg(e)}`));
          }
          const entry = { issueKey, of: c.issueKey, distance: c.distance, method: c.method };
          result.linked.push(entry);
          log.push(entry);
        }
        if (announceNew) {
          await announce(
            issueKey,
            confirmed.map((c) => c.issueKey),
          ).catch((e) => console.warn(`[ghostline] could not announce recurrence on ${issueKey}: ${errMsg(e)}`));
        }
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
