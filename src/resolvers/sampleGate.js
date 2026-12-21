// The Done gate on the sample project (issue #75): a judge sees Ghostline block a fake fix without
// editing a Jira workflow by hand.
//
//   sampleGateStatus {projectKey}  -> is the Ghostline validator on every transition into Done?
//   sampleEnableGate {projectKey}  -> adds it (admin only, idempotent, never on a shared workflow)
//   sampleTryDone    {issueKey}    -> moves an open sample to Done as the user, so Jira runs the gate,
//                                     and hands back Jira's message ("Ghostline: Done is blocked ...")
//
// Jira Cloud REST (verified against the v3 OpenAPI spec, Dec 2026; all need manage:jira-configuration):
//   GET  /rest/api/3/project/{key}                      project id + issue types
//   POST /rest/api/3/workflows                          bulk read by {projectAndIssueTypes} or {workflowNames}:
//                                                       {workflows:[{id, name, version, scope, isEditable, statuses,
//                                                       transitions:[{id, type, toStatusReference, validators}]}], statuses}
//   GET  /rest/api/3/workflows/capabilities?workflowId= forgeRules[{id: extension ARI, ruleKey, ruleType}]
//   GET  /rest/api/3/workflow/{id}/projectUsages        {projects:{values:[{id}]}}: is the workflow shared?
//   POST /rest/api/3/workflows/update/validation        {payload, validationOptions} -> {errors:[{level, message}]}
//   POST /rest/api/3/workflows/update                   {statuses, workflows:[{id, version, statuses, transitions}]}
//   GET  /rest/api/3/workflow/rule/config?types=validator  (only this app's rules) for a reference rule
//
// A Forge validator rule, per the spec's "Forge rules" section:
//   { ruleKey: 'forge:expression-validator',
//     parameters: { key: 'ari:cloud:ecosystem::extension/{appId}/{environmentId}/static/{moduleKey}',
//                   config: '', id: '<uuid>', disabled: 'false', tag: '' } }
// The extension key is taken, in order, from: an existing Ghostline rule on the site (the exact JSON an
// admin's click produced, e.g. FAC's "Mark as done"), the workflow's capabilities, or built from the Forge
// context at runtime (so it works in development and production alike).
//
// Every step degrades to `manual: { reason, steps, path }`: the guide then shows four clicks and a
// Check again button instead of failing.
import api, { route, getAppContext } from '@forge/api';
import { kvs } from '@forge/kvs';
import { getIssue, getState } from '../pipeline/jira.js';
import { GATE_ALLOWED_STATUSES } from '../contracts.js';
import { getSettings, isEnforcedFor } from '../settings.js';
import { UserError, userHasPermissions } from './panel.js';
import {
  normalizeProjectKey,
  loadSampleIssue,
  caseIdFromLabels,
  transitionWithResolution,
  errorText,
  readJson,
  hasGlobalAdmin,
  isAuthError,
} from './sampleData.js';

/** manifest.yml jira:workflowValidator key. */
export const GATE_MODULE_KEY = 'ghostline-done-gate';
export const FORGE_VALIDATOR = 'forge:expression-validator';
/** The validator's message prefix (src/validator/doneGate.js): how a Ghostline block is told apart. */
export const GATE_MESSAGE_PREFIX = 'Ghostline:';
/** Panel cache of "is the gate on" (src/pipeline/gateStatus.js, PR #93): dropped after a change. */
const gateCacheKey = (projectKey) => `gate:${projectKey}`;

const MAX_ISSUE_TYPES = 50;
const RULE_PAGES_MAX = 3;
const JSON_HEADERS = { Accept: 'application/json', 'Content-Type': 'application/json' };
const JSON_GET = { headers: { Accept: 'application/json' } };

// ---------------------------------------------------------------------------------------------
// Pure helpers (exported for tests)
// ---------------------------------------------------------------------------------------------

/** {appId, environmentId} of this running app, or null (tests, tunnels without context). */
export function appIdentity(read = getAppContext) {
  try {
    const ctx = read();
    const appId = ctx?.appAri?.appId || null;
    const environmentId = ctx?.environmentAri?.environmentId || null;
    return appId && environmentId ? { appId, environmentId } : null;
  } catch {
    return null;
  }
}

