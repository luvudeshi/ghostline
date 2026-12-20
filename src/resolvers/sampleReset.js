// "Reset live samples" (Ghostline Audit page, sample data installer): puts a used live sample work item
// (case live-NN from "Load sample data") back to its before-only state, so the demo can be run again.
//
// After "Use the sample after photo" a live sample carries the after photo, the evidence card PNG, a
// verdict in the sealed `ghostline` property and a photo-index entry for the after photo; it may also be
// Done. A second run on the same work item would then re-judge an old photo, and a re-installed sample
// would be flagged as a reused photo. Reset undoes exactly that, in-app (the property is sealed, see
// src/security/stateSeal.js, so it can't be hand-edited):
//   1. delete the after photos and evidence images (every image except the before photo)
//   2. drop them from the photo index (and their stored close-ups)
//   3. move the work item out of Done if it is there
//   4. write the state back to `baselined`, baseline kept, through setState (so it is resealed)
//   5. clear the job record and the verdict labels, and leave a "Sample reset by <name>" comment
// Earlier comments stay. History samples and ordinary work items are refused before any write.
//
// Guards: sample label + a live case label + the installer's own KVS record for that case (labels are
// user-editable); Edit work items plus Administer projects (or Jira admin); no check in flight.
// Registered on the audit resolver through SAMPLE_RESOLVERS (src/resolvers/sampleData.js).
import api, { route } from '@forge/api';
import { kvs, WhereConditions } from '@forge/kvs';
import { STATUS } from '../contracts.js';
import { getIssue, getState, setState, removeLabels, adfText } from '../pipeline/jira.js';
import { addTeamComment } from '../pipeline/teamComment.js';
import { getJob, clearJob, listIssuePhotoIndex, unindexPhoto, updateIssuePhotoStatus } from '../store/kvs.js';
import { cropsKey } from '../store/crops.js';
import { forgetLiveVerdict } from '../store/guide.js';
import { jobIsInFlight, isStaleVerifying } from '../jobs/status.js';
import { planEffects } from '../jobs/effects.js';
import { retractEvidence } from '../graph/publish.js';
import { UserError } from './panel.js';
// sampleData.js imports this file (SAMPLE_RESOLVERS): only use its bindings inside functions.
import { SAMPLE_LABEL, caseIdFromLabels, sampleMapKey, normalizeIssueKey, normalizeProjectKey } from './sampleData.js';

export const LIVE_CASE_RE = /^live-\d{1,3}$/;
/** Labels the verdict effects add (src/jobs/effects.js LABELS). */
export const VERDICT_LABELS = Object.freeze(['ghostline-verified', 'ghostline-fail', 'ghostline-review']);
const IMAGE_EXT_RE = /\.(jpe?g|png|webp|gif|heic|heif)$/i;
const RESET_FIELDS = ['summary', 'labels', 'status', 'attachment', 'project'];
/** sampleResetAllLive stops starting new resets after this (resolver budget 25 s). */
const RESET_ALL_BUDGET_MS = 15 * 1000;
/** Most time one reset waits for the Teamwork Graph to remove the old evidence document. */
const RETRACT_TIMEOUT_MS = 3 * 1000;
/**
 * The verify job writes job 'done' as soon as the verdict is stored, then renders and attaches the evidence
 * image, stores its id and sets the labels (src/jobs/verify.js, src/jobs/effects.js). A reset inside that
 * window would leave the evidence image behind and get the old verdict written back over the reset state.
 */
export const EFFECTS_GRACE_MS = 60 * 1000;
const EVIDENCE_RE = /^ghostline-evidence-/i;
const WAIT_MESSAGE = (key) => `Ghostline is still checking ${key}. Wait for the check to finish, then reset it.`;

const errMsg = (e) => (e?.message ? String(e.message) : String(e));
const isImage = (a) => /^image\//i.test(String(a?.mimeType ?? '')) || IMAGE_EXT_RE.test(String(a?.filename ?? ''));
const isAuthError = (err) => err && (err.name === 'NeedsAuthenticationError' || /auth|consent/i.test(String(err.message)));

// ---------------------------------------------------------------------------------------------
// Pure planning (exported for tests)
// ---------------------------------------------------------------------------------------------

/**
 * What a reset of one live sample would change.
 * @param {{issue:object, state:object|null, index?:object[]}} args  index: the work item's photo-index entries
 * @returns {{before:object|null, remove:object[], unindex:string[], reopen:boolean, labels:string[], stateDirty:boolean, used:boolean}}
 */
