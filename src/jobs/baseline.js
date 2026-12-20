// Baseline job (queue QUEUES.BASELINE): analyse the reporter's BEFORE photo.
//   getIssue -> classify -> download/normalize -> dHash + EXIF -> PhotoRef -> analyzeBaseline (Claude)
//   -> index the photo in KVS -> recurrence check against earlier verified fixes -> issue property.
import { STATUS } from '../contracts.js';
import { getIssue, getState, setState, linkIssues } from '../pipeline/jira.js';
import { addTeamComment } from '../pipeline/teamComment.js';
import { historyComment, siteBaseUrl } from '../pipeline/historyComment.js';
import { markRestricted, matchLevels, unnamedNow } from '../security/restricted.js';
import { listImageAttachments, classifyPhotos } from '../pipeline/attachments.js';
import { downloadAttachmentDecodable } from '../pipeline/photoSource.js';
import { normalize } from '../pipeline/image.js';
import { dhash } from '../pipeline/hash.js';
import { readExif } from '../pipeline/exif.js';
import { analyzeBaseline } from '../pipeline/analyze.js';
import { resolveModel, hasApiKey, withDeadline, timeLeftMs } from '../pipeline/claude.js';
import { modelForMode, recurrenceMaxDistance, withUsageScope } from '../settings.js';
import { findRecurrenceCandidates, confirmRecurrences, modelSamePlaceConfirmer, recycledBeforeMatches, baselineShowsDefect } from '../pipeline/recurrence.js';
import { indexPhoto, setJob, getJob, projectOf } from '../store/kvs.js';
import { createStageTimer, queueWaitMs, jobSummaryLine } from './timing.js';
import { isLivecheckIssue } from '../pipeline/livecheck.js';

/**
 * Wall-clock budget of one baseline job. The baseline-job consumer times out at 300 s (manifest.yml)
 * and Forge kills it without running any catch block, so Claude calls stop retrying well before that
 * and the job still records its result.
 */
export const BASELINE_BUDGET_MS = 240 * 1000;

/** Time kept back from the same-place checks so the baseline is still stored when they run long. */
export const RECURRENCE_RESERVE_MS = 60 * 1000;

/** Statuses a (re-)baseline may move back to BASELINED; later statuses are kept. */
const PRE_VERDICT = new Set([STATUS.NONE, STATUS.BASELINED, undefined, null]);

const errMsg = (e) => (e && e.message ? e.message : String(e));

/** Payload of a queue event (Forge delivers it as `event.body`). */
export const payloadOf = (event) => (event && typeof event === 'object' && event.body && typeof event.body === 'object' ? event.body : event || {});

/**
 * Download an attachment and derive everything the deterministic forensics need.
 * dHash is taken on the normalized (EXIF-oriented, resized) image so hashes are comparable across
 * issues; EXIF is read from the original bytes (normalization strips metadata). HEIC/WebP and very
 * large originals are analysed from Jira's rendered thumbnail (photoSource.js); EXIF still comes from the original.
 * @returns {Promise<{ref: import('../contracts.js').PhotoRef, image: {buffer:Buffer,width:number,height:number,mimeType:string}}>}
 */
export async function buildPhotoRef(meta) {
  const src = await downloadAttachmentDecodable(meta, { decode: (buf) => normalize(buf) });
  const image = src.decoded;
  const exif = await readExif(src.exifBytes).catch(() => null);
  const hash = await dhash(image.buffer);
  return {
    ref: {
      attachmentId: String(meta.id),
      filename: meta.filename || '',
      mimeType: meta.mimeType || '',
      created: meta.created || null,
      authorAccountId: meta.authorAccountId || null,
      capturedAt: exif?.capturedAt ?? null,
      capturedAtZoned: Boolean(exif?.capturedAtZoned),
      gps: exif?.gps ?? null,
      dhash: hash,
      analysedSize: { width: image.width, height: image.height },
    },
    image,
  };
}

