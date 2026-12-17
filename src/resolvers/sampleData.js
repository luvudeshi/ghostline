// "Load sample data" installer (Ghostline Audit page). Lets a judge on a fresh Jira site with no
// photos exercise every feature in minutes.
//
// The sample photos ship inside the audit Custom UI bundle (static/audit/public/sample/): Forge
// functions can't read static resources, so the browser fetches each photo and sends it here one
// at a time (invoke payloads are capped at 500 KB). Every call is small and idempotent, so the
// browser can drive the whole install with sequential calls + retries inside the 25 s resolver
// budget. All handlers return `{ error }` instead of throwing (see SAMPLE_RESOLVERS).
import api, { route } from '@forge/api';
import {
  getIssue,
  searchJql,
  addLabels,
  removeLabels,
  addComment,
  transitionToDone,
  adfText,
} from '../pipeline/jira.js';
import { uploadAttachment, toMeta } from '../pipeline/attachments.js';
import { safe, UserError, userHasPermissions, decodeUpload } from './panel.js';

export const SAMPLE_LABEL = 'ghostline-sample';
export const SAMPLE_CASE_LABEL_PREFIX = 'ghostline-sample-';
export const EXEMPT_LABEL = 'ghostline-exempt';
export const DEFAULT_SAMPLE_PROJECT = Object.freeze({ key: 'GHST', name: 'Ghostline Demo — Facilities' });

/** Tried in order. Company-managed first (the proof-of-fix validator is easiest to add there). */
export const PROJECT_TEMPLATES = Object.freeze([
  { style: 'company-managed', projectTypeKey: 'software', projectTemplateKey: 'com.pyxis.greenhopper.jira:gh-simplified-kanban-classic' },
  { style: 'team-managed', projectTypeKey: 'software', projectTemplateKey: 'com.pyxis.greenhopper.jira:gh-simplified-agility-kanban' },
  { style: 'business', projectTypeKey: 'business', projectTemplateKey: 'com.atlassian.jira-core-project-templates:jira-core-simplified-task-tracking' },
]);

/** Stay well inside the 25 s resolver budget when trying several templates. */
const CREATE_PROJECT_BUDGET_MS = 17000;
const PROJECT_KEY_RE = /^[A-Z][A-Z0-9]{1,9}$/;
const ISSUE_KEY_RE = /^[A-Z][A-Z0-9_]*-\d+$/;
const CASE_ID_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;
const PICK_EXISTING_HINT = 'Pick an existing project instead (any project where you can create work items).';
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
  if (!ISSUE_KEY_RE.test(key)) throw new UserError('Invalid work item key.');
  return key;
}

