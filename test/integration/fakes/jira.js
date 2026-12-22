/**
 * In-memory Jira Cloud REST v3 fake for the Ghostline e2e suite.
 *
 * Implements exactly the endpoints src/ calls through api.asApp()/asUser().requestJira(route`...`):
 *
 *   GET  /rest/api/3/issue/{key|id}?fields=...            (asApp + asUser, permission-aware)
 *   PUT  /rest/api/3/issue/{key}[?notifyUsers=false]       (update.labels add/remove, fields.labels)
 *   GET  /rest/api/3/issue/{key}/properties/{prop}
 *   PUT  /rest/api/3/issue/{key}/properties/{prop}         (32 KB limit, like Jira)
 *   GET  /rest/api/3/issue/{key}/changelog                 (who changed what; recorded from emitted update events)
 *   POST /rest/api/3/issue/{key}/comment                   (body + optional properties; JSM internal notes, see pushComment)
 *   POST /rest/api/3/issue/{key}/attachments               (multipart/form-data, X-Atlassian-Token)
 *   GET  /rest/api/3/attachment/content/{id}               (bytes)
 *   GET  /rest/api/3/attachment/{content|thumbnail}/{id}    (manual media redirect)
 *   GET  /rest/api/3/attachment/{id}                       (metadata, permission-aware)
 *   GET  /rest/api/3/issue/{key}/transitions
 *   POST /rest/api/3/issue/{key}/transitions               (runs registered workflow validators)
 *   POST /rest/api/3/search/jql                            (nextPageToken paging)
 *   POST /rest/api/3/search/approximate-count
 *   POST /rest/api/3/issueLink
 *   GET  /rest/api/3/mypermissions
 *   POST /rest/api/3/permissions/check                     (bulk check for one account; app-callable)
 *   GET  /rest/api/3/project/search
 *   GET  /rest/api/3/serverInfo, /rest/api/3/myself
 *   GET  /rest/api/3/status/{id|name}
 *   DELETE /rest/api/3/attachment/{id}                    (Delete own / Delete all attachments; 404 when gone)
 *   GET  /rest/api/3/project/{key|id}                      (permission-aware, 404 when unknown)
 *   POST /rest/api/3/project                               (global ADMINISTER, template availability)
 *   GET  /rest/api/3/issue/createmeta/{project}/issuetypes
 *   POST /rest/api/3/issue                                 (CREATE_ISSUES, labels-on-screen check)
 *   POST /rest/api/3/issue/bulkfetch                       (asUser: issues the caller can see + issueErrors)
 *   GET  /rest/api/3/workflow/rule/config?types=validator  (validators configured by the test, plus the
 *                                                          app's rules on modelled workflows)
 *
 * Workflows (opt in with `jira.useWorkflows()`; off, every Done transition runs `validators` as before):
 *   POST /rest/api/3/workflows                             (bulk read by projectAndIssueTypes / workflowIds / workflowNames)
 *   GET  /rest/api/3/workflows/capabilities                (forgeRules: the app's Done gate extension)
 *   GET  /rest/api/3/workflow/{id}/projectUsages
 *   POST /rest/api/3/workflows/update/validation           (version, statuses, rule keys)
 *   POST /rest/api/3/workflows/update                      (409 on a stale version, admin permissions)
 * With workflows on, each project gets its own workflow (team-managed ones are project-scoped) and a
 * Done transition runs `validators` only when it carries the app's rule:
 *   { ruleKey: 'forge:expression-validator', parameters: { key: GATE_EXTENSION_KEY, disabled: 'false', ... } }
 *
 * Transitions: GET ?expand=transitions.fields adds the Done screen's `resolution` field (allowed
 * values) on projects created with a screen; POST accepts `fields.resolution`. A project created
 * with `resolutionOnDone: false` (team-managed style) leaves resolutiondate empty unless the
 * transition sends a resolution.
 *
 * Supported JQL (the shapes src/ builds): project = X, statusCategory = done (key, name or id), resolved >= -Nd,
 * created >= -Nd, labels = x / in (..) / != / NOT IN (..) / IS [NOT] EMPTY, ghostlineStatus = x / in (..) (entity property
 * alias from manifest.yml), ghostlineConfidence (number), key in (..), key = X, parenthesised OR
 * groups, ORDER BY resolved|updated|created|key ASC|DESC.
 *
 * Anything else is recorded in `jira.unhandled` AND throws, so gaps in the fake are loud.
 * Jira also emits product events (avi:jira:created:issue, created:attachment, updated:issue) into
 * `jira.events`; the suite delivers them to the app's triggers honouring `ignoreSelf: true`.
 */

export const APP_ACCOUNT_ID = 'ghostline-app-account';
/** What @forge/api getAppContext() answers in the fake (test/integration/fakes/forge.js). */
export const FAKE_APP_ID = '48cba205-2753-4edb-90e6-8dad3a7321b4';
export const FAKE_ENVIRONMENT_ID = 'e0e0e0e0-1111-4222-8333-444455556666';
/** The Done gate's extension key, as Jira lists it in workflow capabilities and stores it in rules. */
export const GATE_EXTENSION_KEY = `ari:cloud:ecosystem::extension/${FAKE_APP_ID}/${FAKE_ENVIRONMENT_ID}/static/ghostline-done-gate`;
const CATEGORY = { new: 'TODO', indeterminate: 'IN_PROGRESS', done: 'DONE' };
const BASE = 'https://fake-site.atlassian.net';
const MAX_PROPERTY_BYTES = 32768;

/** manifest.yml jira:entityProperty: searchAlias -> { property, path, type } */
export const ENTITY_ALIASES = {
  ghostlinestatus: { property: 'ghostline', path: 'status', type: 'string' },
  ghostlineconfidence: { property: 'ghostline', path: 'confidence', type: 'number' },
};

const STATUSES = {
  todo: { id: '10000', name: 'To Do', statusCategory: { id: 2, key: 'new', name: 'To Do' } },
  inprogress: { id: '3', name: 'In Progress', statusCategory: { id: 4, key: 'indeterminate', name: 'In Progress' } },
  done: { id: '10001', name: 'Done', statusCategory: { id: 3, key: 'done', name: 'Done' } },
};
/** Work types every fake project offers (createmeta): an epic and a subtask src must skip. */
const ISSUE_TYPES = [
  { id: '10000', name: 'Epic', subtask: false, hierarchyLevel: 1 },
  { id: '10003', name: 'Subtask', subtask: true, hierarchyLevel: -1 },
  { id: '10002', name: 'Story', subtask: false, hierarchyLevel: 0 },
  { id: '10001', name: 'Task', subtask: false, hierarchyLevel: 0 },
  { id: '10004', name: 'Bug', subtask: false, hierarchyLevel: 0 },
];
const RESOLUTIONS = [
  { id: '10000', name: 'Done' },
  { id: '10001', name: "Won't Do" },
];
const TRANSITIONS = [
  { id: '11', name: 'To Do', to: 'todo' },
  { id: '21', name: 'In Progress', to: 'inprogress' },
  { id: '31', name: 'Done', to: 'done' },
];

const DAY = 24 * 60 * 60 * 1000;
const clone = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));