/** The extension ARI Jira uses as a Forge rule's `parameters.key`. */
export function extensionKey({ appId, environmentId }, moduleKey = GATE_MODULE_KEY) {
  return `ari:cloud:ecosystem::extension/${appId}/${environmentId}/static/${moduleKey}`;
}

/** Does this extension key point at Ghostline's Done gate (any environment of this app)? */
export function isGateKey(key, ident = null) {
  const k = String(key ?? '');
  if (!k.endsWith(`/static/${GATE_MODULE_KEY}`)) return false;
  return !ident?.appId || k.includes(`/${ident.appId}/`);
}

/** A transition rule that is Ghostline's Done gate. */
export function isGateRule(rule, ident = null) {
  return Boolean(rule) && String(rule.ruleKey ?? '').startsWith('forge:') && isGateKey(rule.parameters?.key, ident);
}

const ruleOn = (rule) => String(rule?.parameters?.disabled ?? 'false').toLowerCase() !== 'true';

/** statusReferences of the statuses in the Done category (bulk read `statuses[]`). */
export function doneStatusRefs(statuses = []) {
  return new Set(
    (statuses || [])
      .filter((s) => String(s?.statusCategory ?? '').toUpperCase() === 'DONE')
      .map((s) => String(s.statusReference ?? s.id ?? ''))
      .filter(Boolean),
  );
}

/** Transitions that move a work item into Done (the create transition never needs the gate). */
export function transitionsIntoDone(workflow, doneRefs) {
  return (workflow?.transitions || []).filter((t) => t && String(t.type ?? '').toUpperCase() !== 'INITIAL' && doneRefs.has(String(t.toStatusReference ?? '')));
}

/** {id, name, on, transitions:[{id, name, gated}]}: `on` when every transition into Done carries an active gate rule. */
export function workflowGate(workflow, doneRefs, ident = null) {
  const transitions = transitionsIntoDone(workflow, doneRefs).map((t) => ({
    id: String(t.id),
    name: t.name || `Transition ${t.id}`,
    gated: (t.validators || []).some((v) => isGateRule(v, ident) && ruleOn(v)),
  }));
  return {
    id: String(workflow?.id ?? ''),
    name: workflow?.name || 'Unnamed workflow',
    on: transitions.length > 0 && transitions.every((t) => t.gated),
    transitions,
  };
}

/** The validator rule to add: a copy of `template` (an existing Ghostline rule) with a new rule id. */
export function gateRule(key, template = null, newId = () => globalThis.crypto.randomUUID()) {
  const base = template?.parameters && typeof template.parameters === 'object' ? template.parameters : {};
  return {
    ruleKey: template?.ruleKey || FORGE_VALIDATOR,
    parameters: { config: '', tag: '', ...base, key, id: newId(), disabled: 'false' },
  };
}

/**
 * The workflow's transitions with the gate on every transition into Done. Idempotent: a transition
 * that already has an active Ghostline rule is left as is; a switched-off one is switched back on.
 * @returns {{transitions:object[], added:number}}
 */
export function withGate(workflow, doneRefs, makeRule, ident = null) {
  let added = 0;
  const into = new Set(transitionsIntoDone(workflow, doneRefs).map((t) => String(t.id)));
  const transitions = (workflow?.transitions || []).map((t) => {
    if (!into.has(String(t.id))) return t;
    const validators = [...(t.validators || [])];
    const mine = validators.findIndex((v) => isGateRule(v, ident));
    if (mine >= 0) {
      if (ruleOn(validators[mine])) return t;
      validators[mine] = { ...validators[mine], parameters: { ...validators[mine].parameters, disabled: 'false' } };
    } else {
      validators.push(makeRule());
    }
    added += 1;
    return { ...t, validators };
  });
  return { transitions, added };
}

/** A transition as /workflows/update accepts it (TransitionUpdateDTO). */
function transitionForUpdate(t) {
  const out = {
    id: t.id,
    type: t.type,
    name: t.name,
    description: t.description ?? '',
    toStatusReference: t.toStatusReference,
    links: t.links ?? [],
    actions: t.actions ?? [],
    validators: t.validators ?? [],
    triggers: t.triggers ?? [],
    properties: t.properties ?? {},
  };
  if (t.customIssueEventId != null) out.customIssueEventId = t.customIssueEventId;
  if (t.transitionScreen) out.transitionScreen = t.transitionScreen;
  if (t.conditions) out.conditions = { operation: 'ALL', ...t.conditions };
  return out;
}

