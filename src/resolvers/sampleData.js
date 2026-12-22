// "Load sample data" installer (Ghostline Audit page). Lets a judge on a fresh Jira site with no
// photos exercise every feature in minutes.
//
// The sample photos ship inside the audit Custom UI bundle (static/audit/public/sample/): Forge
// functions can't read static resources, so the browser fetches each photo and sends it here one
// at a time (invoke payloads are capped at 500 KB). Every call is small and idempotent, so the
// browser can drive the whole install with sequential calls + retries inside the 25 s resolver
// budget. All handlers return `{ error }` instead of throwing (see SAMPLE_RESOLVERS).
import api, { route } from '@forge/api';
// "Reset live samples" (SAMPLE_RESOLVERS below). It imports this file back; it only uses it inside functions.
import { handleSampleResetLive, handleSampleResetAllLive } from './sampleReset.js';
import { kvs, WhereConditions } from '@forge/kvs';
import { writeExemptGrant, deleteExemptGrant } from '../security/exemptGrant.js';
import { getIssue, getState, searchJql, addLabels, removeLabels, adfText } from '../pipeline/jira.js';
import { uploadAttachment, toMeta } from '../pipeline/attachments.js';
import { safe, UserError, userHasPermissions, decodeUpload } from './panel.js';
import { indexClosedIssueWithin } from '../jobs/recurrenceSweep.js';
import { latestLiveVerdict } from '../store/guide.js';
import { visibleIssueKeys } from '../security/access.js';
import { contractorLabel, SAMPLE_CONTRACTORS } from '../pipeline/contractor.js';
import { handleSampleGateStatus, handleSampleEnableGate, handleSampleTryDone, appIdentity, extensionKey } from './sampleGate.js';
import { randomBytes } from 'node:crypto';

export const SAMPLE_LABEL = 'ghostline-sample';
export const SAMPLE_CASE_LABEL_PREFIX = 'ghostline-sample-';
export const EXEMPT_LABEL = 'ghostline-exempt';
export const DEFAULT_SAMPLE_PROJECT = Object.freeze({ key: 'GHST', name: 'Ghostline Sample — Facilities' });

/** Tried in order. Company-managed first (the proof-of-fix validator is easiest to add there). */
export const PROJECT_TEMPLATES = Object.freeze([
  { style: 'company-managed', projectTypeKey: 'software', projectTemplateKey: 'com.pyxis.greenhopper.jira:gh-simplified-kanban-classic' },
  { style: 'team-managed', projectTypeKey: 'software', projectTemplateKey: 'com.pyxis.greenhopper.jira:gh-simplified-agility-kanban' },
  { style: 'business', projectTypeKey: 'business', projectTemplateKey: 'com.atlassian.jira-core-project-templates:jira-core-simplified-task-tracking' },
]);

/**
 * Stay well inside the 25 s resolver budget: a project-from-template POST commonly takes 5-12 s,
 * so never start one later than this after the handler started. The browser calls again with
 * the returned `resume` state when we run out of time (getProject makes that safe).
 */
const START_PROJECT_POST_BEFORE_MS = 8000;
/** While a create POST for a case is in flight, retries wait instead of creating a duplicate. */
const CREATE_LOCK_MS = 40000;
/** Clock slack when matching a work item's Jira `created` time against our own pending create (findCaseIssue). */
const ADOPT_SLACK_MS = 60_000;
const ISSUE_FIELDS = ['summary', 'status', 'labels', 'attachment', 'comment', 'project'];
const PROJECT_KEY_RE = /^[A-Z][A-Z0-9]{1,9}$/;
const ISSUE_KEY_RE = /^[A-Z][A-Z0-9_]*-\d+$/;
const CASE_ID_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;
const PICK_EXISTING_HINT = 'Select an existing project instead (any project where you can create work items).';
const MAX_SUMMARY = 250;
const MAX_TEXT = 4000;

const JSON_HEADERS = { Accept: 'application/json', 'Content-Type': 'application/json' };

// ---------------------------------------------------------------------------------------------
// Pure helpers (exported for tests)
// ---------------------------------------------------------------------------------------------

export function normalizeProjectKey(value) {
  const key = String(value ?? '').trim().toUpperCase();
  if (!PROJECT_KEY_RE.test(key)) {
    throw new UserError('Project keys are 2-10 characters: an uppercase letter followed by letters or digits (e.g. GHST).');
  }
  return key;
}

export function normalizeIssueKey(value) {
  const key = String(value ?? '').trim().toUpperCase();
  if (!ISSUE_KEY_RE.test(key)) throw new UserError("That isn't a work item key.");
  return key;
}

export function normalizeCaseId(value) {
  const id = String(value ?? '').trim().toLowerCase();
  if (!CASE_ID_RE.test(id)) throw new UserError("That isn't one of Ghostline's samples.");
  return id;
}