export function planSampleReset({ issue, state, index = [] }) {
  const f = issue?.fields ?? {};
  const attachments = Array.isArray(f.attachment) ? f.attachment : [];
  const baselineId = state?.baseline?.before?.attachmentId != null ? String(state.baseline.before.attachmentId) : null;
  // The before photo: the one the baseline was built from, else the installer's `before-<case>` upload.
  const before =
    (baselineId && attachments.find((a) => String(a.id) === baselineId)) ||
    attachments.find((a) => /^before/i.test(String(a.filename ?? ''))) ||
    null;
  const keepId = before ? String(before.id) : null;
  // Everything else that is a picture goes: sample/captured after photos and ghostline-evidence-*.png cards.
  const remove = attachments.filter((a) => String(a.id) !== keepId && isImage(a));
  const unindex = [...new Set(index.filter((e) => e && String(e.attachmentId) !== keepId).map((e) => String(e.attachmentId)))];
  const reopen = f.status?.statusCategory?.key === 'done';
  const labels = VERDICT_LABELS.filter((l) => (f.labels ?? []).includes(l));
  const stateDirty = Boolean(
    state &&
      (state.verdict ||
        state.review ||
        state.priorStatus ||
        state.reopenedAt ||
        state.confidence != null ||
        ![STATUS.BASELINED, STATUS.NONE].includes(state.status) ||
        (state.status === STATUS.NONE && state.baseline?.before?.attachmentId)),
  );
  const used = remove.length > 0 || unindex.length > 0 || reopen || labels.length > 0 || stateDirty;
  return { before, remove, unindex, reopen, labels, stateDirty, used };
}

/** The state a reset writes: before-only, baseline and recurrence links kept (shallow merge in setState). */
export function resetStatePatch(state) {
  return {
    status: state?.baseline?.before?.attachmentId ? STATUS.BASELINED : STATUS.NONE,
    confidence: null,
    verdict: null,
    review: null,
    priorStatus: null,
    reopenedAt: null,
  };
}

/**
 * True while a fresh verdict that gets an evidence image (planEffects: pass, fail, and uncertain with both photos)
 * is still getting it (and its labels) attached. After EFFECTS_GRACE_MS an image that never arrived no longer blocks.
 */
export function effectsPending(state, now = Date.now()) {
  const v = state?.verdict;
  if (!v?.verdict || v.evidenceAttachmentId || !planEffects(state).evidence) return false;
  const at = Math.max(Date.parse(v.createdAt ?? '') || 0, Date.parse(state?.updatedAt ?? '') || 0);
  return at > 0 && now - at < EFFECTS_GRACE_MS;
}

/** The reset note's middle sentence, from the file names that were removed. */
export function removedSentence(filenames = []) {
  const evidence = filenames.filter((f) => EVIDENCE_RE.test(String(f))).length;
  const photos = filenames.length - evidence;
  const parts = [];
  if (photos) parts.push(photos === 1 ? 'the after photo' : `${photos} after photos`);
  if (evidence) parts.push(evidence === 1 ? 'the evidence image' : `${evidence} evidence images`);
  if (!parts.length) return 'The verdict was removed';
  const text = parts.join(' and ');
  return `${text[0].toUpperCase()}${text.slice(1)} ${photos + evidence === 1 ? 'was' : 'were'} removed`;
}

/** Transition that takes a Done work item back to work: a To Do-category status first, else In Progress. */
export function pickReopenTransition(transitions = []) {
  const list = Array.isArray(transitions) ? transitions : [];
  return (
    list.find((t) => t?.to?.statusCategory?.key === 'new') ||
    list.find((t) => t?.to?.statusCategory?.key === 'indeterminate') ||
    null
  );
}

// ---------------------------------------------------------------------------------------------
// Jira helpers
// ---------------------------------------------------------------------------------------------

async function errorText(res) {
  try {
    const text = await res.text();
    try {
      const body = JSON.parse(text);
      const parts = [...(body?.errorMessages ?? []), ...Object.values(body?.errors ?? {})].filter(Boolean);
      if (parts.length) return parts.join('; ');
    } catch {
      /* not JSON */
    }
    return text ? text.slice(0, 300) : `HTTP ${res.status}`;
  } catch {
    return `HTTP ${res.status}`;
  }
}