/**
 * Body of POST /rest/api/3/workflows/update for `changes` ([{workflow, transitions}]): every workflow
 * goes back exactly as read except its transitions; the statuses it uses are restated as required.
 */
export function updatePayload(readBody, changes) {
  const used = new Set();
  const workflows = changes.map(({ workflow, transitions }) => {
    for (const s of workflow.statuses || []) used.add(String(s.statusReference));
    const wf = {
      id: workflow.id,
      version: workflow.version,
      description: workflow.description ?? '',
      statuses: (workflow.statuses || []).map((s) => ({
        statusReference: s.statusReference,
        properties: s.properties ?? {},
        ...(s.layout ? { layout: s.layout } : {}),
        ...(s.approvalConfiguration ? { approvalConfiguration: s.approvalConfiguration } : {}),
      })),
      transitions: transitions.map(transitionForUpdate),
    };
    if (workflow.startPointLayout) wf.startPointLayout = workflow.startPointLayout;
    if (workflow.loopedTransitionContainerLayout) wf.loopedTransitionContainerLayout = workflow.loopedTransitionContainerLayout;
    return wf;
  });
  const statuses = (readBody?.statuses || [])
    .filter((s) => used.has(String(s.statusReference)))
    .map((s) => ({
      ...(s.id ? { id: String(s.id) } : {}),
      name: s.name,
      statusCategory: s.statusCategory,
      statusReference: s.statusReference,
      description: s.description ?? '',
    }));
  return { statuses, workflows };
}

/** Where a person adds the rule by hand: the project's workflow settings. */
export function workflowPath(projectKey, style = null) {
  return isTeamManaged(style)
    ? `/jira/software/projects/${projectKey}/settings/issuetypes`
    : `/plugins/servlet/project-config/${projectKey}/workflows`;
}

const isTeamManaged = (style) => style === 'next-gen' || style === 'team-managed';

/** The words of step 1 that link to workflowPath (the guide renders them as the link). */
export function manualLinkText(projectKey, style = null) {
  return isTeamManaged(style) ? `Open the work types of ${projectKey}` : `Open the workflows of ${projectKey}`;
}

/** The four clicks of the fallback (DESIGN_SYSTEM §11: "validator" is fine in admin setup steps). */
export function manualSteps(projectKey, style = null) {
  return [
    isTeamManaged(style)
      ? `${manualLinkText(projectKey, style)}, pick a work type and select Edit workflow.`
      : `${manualLinkText(projectKey, style)} and select Edit on the workflow.`,
    'Select the transition into Done (for example the arrow named Done).',
    'Under Rules, in Validate details, select Add validate details rule, choose Ghostline proof-of-fix, select Select, then select Add.',
    'Select Update workflow so the change is published.',
  ];
}

/** What to do when the rule is on the workflow but the admin page leaves the project out. */
export function enforceSteps(projectKey) {
  return [
    'In Jira settings, open Apps, then Ghostline settings.',
    `Under Done gate, add ${projectKey} to the enforced projects, then select Save changes.`,
  ];
}

// ---------------------------------------------------------------------------------------------
// Jira reads
// ---------------------------------------------------------------------------------------------

/** asApp, falling back to the user when the app is refused (the user was checked to be an admin). */
async function appThenUser(path, init) {
  const res = await api.asApp().requestJira(path, init);
  if (![401, 403].includes(res.status)) return res;
  try {
    return await api.asUser().requestJira(path, init);
  } catch (err) {
    if (isAuthError(err)) return res;
    throw err;
  }
}

async function getJson(path) {
  const res = await appThenUser(path, JSON_GET);
  if (!res.ok) throw new Error(await errorText(res));
  return readJson(res);
}

async function postJson(path, body) {
  return appThenUser(path, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) });
}