function json(status, body) {
  return new Response(body == null ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}
const noContent = () => new Response(null, { status: 204 });
const jiraError = (status, ...messages) => json(status, { errorMessages: messages, errors: {} });
/** The Media API file id the fake's redirect targets carry for an attachment (format of Jira's own UUIDs). */
export const attachmentMediaId = (id) => `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`;

export class FakeJira {
  constructor() {
    this.reset();
  }

  reset() {
    /** Link type names this site has (null: Jira's defaults). A site whose admin renamed "Relates" refuses that link. */
    this.linkTypes = null;
    this.projects = new Map();
    this.issues = new Map(); // key -> issue record
    this.attachments = new Map(); // id -> { meta, bytes, issueKey }
    this.users = new Map();
    this.links = [];
    this.events = [];
    this.requests = [];
    this.unhandled = [];
    this.validators = []; // async ({issue, transition, actorAccountId}) => {result, errorMessage}
    /** Some sites refuse notifyUsers=false from apps (403); src must retry without it. */
    this.rejectNotifyUsersFalse = false;
    this.denied = new Map(); // accountId -> Set(permission | `${perm}:${projectKey}`)
    this.nextIssueId = 10000;
    this.nextAttachmentId = 50000;
    this.nextCommentId = 70000;
    this.nextLinkId = 90000;
    /** Project templates this site offers to POST /project (all by default). null = all. */
    this.availableTemplates = null;
    /** Workflow transition rule configs returned by GET /workflow/rule/config (test-seeded). */
    this.workflowRules = [];
    /** Workflow model (useWorkflows()): id -> workflow; projects point at one through `workflowId`. */
    this.workflowsOn = false;
    this.workflows = new Map();
    this.nextWorkflowId = 1;
    /** Accepted POST /workflows/update payloads, in order. */
    this.workflowUpdates = [];
    /** Status for POST /workflows/update(/validation) as the app (e.g. 403: the app user is no admin). */
    this.refuseWorkflowUpdateAsApp = null;
    /** Search-index lag: when on, issues created through REST stay invisible to JQL until reindex(). */
    this.indexLag = false;
    this.unindexed = new Set();
    /** When set, DELETE /attachment as the app answers this status (e.g. 403: no Delete own attachments). */
    this.refuseAttachmentDeleteAsApp = null;
    this.addUser({ accountId: APP_ACCOUNT_ID, displayName: 'Ghostline', accountType: 'app' });
  }

  // -------------------------------------------------------------------------------------------
  // Seeding helpers (test side)
  // -------------------------------------------------------------------------------------------

  addUser({ accountId, displayName = accountId, accountType = 'atlassian' }) {
    this.users.set(accountId, { accountId, displayName, accountType, active: true });
    return this.users.get(accountId);
  }

  userRef(accountId) {
    const u = this.users.get(accountId) || this.addUser({ accountId });
    return { accountId: u.accountId, displayName: u.displayName, accountType: u.accountType, active: true };
  }

  addProject(key, name = `${key} project`, extra = {}) {
    if (!this.projects.has(key)) {
      const p = { id: String(20000 + this.projects.size), key, name, ...extra };
      this.projects.set(key, p);
      if (this.workflowsOn) this.giveWorkflow(p);
    }
    return this.projects.get(key);
  }

  // ---- workflows ----

  /** Turn the workflow model on: every project (existing and new) gets its own workflow. */
  useWorkflows() {
    this.workflowsOn = true;
    for (const p of this.projects.values()) if (!p.workflowId) this.giveWorkflow(p);
    return this;
  }

  /** A fresh workflow like Jira's simplified kanban one: To Do / In Progress / Done, global transitions. */
  newWorkflow(name, scope = { type: 'GLOBAL' }) {
    const id = `wf-${this.nextWorkflowId++}`;
    const rules = () => ({ links: [], actions: [], validators: [], triggers: [], properties: {} });
    const wf = {
      id,
      name,
      description: '',
      isEditable: true,
      scope: clone(scope),
      version: { id: `${id}-v1`, versionNumber: 1 },
      startPointLayout: { x: -100, y: -150 },
      statuses: Object.values(STATUSES).map((st, i) => ({ statusReference: st.id, layout: { x: 120 + 200 * i, y: -16 }, properties: {}, deprecated: false })),
      transitions: [
        { id: '1', type: 'INITIAL', name: 'Create', description: '', toStatusReference: STATUSES.todo.id, ...rules() },
        ...TRANSITIONS.map((t) => ({
          id: t.id,
          type: 'GLOBAL',
          name: t.name,
          description: '',
          toStatusReference: STATUSES[t.to].id,
          conditions: { operation: 'ALL', conditions: [], conditionGroups: [] },
          ...rules(),
        })),
      ],
    };
    this.workflows.set(id, wf);
    return wf;
  }

  giveWorkflow(p) {
    const teamManaged = p.style === 'next-gen';
    const wf = this.newWorkflow(teamManaged ? `Software workflow for project ${p.id}` : `Software Simplified Workflow for Project ${p.key}`, teamManaged ? { type: 'PROJECT', project: { id: p.id } } : { type: 'GLOBAL' });
    p.workflowId = wf.id;
    return wf;
  }

  projectWorkflow(projectKey) {
    const p = this.projects.get(projectKey);
    return p?.workflowId ? this.workflows.get(p.workflowId) || null : null;
  }

  /** Make `toKey` use the workflow of `fromKey` (a workflow scheme shared by two projects). */
  shareWorkflow(fromKey, toKey) {
    const wf = this.projectWorkflow(fromKey);
    this.addProject(toKey).workflowId = wf.id;
    return wf;
  }

  /** An admin adds the gate by hand in the workflow editor (e.g. FAC's "Done"). */
  addGateRuleBy(projectKey, transitionId = '31', parameters = {}) {
    const wf = this.projectWorkflow(projectKey);
    const t = wf.transitions.find((x) => x.id === String(transitionId));
    t.validators.push({ id: `rule-${t.validators.length + 1}`, ruleKey: 'forge:expression-validator', parameters: { key: GATE_EXTENSION_KEY, config: '', id: `cfg-${wf.id}-${t.id}`, disabled: 'false', tag: '', ...parameters } });
    return wf;
  }

  isGateRule(v) {
    return v?.ruleKey === 'forge:expression-validator' && v?.parameters?.key === GATE_EXTENSION_KEY && String(v?.parameters?.disabled ?? 'false') !== 'true';
  }

  /** Names of the transitions of a project's workflow that run the app's Done gate. */
  gatedTransitions(projectKey) {
    const wf = this.projectWorkflow(projectKey);
    return (wf?.transitions || []).filter((t) => (t.validators || []).some((v) => this.isGateRule(v))).map((t) => t.name);
  }

  projectsUsing(workflowId) {
    return [...this.projects.values()].filter((p) => p.workflowId === workflowId);
  }

  renderWorkflow(wf) {
    return clone({ ...wf, created: '2026-12-01T00:00:00.000+0000', updated: '2026-12-01T00:00:00.000+0000' });
  }

  workflowStatusList() {
    return Object.values(STATUSES).map((st) => ({
      id: st.id,
      name: st.name,
      statusCategory: CATEGORY[st.statusCategory.key],
      statusReference: st.id,
      description: '',
      scope: { type: 'GLOBAL' },
    }));
  }

  /** Can this caller edit the workflow? (Administer Jira for global ones, Administer projects for project-scoped.) */
  canEditWorkflow(principal, actor, wf) {
    if (principal === 'app') return !this.refuseWorkflowUpdateAsApp;
    if (wf.scope?.type === 'PROJECT') {
      const p = [...this.projects.values()].find((x) => x.id === wf.scope.project?.id);
      return this.hasPermission(actor, 'ADMINISTER_PROJECTS', p?.key);
    }
    return this.hasPermission(actor, 'ADMINISTER', null);
  }

  /** Errors (WorkflowValidationError) for a /workflows/update payload; `conflict` for a stale version. */
  checkWorkflowUpdate(b, principal, actor) {
    const errors = [];
    const err = (code, message, type = 'WORKFLOW') => errors.push({ code, level: 'ERROR', message, type });
    let conflict = false;
    let forbidden = false;
    const statuses = new Map((b?.statuses || []).map((st) => [String(st.statusReference), st]));
    if (!Array.isArray(b?.workflows) || !b.workflows.length) err('MISSING_WORKFLOWS', 'Provide at least one workflow.');
    for (const w of b?.workflows || []) {
      const wf = this.workflows.get(String(w?.id));
      if (!wf) {
        err('WORKFLOW_NOT_FOUND', `The workflow ${w?.id} does not exist.`);
        continue;
      }
      if (!this.canEditWorkflow(principal, actor, wf)) forbidden = true;
      if (!w.version || w.version.id !== wf.version.id || w.version.versionNumber !== wf.version.versionNumber) conflict = true;
      if (!Array.isArray(w.statuses) || !Array.isArray(w.transitions)) {
        err('MISSING_FIELDS', 'statuses, transitions and version are required.');
        continue;
      }
      const inWf = new Set(w.statuses.map((st) => String(st.statusReference)));
      for (const st of w.statuses) {
        const top = statuses.get(String(st.statusReference));
        if (!top || !top.name || !top.statusCategory) err('MISSING_STATUS', `The status ${st.statusReference} must be listed with its name and category.`, 'STATUS');
        if (!st.properties || typeof st.properties !== 'object') err('MISSING_FIELDS', 'Every workflow status needs properties.', 'STATUS');
      }
      const before = wf.transitions.map((t) => t.id).sort().join(',');
      const after = w.transitions.map((t) => String(t.id)).sort().join(',');
      if (before !== after) this.unhandledNote(`workflow update adds or removes transitions (${before} -> ${after})`);
      for (const t of w.transitions) {
        if (!inWf.has(String(t.toStatusReference))) err('UNKNOWN_STATUS', `Transition ${t.name} goes to a status that is not in the workflow.`, 'TRANSITION');
        if (t.conditions && !t.conditions.operation) err('MISSING_OPERATION', 'Condition groups need an operation.', 'TRANSITION');
        for (const v of t.validators || []) {
          if (!v?.ruleKey) err('MISSING_RULE_KEY', 'Every rule needs a ruleKey.', 'RULE');
          else if (v.ruleKey.startsWith('forge:')) {
            if (v.ruleKey !== 'forge:expression-validator' || v.parameters?.key !== GATE_EXTENSION_KEY) {
              err('RULE_NOT_AVAILABLE', `The rule ${v.parameters?.key || v.ruleKey} is not available on this site.`, 'RULE');
            }
            if (!v.parameters?.id) err('MISSING_RULE_ID', 'A Forge rule needs parameters.id.', 'RULE');
          }
        }
      }
    }
    return { errors, conflict, forbidden };
  }

  /** Project settings that are not part of the public project JSON (screens, workflow). */
  projectConfig(key) {
    const p = this.projects.get(key);
    return {
      labelsOnCreateScreen: p?.labelsOnCreateScreen !== false,
      requiredOnCreate: Array.isArray(p?.requiredOnCreate) ? p.requiredOnCreate : [],
      resolutionOnDone: p?.resolutionOnDone !== false,
      resolutionScreen: p?.resolutionScreen === true,
    };
  }

  publicProject(p) {
    return {
      self: `${BASE}/rest/api/3/project/${p.id}`,
      id: p.id,
      key: p.key,
      name: p.name,
      projectTypeKey: p.projectTypeKey || 'software',
      style: p.style || 'classic',
      issueTypes: ISSUE_TYPES.map((t) => ({ self: `${BASE}/rest/api/3/issuetype/${t.id}`, ...clone(t) })),
      ...(p.lead ? { lead: this.userRef(p.lead) } : {}),
    };
  }

  /** Deny a permission for a user, optionally scoped to one project. */
  deny(accountId, permission, projectKey = null) {
    if (!this.denied.has(accountId)) this.denied.set(accountId, new Set());
    this.denied.get(accountId).add(projectKey ? `${permission}:${projectKey}` : permission);
  }

  hasPermission(accountId, permission, projectKey) {
    if (accountId === APP_ACCOUNT_ID) return true;
    const d = this.denied.get(accountId);
    if (!d) return true;
    return !(d.has(permission) || (projectKey && d.has(`${permission}:${projectKey}`)));
  }

  /**
   * Create an issue as a user (emits avi:jira:created:issue and created:attachment events).
   * @param {{projectKey:string, summary:string, description?:string, reporter:string, assignee?:string,
   *          created?:string, status?:'todo'|'inprogress'|'done', resolutiondate?:string, labels?:string[],
   *          attachments?:{filename:string, bytes:Buffer, mimeType?:string, author?:string, created?:string}[],
   *          comments?:{author:string, text:string, created?:string}[]}} spec
   */
  createIssue(spec) {
    const project = this.addProject(spec.projectKey);
    const n = [...this.issues.values()].filter((i) => i.fields.project.key === project.key).length + 1;
    const key = `${project.key}-${n}`;
    const created = spec.created || new Date().toISOString();
    const status = spec.status || 'todo';
    const issue = {
      id: String(this.nextIssueId++),
      key,
      properties: {},
      fields: {
        summary: spec.summary,
        description: spec.descriptionAdf
          ? clone(spec.descriptionAdf)
          : spec.description
            ? { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: spec.description }] }] }
            : null,
        reporter: this.userRef(spec.reporter),
        // Who created it (Jira sets it; it can differ from the reporter). Read by the Done gate's exempt check.
        creator: this.userRef(spec.creator || spec.reporter),
        assignee: spec.assignee ? this.userRef(spec.assignee) : null,
        created,
        updated: created,
        resolutiondate: status === 'done' ? spec.resolutiondate || new Date().toISOString() : null,
        status: clone(STATUSES[status]),
        project: { id: project.id, key: project.key, name: project.name, projectTypeKey: project.projectTypeKey || 'software' },
        labels: [...(spec.labels || [])],
        attachment: [],
        comment: { comments: [], maxResults: 0, total: 0, startAt: 0 },
        issuelinks: [],
        issuetype: clone(spec.issuetype) || { id: '10001', name: 'Task', subtask: false },
        security: null, // no issue security level (Jira returns null when requested)
        // When the status last moved to another category (Jira sets it on create and on such a move).
        statuscategorychangedate: status === 'done' ? spec.resolutiondate || created : created,
        resolution: status === 'done' ? { id: '10000', name: 'Done' } : null,
      },
    };
    this.issues.set(key, issue);
    this.emit('avi:jira:created:issue', spec.reporter, { issue: this.eventIssue(issue) });
    for (const a of spec.attachments || []) {
      this.addAttachment(key, { ...a, author: a.author || spec.reporter, created: a.created || created });
    }
    for (const c of spec.comments || []) this.addCommentAs(key, c.author, c.text, c.created);
    return issue;
  }

  /** Attach a file as a user (or the app); emits avi:jira:created:attachment. */
  addAttachment(issueKey, { filename, bytes, mimeType = 'image/jpeg', author, created }) {
    const issue = this.mustIssue(issueKey);
    const id = String(this.nextAttachmentId++);
    const meta = {
      self: `${BASE}/rest/api/3/attachment/${id}`,
      id,
      filename,
      author: this.userRef(author),
      created: created || new Date().toISOString(),
      size: bytes.length,
      mimeType,
      content: `${BASE}/rest/api/3/attachment/content/${id}`,
      thumbnail: `${BASE}/rest/api/3/attachment/thumbnail/${id}`,
    };
    this.attachments.set(id, { meta, bytes: Buffer.from(bytes), issueKey: issue.key });
    issue.fields.attachment.push(meta);
    this.touch(issue);
    this.emit('avi:jira:created:attachment', author, {
      attachment: { id, fileName: filename, mimeType, size: bytes.length, issueId: issue.id, issueKey: issue.key, author: this.userRef(author) },
    });
    return meta;
  }

  removeAttachment(id) {
    const a = this.attachments.get(String(id));
    if (!a) return;
    const issue = this.mustIssue(a.issueKey);
    issue.fields.attachment = issue.fields.attachment.filter((m) => m.id !== String(id));
    this.attachments.delete(String(id));
  }

  addCommentAs(issueKey, accountId, text, created) {
    const issue = this.mustIssue(issueKey);
    const body = { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] };
    return this.pushComment(issue, accountId, body, created);
  }

  /** A user moves the issue through the workflow (runs validators, emits updated:issue). */
  async transitionAs(accountId, issueKey, to) {
    const t = TRANSITIONS.find((x) => x.to === to);
    const issue = this.mustIssue(issueKey);
    // The UI fills the transition screen's Resolution field with its default.
    const fields = to === 'done' && this.projectConfig(issue.fields.project.key).resolutionScreen ? { resolution: { id: RESOLUTIONS[0].id } } : null;
    const res = await this.doTransition(accountId, issue, t.id, fields);
    return { status: res.status, body: res.status === 204 ? null : await res.json() };
  }

  /** A user edits labels in the UI. */
  setLabelsAs(accountId, issueKey, labels) {
    const issue = this.mustIssue(issueKey);
    const from = issue.fields.labels.join(' ');
    issue.fields.labels = [...labels];
    this.touch(issue);
    this.emit('avi:jira:updated:issue', accountId, {
      issue: this.eventIssue(issue),
      changelog: { items: [{ field: 'labels', fieldId: 'labels', fromString: from, toString: labels.join(' ') }] },
    });
  }

  /** The search index catches up with every issue created while `indexLag` was on. */
  reindex() {
    this.unindexed.clear();
  }

  // -------------------------------------------------------------------------------------------
  // Introspection (test side)
  // -------------------------------------------------------------------------------------------

  issue(key) {
    return this.issues.get(key) || [...this.issues.values()].find((i) => i.id === String(key)) || null;
  }

  mustIssue(ref) {
    const i = this.issue(ref);
    if (!i) throw new Error(`FakeJira: no issue ${ref}`);
    return i;
  }

  property(issueKey, prop = 'ghostline') {
    return clone(this.mustIssue(issueKey).properties[prop]);
  }

  comments(issueKey) {
    return this.mustIssue(issueKey).fields.comment.comments;
  }

  commentTexts(issueKey) {
    return this.comments(issueKey).map((c) => adfText(c.body));
  }

  attachmentBytes(id) {
    return this.attachments.get(String(id))?.bytes ?? null;
  }

  // -------------------------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------------------------

  emit(type, actorAccountId, payload) {
    this.events.push({ eventType: type, atlassianId: actorAccountId, selfGenerated: actorAccountId === APP_ACCOUNT_ID, ...clone(payload) });
    // Issue history (GET /issue/{key}/changelog): who changed which field, oldest first.
    const issue = payload?.issue?.key ? this.issue(payload.issue.key) : null;
    if (issue && payload.changelog?.items?.length) {
      if (!issue.changelog) issue.changelog = [];
      issue.changelog.push({ id: String(issue.changelog.length + 1), author: this.userRef(actorAccountId), created: new Date().toISOString(), items: clone(payload.changelog.items) });
    }
  }

  eventIssue(issue) {
    return { id: issue.id, key: issue.key, fields: clone({ summary: issue.fields.summary, status: issue.fields.status, project: issue.fields.project, issuetype: { name: 'Task' } }) };
  }

  touch(issue) {
    const now = Date.now();
    const prev = Date.parse(issue.fields.updated) || 0;
    issue.fields.updated = new Date(Math.max(now, prev + 1)).toISOString();
  }

  /**
   * `properties`: comment properties as POSTed (`[{ key, value }]`). On a Jira Service Management project
   * (`addProject(key, name, { projectTypeKey: 'service_desk' })`) every comment carries `jsdPublic`, and
   * `sd.public.comment { internal: true }` makes it an internal note (`jsdPublic: false`), as Jira does.
   */
  pushComment(issue, accountId, body, created, properties = null) {
    const props = Array.isArray(properties) ? clone(properties) : [];
    const c = {
      self: `${BASE}/rest/api/3/issue/${issue.id}/comment/${this.nextCommentId}`,
      id: String(this.nextCommentId++),
      author: this.userRef(accountId),
      body: clone(body),
      created: created || new Date().toISOString(),
      updated: created || new Date().toISOString(),
    };
    if (props.length) c.properties = props;
    if (issue.fields.project?.projectTypeKey === 'service_desk') {
      c.jsdPublic = !props.some((pr) => pr?.key === 'sd.public.comment' && pr?.value?.internal === true);
    }
    issue.fields.comment.comments.push(c);
    issue.fields.comment.total = issue.fields.comment.comments.length;
    issue.fields.comment.maxResults = issue.fields.comment.total;
    this.touch(issue);
    return c;
  }

  canBrowse(accountId, issue) {
    if (accountId !== APP_ACCOUNT_ID && issue.restrictedTo && !issue.restrictedTo.has(accountId)) return false; // issue security level
    return this.hasPermission(accountId, 'BROWSE_PROJECTS', issue.fields.project.key);
  }

  /** Issue security level: only these users (and the app) can see the work item. */
  restrictIssue(issueKey, accountIds) {
    const issue = this.mustIssue(issueKey);
    issue.restrictedTo = new Set(accountIds);
    // As Jira returns the field once a level is set (null without one).
    issue.fields.security = { id: '10000', name: 'Restricted' };
  }

  /** Issue JSON as Jira returns it for a `fields` list. */
  render(issue, fieldsParam) {
    const wanted = fieldsParam == null || fieldsParam === '' || fieldsParam === '*all' || fieldsParam === '*navigable'
      ? Object.keys(issue.fields)
      : String(fieldsParam).split(',').map((f) => f.trim()).filter(Boolean);
    const fields = {};
    for (const f of wanted) {
      if (f.startsWith('-') || f === 'key' || f === 'id') continue; // top-level, always returned
      if (f in issue.fields) fields[f] = clone(issue.fields[f]);
      // Unknown fields are silently omitted by Jira, but we want to know if src asks for one.
      else this.unhandledNote(`unknown issue field requested: ${f}`);
    }
    return { expand: '', id: issue.id, self: `${BASE}/rest/api/3/issue/${issue.id}`, key: issue.key, fields };
  }

  unhandledNote(what) {
    if (!this.unhandled.includes(what)) this.unhandled.push(what);
  }

  async doTransition(accountId, issue, transitionId, fields = null) {
    const t = TRANSITIONS.find((x) => x.id === String(transitionId));
    if (!t) return jiraError(400, `Transition id '${transitionId}' is not valid for this issue.`);
    const cfg = this.projectConfig(issue.fields.project.key);
    let resolution = null;
    for (const f of Object.keys(fields || {})) {
      if (f !== 'resolution') {
        this.unhandledNote(`transition with unsupported field: ${f}`);
        return json(400, { errorMessages: [], errors: { [f]: `Field '${f}' cannot be set. It is not on the appropriate screen, or unknown.` } });
      }
    }
    if (fields?.resolution) {
      if (t.to !== 'done' || !cfg.resolutionScreen) {
        return json(400, { errorMessages: [], errors: { resolution: "Field 'resolution' cannot be set. It is not on the appropriate screen, or unknown." } });
      }
      resolution = RESOLUTIONS.find((r) => r.id === String(fields.resolution.id ?? '') || r.name === fields.resolution.name);
      if (!resolution) return json(400, { errorMessages: [], errors: { resolution: 'The resolution specified is invalid.' } });
    } else if (t.to === 'done' && cfg.resolutionScreen) {
      return json(400, { errorMessages: [], errors: { resolution: 'Resolution is required.' } });
    }
    if (!this.hasPermission(accountId, 'TRANSITION_ISSUES', issue.fields.project.key)) {
      return jiraError(403, 'You do not have permission to transition this issue.');
    }
    // Jira only offers the Resolution field to someone with Resolve issues.
    if (resolution && !this.hasPermission(accountId, 'RESOLVE_ISSUES', issue.fields.project.key)) {
      return json(400, { errorMessages: [], errors: { resolution: "Field 'resolution' cannot be set. It is not on the appropriate screen, or unknown." } });
    }
    if (issue.fields.status.name === STATUSES[t.to].name) return jiraError(400, `Issue is already in ${STATUSES[t.to].name}.`);
    // With the workflow model on, Jira only asks the app when the transition carries its rule.
    const wf = this.workflowsOn ? this.projectWorkflow(issue.fields.project.key) : null;
    const gated = !wf || (wf.transitions.find((x) => x.id === t.id)?.validators || []).some((v) => this.isGateRule(v));
    if (t.to === 'done' && gated) {
      for (const v of this.validators) {
        const verdict = await v({ issue: { id: issue.id, key: issue.key }, transition: { id: t.id, name: t.name }, actorAccountId: accountId });
        if (!verdict || verdict.result !== true) {
          return jiraError(400, verdict?.errorMessage || 'Workflow validator rejected the transition.');
        }
      }
    }
    const from = issue.fields.status;
    issue.fields.status = clone(STATUSES[t.to]);
    if (from.statusCategory?.key !== issue.fields.status.statusCategory?.key) issue.fields.statuscategorychangedate = new Date().toISOString();
    // Company-managed workflows set a resolution on Done; others only when the transition sends one.
    const resolved = t.to === 'done' && (resolution || cfg.resolutionOnDone);
    issue.fields.resolutiondate = resolved ? new Date().toISOString() : null;
    issue.fields.resolution = resolved ? clone(resolution || RESOLUTIONS[0]) : null;
    this.touch(issue);
    this.emit('avi:jira:updated:issue', accountId, {
      issue: this.eventIssue(issue),
      changelog: { items: [{ field: 'status', fieldId: 'status', from: from.id, fromString: from.name, to: issue.fields.status.id, toString: issue.fields.status.name }] },
    });
    return noContent();
  }

  // -------------------------------------------------------------------------------------------
  // HTTP entry point
  // -------------------------------------------------------------------------------------------

  /**
   * @param {{principal:'app'|'user', accountId:string, path:string, init?:RequestInit}} req
   * @returns {Promise<Response>}
   */
  async handle({ principal, accountId, path, init = {} }) {
    const method = String(init.method || 'GET').toUpperCase();
    const url = new URL(path, BASE);
    const p = url.pathname;
    const q = url.searchParams;
    const actor = principal === 'app' ? APP_ACCOUNT_ID : accountId;
    this.requests.push({ principal, accountId: actor, method, path });
    const body = () => {
      if (init.body == null) return {};
      const text = typeof init.body === 'string' ? init.body : Buffer.from(init.body).toString('utf8');
      return JSON.parse(text);
    };
    let m;

    // ---- issue property ----
    if ((m = p.match(/^\/rest\/api\/3\/issue\/([^/]+)\/properties\/([^/]+)$/))) {
      const issue = this.issue(decodeURIComponent(m[1]));
      if (!issue || (principal === 'user' && !this.canBrowse(actor, issue))) return jiraError(404, 'Issue does not exist or you do not have permission to see it.');
      const prop = decodeURIComponent(m[2]);
      if (method === 'GET') {
        if (!(prop in issue.properties)) return jiraError(404, `The property with key '${prop}' does not exist.`);
        return json(200, { key: prop, value: clone(issue.properties[prop]) });
      }
      if (method === 'PUT') {
        const raw = typeof init.body === 'string' ? init.body : Buffer.from(init.body).toString('utf8');
        if (Buffer.byteLength(raw, 'utf8') > MAX_PROPERTY_BYTES) return jiraError(400, 'The property value is too long.');
        const existed = prop in issue.properties;
        issue.properties[prop] = JSON.parse(raw);
        this.touch(issue);
        return json(existed ? 200 : 201, null);
      }
    }

    // ---- comments ----
    if ((m = p.match(/^\/rest\/api\/3\/issue\/([^/]+)\/changelog$/)) && method === 'GET') {
      const issue = this.issue(decodeURIComponent(m[1]));
      if (!issue || (principal === 'user' && !this.canBrowse(actor, issue))) return jiraError(404, 'Issue does not exist or you do not have permission to see it.');
      const all = issue.changelog || [];
      const startAt = Number(q.get('startAt') || 0);
      const maxResults = Number(q.get('maxResults') || 100);
      const values = clone(all.slice(startAt, startAt + maxResults));
      return json(200, { startAt, maxResults, total: all.length, isLast: startAt + values.length >= all.length, values });
    }
    if ((m = p.match(/^\/rest\/api\/3\/issue\/([^/]+)\/comment$/)) && method === 'POST') {
      const issue = this.issue(decodeURIComponent(m[1]));
      if (!issue) return jiraError(404, 'Issue does not exist.');
      const b = body();
      if (!b.body || b.body.type !== 'doc') return jiraError(400, 'Comment body must be an ADF document.');
      assertAdf(b.body);
      if (b.properties !== undefined && !(Array.isArray(b.properties) && b.properties.every((pr) => pr && typeof pr.key === 'string' && 'value' in pr))) {
        return jiraError(400, 'Comment properties must be a list of { key, value }.');
      }
      const c = this.pushComment(issue, actor, b.body, undefined, b.properties);
      return json(201, clone(c));
    }

    // ---- attachments upload ----
    if ((m = p.match(/^\/rest\/api\/3\/issue\/([^/]+)\/attachments$/)) && method === 'POST') {
      const issue = this.issue(decodeURIComponent(m[1]));
      if (!issue) return jiraError(404, 'Issue does not exist.');
      const headers = new Headers(init.headers || {});
      if (headers.get('x-atlassian-token') !== 'no-check') return jiraError(403, 'XSRF check failed');
      const ct = headers.get('content-type') || '';
      if (!ct.startsWith('multipart/form-data')) return jiraError(415, 'Unsupported media type');
      const form = await new Request(`${BASE}/upload`, { method: 'POST', headers: { 'content-type': ct }, body: init.body }).formData();
      const file = form.get('file');
      if (!file || typeof file === 'string') return jiraError(400, 'No file part named "file"');
      const bytes = Buffer.from(await file.arrayBuffer());
      const meta = this.addAttachment(issue.key, { filename: file.name, bytes, mimeType: file.type || 'application/octet-stream', author: actor });
      return json(200, [clone(meta)]);
    }

    // ---- attachment content / metadata ----
    if ((m = p.match(/^\/rest\/api\/3\/attachment\/content\/([^/]+)$/)) && method === 'GET') {
      const a = this.attachments.get(decodeURIComponent(m[1]));
      if (!a) return jiraError(404, 'Attachment not found');
      if (principal === 'user' && !this.canBrowse(actor, this.mustIssue(a.issueKey))) return jiraError(404, 'Attachment not found');
      if (init.redirect === 'manual') {
        return new Response(null, { status: 303, headers: { location: `${BASE}/file/${attachmentMediaId(a.meta.id)}/binary` } });
      }
      return new Response(a.bytes, { status: 200, headers: { 'content-type': a.meta.mimeType, 'content-length': String(a.bytes.length) } });
    }
    if ((m = p.match(/^\/rest\/api\/3\/attachment\/thumbnail\/([^/]+)$/)) && method === 'GET') {
      const a = this.attachments.get(decodeURIComponent(m[1]));
      if (!a) return jiraError(404, 'Attachment not found');
      if (principal === 'user' && !this.canBrowse(actor, this.mustIssue(a.issueKey))) return jiraError(404, 'Attachment not found');
      if (init.redirect === 'manual') {
        return new Response(null, { status: 303, headers: { location: `${BASE}/file/${attachmentMediaId(a.meta.id)}/thumbnail` } });
      }
      return new Response(a.bytes, { status: 200, headers: { 'content-type': a.meta.mimeType, 'content-length': String(a.bytes.length) } });
    }
    if ((m = p.match(/^\/rest\/api\/3\/attachment\/(\d+)$/)) && method === 'GET') {
      const a = this.attachments.get(m[1]);
      if (!a || (principal === 'user' && !this.canBrowse(actor, this.mustIssue(a.issueKey)))) return jiraError(404, 'Attachment not found');
      return json(200, clone(a.meta));
    }

    // ---- transitions ----
    if ((m = p.match(/^\/rest\/api\/3\/issue\/([^/]+)\/transitions$/))) {
      const issue = this.issue(decodeURIComponent(m[1]));
      if (!issue) return jiraError(404, 'Issue does not exist.');
      if (method === 'GET') {
        const withFields = String(q.get('expand') || '').split(',').includes('transitions.fields');
        const screen = this.projectConfig(issue.fields.project.key).resolutionScreen;
        const transitions = TRANSITIONS.filter((t) => STATUSES[t.to].name !== issue.fields.status.name).map((t) => ({
          id: t.id,
          name: t.name,
          to: clone(STATUSES[t.to]),
          hasScreen: screen && t.to === 'done',
          isGlobal: true,
          isInitial: false,
          isAvailable: true,
          isConditional: false,
          ...(withFields
            ? {
                fields:
                  screen && t.to === 'done'
                    ? { resolution: { required: true, schema: { type: 'resolution', system: 'resolution' }, name: 'Resolution', key: 'resolution', operations: ['set'], allowedValues: clone(RESOLUTIONS) } }
                    : {},
              }
            : {}),
        }));
        return json(200, { expand: 'transitions', transitions });
      }
      if (method === 'POST') {
        const b = body();
        return this.doTransition(actor, issue, b?.transition?.id, b?.fields || null);
      }
    }

    // ---- issue GET / PUT ----
    if ((m = p.match(/^\/rest\/api\/3\/issue\/([^/]+)$/))) {
      const issue = this.issue(decodeURIComponent(m[1]));
      if (method === 'GET') {
        if (!issue || (principal === 'user' && !this.canBrowse(actor, issue))) {
          return jiraError(404, 'Issue does not exist or you do not have permission to see it.');
        }
        return json(200, this.render(issue, q.get('fields')));
      }
      if (method === 'PUT') {
        if (!issue) return jiraError(404, 'Issue does not exist.');
        if (this.rejectNotifyUsersFalse && q.get('notifyUsers') === 'false') {
          return jiraError(403, 'To discard the user notification either admin or project admin permissions are required.');
        }
        const b = body();
        const before = [...issue.fields.labels];
        for (const op of b?.update?.labels || []) {
          if ('add' in op && !issue.fields.labels.includes(op.add)) issue.fields.labels.push(op.add);
          else if ('remove' in op) issue.fields.labels = issue.fields.labels.filter((l) => l !== op.remove);
          else if ('set' in op) issue.fields.labels = [...op.set];
        }
        if (Array.isArray(b?.fields?.labels)) issue.fields.labels = [...b.fields.labels];
        const other = Object.keys(b?.update || {}).filter((k) => k !== 'labels').concat(Object.keys(b?.fields || {}).filter((k) => k !== 'labels'));
        if (other.length) {
          this.unhandledNote(`issue edit of unsupported fields: ${other.join(',')}`);
          throw new Error(`FakeJira: unsupported issue edit fields ${other.join(',')}`);
        }
        for (const l of issue.fields.labels) if (/\s/.test(l)) return jiraError(400, 'Labels cannot contain spaces.');
        this.touch(issue);
        this.emit('avi:jira:updated:issue', actor, {
          issue: this.eventIssue(issue),
          changelog: { items: [{ field: 'labels', fieldId: 'labels', fromString: before.join(' '), toString: issue.fields.labels.join(' ') }] },
        });
        return noContent();
      }
    }

    // ---- attachment delete ----
    if ((m = p.match(/^\/rest\/api\/3\/attachment\/(\d+)$/)) && method === 'DELETE') {
      const a = this.attachments.get(m[1]);
      if (!a) return jiraError(404, `The attachment with id '${m[1]}' does not exist.`);
      const issue = this.mustIssue(a.issueKey);
      const projectKey = issue.fields.project.key;
      if (principal === 'user' && !this.canBrowse(actor, issue)) return jiraError(404, `The attachment with id '${m[1]}' does not exist.`);
      if (principal === 'app' && this.refuseAttachmentDeleteAsApp) return jiraError(this.refuseAttachmentDeleteAsApp, 'You do not have permission to delete attachments for this issue.');
      const own = a.meta.author?.accountId === actor;
      if (!this.hasPermission(actor, 'DELETE_ALL_ATTACHMENTS', projectKey) && !(own && this.hasPermission(actor, 'DELETE_OWN_ATTACHMENTS', projectKey))) {
        return jiraError(403, 'You do not have permission to delete attachments for this issue.');
      }
      this.removeAttachment(a.meta.id);
      this.touch(issue);
      return noContent();
    }

    // ---- issue links ----
    if (p === '/rest/api/3/issueLink' && method === 'POST') {
      const b = body();
      const inward = this.issue(b?.inwardIssue?.key);
      const outward = this.issue(b?.outwardIssue?.key);
      if (!inward || !outward) return jiraError(404, 'Issue does not exist.');
      // As a user Jira checks the user: both work items must be visible, and Link issues is needed in the
      // project of each. Jira answers 404 for either (it does not say which work item).
      if (principal === 'user') {
        if (!this.canBrowse(actor, inward) || !this.canBrowse(actor, outward)) return jiraError(404, 'Issue does not exist or you do not have permission to see it.');
        for (const side of [inward, outward]) {
          if (!this.hasPermission(actor, 'LINK_ISSUES', side.fields.project.key)) return jiraError(404, 'You do not have permission to link issues in this project.');
        }
      }
      if (!(this.linkTypes || ['Relates', 'Blocks', 'Duplicate', 'Cloners']).includes(b?.type?.name)) return jiraError(404, `No issue link type with name '${b?.type?.name}' found.`);
      const link = { id: String(this.nextLinkId++), type: b.type.name, inward: inward.key, outward: outward.key };
      this.links.push(link);
      inward.fields.issuelinks.push({ id: link.id, type: { name: link.type }, outwardIssue: { key: outward.key } });
      outward.fields.issuelinks.push({ id: link.id, type: { name: link.type }, inwardIssue: { key: inward.key } });
      return json(201, null);
    }

    // ---- search ----
    if (p === '/rest/api/3/search/jql' && method === 'POST') {
      const b = body();
      const all = this.runJql(b.jql, principal === 'user' ? actor : null);
      const start = b.nextPageToken ? Number(Buffer.from(b.nextPageToken, 'base64').toString('utf8')) : 0;
      const pageSize = Math.min(Number(b.maxResults) || 50, 5000);
      const page = all.slice(start, start + pageSize);
      const next = start + page.length;
      const fieldsParam = Array.isArray(b.fields) ? b.fields.join(',') : b.fields || 'id';
      const out = { issues: page.map((i) => this.render(i, fieldsParam === 'id' ? '' : fieldsParam)) };
      if (fieldsParam === 'id') for (const i of out.issues) i.fields = {};
      if (next < all.length) out.nextPageToken = Buffer.from(String(next)).toString('base64');
      out.isLast = next >= all.length;
      return json(200, out);
    }
    if (p === '/rest/api/3/search/approximate-count' && method === 'POST') {
      const b = body();
      return json(200, { count: this.runJql(b.jql, principal === 'user' ? actor : null).length });
    }

    // ---- permissions ----
    if (p === '/rest/api/3/permissions/check' && method === 'POST') {
      const b = body();
      if (!b.accountId) return jiraError(400, 'accountId is required.');
      const out = { globalPermissions: (b.globalPermissions ?? []).filter((perm) => this.hasPermission(b.accountId, perm, null)), projectPermissions: [] };
      for (const pp of b.projectPermissions ?? []) {
        for (const perm of pp.permissions ?? []) {
          const issues = (pp.issues ?? []).filter((id) => {
            const i = this.issue(String(id));
            return i && this.hasPermission(b.accountId, perm, i.fields.project.key);
          });
          out.projectPermissions.push({ permission: perm, issues, projects: [] });
        }
      }
      return json(200, out);
    }
    if (p === '/rest/api/3/mypermissions' && method === 'GET') {
      const perms = String(q.get('permissions') || '').split(',').filter(Boolean);
      if (!perms.length) return jiraError(400, 'The permissions query parameter is required.');
      let projectKey = q.get('projectKey');
      const issueKey = q.get('issueKey');
      if (issueKey) {
        const issue = this.issue(issueKey);
        if (!issue || (principal === 'user' && !this.canBrowse(actor, issue))) return jiraError(404, 'Issue does not exist.');
        projectKey = issue.fields.project.key;
      }
      if (projectKey && !this.projects.has(projectKey)) return jiraError(404, `No project could be found with key '${projectKey}'.`);
      const permissions = {};
      for (const perm of perms) {
        permissions[perm] = { key: perm, name: perm, type: 'PROJECT', havePermission: this.hasPermission(actor, perm, projectKey) };
      }
      return json(200, { permissions });
    }

    // ---- site info ----
    if (p.startsWith('/rest/api/3/status/') && method === 'GET') {
      const id = decodeURIComponent(p.slice('/rest/api/3/status/'.length));
      const st = Object.values(STATUSES).find((x) => x.id === id || x.name === id);
      return st ? json(200, clone(st)) : jiraError(404, `The status with id '${id}' does not exist.`);
    }
    if (p === '/rest/api/3/serverInfo' && method === 'GET') {
      return json(200, { baseUrl: BASE, version: '1001.0.0', deploymentType: 'Cloud', serverTitle: 'Fake Jira' });
    }
    if (p === '/rest/api/3/myself' && method === 'GET') {
      if (principal === 'app') return json(200, this.userRef(APP_ACCOUNT_ID));
      return json(200, this.userRef(actor));
    }

    // ---- projects ----
    if (p === '/rest/api/3/project/search' && method === 'GET') {
      const startAt = Number(q.get('startAt') || 0);
      const maxResults = Number(q.get('maxResults') || 50);
      // `keys=A&keys=B`: only those projects, as Jira filters (up to 50 keys).
      const wanted = q.getAll('keys');
      const visible = [...this.projects.values()]
        .filter((pr) => principal === 'app' || this.hasPermission(actor, 'BROWSE_PROJECTS', pr.key))
        .filter((pr) => !wanted.length || wanted.includes(pr.key))
        .sort((a, b) => (q.get('orderBy') === 'name' ? a.name.localeCompare(b.name) : a.key.localeCompare(b.key)));
      const values = visible.slice(startAt, startAt + maxResults).map((pr) => ({ ...pr, self: `${BASE}/rest/api/3/project/${pr.id}` }));
      return json(200, { startAt, maxResults, total: visible.length, isLast: startAt + values.length >= visible.length, values });
    }
    if ((m = p.match(/^\/rest\/api\/3\/project\/([^/]+)$/)) && method === 'GET') {
      const ref = decodeURIComponent(m[1]);
      const pr = this.projects.get(ref) || [...this.projects.values()].find((x) => x.id === ref);
      if (!pr || (principal === 'user' && !this.hasPermission(actor, 'BROWSE_PROJECTS', pr.key))) {
        return jiraError(404, `No project could be found with key '${ref}'.`);
      }
      return json(200, this.publicProject(pr));
    }
    if (p === '/rest/api/3/project' && method === 'POST') {
      if (!this.hasPermission(actor, 'ADMINISTER', null)) return jiraError(403, 'You must have global administrator rights in order to create projects.');
      const b = body();
      const errors = {};
      if (!/^[A-Z][A-Z0-9]{1,9}$/.test(String(b.key || ''))) errors.projectKey = 'Project keys must start with an uppercase letter, followed by one or more uppercase alphanumeric characters.';
      else if (this.projects.has(b.key)) errors.projectKey = `Project '${b.key}' uses this project key.`;
      if (!String(b.name || '').trim()) errors.projectName = 'You must specify a valid project name.';
      else if ([...this.projects.values()].some((x) => x.name.toLowerCase() === String(b.name).trim().toLowerCase())) errors.projectName = 'A project with that name already exists.';
      if (!b.leadAccountId || !this.users.has(b.leadAccountId)) errors.projectLead = 'The project lead specified does not exist.';
      const TEMPLATE_STYLES = {
        'com.pyxis.greenhopper.jira:gh-simplified-kanban-classic': { projectTypeKey: 'software', style: 'classic', resolutionScreen: true },
        'com.pyxis.greenhopper.jira:gh-simplified-agility-kanban': { projectTypeKey: 'software', style: 'next-gen', resolutionOnDone: false },
        'com.atlassian.jira-core-project-templates:jira-core-simplified-task-tracking': { projectTypeKey: 'business', style: 'classic', resolutionOnDone: true },
      };
      const tpl = TEMPLATE_STYLES[b.projectTemplateKey];
      if (!Object.keys(errors).length) {
        if (!tpl || (this.availableTemplates && !this.availableTemplates.includes(b.projectTemplateKey))) {
          errors.projectTemplateKey = 'The project template specified is not valid for this site.';
        } else if (tpl.projectTypeKey !== b.projectTypeKey) {
          errors.projectTypeKey = 'The project type does not match the template.';
        }
      }
      if (Object.keys(errors).length) return json(400, { errorMessages: [], errors });
      const pr = this.addProject(b.key, String(b.name).trim(), {
        projectTypeKey: tpl.projectTypeKey,
        style: tpl.style,
        lead: b.leadAccountId,
        resolutionScreen: tpl.resolutionScreen === true,
        resolutionOnDone: tpl.resolutionOnDone !== false,
        templateKey: b.projectTemplateKey,
      });
      return json(201, { self: `${BASE}/rest/api/3/project/${pr.id}`, id: Number(pr.id), key: pr.key });
    }

    // ---- create issue ----
    if ((m = p.match(/^\/rest\/api\/3\/issue\/createmeta\/([^/]+)\/issuetypes$/)) && method === 'GET') {
      const ref = decodeURIComponent(m[1]);
      const pr = this.projects.get(ref) || [...this.projects.values()].find((x) => x.id === ref);
      if (!pr || (principal === 'user' && !this.hasPermission(actor, 'CREATE_ISSUES', pr.key))) {
        return jiraError(404, `No project could be found with key '${ref}'.`);
      }
      const issueTypes = ISSUE_TYPES.map((t) => ({ self: `${BASE}/rest/api/3/issuetype/${t.id}`, ...clone(t) }));
      return json(200, { startAt: 0, maxResults: Number(q.get('maxResults') || 50), total: issueTypes.length, issueTypes });
    }
    if (p === '/rest/api/3/issue/bulkfetch' && method === 'POST') {
      const b = body();
      const ids = b.issueIdsOrKeys || [];
      if (!Array.isArray(ids) || ids.length > 100) return jiraError(400, 'issueIdsOrKeys must list 1-100 issues.');
      const issues = [];
      const issueErrors = [];
      for (const k of ids) {
        const issue = this.issue(String(k));
        if (issue && (principal === 'app' || this.canBrowse(actor, issue))) issues.push(this.render(issue, (b.fields || []).join(',')));
        else issueErrors.push(`Issue ${k} does not exist or you do not have permission to see it.`);
      }
      return json(200, { expand: '', issues, issueErrors });
    }
    if (p === '/rest/api/3/issue' && method === 'POST') {
      const b = body();
      const f = b?.fields || {};
      const pr = this.projects.get(f.project?.key) || [...this.projects.values()].find((x) => x.id === String(f.project?.id));
      if (!pr) return json(400, { errorMessages: [], errors: { project: 'Specify a valid project ID or key' } });
      if (!this.hasPermission(actor, 'CREATE_ISSUES', pr.key) || !this.hasPermission(actor, 'BROWSE_PROJECTS', pr.key)) {
        return json(400, { errorMessages: [], errors: { project: 'You do not have permission to create issues in this project.' } });
      }
      const errors = {};
      const type = ISSUE_TYPES.find((t) => t.id === String(f.issuetype?.id ?? '') || (f.issuetype?.name && t.name === f.issuetype.name));
      if (!type) errors.issuetype = 'Specify an issue type';
      else if (type.subtask) errors.parent = 'Given parent work item does not belong to appropriate hierarchy.';
      if (typeof f.summary !== 'string' || !f.summary.trim()) errors.summary = 'You must specify a summary of the issue.';
      else if (f.summary.length > 255) errors.summary = 'Summary must be less than 255 characters.';
      const known = new Set(['project', 'issuetype', 'summary', 'description', 'labels', 'assignee', 'reporter']);
      for (const k of Object.keys(f)) {
        if (!known.has(k)) {
          this.unhandledNote(`create issue with unsupported field: ${k}`);
          errors[k] = `Field '${k}' cannot be set. It is not on the appropriate screen, or unknown.`;
        }
      }
      // A field the project's create screen requires and the request did not send (e.g. a "Team" field).
      for (const name of this.projectConfig(pr.key).requiredOnCreate) if (f[name] == null) errors[name] = `${name} is required.`;
      if (f.labels !== undefined) {
        if (!this.projectConfig(pr.key).labelsOnCreateScreen) errors.labels = "Field 'labels' cannot be set. It is not on the appropriate screen, or unknown.";
        else if (!Array.isArray(f.labels) || f.labels.some((l) => typeof l !== 'string' || /\s/.test(l) || l.length > 255)) errors.labels = 'Labels cannot contain spaces.';
      }
      if (f.description != null) {
        try {
          if (f.description.type !== 'doc') throw new Error('description must be an ADF doc');
          assertAdf(f.description);
        } catch (e) {
          errors.description = `Operation value must be an Atlassian Document (${e.message}).`;
        }
      }
      if (Object.keys(errors).length) return json(400, { errorMessages: [], errors });
      const issue = this.createIssue({
        projectKey: pr.key,
        summary: f.summary,
        descriptionAdf: f.description || null,
        reporter: f.reporter?.accountId || actor,
        creator: actor,
        assignee: f.assignee?.accountId || null,
        labels: f.labels || [],
        issuetype: { id: type.id, name: type.name, subtask: false },
      });
      if (this.indexLag) this.unindexed.add(issue.key);
      return json(201, { id: issue.id, key: issue.key, self: `${BASE}/rest/api/3/issue/${issue.id}` });
    }

    // ---- workflows (bulk read, capabilities, usages, update) ----
    if (p === '/rest/api/3/workflows' && method === 'POST') {
      const b = body();
      const ids = new Set((b.workflowIds || []).map(String));
      const names = new Set((b.workflowNames || []).map(String));
      for (const pair of b.projectAndIssueTypes || []) {
        const pr = [...this.projects.values()].find((x) => x.id === String(pair?.projectId));
        if (!pr) return jiraError(400, `The project ${pair?.projectId} does not exist.`);
        if (!ISSUE_TYPES.some((t) => t.id === String(pair?.issueTypeId))) return jiraError(400, `The issue type ${pair?.issueTypeId} does not exist.`);
        if (principal === 'user' && !this.hasPermission(actor, 'ADMINISTER_PROJECTS', pr.key) && !this.hasPermission(actor, 'ADMINISTER', null)) {
          return jiraError(403, 'You do not have permission to view these workflows.');
        }
        if (pr.workflowId) ids.add(pr.workflowId);
      }
      const workflows = [...this.workflows.values()].filter((wf) => ids.has(wf.id) || names.has(wf.name));
      if (principal === 'user' && names.size && !this.hasPermission(actor, 'ADMINISTER', null)) return jiraError(403, 'You do not have permission to view these workflows.');
      return json(200, { workflows: workflows.map((wf) => this.renderWorkflow(wf)), statuses: this.workflowStatusList() });
    }
    if (p === '/rest/api/3/workflows/capabilities' && method === 'GET') {
      const wf = q.get('workflowId') ? this.workflows.get(q.get('workflowId')) : null;
      if (q.get('workflowId') && !wf) return jiraError(404, 'The workflow does not exist.');
      return json(200, {
        editorScope: wf?.scope?.type || 'GLOBAL',
        projectTypes: ['software', 'business'],
        systemRules: [],
        connectRules: [],
        triggerRules: [],
        forgeRules: [
          { id: GATE_EXTENSION_KEY, name: 'Ghostline proof-of-fix', description: 'Blocks the transition unless Ghostline has verified an after photo for this work item.', ruleKey: 'forge:expression-validator', ruleType: 'Validator' },
        ],
      });
    }
    if ((m = p.match(/^\/rest\/api\/3\/workflow\/([^/]+)\/projectUsages$/)) && method === 'GET') {
      const wf = this.workflows.get(decodeURIComponent(m[1]));
      if (!wf) return jiraError(404, 'The workflow does not exist.');
      return json(200, { workflowId: wf.id, projects: { values: this.projectsUsing(wf.id).map((pr) => ({ id: pr.id })) } });
    }
    if (p === '/rest/api/3/workflows/update/validation' && method === 'POST') {
      const b = body();
      const check = this.checkWorkflowUpdate(b?.payload, principal, actor);
      if (check.forbidden) return jiraError(principal === 'app' ? this.refuseWorkflowUpdateAsApp || 403 : 403, 'You do not have permission to update this workflow.');
      const errors = [...check.errors, ...(check.conflict ? [{ code: 'VERSION_CONFLICT', level: 'ERROR', message: 'The workflow was changed by someone else.', type: 'WORKFLOW' }] : [])];
      return json(200, { errors });
    }
    if (p === '/rest/api/3/workflows/update' && method === 'POST') {
      const b = body();
      const check = this.checkWorkflowUpdate(b, principal, actor);
      if (check.forbidden) return jiraError(principal === 'app' ? this.refuseWorkflowUpdateAsApp || 403 : 403, 'You do not have permission to update this workflow.');
      if (check.conflict) return jiraError(409, 'The workflow has been updated by another user. Refresh and try again.');
      if (check.errors.length) return json(400, { errorMessages: check.errors.map((e) => e.message), errors: {} });
      const updated = [];
      for (const w of b.workflows) {
        const wf = this.workflows.get(String(w.id));
        wf.statuses = clone(w.statuses);
        wf.transitions = clone(w.transitions).map((t) => ({ ...t, validators: (t.validators || []).map((v, i) => ({ id: v.id || `rule-${wf.version.versionNumber}-${t.id}-${i}`, ...v })) }));
        wf.version = { id: `${wf.id}-v${wf.version.versionNumber + 1}`, versionNumber: wf.version.versionNumber + 1 };
        updated.push(this.renderWorkflow(wf));
      }
      this.workflowUpdates.push({ principal, payload: clone(b) });
      return json(200, { workflows: updated, statuses: this.workflowStatusList(), taskId: null });
    }

    // ---- workflow rules (admin setup checklist) ----
    if (p === '/rest/api/3/workflow/rule/config' && method === 'GET') {
      if (principal !== 'app') return jiraError(403, 'Only Connect and Forge apps can read workflow rule configurations.');
      const types = String(q.get('types') || '').split(',');
      if (!types.includes('validator')) {
        this.unhandledNote(`workflow rule config types=${q.get('types')}`);
        return jiraError(400, 'types is required');
      }
      const startAt = Number(q.get('startAt') || 0);
      const maxResults = Number(q.get('maxResults') || 50);
      // Only the calling app's rules: the seeded ones plus the Done gate on modelled workflows.
      const modelled = [...this.workflows.values()]
        .map((wf) => ({
          workflowId: { name: wf.name, draft: false },
          validators: wf.transitions.flatMap((t) =>
            (t.validators || [])
              .filter((v) => String(v.parameters?.key || '').startsWith(`ari:cloud:ecosystem::extension/${FAKE_APP_ID}/`))
              .map((v) => ({ id: v.parameters.id, configuration: { value: v.parameters.config ?? '', disabled: v.parameters.disabled === 'true' }, transition: { id: Number(t.id), name: t.name } })),
          ),
        }))
        .filter((x) => x.validators.length);
      const all = [...this.workflowRules, ...modelled];
      const values = all.slice(startAt, startAt + maxResults).map(clone);
      return json(200, { startAt, maxResults, total: all.length, isLast: startAt + values.length >= all.length, values });
    }

    const what = `${principal} ${method} ${path}`;
    this.unhandled.push(what);
    throw new Error(`FakeJira: unhandled route ${what}`);
  }

  // -------------------------------------------------------------------------------------------
  // JQL
  // -------------------------------------------------------------------------------------------

  runJql(jql, userAccountId) {
    const { where, orderBy } = parseJql(jql, (msg) => {
      this.unhandled.push(`JQL: ${msg} in «${jql}»`);
      throw new Error(`FakeJira: unsupported JQL (${msg}): ${jql}`);
    });
    let list = [...this.issues.values()].filter((i) => !this.unindexed.has(i.key) && where(i, this));
    if (userAccountId) list = list.filter((i) => this.canBrowse(userAccountId, i));
    if (orderBy.length) {
      list.sort((a, b) => {
        for (const { field, dir } of orderBy) {
          const va = sortValue(a, field);
          const vb = sortValue(b, field);
          if (va < vb) return dir === 'DESC' ? 1 : -1;
          if (va > vb) return dir === 'DESC' ? -1 : 1;
        }
        return 0;
      });
    } else {
      list.sort((a, b) => Number(b.id) - Number(a.id));
    }
    return list;
  }
}