/** The caller's permissions on a work item or project, plus the global ADMINISTER. Never throws. */
async function myPermissions({ issueKey, projectKey }, permissions) {
  const params = new URLSearchParams({ permissions: permissions.join(',') });
  if (issueKey) params.set('issueKey', issueKey);
  if (projectKey) params.set('projectKey', projectKey);
  try {
    const res = await api.asUser().requestJira(route`/rest/api/3/mypermissions?${params}`, { headers: { Accept: 'application/json' } });
    if (!res.ok) return {};
    const body = await res.json();
    return Object.fromEntries(permissions.map((p) => [p, body?.permissions?.[p]?.havePermission === true]));
  } catch (err) {
    if (isAuthError(err)) return {};
    throw err;
  }
}

/** Reset needs Browse + Edit work items, and Administer projects (or Jira admin): it deletes photos and a verdict. */
async function assertMayReset(where, projectKey) {
  const p = await myPermissions(where, ['BROWSE_PROJECTS', 'EDIT_ISSUES', 'ADMINISTER_PROJECTS', 'ADMINISTER']);
  if (!p.BROWSE_PROJECTS || (where.issueKey && !p.EDIT_ISSUES) || !(p.ADMINISTER_PROJECTS || p.ADMINISTER)) {
    throw new UserError(`Resetting sample work items needs the Administer Projects permission on ${projectKey}. Ask a project admin to reset them.`);
  }
}

/** Display name of the caller, for the reset comment. */
async function callerName() {
  try {
    const res = await api.asUser().requestJira(route`/rest/api/3/myself`, { headers: { Accept: 'application/json' } });
    if (!res.ok) return null;
    const me = await res.json();
    return typeof me?.displayName === 'string' && me.displayName.trim() ? me.displayName.trim() : null;
  } catch {
    return null;
  }
}

/**
 * DELETE /rest/api/3/attachment/{id}: as the app first (it uploaded the sample after photo and the evidence
 * card, so "Delete own attachments" is enough), then as the user ("Delete all attachments") for a photo the
 * user captured. 404 counts as deleted (a retry after a lost response). -> {ok, error?}
 */
async function deleteAttachment(id) {
  const path = route`/rest/api/3/attachment/${String(id)}`;
  let error = null;
  for (const who of ['app', 'user']) {
    try {
      const res = await (who === 'app' ? api.asApp() : api.asUser()).requestJira(path, { method: 'DELETE', headers: { Accept: 'application/json' } });
      if (res.ok || res.status === 404) return { ok: true, as: who };
      error = await errorText(res);
      if (![401, 403].includes(res.status)) return { ok: false, error };
    } catch (err) {
      if (!isAuthError(err)) return { ok: false, error: errMsg(err) };
      error = error || errMsg(err);
    }
  }
  return { ok: false, error };
}

/** Moves a Done work item back to To Do (or In Progress), as the app then as the user. -> {ok, to?, error?} */
async function reopen(issueKey) {
  let error = null;
  for (const principal of ['app', 'user']) {
    try {
      const who = principal === 'app' ? api.asApp() : api.asUser();
      const res = await who.requestJira(route`/rest/api/3/issue/${issueKey}/transitions`, { headers: { Accept: 'application/json' } });
      if (!res.ok) {
        error = `Jira didn't list its transitions (${await errorText(res)})`;
        continue;
      }
      const t = pickReopenTransition((await res.json())?.transitions);
      if (!t) {
        error = 'its workflow has no transition out of Done';
        continue;
      }
      const post = await who.requestJira(route`/rest/api/3/issue/${issueKey}/transitions`, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ transition: { id: String(t.id) } }),
      });
      if (post.ok) return { ok: true, to: t.to?.name ?? t.name ?? null };
      error = await errorText(post);
    } catch (err) {
      if (!isAuthError(err)) error = errMsg(err);
    }
  }
  return { ok: false, error };
}

// ---------------------------------------------------------------------------------------------
// Loading + guards
// ---------------------------------------------------------------------------------------------

async function readMapping(projectKey, caseId) {
  try {
    return (await kvs.get(sampleMapKey(projectKey, caseId))) ?? null;
  } catch {
    return null;
  }
}