/** The project's workflows (deduplicated) and the read response they came from. */
async function readProjectWorkflows(projectKey) {
  const project = await getJson(route`/rest/api/3/project/${projectKey}`);
  const projectId = project?.id != null ? String(project.id) : null;
  const typeIds = (project?.issueTypes || []).map((t) => String(t?.id ?? '')).filter(Boolean).slice(0, MAX_ISSUE_TYPES);
  if (!projectId || !typeIds.length) throw new Error(`Jira returned no work types for ${projectKey}`);
  const res = await postJson(route`/rest/api/3/workflows`, { projectAndIssueTypes: typeIds.map((issueTypeId) => ({ projectId, issueTypeId })) });
  if (!res.ok) throw new Error(`Jira didn't return its workflows: ${await errorText(res)}`);
  const body = (await readJson(res)) ?? {};
  const seen = new Set();
  const workflows = (body.workflows || []).filter((w) => w?.id && !seen.has(w.id) && seen.add(w.id));
  return { projectId, style: project?.style ?? null, body, workflows };
}

/** True when a project other than `projectId` uses the workflow (or we could not tell). */
async function workflowShared(workflow, projectId) {
  if (String(workflow?.scope?.type ?? '').toUpperCase() === 'PROJECT') {
    return String(workflow.scope?.project?.id ?? '') !== projectId;
  }
  try {
    const ids = new Set();
    let token = null;
    for (let page = 0; page < 5; page++) {
      const params = new URLSearchParams({ maxResults: '50', ...(token ? { nextPageToken: token } : {}) });
      const body = await getJson(route`/rest/api/3/workflow/${workflow.id}/projectUsages?${params}`);
      for (const p of body?.projects?.values || []) if (p?.id != null) ids.add(String(p.id));
      token = body?.projects?.nextPageToken || null;
      if (!token) break;
    }
    return [...ids].some((id) => id !== projectId);
  } catch (err) {
    console.warn(`[ghostline] gate: usages of workflow ${workflow?.id} unreadable: ${err?.message || err}`);
    return true; // fail safe: never edit a workflow we cannot prove is ours alone
  }
}

/** An existing Ghostline rule anywhere on the site (e.g. FAC's), as Jira stored it. Never throws. */
async function referenceRule(ident) {
  try {
    const names = new Set();
    let startAt = 0;
    for (let page = 0; page < RULE_PAGES_MAX; page++) {
      const params = new URLSearchParams({ types: 'validator', maxResults: '50', startAt: String(startAt) });
      const body = await getJson(route`/rest/api/3/workflow/rule/config?${params}`);
      for (const wf of body?.values || []) if (!wf?.workflowId?.draft && wf?.workflowId?.name) names.add(wf.workflowId.name);
      const n = body?.values?.length ?? 0;
      if (body?.isLast !== false || n === 0) break;
      startAt += n;
    }
    if (!names.size) return null;
    const res = await postJson(route`/rest/api/3/workflows`, { workflowNames: [...names].slice(0, 5) });
    if (!res.ok) return null;
    const body = (await readJson(res)) ?? {};
    const rules = [];
    for (const wf of body.workflows || []) for (const t of wf.transitions || []) for (const v of t.validators || []) if (isGateRule(v, ident)) rules.push(v);
    // Prefer this environment's rule (a site can host development and production installs).
    const own = ident
      ? rules.find((r) => String(r.parameters?.key) === extensionKey(ident)) ||
        rules.find((r) => String(r.parameters?.key).includes(`/${ident.appId}/${ident.environmentId}/`))
      : null;
    return own || (ident ? null : rules[0]) || null;
  } catch (err) {
    console.warn(`[ghostline] gate: no reference rule: ${err?.message || err}`);
    return null;
  }
}

/** The gate as the workflow's capabilities list it ({key, ruleKey}), or null. */
async function capabilityRule(workflowId, ident) {
  try {
    const params = new URLSearchParams({ workflowId: String(workflowId) });
    const body = await getJson(route`/rest/api/3/workflows/capabilities?${params}`);
    const mine = (body?.forgeRules || []).filter((r) => String(r?.ruleType ?? 'Validator') === 'Validator' && isGateKey(r?.id, ident));
    const own = ident ? mine.find((r) => String(r.id) === extensionKey(ident)) : null;
    const pick = own || mine[0];
    return pick?.id ? { key: String(pick.id), ruleKey: String(pick.ruleKey || '').startsWith('forge:') ? String(pick.ruleKey) : FORGE_VALIDATOR } : null;
  } catch (err) {
    console.warn(`[ghostline] gate: capabilities unreadable: ${err?.message || err}`);
    return null;
  }
}