function sortValue(issue, field) {
  switch (field) {
    case 'resolved':
    case 'resolutiondate':
      return issue.fields.resolutiondate || '';
    case 'updated':
      return issue.fields.updated || '';
    case 'created':
      return issue.fields.created || '';
    case 'key':
      return Number(issue.id);
    default:
      throw new Error(`FakeJira: unsupported ORDER BY ${field}`);
  }
}

/** Plain text of an ADF doc. */
export function adfText(node) {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(adfText).join('');
  if (node.type === 'text') return node.text || '';
  if (node.type === 'inlineCard') return node.attrs?.url || '';
  const inner = adfText(node.content || []);
  return ['paragraph', 'heading', 'listItem', 'tableRow'].includes(node.type) ? `${inner}\n` : inner;
}

/** Light ADF validation: Jira rejects text nodes with empty text and unknown node types. */
function assertAdf(node) {
  const KNOWN = new Set(['doc', 'paragraph', 'text', 'heading', 'bulletList', 'orderedList', 'listItem', 'table', 'tableRow', 'tableHeader', 'tableCell', 'hardBreak', 'rule', 'panel', 'codeBlock', 'blockquote', 'mention', 'emoji', 'inlineCard', 'status', 'mediaSingle', 'media']);
  const walk = (n) => {
    if (!n || typeof n !== 'object') throw new Error('FakeJira: ADF node is not an object');
    if (!KNOWN.has(n.type)) throw new Error(`FakeJira: unknown ADF node type ${n.type}`);
    if (n.type === 'text' && (typeof n.text !== 'string' || n.text.length === 0)) throw new Error('FakeJira: ADF text node with empty text (Jira returns 400)');
    for (const c of n.content || []) walk(c);
  };
  walk(node);
}