export const sampleCaseLabel = (caseId) => `${SAMPLE_CASE_LABEL_PREFIX}${normalizeCaseId(caseId)}`;

/** Case id from an issue's labels (null when it isn't a sample issue). */
export function caseIdFromLabels(labels = []) {
  const l = (labels || []).find((x) => typeof x === 'string' && x.startsWith(SAMPLE_CASE_LABEL_PREFIX));
  return l ? l.slice(SAMPLE_CASE_LABEL_PREFIX.length) : null;
}

/** Same text layout as scripts/seed-demo.mjs descriptionText (description + location/asset lines). */
export function sampleDescription(meta = {}, caseId = null) {
  const paras = [];
  if (meta.description) paras.push(String(meta.description).slice(0, MAX_TEXT));
  if (meta.location) paras.push([{ text: 'Location: ', bold: true }, String(meta.location)]);
  if (meta.assetTag) paras.push([{ text: 'Asset tag: ', bold: true }, { text: String(meta.assetTag), code: true }]);
  paras.push(`Ghostline sample data${caseId ? ` (case ${caseId})` : ''}. Safe to delete.`);
  return adfText(paras);
}

/** Picks the issue type to create sample work items with: Task > Bug > Story > any standard type. */
export function pickIssueType(types = []) {
  const usable = (types || []).filter((t) => t && t.id && !t.subtask && (t.hierarchyLevel ?? 0) === 0);
  for (const name of ['Task', 'Bug', 'Story']) {
    const hit = usable.find((t) => String(t.name).toLowerCase() === name.toLowerCase());
    if (hit) return hit;
  }
  return usable[0] ?? null;
}

/** Create-issue request body. */
export function sampleIssueBody({ projectKey, issueTypeId, caseId, meta }) {
  // No ghostline-exempt here: handleSampleClose adds it just around the Done transition, so an
  // unfinished install never leaves an open ticket that bypasses the proof-of-fix gate.
  // The contractor who "did" the work (the audit's per-contractor fix rate reads it): the case's own
  // meta.contractor slug, else the fixed sample assignment.
  const contractor = contractorLabel(meta?.contractor || SAMPLE_CONTRACTORS[caseId]);
  const labels = [SAMPLE_LABEL, sampleCaseLabel(caseId), ...(contractor ? [contractor] : [])];
  const summary = String(meta?.summary || `Ghostline sample ${caseId}`).replace(/\s+/g, ' ').trim().slice(0, MAX_SUMMARY);
  return {
    fields: {
      project: { key: projectKey },
      issuetype: { id: String(issueTypeId) },
      summary,
      description: sampleDescription(meta, caseId),
      labels,
    },
  };
}

/** Compact view of a sample issue for the installer's idempotency check. */
export function summarizeSampleIssue(issue) {
  const f = issue?.fields ?? {};
  const files = (f.attachment ?? []).map((a) => String(a.filename ?? ''));
  const lower = files.map((n) => n.toLowerCase());
  const comments = f.comment?.comments ?? [];
  return {
    issueKey: issue?.key ?? null,
    caseId: caseIdFromLabels(f.labels),
    summary: f.summary ?? '',
    status: f.status?.name ?? null,
    done: f.status?.statusCategory?.key === 'done',
    exempt: (f.labels ?? []).includes(EXEMPT_LABEL),
    attachments: files,
    hasBefore: lower.some((n) => n.startsWith('before')),
    hasAfter: lower.some((n) => n.startsWith('after')),
    commentCount: Number(f.comment?.total ?? comments.length) || 0,
  };
}

export function projectCreateBody({ key, name, leadAccountId, template }) {
  return {
    key,
    name,
    projectTypeKey: template.projectTypeKey,
    projectTemplateKey: template.projectTemplateKey,
    leadAccountId,
    description: 'Ghostline sample data: facilities maintenance work items with before/after repair photos.',
  };
}

// ---------------------------------------------------------------------------------------------
// Jira helpers (user first so the judge is reporter/commenter; app as fallback)
// ---------------------------------------------------------------------------------------------

/** {msg, body} of a Jira error response; body is the parsed JSON (or null). Never throws. */
async function errorInfo(res) {
  let text = '';
  try {
    text = await res.text();
  } catch {
    return { msg: `HTTP ${res.status}`, body: null };
  }
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  if (body && typeof body === 'object') {
    const parts = [...(body.errorMessages ?? []), ...Object.values(body.errors ?? {})].filter(Boolean);
    if (parts.length) return { msg: parts.join('; '), body };
  }
  return { msg: text ? text.slice(0, 300) : `HTTP ${res.status}`, body };
}

export async function errorText(res) {
  return (await errorInfo(res)).msg;
}

/**
 * What to do after a failed project-create POST, from the error's field names (not its text:
 * template/type errors also mention "key"). 'abort' | 'rename' | 'next-template'.
 */