export function normalizeCaseId(value) {
  const id = String(value ?? '').trim().toLowerCase();
  if (!CASE_ID_RE.test(id)) throw new UserError('Invalid sample case id.');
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
export function sampleIssueBody({ projectKey, issueTypeId, caseId, kind, meta }) {
  const labels = [SAMPLE_LABEL, sampleCaseLabel(caseId)];
  if (kind === 'history') labels.push(EXEMPT_LABEL);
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

async function errorText(res) {
  try {
    const text = await res.text();
    try {
      const body = JSON.parse(text);
      const parts = [...(body.errorMessages ?? []), ...Object.values(body.errors ?? {})].filter(Boolean);
      if (parts.length) return parts.join('; ');
    } catch {
      /* not JSON */
    }
    return text ? text.slice(0, 300) : `HTTP ${res.status}`;
  } catch {
    return `HTTP ${res.status}`;
  }
}

const isAuthError = (err) => err && (err.name === 'NeedsAuthenticationError' || /auth|consent/i.test(String(err.message)));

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

async function readJson(res) {
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

async function getProject(key) {
  const res = await api.asUser().requestJira(route`/rest/api/3/project/${key}`, { headers: { Accept: 'application/json' } });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Could not read project ${key}: ${await errorText(res)}`);
  const p = await readJson(res);
  return { id: p?.id ?? null, key: p?.key ?? key, name: p?.name ?? key, style: p?.style ?? null };
}

async function hasGlobalAdmin() {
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
  if (!res.ok) throw new Error(`Could not read work types for ${projectKey}: ${await errorText(res)}`);
  const body = (await readJson(res)) ?? {};
  return body.issueTypes ?? body.values ?? [];
}

async function findCaseIssue(projectKey, caseId) {
  const jql = `project = "${projectKey}" AND labels = "${sampleCaseLabel(caseId)}" ORDER BY created ASC`;
  const issues = await searchJql(jql, ['summary', 'status', 'labels', 'attachment', 'comment'], 5);
  return issues?.[0] ?? null;
}

/** Loads a sample issue and checks the user may perform `permission` on it. */
async function loadSampleIssue(issueKey, permission) {
  const key = normalizeIssueKey(issueKey);
  const issue = await getIssue(key, ['labels', 'status', 'attachment', 'comment', 'project']);
  if (!issue || !(issue.fields?.labels ?? []).includes(SAMPLE_LABEL)) {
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
  if (!contentType) throw new Error('Unable to build multipart body');
  return { contentType, body: await encoded.arrayBuffer() };
}

async function uploadAsUser(issueKey, filename, buffer, mimeType) {
  const { contentType, body } = await encodeMultipart(filename, buffer, mimeType);
  const { res } = await asUserThenApp(route`/rest/api/3/issue/${issueKey}/attachments`, {
    method: 'POST',
    headers: { 'X-Atlassian-Token': 'no-check', 'Content-Type': contentType, Accept: 'application/json' },
    body,
  });
  if (!res.ok) throw new Error(`Upload to ${issueKey} failed: ${await errorText(res)}`);
  const json = await res.json();
  const created = Array.isArray(json) ? json[0] : json;
  if (!created?.id) throw new Error(`Jira accepted the upload to ${issueKey} but returned no attachment id`);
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
  if (!leadAccountId) throw new UserError('Could not identify you in Jira. Reload the page and try again.');

  const existing = await getProject(key).catch(() => null);
  if (existing) return { project: existing, created: false };

  if (!(await hasGlobalAdmin())) {
    throw new UserError(`Creating project ${key} needs Jira administrator rights. ${PICK_EXISTING_HINT}`);
  }

  const started = Date.now();
  const errors = [];
  let projectName = name;
  for (const template of PROJECT_TEMPLATES) {
    if (Date.now() - started > CREATE_PROJECT_BUDGET_MS) break;
    for (let attempt = 0; attempt < 2; attempt++) {
      const { res } = await asUserThenApp(route`/rest/api/3/project`, {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify(projectCreateBody({ key, name: projectName, leadAccountId, template })),
      });
      if (res.ok) {
        const body = (await readJson(res)) ?? {};
        return { project: { key: body.key || key, id: body.id ?? null, name: projectName, style: template.style }, created: true };
      }
      const msg = await errorText(res);
      // Another project already uses the name: retry once with the key appended.
      if (attempt === 0 && /name/i.test(msg) && /exist|already|in use/i.test(msg)) {
        projectName = `${name} (${key})`.slice(0, 80);
        continue;
      }
      errors.push(`${template.style}: ${msg}`);
      // A key clash or permission problem won't be fixed by another template.
      if ([401, 403].includes(res.status) || /key/i.test(msg)) {
        throw new UserError(`Could not create project ${key} (${msg}). ${PICK_EXISTING_HINT}`);
      }
      break;
    }
  }
  // It may have been created by a timed-out attempt.
  const late = await getProject(key).catch(() => null);
  if (late) return { project: late, created: true };
  throw new UserError(`Could not create project ${key}: ${errors.join(' | ') || 'timed out'}. ${PICK_EXISTING_HINT}`);
}

/** {projectKey} -> {projectKey, exists, project, issues:[summarizeSampleIssue]} */
export async function handleSampleStatus(req) {
  const key = normalizeProjectKey(req?.payload?.projectKey);
  const project = await getProject(key).catch(() => null);
  if (!project) return { projectKey: key, exists: false, project: null, issues: [] };
  if (!(await userHasPermissions({ projectKey: key }, ['BROWSE_PROJECTS']))) {
    throw new UserError(`Project ${key} was not found or you do not have access to it.`);
  }
  const issues = await searchJql(
    `project = "${key}" AND labels = ${SAMPLE_LABEL} ORDER BY created ASC`,
    ['summary', 'status', 'labels', 'attachment', 'comment'],
    200,
  );
  return { projectKey: key, exists: true, project, issues: (issues ?? []).map(summarizeSampleIssue) };
}

/** {projectKey, caseId, kind:'history'|'live', meta} -> {issueKey, created} */
export async function handleSampleCreateIssue(req) {
  const p = req?.payload ?? {};
  const projectKey = normalizeProjectKey(p.projectKey);
  const caseId = normalizeCaseId(p.caseId);
  const kind = p.kind === 'history' ? 'history' : 'live';
  if (!p.meta || typeof p.meta !== 'object' || !p.meta.summary) throw new UserError('Sample case meta.summary is required.');
  if (!(await userHasPermissions({ projectKey }, ['BROWSE_PROJECTS', 'CREATE_ISSUES']))) {
    throw new UserError(`You can't create work items in ${projectKey}. ${PICK_EXISTING_HINT}`);
  }

  const existing = await findCaseIssue(projectKey, caseId);
  if (existing) return { issueKey: existing.key, created: false, status: summarizeSampleIssue(existing) };

  const type = pickIssueType(await issueTypesFor(projectKey));
  if (!type) throw new UserError(`${projectKey} has no standard work type (e.g. Task) to create sample work items with.`);

  const body = sampleIssueBody({ projectKey, issueTypeId: type.id, caseId, kind, meta: p.meta });
  let { res } = await asUserThenApp(route`/rest/api/3/issue`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) });
  let labelsLater = false;
  if (res.status === 400) {
    const msg = await errorText(res);
    if (!/label/i.test(msg)) throw new Error(`Could not create the sample work item: ${msg}`);
    // Labels aren't on this project's create screen: create without, then add them via edit.
    const { labels, ...fields } = body.fields;
    ({ res } = await asUserThenApp(route`/rest/api/3/issue`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ fields }) }));
    labelsLater = labels;
  }
  if (!res.ok) throw new Error(`Could not create the sample work item: ${await errorText(res)}`);
  const created = (await readJson(res)) ?? {};
  if (!created.key) throw new Error('Jira created the work item but returned no key.');
  if (labelsLater) await addLabels(created.key, labelsLater);
  return { issueKey: created.key, created: true, issueType: type.name };
}