// ---------------------------------------------------------------------------------------------
// Tiny JQL parser: AND/OR of simple clauses with parentheses, plus ORDER BY.
// ---------------------------------------------------------------------------------------------

function tokenize(s, fail) {
  const out = [];
  const re = /\s*(?:(\()|(\))|(,)|(>=|<=|!=|=|>|<)|("(?:[^"\\]|\\.)*")|('(?:[^'\\]|\\.)*')|([A-Za-z0-9_.\-+]+))/y;
  let i = 0;
  while (i < s.length) {
    if (/^\s*$/.test(s.slice(i))) break;
    re.lastIndex = i;
    const m = re.exec(s);
    if (!m) fail(`cannot tokenize at «${s.slice(i)}»`);
    i = re.lastIndex;
    if (m[1]) out.push({ t: '(' });
    else if (m[2]) out.push({ t: ')' });
    else if (m[3]) out.push({ t: ',' });
    else if (m[4]) out.push({ t: 'op', v: m[4] });
    else if (m[5] || m[6]) out.push({ t: 'str', v: (m[5] || m[6]).slice(1, -1) });
    else out.push({ t: 'word', v: m[7] });
  }
  return out;
}

function relativeDate(v, fail) {
  const m = String(v).match(/^([-+]?\d+)([dwh])$/);
  if (m) {
    const unit = { d: DAY, w: 7 * DAY, h: 60 * 60 * 1000 }[m[2]];
    return Date.now() + Number(m[1]) * unit;
  }
  const t = Date.parse(v);
  if (!Number.isFinite(t)) fail(`bad date ${v}`);
  return t;
}