export function classifyProjectCreateError(status, body) {
  const fields = body && typeof body.errors === 'object' && body.errors ? body.errors : {};
  if ([401, 403].includes(status) || fields.projectKey || fields.key) return 'abort';
  if (fields.projectName || fields.name) return 'rename';
  return 'next-template';
}

export const isAuthError = (err) => err && (err.name === 'NeedsAuthenticationError' || /auth|consent/i.test(String(err.message)));

/** Runs the request as the user; on 401/403 (or no user consent) retries as the app. */
async function asUserThenApp(path, init) {
  let res = null;
  try {
    res = await api.asUser().requestJira(path, init);
  } catch (err) {
    if (!isAuthError(err)) throw err;
  }
  if (res && ![401, 403].includes(res.status)) return { res, as: 'user' };
  return { res: await api.asApp().requestJira(path, init), as: 'app' };
}

export async function readJson(res) {
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

async function getProject(key) {
  const res = await api.asUser().requestJira(route`/rest/api/3/project/${key}`, { headers: { Accept: 'application/json' } });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Ghostline couldn't read project ${key} (${await errorText(res)}).`);
  const p = await readJson(res);
  return { id: p?.id ?? null, key: p?.key ?? key, name: p?.name ?? key, style: p?.style ?? null };
}

export async function hasGlobalAdmin() {
  const res = await api.asUser().requestJira(route`/rest/api/3/mypermissions?permissions=${'ADMINISTER'}`, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) return false;
  const body = await res.json();
  return body?.permissions?.ADMINISTER?.havePermission === true;
}

async function issueTypesFor(projectKey) {
  const { res } = await asUserThenApp(route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes?maxResults=${'50'}`, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`Ghostline couldn't read the work types of ${projectKey} (${await errorText(res)}).`);
  const body = (await readJson(res)) ?? {};
  return body.issueTypes ?? body.values ?? [];
}

// Durable case -> issue mapping. JQL search (/search/jql) is eventually consistent and can miss an
// issue created seconds ago, so a retried create would duplicate it; KVS + getIssue are not.
//   sample:<projectKey>:<caseId> -> { issueKey, id, at } | { pending: true, at }
export const sampleMapKey = (projectKey, caseId) => `sample:${projectKey}:${caseId}`;

async function readMapping(projectKey, caseId) {
  try {
    return (await kvs.get(sampleMapKey(projectKey, caseId))) ?? null;
  } catch (err) {
    console.warn('[ghostline] sample mapping read failed:', err?.message);
    return null;
  }
}

async function writeMapping(projectKey, caseId, value) {
  try {
    await kvs.set(sampleMapKey(projectKey, caseId), { ...value, at: Date.now() });
  } catch (err) {
    console.warn('[ghostline] sample mapping write failed:', err?.message);
  }
}

async function dropMapping(projectKey, caseId) {
  await kvs.delete(sampleMapKey(projectKey, caseId)).catch(() => {});
}

/** All mappings of a project: [{caseId, issueKey, ...}]. */
async function listMappings(projectKey) {
  const prefix = `sample:${projectKey}:`;
  const out = [];
  let cursor;
  try {
    for (let page = 0; page < 5; page++) {
      let q = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(100);
      if (cursor) q = q.cursor(cursor);
      const r = await q.getMany();
      for (const it of r?.results ?? []) out.push({ caseId: String(it.key).slice(prefix.length), ...(it.value ?? {}) });
      cursor = r?.nextCursor;
      if (!cursor) break;
    }
  } catch (err) {
    console.warn('[ghostline] sample mapping scan failed:', err?.message);
  }
  return out;
}

/** The mapped issue if it still exists and is still this case's sample issue (strongly consistent). */
async function mappedIssue(projectKey, caseId, mapping) {
  if (!mapping?.issueKey) return null;
  const issue = await getIssue(mapping.issueKey, ISSUE_FIELDS).catch(() => null);
  const labels = issue?.fields?.labels ?? [];
  if (issue && labels.includes(SAMPLE_LABEL) && caseIdFromLabels(labels) === caseId) return issue;
  return null;
}

async function findCaseIssue(projectKey, caseId, mapping = undefined) {
  const map = mapping === undefined ? await readMapping(projectKey, caseId) : mapping;
  const viaMap = await mappedIssue(projectKey, caseId, map);
  if (viaMap) return viaMap;
  if (map?.issueKey) await dropMapping(projectKey, caseId); // deleted or relabelled since
  // Labels are user-editable (anyone can put the case label on a work item), so a label hit is only
  // adopted as this installer's sample when it can be the result of our own create: a pending
  // mapping (a create that timed out or failed before writing its key) and a work item created
  // no earlier than that create started. Anything else is never mapped, so it stays outside the
  // sample steps (loadSampleIssue) and its app-authored uploads.
  if (!map?.pending) return null;
  const jql = `project = "${projectKey}" AND labels = "${sampleCaseLabel(caseId)}" ORDER BY created ASC`;
  const issues = await searchJql(jql, [...ISSUE_FIELDS, 'created'], 5);
  const since = Number(map.at) - ADOPT_SLACK_MS;
  const hit = (issues ?? []).find((it) => it?.key && Number.isFinite(since) && Date.parse(it.fields?.created) >= since) ?? null;
  if (!hit) return null;
  await writeMapping(projectKey, caseId, { issueKey: hit.key, id: hit.id ?? null });
  return hit;
}

/** Loads a sample issue and checks the user may perform `permission` on it. */
export async function loadSampleIssue(issueKey, permission) {
  const key = normalizeIssueKey(issueKey);
  const issue = await getIssue(key, ['labels', 'status', 'attachment', 'comment', 'project']);
  const labels = issue?.fields?.labels ?? [];
  if (!issue || !labels.includes(SAMPLE_LABEL)) {
    throw new UserError(`${key} is not a Ghostline sample work item.`);
  }
  // Labels are user-editable, so they prove nothing (security review): the work item must also be the
  // one this installer recorded for its case in KVS (sample:<project>:<caseId>), which only the app writes.
  const caseId = caseIdFromLabels(labels);
  const projectKey = issue.fields?.project?.key ?? key.split('-')[0];
  const mapping = caseId ? await readMapping(projectKey, caseId) : null;
  if (!mapping?.issueKey || String(mapping.issueKey).toUpperCase() !== String(issue.key ?? key).toUpperCase()) {
    throw new UserError(`${key} is not a Ghostline sample work item.`);
  }
  if (!(await userHasPermissions({ issueKey: key }, [permission]))) {
    throw new UserError(`You don't have permission to change ${key}.`);
  }
  return issue;
}

async function encodeMultipart(filename, buffer, mimeType) {
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(buffer)], { type: mimeType }), filename);
  const encoded = new Response(form);
  const contentType = encoded.headers.get('content-type');
  if (!contentType) throw new Error("Ghostline couldn't prepare the photo for upload. Try again.");
  return { contentType, body: await encoded.arrayBuffer() };
}