/**
 * Is the gate on for a project? Reads the workflows as the app.
 * @returns {Promise<{on:true|false|null, enforced:boolean, workflows:object[], style:string|null, error?:string}>}
 */
export async function readGate(projectKey) {
  const settings = await getSettings().catch(() => null);
  const enforced = !settings || isEnforcedFor(settings, projectKey);
  const ident = appIdentity();
  try {
    const read = await readProjectWorkflows(projectKey);
    const refs = doneStatusRefs(read.body.statuses);
    const workflows = read.workflows.map((w) => workflowGate(w, refs, ident));
    const rulesOn = workflows.length > 0 && workflows.every((w) => w.on);
    return { on: rulesOn && enforced, rulesOn, enforced, workflows, style: read.style, read };
  } catch (err) {
    return { on: null, rulesOn: null, enforced, workflows: [], style: null, error: err?.message || String(err) };
  }
}

const gateView = (projectKey, g, extra = {}) => ({
  projectKey,
  on: g.on,
  enforced: g.enforced,
  workflows: g.workflows,
  path: workflowPath(projectKey, g.style),
  ...extra,
});

/**
 * The guide's fallback. kind 'workflow': four clicks in the workflow editor; 'enforce': the rule is on but the
 * admin page leaves the project out; 'pending': Jira is still applying the change (Check again only).
 */
function manual(projectKey, g, reason, kind = 'workflow') {
  const path = workflowPath(projectKey, g.style);
  const steps = kind === 'workflow' ? manualSteps(projectKey, g.style) : kind === 'enforce' ? enforceSteps(projectKey) : [];
  return gateView(projectKey, g, {
    manual: { kind, reason, steps, path, ...(kind === 'workflow' ? { linkText: manualLinkText(projectKey, g.style) } : {}) },
  });
}

const notEnforcedReason = (key) =>
  `The Done gate is on the workflow, but the Ghostline admin page leaves ${key} out of enforcement. Add ${key} to the enforced projects there.`;

// ---------------------------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------------------------

/** {projectKey} -> {projectKey, on, enforced, workflows, path, manual?} */
export async function handleSampleGateStatus(req) {
  const key = normalizeProjectKey(req?.payload?.projectKey);
  if (!(await userHasPermissions({ projectKey: key }, ['BROWSE_PROJECTS']))) {
    throw new UserError(`Project ${key} wasn't found, or you don't have access to it.`);
  }
  const g = await readGate(key);
  // A fresh answer: drop the panel's cached one too (src/pipeline/gateStatus.js), so Check again
  // updates the work item panel as well as this guide.
  if (g.on !== null) await kvs.delete(gateCacheKey(key)).catch(() => {});
  if (g.on) return gateView(key, g);
  if (g.on === null) return manual(key, g, `Ghostline couldn't read the workflow of ${key} (${g.error}).`);
  if (g.rulesOn && !g.enforced) return manual(key, g, notEnforcedReason(key), 'enforce');
  return gateView(key, g);
}

/**
 * {projectKey} -> {on, added, workflows, manual?}. Adds the Ghostline validator to every transition into a
 * Done status of the project's workflows. Admin only, idempotent, and never touches a workflow that
 * another project uses.
 */