function compare(a, op, b) {
  switch (op) {
    case '=':
      return a === b;
    case '!=':
      return a !== b;
    case '>=':
      return a >= b;
    case '<=':
      return a <= b;
    case '>':
      return a > b;
    case '<':
      return a < b;
    default:
      return false;
  }
}

export function parseJql(jql, fail) {
  const tokens = tokenize(String(jql || ''), fail);
  let pos = 0;
  const peek = () => tokens[pos];
  const next = () => tokens[pos++];
  const isWord = (tok, w) => tok && tok.t === 'word' && tok.v.toUpperCase() === w;

  const value = () => {
    const tok = next();
    if (!tok || (tok.t !== 'word' && tok.t !== 'str')) fail('expected a value');
    return tok.v;
  };
  const list = () => {
    if (next()?.t !== '(') fail('expected (');
    const vals = [value()];
    while (peek()?.t === ',') {
      next();
      vals.push(value());
    }
    if (next()?.t !== ')') fail('expected )');
    return vals;
  };

  const clause = () => {
    if (peek()?.t === '(') {
      next();
      const e = orExpr();
      if (next()?.t !== ')') fail('expected )');
      return e;
    }
    const fieldTok = next();
    if (!fieldTok || fieldTok.t !== 'word') fail('expected a field');
    const field = fieldTok.v.toLowerCase();
    let op;
    if (isWord(peek(), 'IN')) {
      next();
      op = 'in';
    } else if (isWord(peek(), 'NOT') && isWord(tokens[pos + 1], 'IN')) {
      pos += 2;
      op = 'not in';
    } else if (isWord(peek(), 'IS')) {
      next();
      const neg = isWord(peek(), 'NOT');
      if (neg) next();
      if (!isWord(next(), 'EMPTY')) fail('expected EMPTY');
      op = neg ? 'is not empty' : 'is empty';
    } else {
      const o = next();
      if (!o || o.t !== 'op') fail(`expected an operator after ${field}`);
      op = o.v;
    }
    const rhs = op === 'in' || op === 'not in' ? list() : op.startsWith('is') ? null : value();
    return buildPredicate(field, op, rhs, fail);
  };
  const andExpr = () => {
    const parts = [clause()];
    while (isWord(peek(), 'AND')) {
      next();
      parts.push(clause());
    }
    return (i, j) => parts.every((p) => p(i, j));
  };
  function orExpr() {
    const parts = [andExpr()];
    while (isWord(peek(), 'OR')) {
      next();
      parts.push(andExpr());
    }
    return (i, j) => parts.some((p) => p(i, j));
  }

  let where = () => true;
  if (tokens.length && !isWord(tokens[0], 'ORDER')) where = orExpr();
  const orderBy = [];
  if (isWord(peek(), 'ORDER')) {
    next();
    if (!isWord(next(), 'BY')) fail('expected BY');
    do {
      if (peek()?.t === ',') next();
      const f = next();
      if (!f || f.t !== 'word') fail('expected an ORDER BY field');
      let dir = 'ASC';
      if (isWord(peek(), 'ASC') || isWord(peek(), 'DESC')) dir = next().v.toUpperCase();
      orderBy.push({ field: f.v.toLowerCase(), dir });
    } while (peek()?.t === ',');
  }
  if (pos < tokens.length) fail(`unexpected «${tokens[pos].v ?? tokens[pos].t}»`);
  return { where, orderBy };
}