async function uploadAsUser(issueKey, filename, buffer, mimeType) {
  const { contentType, body } = await encodeMultipart(filename, buffer, mimeType);
  const { res } = await asUserThenApp(route`/rest/api/3/issue/${issueKey}/attachments`, {
    method: 'POST',
    headers: { 'X-Atlassian-Token': 'no-check', 'Content-Type': contentType, Accept: 'application/json' },
    body,
  });
  if (!res.ok) throw new Error(`Jira didn't accept the photo on ${issueKey} (${await errorText(res)}).`);
  const json = await res.json();
  const created = Array.isArray(json) ? json[0] : json;
  if (!created?.id) throw new Error(`Jira accepted the photo on ${issueKey} but didn't say where it is. Check the work item's attachments before trying again.`);
  return toMeta(created);
}

// ---------------------------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------------------------

/** {projectKey?, name?} -> {project:{key,name,id,style}, created:boolean} */
export async function handleSampleCreateProject(req) {
  const key = normalizeProjectKey(req?.payload?.projectKey || DEFAULT_SAMPLE_PROJECT.key);
  const name = String(req?.payload?.name || DEFAULT_SAMPLE_PROJECT.name).trim().slice(0, 80) || DEFAULT_SAMPLE_PROJECT.name;
  const leadAccountId = req?.context?.accountId;
  if (!leadAccountId) throw new UserError("Ghostline couldn't tell who you are in Jira. Reload the page and try again.");

  const started = Date.now();
  const existing = await getProject(key).catch(() => null);
  if (existing) return { project: existing, created: Boolean(req?.payload?.resume) };

  if (!(await hasGlobalAdmin())) {
    throw new UserError(`Creating project ${key} needs Jira administrator rights. ${PICK_EXISTING_HINT}`);
  }

  // `resume` comes back from an earlier call that ran out of time: continue where it stopped.
  const resume = req?.payload?.resume && typeof req.payload.resume === 'object' ? req.payload.resume : {};
  const errors = Array.isArray(resume.errors) ? resume.errors.map(String).slice(0, 6) : [];
  let projectName = typeof resume.projectName === 'string' && resume.projectName ? resume.projectName.slice(0, 80) : name;
  let templateIndex = Math.max(0, Math.min(PROJECT_TEMPLATES.length, Number(resume.templateIndex) || 0));
  let attempt = Math.max(0, Math.min(1, Number(resume.attempt) || 0));
  const outOfTime = () => Date.now() - started > START_PROJECT_POST_BEFORE_MS;

  while (templateIndex < PROJECT_TEMPLATES.length) {
    if (outOfTime()) {
      // A POST may have finished just now; otherwise hand the state back so the browser calls again.
      const late = await getProject(key).catch(() => null);
      if (late) return { project: late, created: true };
      return { pending: true, resume: { templateIndex, attempt, projectName, errors } };
    }
    const template = PROJECT_TEMPLATES[templateIndex];
    const { res } = await asUserThenApp(route`/rest/api/3/project`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(projectCreateBody({ key, name: projectName, leadAccountId, template })),
    });
    if (res.ok) {
      const body = (await readJson(res)) ?? {};
      return { project: { key: body.key || key, id: body.id ?? null, name: projectName, style: template.style }, created: true };
    }
    const { msg, body } = await errorInfo(res);
    const action = classifyProjectCreateError(res.status, body);
    if (action === 'abort') {
      // "Key in use" can be our own earlier POST that timed out after Jira created the project.
      const late = await getProject(key).catch(() => null);
      if (late) return { project: late, created: true };
      throw new UserError(`Jira didn't create project ${key} (${msg}). ${PICK_EXISTING_HINT}`);
    }
    if (action === 'rename' && attempt === 0) {
      // Another project already uses the name: retry once with the key appended.
      projectName = `${name} (${key})`.slice(0, 80);
      attempt = 1;
      continue;
    }
    // Template / project type not available here (or anything else): try the next template.
    errors.push(`${template.style}: ${msg}`);
    templateIndex += 1;
    attempt = 0;
  }
  // It may have been created by a timed-out attempt.
  const late = await getProject(key).catch(() => null);
  if (late) return { project: late, created: true };
  throw new UserError(`Jira didn't create project ${key}: ${errors.join('; ') || 'timed out'}. ${PICK_EXISTING_HINT}`);
}