/** Prefer the analysis module's PhotoRef fields but never lose our deterministic ones. */
export function mergePhotoRef(ours, theirs) {
  if (!theirs || typeof theirs !== 'object') return ours;
  const merged = { ...ours };
  for (const [k, v] of Object.entries(theirs)) {
    if (v !== undefined && v !== null && !(k === 'dhash' && ours.dhash)) merged[k] = v;
  }
  return merged;
}

/** The baseline was stored while the vision model was unavailable and can be re-derived now. */
export function baselineNeedsAnalysis(baseline) {
  if (!baseline?.before?.attachmentId || !hasApiKey()) return false;
  return Boolean(baseline.analysisError) || baseline.model === 'none';
}

/** Baseline used when the vision model is unavailable: forensics still work, defect unlocalized. */
export function fallbackBaseline(issue, beforeRef, reason) {
  const summary = issue?.fields?.summary || 'reported defect';
  return {
    before: beforeRef,
    defectLabel: String(summary).slice(0, 80),
    defectDescription: `The visual check couldn't read the before photo (${reason}), so Ghostline uses the work item summary to describe the problem.`,
    defectBox: null,
    sceneDescription: '',
    model: 'none',
    createdAt: new Date().toISOString(),
  };
}

function classify(issue, preferredAfterId) {
  return classifyPhotos({
    attachments: listImageAttachments(issue),
    reporterAccountId: issue?.fields?.reporter?.accountId ?? null,
    issueCreated: issue?.fields?.created ?? null,
    preferredAfterId: preferredAfterId ?? null,
  });
}

/**
 * Look for earlier issues whose verified AFTER photo matches this BEFORE photo.
 * Loose hash matches are confirmed with a Claude same-place check (when an API key is set).
 * `suspects` (optional array) receives earlier work items whose AFTER photo is the same picture as
 * this BEFORE photo (a recycled photo, never linked as a recurrence).
 */
export async function detectRecurrences({ issue, issueKey, beforeRef, beforeImage, baseline, mode = 'live', suspects = null }) {
  const projectKey = issue?.fields?.project?.key || projectOf(issueKey);
  const maxDistance = await recurrenceMaxDistance(); // admin "Recurrence candidate" setting; never throws
  const candidates = await findRecurrenceCandidates({
    projectKey,
    beforeHash: beforeRef.dhash,
    excludeIssueKey: issueKey,
    maxDistance,
    reportedAt: issue?.fields?.created, // undefined: looked up
  });
  if (!candidates.length) return [];
  const confirm = modelSamePlaceConfirmer({ issue, baseline, beforeImage, mode });
  // No new same-place check starts in the last minute of the job's budget (Infinity when none is set).
  const deadline = Date.now() + Math.max(0, timeLeftMs() - RECURRENCE_RESERVE_MS);
  const confirmed = await confirmRecurrences(candidates, confirm, { deadline, defectPresent: baselineShowsDefect(baseline) });
  if (Array.isArray(suspects)) for (const c of recycledBeforeMatches(candidates, confirmed)) suspects.push({ issueKey: c.issueKey, distance: c.distance });
  return confirmed.map(({ issueKey: k, distance }) => ({ issueKey: k, distance }));
}

/**
 * Link the earlier work items ('Relates'), then post the history comment that says so. `unsure` are the
 * keys whose security level could not be read (markRestricted): unnamed in this comment, like the
 * restricted ones, but said to be only possibly restricted.
 */
async function announceRecurrences(issue, issueKey, recurrences, unsure = null) {
  const keys = recurrences.map((r) => r.issueKey);
  let linked = true;
  for (const k of keys) {
    await linkIssues(issueKey, k, 'Relates').catch((e) => {
      linked = false;
      console.warn(`[ghostline] could not link ${issueKey} to ${k}: ${errMsg(e)}`);
    });
  }
  // For the team: an internal note on a service project (pipeline/teamComment.js). An earlier work item
  // behind a security level this one doesn't share is linked (Jira hides the link) but not named (#448).
  const { unnamed, unchecked } = unnamedNow(recurrences, unsure);
  await addTeamComment(issueKey, historyComment({ kind: 'came-back', keys, base: await siteBaseUrl(issue), linked, unnamed, unchecked }), { issue });
}