/** {issueKey, filename, base64, mimeType, asTechnician?} -> {attachment, uploaded} */
export async function handleSampleAttach(req) {
  const p = req?.payload ?? {};
  const issue = await loadSampleIssue(p.issueKey, 'CREATE_ATTACHMENTS');
  const filename = String(p.filename || '').replace(/[\\/:*?"<>|\r\n]+/g, '_').slice(0, 120);
  if (!/\.(jpe?g|png|webp)$/i.test(filename)) throw new UserError('filename must end in .jpg, .png or .webp.');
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

/** {issueKey, text} -> {commentId, added}. Posted as the user: Ghostline ignores app-authored claims. */
export async function handleSampleComment(req) {
  const p = req?.payload ?? {};
  const issue = await loadSampleIssue(p.issueKey, 'ADD_COMMENTS');
  const text = String(p.text ?? '').trim().slice(0, MAX_TEXT);
  if (!text) throw new UserError('Comment text is required.');
  const already = (issue.fields?.comment?.comments ?? []).find((c) => JSON.stringify(c.body ?? '').includes(JSON.stringify(text).slice(1, -1)));
  if (already) return { commentId: already.id ?? null, added: false };
  const body = JSON.stringify({ body: adfText([text]) });
  const { res, as } = await asUserThenApp(route`/rest/api/3/issue/${issue.key}/comment`, { method: 'POST', headers: JSON_HEADERS, body });
  if (!res.ok) {
    // last resort: the shared helper (app)
    const r = await addComment(issue.key, adfText([text]));
    return { commentId: r?.id ?? null, added: true, as: 'app' };
  }
  const json = (await readJson(res)) ?? {};
  return { commentId: json.id ?? null, added: true, as };
}

/**
 * {issueKey} -> {ok, alreadyDone?}. Moves a history sample to Done. Sample history items carry
 * `ghostline-exempt` so the proof-of-fix gate (if installed on the workflow) lets them through;
 * the label is removed afterwards so the audit sees an ordinary closed ticket.
 */
export async function handleSampleClose(req) {
  const issue = await loadSampleIssue(req?.payload?.issueKey, 'TRANSITION_ISSUES');
  const key = issue.key;
  const labels = issue.fields?.labels ?? [];
  if (issue.fields?.status?.statusCategory?.key === 'done') {
    if (labels.includes(EXEMPT_LABEL)) await removeLabels(key, [EXEMPT_LABEL]);
    return { ok: true, alreadyDone: true };
  }
  if (!labels.includes(EXEMPT_LABEL)) await addLabels(key, [EXEMPT_LABEL]);
  let result;
  try {
    result = await transitionToDone(key);
    if (!result.ok) result = await transitionAsUser(key, result.error);
  } finally {
    // Never leave the escape hatch on: the audit and gate should treat it as an ordinary ticket.
    await removeLabels(key, [EXEMPT_LABEL]).catch((err) => console.warn(`[ghostline] could not remove ${EXEMPT_LABEL} from ${key}:`, err?.message));
  }
  if (!result?.ok) throw new UserError(`Could not move ${key} to Done: ${result?.error || 'unknown error'}`);
  return { ok: true };
}

async function transitionAsUser(issueKey, previousError) {
  try {
    const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/transitions`, { headers: { Accept: 'application/json' } });
    if (!res.ok) return { ok: false, error: previousError || (await errorText(res)) };
    const { transitions = [] } = (await readJson(res)) ?? {};
    const done = transitions.find((t) => t?.to?.statusCategory?.key === 'done');
    if (!done) return { ok: false, error: previousError || 'No transition to a Done status is available' };
    const post = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/transitions`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ transition: { id: done.id } }),
    });
    return post.ok ? { ok: true } : { ok: false, error: await errorText(post) };
  } catch (err) {
    return { ok: false, error: previousError || err?.message || String(err) };
  }
}

/** Resolver function name -> handler. Registered on the audit resolver (src/resolvers/audit.js). */
export const SAMPLE_RESOLVERS = Object.freeze({
  sampleCreateProject: safe('sampleCreateProject', handleSampleCreateProject),
  sampleStatus: safe('sampleStatus', handleSampleStatus),
  sampleCreateIssue: safe('sampleCreateIssue', handleSampleCreateIssue),
  sampleAttach: safe('sampleAttach', handleSampleAttach),
  sampleComment: safe('sampleComment', handleSampleComment),
  sampleClose: safe('sampleClose', handleSampleClose),
});