/** {projectKey, indexOnly?} -> {projectKey, exists, project, issues:[summarizeSampleIssue], liveVerdict?:{issueKey, verdict, at}|null} (liveVerdict unless indexOnly) */
export async function handleSampleStatus(req) {
  const key = normalizeProjectKey(req?.payload?.projectKey);
  const project = await getProject(key).catch(() => null);
  if (!project) return { projectKey: key, exists: false, project: null, issues: [] };
  if (!(await userHasPermissions({ projectKey: key }, ['BROWSE_PROJECTS']))) {
    throw new UserError(`Project ${key} wasn't found, or you don't have access to it.`);
  }
  // indexOnly: what the search index (and so the audit) sees right now, without the KVS top-up.
  const indexOnly = req?.payload?.indexOnly === true;
  const [found, mappings, liveVerdict] = await Promise.all([
    searchJql(`project = "${key}" AND labels = ${SAMPLE_LABEL} ORDER BY created ASC`, ISSUE_FIELDS, 200),
    indexOnly ? [] : listMappings(key),
    // The guide's "Verify a fix live": the newest verdict a live check gave in this project (src/store/guide.js).
    indexOnly ? null : latestLiveVerdict(key),
  ]);
  // The search index lags: read every mapped (installer-created) issue directly, so a just-created
  // or just-closed sample is never re-planned as missing / still open.
  const fresh = await Promise.all(
    mappings.filter((mp) => mp.issueKey).map((mp) => mappedIssue(key, mp.caseId, mp)),
  );
  const byKey = new Map();
  for (const it of found ?? []) if (it?.key) byKey.set(it.key, it);
  for (const it of fresh) if (it?.key) byKey.set(it.key, it);
  // Searched and read as the app: only the work items this person can see (issue security).
  const visible = await visibleIssueKeys([...byKey.keys(), ...(liveVerdict?.issueKey ? [liveVerdict.issueKey] : [])]);
  for (const k of [...byKey.keys()]) if (!visible.has(String(k).toUpperCase())) byKey.delete(k);
  const shownVerdict = liveVerdict?.issueKey && visible.has(String(liveVerdict.issueKey).toUpperCase()) ? liveVerdict : null;
  const issues = [...byKey.values()].sort((a, b) => Number(a.id ?? 0) - Number(b.id ?? 0) || String(a.key).localeCompare(String(b.key), undefined, { numeric: true }));
  const summaries = issues.map(summarizeSampleIssue);
  if (!indexOnly) {
    // The guide's "See the gate block a fake fix" skips an open sample Ghostline already passed (or a reviewer approved).
    await Promise.all(
      summaries
        .filter((s) => String(s.caseId || '').startsWith('live-') && !s.done && s.issueKey)
        .map(async (s) => {
          const ghost = await Promise.resolve().then(() => getState(s.issueKey)).catch(() => null);
          s.ghostStatus = ghost?.status ?? null;
        }),
    );
  }
  const out = { projectKey: key, exists: true, project, issues: summaries };
  return indexOnly ? out : { ...out, liveVerdict: shownVerdict };
}

/** The `jira:issuePanel` module in manifest.yml, titled "Ghostline proof of fix". */
export const PANEL_MODULE_KEY = 'ghostline-panel';