/** A live sample work item that this installer created (else a UserError, before any write). */
async function loadLiveSample(issueKey) {
  const key = normalizeIssueKey(issueKey);
  const issue = await getIssue(key, RESET_FIELDS);
  const labels = issue?.fields?.labels ?? [];
  const notSample = new UserError(`${key} is not a Ghostline sample work item, so Ghostline will not reset it.`);
  if (!issue || !labels.includes(SAMPLE_LABEL)) throw notSample;
  const caseId = caseIdFromLabels(labels);
  if (!caseId) throw notSample;
  if (!LIVE_CASE_RE.test(caseId)) {
    throw new UserError(`${key} is a closed history sample. Only the open live samples can be reset, so nothing was changed.`);
  }
  // Labels are user-editable: the work item must also be the one the installer recorded for its case.
  const projectKey = issue.fields?.project?.key ?? key.split('-')[0];
  const mapping = await readMapping(projectKey, caseId);
  if (!mapping?.issueKey || String(mapping.issueKey).toUpperCase() !== String(issue.key ?? key).toUpperCase()) throw notSample;
  return { key: issue.key ?? key, issue, caseId, projectKey };
}

/** Refuses while a baseline or verification is queued or running (its result would land after the reset). */
function isBusy(state, job) {
  return jobIsInFlight(job) || (state?.status === STATUS.VERIFYING && !isStaleVerifying(state, job)) || effectsPending(state);
}

function assertIdle(key, state, job) {
  if (isBusy(state, job)) throw new UserError(WAIT_MESSAGE(key));
}

async function readSample(key) {
  const [state, job, index] = await Promise.all([
    getState(key),
    getJob(key).catch(() => null),
    listIssuePhotoIndex(key).catch((e) => {
      console.warn(`[ghostline] photo index of ${key} unavailable: ${errMsg(e)}`);
      return [];
    }),
  ]);
  return { state, job, index };
}

// ---------------------------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------------------------

async function resetOne(loaded) {
  const { key, issue, caseId, projectKey } = loaded;
  const { state, job, index } = await readSample(key);
  assertIdle(key, state, job);
  const plan = planSampleReset({ issue, state, index });
  if (!plan.before) {
    throw new UserError(`${key} has no before photo, so it can't be reset to one. Load sample data again to restore it.`);
  }
  if (!plan.used) return { issueKey: key, caseId, reset: false, alreadyReady: true, removed: [] };

  // 1. Photos. A photo that can't be deleted stops the reset: the rest would point at a photo still there.
  const removed = [];
  const failed = [];
  for (const a of plan.remove) {
    const r = await deleteAttachment(a.id);
    if (r.ok) removed.push(a);
    else failed.push({ a, error: r.error });
  }
  const goneIds = new Set(removed.map((a) => String(a.id)));
  const stillThere = new Set(failed.map(({ a }) => String(a.id)));
  // 2. Photo index + stored close-ups of everything that is no longer on the work item.
  for (const id of plan.unindex) {
    if (stillThere.has(id)) continue;
    await unindexPhoto({ projectKey, issueKey: key, attachmentId: id });
  }
  for (const id of goneIds) await kvs.delete(cropsKey(key, id)).catch(() => {});
  if (failed.length) {
    const names = failed.map(({ a }) => a.filename).join(', ');
    throw new UserError(
      `Ghostline couldn't delete ${names} from ${key} (${failed[0].error}). The reset stopped there. Ask a Jira admin for the Delete all attachments permission on ${projectKey}, then reset it again.`,
    );
  }

  // 3. Out of Done first, so a status-change trigger can't overwrite the state written next.
  let warning = null;
  let reopenedTo = null;
  if (plan.reopen) {
    const r = await reopen(key);
    if (r.ok) {
      reopenedTo = r.to;
      // Some workflows keep the resolution when a work item leaves Done; the audit would still count it.
      const after = await getIssue(key, ['resolution']).catch(() => null);
      if (after?.fields?.resolution) {
        warning = `Moved ${key} back to ${r.to || 'To Do'}, but Jira kept its resolution, so audits still count it as resolved. Clear the resolution in Jira.`;
      }
    } else warning = `Ghostline couldn't move ${key} out of Done (${r.error}). Move it back to To Do by hand.`;
  }

  // 4. State, resealed by setState. 5. Job record, before photo's index status, labels.
  if (plan.stateDirty || !state) await setState(key, resetStatePatch(state));
  // The Teamwork Graph document of the old verdict names deleted photos: take it down. Never throws.
  await retractEvidence({ id: issue?.id ?? key, key }, RETRACT_TIMEOUT_MS);
  await clearJob(key).catch((e) => console.warn(`[ghostline] could not clear the job record of ${key}: ${errMsg(e)}`));
  // The audit guide's "Verify a fix live" no longer counts this work item: its verdict is gone. Never throws.
  await forgetLiveVerdict(projectKey, key);
  if (state?.baseline?.before?.attachmentId) {
    await updateIssuePhotoStatus(key, STATUS.BASELINED, { role: 'before' }).catch(() => 0);
  }
  if (plan.labels.length) {
    await removeLabels(key, plan.labels).catch((e) => {
      warning = warning || `Ghostline couldn't remove the ${plan.labels.join(', ')} label from ${key}. Remove it in Jira.`;
      console.warn(`[ghostline] could not remove verdict labels from ${key}: ${errMsg(e)}`);
    });
  }

  // 6. A short note on the work item (earlier comments stay).
  const who = (await callerName()) || 'a project admin';
  const what = removedSentence(removed.map((a) => a.filename));
  // For the team: an internal note when the samples live in a service project (pipeline/teamComment.js).
  await addTeamComment(
    key,
    adfText([[{ text: 'Ghostline: ', bold: true }, `Sample reset by ${who}. ${what}, so this sample can be verified again from its before photo.`]]),
    { issue },
  ).catch((e) => console.warn(`[ghostline] could not comment the reset on ${key}: ${errMsg(e)}`));

  return {
    issueKey: key,
    caseId,
    reset: true,
    removed: removed.map((a) => a.filename),
    ...(reopenedTo ? { reopenedTo } : {}),
    ...(warning ? { warning } : {}),
  };
}