async function warnRecycledBefore(issue, issueKey, suspects) {
  const keys = suspects.map((s) => s.issueKey);
  const { restricted, unsure } = await matchLevels(issueKey, keys); // #448; never throws
  // Says a photo was used before: never shown to the requester of a service project.
  await addTeamComment(
    issueKey,
    historyComment({ kind: 'recycled', keys, base: await siteBaseUrl(issue), unnamed: [...restricted, ...unsure], unchecked: unsure.size > 0 }),
    { issue },
  );
}

const recKey = (r) => (typeof r === 'string' ? r : r?.issueKey);

/** Earlier recurrences of the same BEFORE photo, plus new detections (by issueKey, the new entry wins). */
export function mergeRecurrences(existing = [], detected = []) {
  const byKey = new Map();
  for (const r of [...(existing || []), ...(detected || [])]) {
    const k = recKey(r);
    if (k) byKey.set(k, typeof r === 'string' ? { issueKey: r, distance: null } : r);
  }
  return [...byKey.values()];
}

/**
 * Analyse the BEFORE photo of an issue and store the Baseline.
 * @param {{issueKey:string, issue?:object, force?:boolean, mode?:'live'|'audit', recordJob?:boolean}} args
 *        `issue` may be passed by the verify job to avoid a second fetch; audit mode is silent
 *        (no comments or links on historical tickets). `recordJob: false` (the verify job running
 *        the baseline inline) leaves the work item's job record to the caller, so its live
 *        `{kind:'verify', stage:'baseline'}` progress is not replaced by a `kind:'baseline'` record.
 * @returns {Promise<{ok:boolean, issueKey:string, state?:object, baseline?:object, recurrenceOf?:object[], skipped?:string, error?:string}>}
 */