/**
 * Puts the Ghostline proof of fix panel on a sample work item up front (#479).
 *
 * Jira shows an app's issue panel on a work item only after someone picks it from the work item's app buttons,
 * and records that choice as an issue property: the panel's extension key, holding `[{ added, id, collapsed }]`
 * (read off a real site, where opened sample work items carry it and unopened ones carry nothing; a work item
 * given the property over REST showed the panel at once, one without it did not). Only the
 * panel starts the before-photo read, so on a fresh site a person who opens a sample work item and doesn't
 * find that button sees no panel and waits on a read that never starts. Writing the same property when the
 * sample work item is created puts the panel there from the first open.
 *
 * Best effort: without the app's identity, or if Jira refuses, the panel is added by hand as before.
 * @returns {Promise<boolean>} whether the property was written
 */
export async function pinSamplePanel(issueKey, { ident, now = Date.now() } = {}) {
  try {
    // Inside the try: nothing here may fail the create that has just succeeded.
    const who = ident === undefined ? appIdentity() : ident;
    if (!who) return false;
    // The key holds ":" and "/", which Forge's route() refuses in a path parameter, so it goes in encoded.
    const prop = encodeURIComponent(extensionKey(who, PANEL_MODULE_KEY));
    const value = [{ added: now, id: randomBytes(4).toString('hex'), collapsed: false }];
    const { res } = await asUserThenApp(route`/rest/api/3/issue/${issueKey}/properties/${prop}`, {
      method: 'PUT',
      headers: JSON_HEADERS,
      body: JSON.stringify(value),
    });
    if (!res.ok) console.warn(`[ghostline] sample: the panel was not added to ${issueKey} (HTTP ${res.status})`);
    return res.ok;
  } catch (err) {
    console.warn(`[ghostline] sample: the panel was not added to ${issueKey} (${err?.message || err})`);
    return false;
  }
}

/** {projectKey, caseId, kind:'history'|'live', meta} -> {issueKey, created} */
export async function handleSampleCreateIssue(req) {
  const p = req?.payload ?? {};
  const projectKey = normalizeProjectKey(p.projectKey);
  const caseId = normalizeCaseId(p.caseId);
  const kind = p.kind === 'history' ? 'history' : 'live';
  if (!p.meta || typeof p.meta !== 'object' || !p.meta.summary) throw new UserError("That sample has no title, so it can't be created. Load sample data again.");
  if (!(await userHasPermissions({ projectKey }, ['BROWSE_PROJECTS', 'CREATE_ISSUES']))) {
    throw new UserError(`You can't create work items in ${projectKey}. ${PICK_EXISTING_HINT}`);
  }

  const mapping = await readMapping(projectKey, caseId);
  const existing = await findCaseIssue(projectKey, caseId, mapping);
  if (existing) return { issueKey: existing.key, created: false, status: summarizeSampleIssue(existing) };
  if (mapping?.pending && Date.now() - Number(mapping.at || 0) < CREATE_LOCK_MS) {
    // An earlier call (the one the browser gave up on) may still be creating it. Don't race it.
    throw new UserError(`The sample work item for ${caseId} is still being created. Temporarily busy, retrying.`);
  }

  const type = pickIssueType(await issueTypesFor(projectKey));
  if (!type) throw new UserError(`${projectKey} has no standard work type (e.g. Task) to create sample work items with.`);

  const body = sampleIssueBody({ projectKey, issueTypeId: type.id, caseId, kind, meta: p.meta });
  await writeMapping(projectKey, caseId, { pending: true });
  let res;
  try {
    ({ res } = await asUserThenApp(route`/rest/api/3/issue`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) }));
  } catch (err) {
    await dropMapping(projectKey, caseId);
    throw err;
  }
  if (!res.ok) {
    await dropMapping(projectKey, caseId);
    const msg = await errorText(res);
    // Never create an unlabelled issue: without its labels it can't be found again (every retry
    // would make another orphan) and the other sample steps reject it.
    if (res.status === 400 && /label/i.test(msg)) {
      throw new UserError(
        `${projectKey} doesn't let you set Labels when creating a ${type.name} (${msg}). Add the Labels field to the project's create and edit screens, or ${PICK_EXISTING_HINT.charAt(0).toLowerCase()}${PICK_EXISTING_HINT.slice(1)}`,
      );
    }
    throw new Error(`Jira didn't create the sample work item (${msg}).`);
  }
  const created = (await readJson(res)) ?? {};
  if (!created.key) throw new Error("Jira created the work item but didn't say which one. Look in the project before trying again.");
  await writeMapping(projectKey, caseId, { issueKey: created.key, id: created.id ?? null });
  await pinSamplePanel(created.key);
  return { issueKey: created.key, created: true, issueType: type.name };
}