export async function handleSampleEnableGate(req) {
  const key = normalizeProjectKey(req?.payload?.projectKey);
  if (!(await userHasPermissions({ projectKey: key }, ['BROWSE_PROJECTS']))) {
    throw new UserError(`Project ${key} wasn't found, or you don't have access to it.`);
  }
  let g = await readGate(key);
  if (g.on === null) return manual(key, g, `Ghostline couldn't read the workflow of ${key} (${g.error}).`);
  if (g.rulesOn) {
    return g.enforced ? { ...gateView(key, g), added: 0 } : { ...manual(key, g, notEnforcedReason(key), 'enforce'), added: 0 };
  }
  // A Jira admin counts as well: the sample project's installing admin is its lead but in no project role (#464).
  if (!(await userHasPermissions({ projectKey: key }, ['ADMINISTER_PROJECTS'])) && !(await hasGlobalAdmin().catch(() => false))) {
    return manual(key, g, `Adding the Done gate to ${key} needs a Jira administrator.`);
  }

  const ident = appIdentity();
  let attempt = 0;
  for (;;) {
    const { read } = g;
    const refs = doneStatusRefs(read.body.statuses);
    if (!read.workflows.length) return manual(key, g, `Jira didn't return a workflow for ${key}.`);
    const todo = read.workflows.filter((w) => !workflowGate(w, refs, ident).on);
    for (const wf of todo) {
      if (wf.isEditable === false) return manual(key, g, `${key} uses Jira's read-only default workflow, which Ghostline can't change.`);
      if (!transitionsIntoDone(wf, refs).length) return manual(key, g, `The workflow ${wf.name} has no transition into a Done status.`);
      if (await workflowShared(wf, read.projectId)) {
        return manual(key, g, `The workflow ${wf.name} is also used by other projects, so Ghostline won't change it.`);
      }
    }
    // Global workflows need the Administer Jira permission; project-scoped ones (team-managed) only project admin.
    if (todo.some((w) => String(w.scope?.type ?? 'GLOBAL').toUpperCase() !== 'PROJECT') && !(await hasGlobalAdmin())) {
      return manual(key, g, `Changing the workflow of ${key} needs Jira administrator rights.`);
    }

    // The rule as Jira stores it: an existing Ghostline rule on the site, else what the workflow's
    // capabilities offer (extension key and rule key), else built from the Forge context.
    let template = await referenceRule(ident);
    let ruleKey = template ? String(template.parameters?.key) : null;
    if (!ruleKey) {
      const offered = await capabilityRule(todo[0].id, ident);
      if (offered) {
        ruleKey = offered.key;
        template = { ruleKey: offered.ruleKey };
      } else if (ident) ruleKey = extensionKey(ident);
    }
    if (!ruleKey) return manual(key, g, "Ghostline couldn't find its Done gate in the workflow rules Jira offers.");

    let added = 0;
    const changes = todo.map((workflow) => {
      const r = withGate(workflow, refs, () => gateRule(ruleKey, template), ident);
      added += r.added;
      return { workflow, transitions: r.transitions };
    });
    const payload = updatePayload(read.body, changes);

    const check = await postJson(route`/rest/api/3/workflows/update/validation`, { payload, validationOptions: { levels: ['ERROR'] } });
    if (check.ok) {
      const errors = ((await readJson(check)) ?? {}).errors || [];
      const blocking = errors.filter((e) => String(e?.level ?? 'ERROR').toUpperCase() === 'ERROR');
      if (blocking.length) {
        const said = blocking.map((e) => String(e.message ?? '').trim().replace(/\.$/, '')).filter(Boolean).join('. ') || 'validation failed';
        return manual(key, g, `Jira didn't accept the change: ${said}.`);
      }
    } else if ([401, 403].includes(check.status)) {
      return manual(key, g, `Jira didn't let Ghostline change the workflow of ${key} (${await errorText(check)}).`);
    }
    // Any other validation failure (e.g. the endpoint is unavailable) is left to the update itself.

    const res = await postJson(route`/rest/api/3/workflows/update`, payload);
    if (res.status === 409 && attempt === 0) {
      // Someone edited the workflow between our read and write: read it again, once.
      attempt += 1;
      g = await readGate(key);
      if (g.on === null) return manual(key, g, `Ghostline couldn't read the workflow of ${key} (${g.error}).`);
      if (g.rulesOn) break;
      continue;
    }
    if (!res.ok) return manual(key, g, `Jira didn't accept the workflow change (${await errorText(res)}).`);
    const body = (await readJson(res)) ?? {};
    await kvs.delete(gateCacheKey(key)).catch(() => {});
    g = await readGate(key);
    if (g.on === true) return { ...gateView(key, g), added };
    if (g.rulesOn && !g.enforced) return { ...manual(key, g, notEnforcedReason(key), 'enforce'), added };
    // The update can finish in the background (taskId): Check again confirms it.
    if (body.taskId) return { ...manual(key, g, `Jira is still adding the Done gate to ${key}. Select Check again in a minute.`, 'pending'), added, pending: true };
    return manual(key, g, "Jira accepted the change, but the workflow doesn't show the Done gate yet. Select Check again in a minute.", 'pending');
  }
  await kvs.delete(gateCacheKey(key)).catch(() => {});
  return { ...gateView(key, g), added: 0 };
}