export async function runBaseline({ issueKey, issue: givenIssue, force = false, mode = 'live', recordJob = true, timer } = {}) {
  const mark = (stage) => timer?.mark(stage);
  if (!issueKey) return { ok: false, issueKey, error: 'issueKey is required' };
  const quiet = mode === 'audit';
  const record = recordJob ? (value) => setJob(issueKey, value) : async () => {};
  await record({ kind: 'baseline', state: 'running' }).catch(() => {});
  try {
    mark('load');
    const issue = givenIssue || (await getIssue(issueKey));
    if (!issue) throw new Error(`Work item ${issueKey} was not found or the app cannot see it`);
    const current = await getState(issueKey);
    const { before } = classify(issue);
    if (!before) {
      if (!current) await setState(issueKey, { status: STATUS.NONE });
      await record({ kind: 'baseline', state: 'done' });
      return { ok: true, issueKey, skipped: 'no-before-photo' };
    }
    // A baseline stored while the model was unavailable is re-derived once an API key is set.
    if (!force && current?.baseline?.before?.attachmentId === String(before.id) && !baselineNeedsAnalysis(current.baseline)) {
      await record({ kind: 'baseline', state: 'done' });
      return { ok: true, issueKey, skipped: 'already-baselined', state: current, baseline: current.baseline, recurrenceOf: current.recurrenceOf || [] };
    }

    mark('photo');
    const { ref: beforeRef, image: beforeImage } = await buildPhotoRef(before);
    mark('analysis');

    let baseline;
    try {
      baseline = await analyzeBaseline({ issue, beforeMeta: before, beforeRef, beforeImage, model: await modelForMode(mode, resolveModel) }); // admin setting > Forge variable > default
    } catch (e) {
      baseline = fallbackBaseline(issue, beforeRef, errMsg(e));
    }
    if (!baseline || typeof baseline !== 'object') baseline = fallbackBaseline(issue, beforeRef, 'no result');
    baseline = { ...baseline, before: mergePhotoRef(beforeRef, baseline.before) };

    const projectKey = issue?.fields?.project?.key || projectOf(issueKey);
    const keepStatus = current && !PRE_VERDICT.has(current.status);
    const status = keepStatus ? current.status : STATUS.BASELINED;

    // Live-check work items (tools/live-check) test a deployment: they are never linked to, or
    // matched against, the project's real history, and their photos stay out of the photo index.
    const livecheck = isLivecheckIssue(issue);
    let detected = [];
    const suspects = [];
    let unsure = null;
    mark('recurrence');
    try {
      if (!livecheck) detected = await detectRecurrences({ issue, issueKey, beforeRef: baseline.before, beforeImage, baseline, mode, suspects });
      // #448: a match behind a security level this work item doesn't share is stored with
      // `restricted: true`, so nothing written for everyone on this work item names it. A match whose
      // level could not be read (`unsure`) gets no mark, and is left unnamed in the comment below (#457).
      // Never throws.
      ({ entries: detected, unsure } = await markRestricted(issueKey, detected));
    } catch (e) {
      console.warn(`[ghostline] recurrence check failed for ${issueKey}: ${errMsg(e)}`);
    }
    // Same BEFORE photo re-analysed: recurrences found earlier (by a model check this run may not
    // repeat, or by the post-audit sweep) are kept, so they are never dropped and re-announced.
    const sameBefore = current?.baseline?.before?.attachmentId != null && String(current.baseline.before.attachmentId) === String(beforeRef.attachmentId);
    const previous = sameBefore ? current?.recurrenceOf || [] : [];
    const recurrenceOf = mergeRecurrences(previous, detected);
    const announced = new Set((current?.recurrenceOf || []).map(recKey));
    const fresh = detected.filter((r) => !announced.has(r.issueKey));

    mark('store');
    if (!livecheck) await indexPhoto({ projectKey, issueKey, attachmentId: beforeRef.attachmentId, role: 'before', dhash: baseline.before.dhash, status, created: beforeRef.created });
    const state = await setState(issueKey, { status, baseline, recurrenceOf });

    if (fresh.length && !quiet) {
      await announceRecurrences(issue, issueKey, fresh, unsure).catch((e) =>
        console.warn(`[ghostline] could not announce recurrence on ${issueKey}: ${errMsg(e)}`),
      );
    }
    if (suspects.length && !sameBefore && !quiet) {
      await warnRecycledBefore(issue, issueKey, suspects).catch((e) =>
        console.warn(`[ghostline] could not warn about a recycled before photo on ${issueKey}: ${errMsg(e)}`),
      );
    }

    await record({ kind: 'baseline', state: 'done' });
    // beforePhoto lets an inline caller (the verify job) reuse the downloaded, normalised photo.
    return { ok: true, issueKey, state, baseline, recurrenceOf, beforePhoto: { ref: beforeRef, image: beforeImage } };
  } catch (e) {
    const error = errMsg(e);
    console.error(`[ghostline] baseline failed for ${issueKey}: ${error}`);
    await record({ kind: 'baseline', state: 'error', error }).catch(() => {});
    return { ok: false, issueKey, error };
  }
}

/** Queue consumer. Never throws (a retry would repeat paid model calls); failures are in the job record. */
export const baselineJob = async (event) => {
  const { issueKey, force } = payloadOf(event);
  const startedAt = Date.now();
  const timer = createStageTimer();
  let queueWait = null;
  try {
    queueWait = queueWaitMs(await getJob(issueKey), startedAt);
  } catch {
    /* timing only */
  }
  let result;
  try {
    // usage written once per job; Claude calls give up before the consumer timeout
    result = await withUsageScope(() => withDeadline(Date.now() + BASELINE_BUDGET_MS, () => runBaseline({ issueKey, force: Boolean(force), timer })));
    return result;
  } finally {
    // One `[ghostline] baseline` timing line per job (#78). Inline baselines are a verify stage instead.
    const verdict = result?.skipped ? `SKIPPED:${result.skipped}` : result?.ok ? 'BASELINED' : 'ERROR';
    console.info(jobSummaryLine({ kind: 'baseline', issueKey, mode: 'live', queueWait, totalMs: Date.now() - startedAt, stages: timer.summary(), verdict }));
  }
};