/** {issueKey, filename, base64, mimeType, asTechnician?} -> {attachment, uploaded} */
export async function handleSampleAttach(req) {
  const p = req?.payload ?? {};
  const issue = await loadSampleIssue(p.issueKey, 'CREATE_ATTACHMENTS');
  const filename = String(p.filename || '').replace(/[\\/:*?"<>|\r\n]+/g, '_').slice(0, 120);
  if (!/\.(jpe?g|png|webp)$/i.test(filename)) throw new UserError('Sample photos must be JPEG, PNG or WebP files.');
  const existing = (issue.fields?.attachment ?? []).find((a) => String(a.filename).toLowerCase() === filename.toLowerCase());
  if (existing) return { attachment: toMeta(existing), uploaded: false };
  const buffer = decodeUpload(p.base64, p.mimeType || 'image/jpeg');
  const mimeType = p.mimeType || 'image/jpeg';
  // asTechnician: the app uploads it, so the after photo has a different author than the before.
  const attachment = p.asTechnician
    ? await uploadAttachment(issue.key, filename, buffer, mimeType)
    : await uploadAsUser(issue.key, filename, buffer, mimeType);
  return { attachment, uploaded: true };
}

/**
 * {issueKey, text} -> {commentId, added}. Posted as the user only: verification ignores
 * app-authored comments (src/jobs/verify.js pickResolutionComment), so an app fallback would
 * post a claim Ghostline never reads, and the dedup below would then block the real one.
 */
export async function handleSampleComment(req) {
  const p = req?.payload ?? {};
  const issue = await loadSampleIssue(p.issueKey, 'ADD_COMMENTS');
  const text = String(p.text ?? '').trim().slice(0, MAX_TEXT);
  if (!text) throw new UserError("The comment has no text, so it wasn't posted.");
  const me = req?.context?.accountId ?? null;
  const needle = JSON.stringify(text).slice(1, -1);
  const already = (issue.fields?.comment?.comments ?? []).find(
    (c) =>
      c?.author?.accountType !== 'app' &&
      (!me || !c?.author?.accountId || c.author.accountId === me) &&
      JSON.stringify(c.body ?? '').includes(needle),
  );
  if (already) return { commentId: already.id ?? null, added: false };
  const body = JSON.stringify({ body: adfText([text]) });
  const hint = (why = '') =>
    `Ghostline couldn't post the resolution comment on ${issue.key} as you${why ? ` (${why})` : ''}. Grant Ghostline access when Jira asks, and check you have the Add comments permission.`;
  let res;
  try {
    res = await api.asUser().requestJira(route`/rest/api/3/issue/${issue.key}/comment`, { method: 'POST', headers: JSON_HEADERS, body });
  } catch (err) {
    if (isAuthError(err)) throw new UserError(hint());
    throw err;
  }
  if (!res.ok) {
    const msg = await errorText(res);
    if ([401, 403].includes(res.status)) throw new UserError(hint(msg));
    throw new Error(`Jira didn't post the resolution comment on ${issue.key} (${msg}).`);
  }
  const json = (await readJson(res)) ?? {};
  return { commentId: json.id ?? null, added: true, as: 'user' };
}

export const NO_RESOLUTION_WARNING =
  "Closed, but Jira did not set a resolution, so the audit (which only counts resolved work items) won't see it. Use the Ghostline sample project, or add a resolution to this workflow's Done transition.";

/** Time sampleClose spends hashing the closed sample's photos (resolver budget 25 s). */
const SAMPLE_INDEX_MS = 8 * 1000;

/** Done transition (with its screen fields) as `who` (api.asApp() / api.asUser()). */
async function doneTransition(who, issueKey) {
  const res = await who.requestJira(route`/rest/api/3/issue/${issueKey}/transitions?expand=${'transitions.fields'}`, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) return { error: `Jira didn't list its transitions (${await errorText(res)})` };
  const { transitions = [] } = (await readJson(res)) ?? {};
  const done = transitions.find((t) => t?.to?.statusCategory?.key === 'done');
  return done ? { transition: done } : { error: 'its workflow has no transition to Done from this status' };
}

/** Resolution to send with the transition when its screen has the field (prefers "Done"). */
export function resolutionFieldFor(transition) {
  const field = transition?.fields?.resolution;
  if (!field) return null;
  const allowed = Array.isArray(field.allowedValues) ? field.allowedValues : [];
  const pick =
    allowed.find((v) => String(v?.name).toLowerCase() === 'done') ||
    allowed.find((v) => /fixed|resolved|complete/i.test(String(v?.name))) ||
    allowed[0];
  if (pick?.id) return { id: String(pick.id) };
  return { name: pick?.name || 'Done' };
}

export async function transitionWithResolution(who, issueKey) {
  try {
    const { transition, error } = await doneTransition(who, issueKey);
    if (!transition) return { ok: false, error };
    const resolution = resolutionFieldFor(transition);
    const post = await who.requestJira(route`/rest/api/3/issue/${issueKey}/transitions`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ transition: { id: transition.id }, ...(resolution ? { fields: { resolution } } : {}) }),
    });
    return post.ok ? { ok: true } : { ok: false, error: await errorText(post) };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}