/** {issueKey} -> {issueKey, caseId, reset, alreadyReady?, removed:[filename], reopenedTo?, warning?} */
export async function handleSampleResetLive(req) {
  const loaded = await loadLiveSample(req?.payload?.issueKey);
  await assertMayReset({ issueKey: loaded.key }, loaded.projectKey);
  return resetOne(loaded);
}

/** The project's live sample mappings (installer records), sorted by case. */
async function liveMappings(projectKey) {
  const prefix = sampleMapKey(projectKey, 'live-');
  const out = [];
  let cursor;
  for (let page = 0; page < 5; page++) {
    let q = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(100);
    if (cursor) q = q.cursor(cursor);
    const r = await q.getMany();
    for (const it of r?.results ?? []) {
      const caseId = String(it.key).slice(`sample:${projectKey}:`.length);
      if (LIVE_CASE_RE.test(caseId) && it.value?.issueKey) out.push({ caseId, issueKey: String(it.value.issueKey) });
    }
    cursor = r?.nextCursor;
    if (!cursor) break;
  }
  return out.sort((a, b) => a.caseId.localeCompare(b.caseId, undefined, { numeric: true }));
}

/**
 * {projectKey, dryRun?} -> {projectKey, items:[{issueKey, caseId, summary, status, used, removes:[filename]}], results?, pending?}
 * dryRun lists the live samples (what the confirm dialog shows). Otherwise resets every used one in turn
 * until the time budget is spent; `pending` lists the keys left for another call.
 */
export async function handleSampleResetAllLive(req) {
  const projectKey = normalizeProjectKey(req?.payload?.projectKey);
  await assertMayReset({ projectKey }, projectKey);
  const started = Date.now();
  const mappings = await liveMappings(projectKey);
  const items = [];
  const loadedByKey = new Map();
  for (const m of mappings) {
    let loaded;
    try {
      loaded = await loadLiveSample(m.issueKey);
    } catch {
      continue; // deleted or relabelled since the install: not a sample any more
    }
    if (loaded.caseId !== m.caseId) continue;
    const { state, job, index } = await readSample(loaded.key);
    const plan = planSampleReset({ issue: loaded.issue, state, index });
    const busy = isBusy(state, job);
    loadedByKey.set(loaded.key, loaded);
    items.push({
      issueKey: loaded.key,
      caseId: loaded.caseId,
      summary: loaded.issue.fields?.summary ?? '',
      status: loaded.issue.fields?.status?.name ?? null,
      done: plan.reopen,
      verdict: state?.verdict?.verdict ?? null,
      used: plan.used,
      busy,
      removes: plan.remove.map((a) => a.filename),
    });
  }
  if (req?.payload?.dryRun) return { projectKey, items };

  const results = [];
  const pending = [];
  for (const it of items.filter((x) => x.used)) {
    if (Date.now() - started > RESET_ALL_BUDGET_MS) {
      pending.push(it.issueKey);
      continue;
    }
    try {
      const loaded = loadedByKey.get(it.issueKey);
      await assertMayReset({ issueKey: loaded.key }, projectKey);
      results.push(await resetOne(loaded));
    } catch (err) {
      results.push({ issueKey: it.issueKey, caseId: it.caseId, reset: false, error: errMsg(err) });
    }
  }
  return { projectKey, items, results, ...(pending.length ? { pending } : {}) };
}