/** Moves a work item back to the status it was in (as the user, then the app). */
async function reopen(issueKey, status) {
  for (const who of [api.asUser(), api.asApp()]) {
    try {
      const res = await who.requestJira(route`/rest/api/3/issue/${issueKey}/transitions`, JSON_GET);
      if (!res.ok) continue;
      const { transitions = [] } = (await readJson(res)) ?? {};
      const back =
        transitions.find((t) => String(t?.to?.id) === String(status?.id)) || transitions.find((t) => t?.to?.statusCategory?.key !== 'done');
      if (!back) continue;
      const post = await who.requestJira(route`/rest/api/3/issue/${issueKey}/transitions`, {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({ transition: { id: back.id } }),
      });
      if (post.ok) return true;
    } catch (err) {
      if (!isAuthError(err)) console.warn(`[ghostline] gate: reopening ${issueKey} failed: ${err?.message || err}`);
    }
  }
  return false;
}

/**
 * {issueKey} -> {attempted, blocked, message, status, ms, reopened?}. Tries to move an open sample work
 * item to Done as the user, only while the gate is on, and reports Jira's answer. If Jira lets it
 * through after all, the work item goes straight back to its status.
 */
export async function handleSampleTryDone(req) {
  const issue = await loadSampleIssue(req?.payload?.issueKey, 'TRANSITION_ISSUES');
  const key = issue.key;
  const projectKey = issue.fields?.project?.key ?? key.split('-')[0];
  const caseId = caseIdFromLabels(issue.fields?.labels);
  if (!String(caseId ?? '').startsWith('live-')) throw new UserError(`${key} is a closed sample. Pick an open one.`);
  const before = issue.fields?.status ?? null;
  if (before?.statusCategory?.key === 'done') throw new UserError(`${key} is already Done. Pick an open sample work item.`);
  const ghost = await Promise.resolve()
    .then(() => getState(key))
    .catch(() => null);
  if (GATE_ALLOWED_STATUSES.includes(ghost?.status)) {
    throw new UserError(`Ghostline verified the fix on ${key}, so the Done gate would let it through. Pick a work item that isn't fixed.`);
  }

  const g = await readGate(projectKey);
  if (g.on !== true) {
    return { attempted: false, blocked: false, gate: g.on, message: `The Done gate isn't on for ${projectKey} yet, so Jira would not stop this.` };
  }

  const started = Date.now();
  // transitionWithResolution never throws: a missing user consent comes back as its error text.
  const result = await transitionWithResolution(api.asUser(), key);
  const ms = Date.now() - started;
  if (!result.ok && !String(result.error ?? '').includes(GATE_MESSAGE_PREFIX) && isAuthError({ message: result.error })) {
    throw new UserError('Grant Ghostline access when Jira asks, then try again: the move must be made as you.');
  }
  const now = await getIssue(key, ['status']).catch(() => null);
  const status = now?.fields?.status?.name ?? before?.name ?? null;
  if (!result.ok) {
    const message = String(result.error || 'Jira refused the transition.');
    return { attempted: true, blocked: message.includes(GATE_MESSAGE_PREFIX), message, status, ms };
  }
  const reopened = await reopen(key, before);
  return {
    attempted: true,
    blocked: false,
    moved: true,
    reopened,
    status: reopened ? before?.name ?? status : status,
    ms,
    message: reopened
      ? `Jira moved ${key} to Done without asking Ghostline, so Ghostline moved it back to ${before?.name || 'its status'}. Select Check again on the Done gate step.`
      : `Jira moved ${key} to Done without asking Ghostline, and Ghostline couldn't move it back. Move it back by hand.`,
  };
}