function buildPredicate(field, op, rhs, fail) {
  const ci = (s) => String(s).toLowerCase();
  const setOp = (getter) => {
    if (op === '=') return (i) => ci(getter(i)) === ci(rhs);
    if (op === '!=') return (i) => ci(getter(i)) !== ci(rhs);
    if (op === 'in') return (i) => rhs.map(ci).includes(ci(getter(i)));
    if (op === 'not in') return (i) => !rhs.map(ci).includes(ci(getter(i)));
    fail(`operator ${op} not supported for ${field}`);
  };
  switch (field) {
    case 'project':
      return setOp((i) => i.fields.project.key);
    case 'key':
    case 'issuekey':
      return setOp((i) => i.key);
    case 'statuscategory': {
      // Like Jira: a status category matches by its key ('done', the same on every site language), its
      // (translated) name or its id.
      const forms = (i) => {
        const c = i.fields.status.statusCategory;
        return [c.key, c.name, String(c.id)].map(ci);
      };
      const hit = (i, v) => forms(i).includes(ci(v));
      if (op === '=') return (i) => hit(i, rhs);
      if (op === '!=') return (i) => !hit(i, rhs);
      if (op === 'in') return (i) => rhs.some((v) => hit(i, v));
      if (op === 'not in') return (i) => !rhs.some((v) => hit(i, v));
      return fail(`operator ${op} not supported for ${field}`);
    }
    case 'status':
      return setOp((i) => i.fields.status.name);
    case 'labels': {
      const has = (i, l) => i.fields.labels.map(ci).includes(ci(l));
      if (op === '=') return (i) => has(i, rhs);
      // Like Jira: != / NOT IN never match a work item with no labels (hence `labels IS EMPTY OR ...`).
      if (op === '!=') return (i) => i.fields.labels.length > 0 && !has(i, rhs);
      if (op === 'in') return (i) => rhs.some((l) => has(i, l));
      if (op === 'not in') return (i) => i.fields.labels.length > 0 && !rhs.some((l) => has(i, l));
      if (op === 'is empty') return (i) => i.fields.labels.length === 0;
      if (op === 'is not empty') return (i) => i.fields.labels.length > 0;
      return fail(`operator ${op} not supported for labels`);
    }
    case 'resolved':
    case 'resolutiondate':
    case 'created':
    case 'updated': {
      const key = field === 'resolved' ? 'resolutiondate' : field;
      if (op === 'is empty') return (i) => !i.fields[key];
      if (op === 'is not empty') return (i) => Boolean(i.fields[key]);
      if (!['>=', '<=', '>', '<', '='].includes(op)) return fail(`operator ${op} not supported for ${field}`);
      const t = relativeDate(rhs, fail);
      return (i) => {
        const v = Date.parse(i.fields[key] || '');
        return Number.isFinite(v) && compare(v, op, t);
      };
    }
    default: {
      const alias = ENTITY_ALIASES[field];
      if (!alias) return fail(`unknown field ${field}`);
      const get = (i) => i.properties[alias.property]?.[alias.path];
      if (alias.type === 'number') {
        if (!['>=', '<=', '>', '<', '=', '!='].includes(op)) return fail(`operator ${op} not supported for ${field}`);
        return (i) => {
          const v = get(i);
          return typeof v === 'number' && compare(v, op, Number(rhs));
        };
      }
      if (op === 'is empty') return (i) => get(i) == null;
      if (op === 'is not empty') return (i) => get(i) != null;
      const pred = setOp((i) => get(i) ?? '\u0000');
      return (i) => get(i) != null && pred(i);
    }
  }
}