/** Warning when a Done sample has no resolution date (the audit's JQL is `resolved >= -Nd`). */
async function resolutionWarning(issueKey) {
  const issue = await getIssue(issueKey, ['resolution', 'resolutiondate']).catch(() => null);
  if (!issue) return null;
  return issue.fields?.resolutiondate ? null : NO_RESOLUTION_WARNING;
}

/**
 * {issueKey} -> {ok, alreadyDone?, warning?}. Moves a history sample to Done (setting a resolution
 * when the transition screen has one). `ghostline-exempt` is added just for the transition so the
 * proof-of-fix gate (sampleEnableGate adds it to the sample project's workflow) lets it through, and
 * removed right after so the audit sees an ordinary closed ticket.
 */
export async function handleSampleClose(req) {
  const issue = await loadSampleIssue(req?.payload?.issueKey, 'TRANSITION_ISSUES');
  const key = issue.key;
  const labels = issue.fields?.labels ?? [];
  // Closing goes past the proof-of-fix gate, so it needs project-admin rights (security review) and
  // never applies to a work item Ghostline has already judged (a real fix awaiting proof). A Jira admin
  // counts too, as for sample reset: the project the loader creates has its installing admin as lead but
  // in no project role, so they don't have Administer Projects on it (#464).
  if (!(await userHasPermissions({ issueKey: key }, ['ADMINISTER_PROJECTS'])) && !(await hasGlobalAdmin().catch(() => false))) {
    throw new UserError(`Closing sample work items needs the Administer Projects permission on ${key.split('-')[0]}.`);
  }
  const ghost = await Promise.resolve().then(() => getState(key)).catch(() => null);
  if (ghost?.verdict) throw new UserError(`${key} already has a Ghostline verdict, so the sample installer will not close it.`);
  if (issue.fields?.status?.statusCategory?.key === 'done') {
    if (labels.includes(EXEMPT_LABEL)) await removeLabels(key, [EXEMPT_LABEL]);
    if (issue.id) await deleteExemptGrant(issue.id).catch(() => {});
    await indexClosedIssueWithin(SAMPLE_INDEX_MS, { issueKey: key }); // no-op once indexed
    const warning = await resolutionWarning(key);
    return { ok: true, alreadyDone: true, ...(warning ? { warning } : {}) };
  }
  // The app adds the label as its own account, which the gate honours only with the app's own record (#490).
  const grantAt = new Date().toISOString(); // before the label add, so its history entry is never older than the record
  if (!labels.includes(EXEMPT_LABEL)) await addLabels(key, [EXEMPT_LABEL]);
  // Written only once the label is on; without the app's account id no record is made and the gate blocks.
  if (issue.id) await writeExemptGrant(issue.id, grantAt);
  let result;
  try {
    result = await transitionWithResolution(api.asApp(), key);
    if (!result.ok) {
      const asUser = await transitionWithResolution(api.asUser(), key);
      result = asUser.ok ? asUser : { ok: false, error: result.error || asUser.error };
    }
  } finally {
    // Never leave the escape hatch on: the audit and gate should treat it as an ordinary ticket.
    await removeLabels(key, [EXEMPT_LABEL]).catch((err) => console.warn(`[ghostline] could not remove ${EXEMPT_LABEL} from ${key}:`, err?.message));
    if (issue.id) await deleteExemptGrant(issue.id).catch(() => {});
  }
  if (!result?.ok) throw new UserError(`Ghostline couldn't move ${key} to Done: ${result?.error || 'Jira gave no reason'}.`);
  // The app closed it, so the issue-updated trigger never sees it (ignoreSelf): hash its photos into
  // the photo index here so a live sample's BEFORE photo is recognised as a recurrence of it.
  await indexClosedIssueWithin(SAMPLE_INDEX_MS, { issueKey: key });
  const warning = await resolutionWarning(key);
  return warning ? { ok: true, warning } : { ok: true };
}

/** Resolver function name -> handler. Registered on the audit resolver (src/resolvers/audit.js). */
export const SAMPLE_RESOLVERS = Object.freeze({
  // Put used live samples back to before-only so the demo can run again (src/resolvers/sampleReset.js).
  sampleResetLive: safe('sampleResetLive', handleSampleResetLive),
  sampleResetAllLive: safe('sampleResetAllLive', handleSampleResetAllLive),
  sampleCreateProject: safe('sampleCreateProject', handleSampleCreateProject),
  sampleStatus: safe('sampleStatus', handleSampleStatus),
  sampleCreateIssue: safe('sampleCreateIssue', handleSampleCreateIssue),
  sampleAttach: safe('sampleAttach', handleSampleAttach),
  sampleComment: safe('sampleComment', handleSampleComment),
  sampleClose: safe('sampleClose', handleSampleClose),
  // The Done gate on the sample project (src/resolvers/sampleGate.js).
  sampleGateStatus: safe('sampleGateStatus', handleSampleGateStatus),
  sampleEnableGate: safe('sampleEnableGate', handleSampleEnableGate),
  sampleTryDone: safe('sampleTryDone', handleSampleTryDone),
});
