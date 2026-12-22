// Publish Ghostline proof-of-fix evidence into the Teamwork Graph.
//
// Each verified / failed / reviewed work item becomes ONE `atlassian:document` object, associated to
// its Jira work item (`issueIdOrKeys`). Rovo Search, Rovo Chat and agents then see the evidence as
// context next to the work item: "is FAC-12 really fixed?" can be answered from the graph alone.
//
// The object is an upsert keyed by the Jira issue id, so re-verifying or reviewing the same work item
// replaces the previous evidence instead of piling up documents.
//
// Everything here degrades gracefully: no connection -> { skipped }, any failure -> { error }.
// publishEvidence() never throws, so it is safe to call from queue consumers.
import { graph } from '@forge/teamwork-graph';
import { STATUS, ANSWER } from '../contracts.js';
import { certaintyText, describeFlag } from '../pipeline/verdict.js';
import { getIssue, getState, requestJiraRaw, route } from '../pipeline/jira.js';
import { getConnection, recordStats } from './connection.js';
import { isProjectOpenToWorkspace } from './audience.js';
import { isLivecheckIssue } from '../pipeline/livecheck.js';
import { nameable, unnamedPhrase } from '../security/restricted.js';

export const EVIDENCE_OBJECT_TYPE = 'atlassian:document';
export const SCHEMA_VERSION = '1.0';
/** @forge/teamwork-graph rejects more than 100 objects per setObjects call. */
export const MAX_OBJECTS_PER_CALL = 100;
export const MAX_TEXT_CHARS = 8000;
// `security` is read so work items under an issue-security level are never published (see buildEvidenceObject).
// `labels` so live-check work items (tools/live-check) are never published either.
export const ISSUE_FIELDS = ['summary', 'assignee', 'reporter', 'created', 'status', 'project', 'resolutiondate', 'security', 'labels'];
const PUBLISH_TIMEOUT_MS = 15000;
/** Don't start a setObjects call with less than this left on the caller's budget. */
const MIN_SEND_MS = 2000;
/** After a failed /serverInfo call, don't retry it for this long (a backfill resolves the URL per issue). */
const SERVER_INFO_RETRY_MS = 60000;

/**
 * Statuses that carry a verdict worth publishing, with the wording used in the document.
 * The document is a snapshot that stays in the graph when an admin later turns the Done gate on or off
 * for a project or workflow, so the gate lines never claim Done is blocked outright: they say what the
 * result means where the gate is on (as the review comment does only where Jira blocks Done, #287).
 */
export const OUTCOMES = {
  [STATUS.PASS]: { label: 'Verified', gate: 'The Ghostline Done gate lets this work item move to Done.' },
  [STATUS.FAIL]: { label: 'Not fixed', gate: "Where the Ghostline Done gate is on, this work item can't move to Done until a new after photo shows the fix." },
  [STATUS.UNCERTAIN]: { label: 'Needs review', gate: 'Waiting for a reviewer in the Ghostline review queue.' },
  [STATUS.OVERRIDDEN_PASS]: { label: 'Approved by a reviewer', gate: 'A reviewer approved the fix; the Done gate lets it move to Done.' },
  [STATUS.OVERRIDDEN_FAIL]: {
    label: 'Rejected by a reviewer',
    gate: "A reviewer rejected the fix. Where the Ghostline Done gate is on, this work item can't move to Done until a new after photo shows the fix.",
  },
};
export const PUBLISHABLE_STATUSES = Object.keys(OUTCOMES);

const ANSWER_TEXT = { [ANSWER.YES]: 'Yes', [ANSWER.NO]: 'No', [ANSWER.UNCERTAIN]: 'Unclear' };
const answer = (a) => ANSWER_TEXT[a] || 'Unclear';
/** The visual check's own verdict in glossary words (before any reviewer decision). */
const VERDICT_TEXT = { pass: 'Verified', fail: 'Not fixed', uncertain: 'Needs review' };
/** "sure, 91%" (design system rule 5); null without a number. */
const certaintyOf = (n) => (n == null || !Number.isFinite(Number(n)) ? null : certaintyText(Math.round(Number(n))));
const errMsg = (e) => (e && e.message ? String(e.message) : String(e));
const clip = (s, n) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
const isoOr = (...candidates) => {
  for (const c of candidates) {
    if (!c) continue;
    const t = Date.parse(c);
    if (Number.isFinite(t)) return new Date(t).toISOString();
  }
  return null;
};

/** External id of the evidence object for a work item (stable across re-verifications and key moves). */
export function evidenceObjectId(issue) {
  const id = issue?.id ?? issue?.key;
  return `ghostline-evidence-${id}`;
}

/**
 * Site base URL from an issue's `self` link ("https://x.atlassian.net/rest/api/3/issue/1" -> "https://x.atlassian.net").
 * Inside Forge, `self` links usually point at the API gateway
 * ("https://api.atlassian.com/ex/jira/<cloudId>/rest/api/3/issue/1"), which is not a browsable site URL:
 * those return null so the caller falls back to /serverInfo.
 */
export function baseUrlFromSelf(self) {
  if (typeof self !== 'string') return null;
  const m = self.match(/^(https:\/\/[^/]+(?:\/[^/]+)*?)\/rest\/api\//);
  if (!m) return null;
  let host;
  try {
    host = new URL(m[1]).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (host === 'api.atlassian.com' || host.endsWith('.api.atlassian.com') || /\/ex\/jira\//.test(m[1])) return null;
  return m[1];
}

/** True when the work item sits under an issue-security level (only some users can browse it). */
export function isSecurityRestricted(issue) {
  const sec = issue?.fields?.security;
  return Boolean(sec && (sec.id != null || sec.name || typeof sec === 'string'));
}

/** Plain-text evidence summary (what Rovo reads and indexes). Pure. */
export function buildEvidenceText(issue, state) {
  const key = issue?.key ?? '?';
  const f = issue?.fields ?? {};
  const v = state?.verdict ?? {};
  const b = state?.baseline ?? {};
  const outcome = OUTCOMES[state?.status] ?? OUTCOMES[STATUS.UNCERTAIN];
  const conf = certaintyOf(v.confidence ?? state?.confidence);
  const lines = [];
  lines.push(`Ghostline fix check for Jira work item ${key}${f.summary ? `: "${clip(f.summary, 200)}"` : ''}.`);
  lines.push(`Result: ${outcome.label} (the visual check said ${VERDICT_TEXT[v.verdict] ?? VERDICT_TEXT.uncertain}${conf ? `, ${conf}` : ''}). ${outcome.gate}`);
  if (f.project?.key || f.project?.name) lines.push(`Project: ${[f.project?.name, f.project?.key && `(${f.project.key})`].filter(Boolean).join(' ')}.`);
  if (f.assignee?.displayName) lines.push(`Assignee (who did the repair): ${f.assignee.displayName}.`);
  if (f.status?.name) lines.push(`Jira status: ${f.status.name}.`);
  if (b.defectLabel || b.defectDescription) {
    lines.push(`Reported problem (before photo): ${clip([b.defectLabel, b.defectDescription].filter(Boolean).join('. '), 400)}.`);
  }
  if (b.sceneDescription) lines.push(`Place or asset: ${clip(b.sceneDescription, 300)}.`);
  lines.push('');
  lines.push('The three questions (after photo compared with the before photo):');
  lines.push(`- Same place? ${answer(v.samePlace)}`);
  lines.push(`- Fixed? ${answer(v.defectResolved)}`);
  lines.push(`- Matches the comment? ${answer(v.claimSupported)}`);
  if (v.resolutionComment) lines.push(`Technician's resolution comment: "${clip(v.resolutionComment, 500)}"`);
  const reasons = (v.reasons || []).filter(Boolean).slice(0, 8);
  if (reasons.length) {
    lines.push('');
    lines.push('Why:');
    for (const r of reasons) lines.push(`- ${clip(r, 300)}`);
  }
  const flags = (v.flags || []).filter((x) => x && x.code);
  lines.push('');
  if (flags.length) {
    lines.push('Photo checks that raised something:');
    for (const fl of flags) lines.push(`- ${fl.hard ? 'Failed' : 'Warning'}: ${clip(describeFlag(fl), 300)}`);
  } else {
    lines.push('Photo checks (capture time, reused photo, location): nothing raised.');
  }
  if (state?.review?.decision) {
    const r = state.review;
    lines.push('');
    lines.push(`Reviewer decision: ${r.decision === 'approve' ? 'approved' : 'rejected'}${r.at ? ` on ${r.at.slice(0, 10)}` : ''}${r.note ? `. Note: "${clip(r.note, 300)}"` : ''}.`);
  }
  // A match stored as restricted (#448) is counted, never named: this text is read by everyone who can
  // see this work item, and the earlier one sits behind a security level this one doesn't share. So is
  // one stored as unchecked, whose level could not be read (#457).
  const rec = nameable((state?.recurrenceOf || []).filter((x) => x && x.issueKey));
  const earlier = [rec.keys.join(', '), rec.unnamed.length ? unnamedPhrase(rec.unnamed.length) : ''].filter(Boolean).join(' and ');
  if (earlier) {
    lines.push('');
    lines.push(`Came back: this problem was closed as Done before in ${earlier} (same asset, matched by photo similarity).`);
  }
  if (v.evidenceAttachmentId) lines.push(`The evidence image (before and after photos, marked up) is attached to ${key} (attachment ${v.evidenceAttachmentId}).`);
  lines.push('');
  lines.push(`Checked by Ghostline${v.model ? ` with ${v.model}` : ''}${v.createdAt ? ` at ${v.createdAt}` : ''}.`);
  const text = lines.join('\n');
  return text.length > MAX_TEXT_CHARS ? `${text.slice(0, MAX_TEXT_CHARS - 1)}…` : text;
}

/**
 * Build the Teamwork Graph `atlassian:document` object for a work item's Ghostline state. Pure.
 * Returns null when the state has nothing to publish (no verdict yet / still verifying).
 *
 * Permissions: the connector does not replicate Jira permissions (no end-user OAuth), so per the
 * connector docs the object is scoped to the Atlassian workspace (ATLASSIAN_WORKSPACE principal).
 * The admin sees `replicatesPermissions: false` before creating the connection. Work items under an
 * issue-security level, or in a project not everyone can browse, are therefore never published
 * (isProjectOpenToWorkspace is checked by the callers: it needs Jira).
 *
 * @param {{issue:{id?:string,key:string,self?:string,fields?:object}, state:object, baseUrl:string, now?:number}} args
 */
export function buildEvidenceObject({ issue, state, baseUrl, now = Date.now() }) {
  if (!issue?.key || !state || !OUTCOMES[state.status] || !state.verdict) return null;
  // Workspace-visible objects must never leak work items that only some users can browse.
  if (isSecurityRestricted(issue)) return null;
  // Live-check work items are deployment tests, not evidence anyone should find in Rovo.
  if (isLivecheckIssue(issue)) return null;
  if (!baseUrl) return null;
  const nowIso = new Date(now).toISOString();
  const f = issue.fields ?? {};
  const outcome = OUTCOMES[state.status];
  const createdAt = isoOr(state.baseline?.createdAt, f.created, state.verdict?.createdAt, nowIso);
  let lastUpdatedAt = isoOr(state.review?.at, state.updatedAt, state.verdict?.createdAt, nowIso);
  if (Date.parse(lastUpdatedAt) < Date.parse(createdAt)) lastUpdatedAt = createdAt;
  const summary = f.summary ? ` ${clip(f.summary, 120)}` : '';
  const conf = certaintyOf(state.verdict?.confidence ?? state.confidence);
  return {
    schemaVersion: SCHEMA_VERSION,
    id: evidenceObjectId(issue),
    // Strictly increasing per object: later publishes always win over earlier ones.
    updateSequenceNumber: Math.max(1, Math.floor(now)),
    displayName: clip(`Proof-of-fix evidence ${issue.key}${summary}: ${outcome.label}`, 255),
    description: clip(
      `Ghostline result for ${issue.key}: ${outcome.label}${conf ? ` (${conf})` : ''}. ${outcome.gate}`,
      500,
    ),
    url: `${String(baseUrl).replace(/\/+$/, '')}/browse/${encodeURIComponent(issue.key)}`,
    createdAt,
    lastUpdatedAt,
    permissions: [{ accessControls: [{ principals: [{ type: 'ATLASSIAN_WORKSPACE' }] }] }],
    associations: {
      lastUpdatedAt,
      set: [{ associationType: 'issueIdOrKeys', values: [issue.key] }],
    },
    'atlassian:document': {
      type: { category: 'DOCUMENT', mimeType: 'text/plain', fileExtension: 'txt' },
      content: { mimeType: 'text/plain', text: buildEvidenceText(issue, state) },
      labels: ['ghostline', 'proof-of-fix', `ghostline-${state.status}`],
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Network
// ---------------------------------------------------------------------------------------------

let cachedBaseUrl = null;
let serverInfoFailedAt = 0;

const cleanSiteUrl = (u) => (typeof u === 'string' && /^https:\/\/[^/\s]+/.test(u) && baseUrlFromSelf(`${u.replace(/\/+$/, '')}/rest/api/3/x`) ? u.replace(/\/+$/, '') : null);

/**
 * Browsable site base URL, in order of preference:
 *   1. `siteUrl` from the Forge invocation context, when the caller has one
 *   2. Jira /rest/api/3/serverInfo `baseUrl` (cached per function instance)
 *   3. the issue's `self` link, unless it is an api.atlassian.com gateway link
 * @param {object} [issue]
 * @param {{siteUrl?:string}} [opts]
 */
export async function resolveBaseUrl(issue, opts = {}) {
  const fromContext = cleanSiteUrl(opts?.siteUrl);
  if (fromContext) return fromContext;
  if (cachedBaseUrl) return cachedBaseUrl;
  if (Date.now() - serverInfoFailedAt > SERVER_INFO_RETRY_MS) {
    try {
      const res = await requestJiraRaw(route`/rest/api/3/serverInfo`, { headers: { Accept: 'application/json' } });
      if (res?.ok) {
        const body = await res.json();
        cachedBaseUrl = cleanSiteUrl(body?.baseUrl);
      }
    } catch (e) {
      console.warn(`[ghostline] twg: serverInfo failed: ${errMsg(e)}`);
    }
    if (!cachedBaseUrl) serverInfoFailedAt = Date.now();
  }
  return cachedBaseUrl ?? baseUrlFromSelf(issue?.self);
}

/** Test hook. */
export function _resetBaseUrlCache() {
  cachedBaseUrl = null;
  serverInfoFailedAt = 0;
}

function withTimeout(promise, ms, what) {
  let t;
  const timeout = new Promise((_, reject) => {
    t = setTimeout(() => reject(new Error(`${what} timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(t));
}

/**
 * setObjects in chunks of 100. Never throws.
 *
 * Stops before starting a batch when less than ~2s of the caller's `deadline` remains, and caps each
 * call at the remaining budget, so it never runs a Forge function past its platform timeout. Objects
 * that were never sent are counted in `unsent` (the caller reports `truncated`).
 *
 * @param {object[]} objects
 * @param {string} connectionId
 * @param {{deadline?:number, operationType?:'NORMAL'|'BACKFILL'}} [opts]
 * @returns {Promise<{accepted:number, rejected:{id:string, error:string}[], errors:string[], unsent:number}>}
 */
export async function sendObjects(objects, connectionId, { deadline = Infinity, operationType } = {}) {
  const out = { accepted: 0, rejected: [], errors: [], unsent: 0 };
  for (let i = 0; i < objects.length; i += MAX_OBJECTS_PER_CALL) {
    const batch = objects.slice(i, i + MAX_OBJECTS_PER_CALL);
    const remaining = deadline - Date.now();
    if (remaining < MIN_SEND_MS) {
      out.unsent = objects.length - i;
      break;
    }
    const request = { objects: batch, connectionId };
    if (operationType === 'BACKFILL' || operationType === 'NORMAL') request.operationType = operationType;
    try {
      const res = await withTimeout(graph.setObjects(request), Math.min(PUBLISH_TIMEOUT_MS, remaining), 'setObjects');
      if (!res?.success) {
        out.errors.push(res?.error ? String(res.error) : 'the Teamwork Graph gave no reason');
        continue;
      }
      const rejected = res.results?.rejected ?? [];
      for (const r of rejected) out.rejected.push({ id: rejectedId(r), error: rejectedReason(r) });
      const accepted = res.results?.accepted;
      out.accepted += Array.isArray(accepted) ? accepted.length : batch.length - rejected.length;
    } catch (e) {
      out.errors.push(errMsg(e));
    }
  }
  return out;
}

/** Id of a rejected object. SDK shape: `{ key: { entityType, entityId: { id } }, errors: [{ message, key }] }`. */
export function rejectedId(r) {
  const k = r?.key?.entityId ?? r?.entityId ?? r?.key ?? r?.id;
  if (k && typeof k === 'object') {
    const v = k.id ?? k.externalId ?? Object.values(k).find((x) => typeof x === 'string' || typeof x === 'number');
    return String(v ?? '?');
  }
  return String(k ?? '?');
}
function rejectedReason(r) {
  const e = r?.errors ?? r?.error ?? r?.message;
  if (Array.isArray(e)) return e.map((x) => (typeof x === 'string' ? x : x?.message || JSON.stringify(x))).join('; ');
  return typeof e === 'string' ? e : e ? JSON.stringify(e) : 'rejected';
}

/**
 * Publish (upsert) the evidence document for one work item. Never throws.
 *
 * @param {string} issueKey
 * @param {object} [state]   Ghostline issue state; read from the issue property when omitted.
 * @param {{issue?:object, connection?:object, now?:number, siteUrl?:string, timeoutMs?:number}} [opts]
 *   `timeoutMs` caps the whole publish (Jira reads + setObjects); use it from resolvers that have
 *   other work to finish inside the 25s platform limit.
 * @returns {Promise<{ok:true, objectId:string}|{skipped:string}|{error:string}>}
 */
export async function publishEvidence(issueKey, state, opts = {}) {
  const ms = Number(opts?.timeoutMs);
  if (Number.isFinite(ms) && ms > 0) {
    try {
      return await withTimeout(publishOne(issueKey, state, { ...opts, deadline: Date.now() + ms }), ms, `publish ${issueKey}`);
    } catch (e) {
      console.warn(`[ghostline] twg: publish ${issueKey} failed: ${errMsg(e)}`);
      return { error: errMsg(e) };
    }
  }
  return publishOne(issueKey, state, opts);
}

async function publishOne(issueKey, state, opts = {}) {
  try {
    if (!issueKey) return { error: 'issueKey is required' };
    const connection = opts.connection ?? (await getConnection());
    if (!connection) return { skipped: 'no-connection' };
    const current = state ?? (await getState(issueKey));
    if (!current?.verdict || !OUTCOMES[current.status]) return { skipped: 'nothing-to-publish' };
    const issue = opts.issue ?? (await getIssue(issueKey, ISSUE_FIELDS));
    if (!issue) return { error: `work item ${issueKey} wasn't found` };
    if (isSecurityRestricted(issue)) {
      // Never publish restricted work items; remove evidence published before the level was set.
      await removeEvidence(issue, connection.connectionId);
      return { skipped: 'issue-security' };
    }
    if (!(await isProjectOpenToWorkspace(issue.fields?.project?.key ?? projectOf(issueKey)))) {
      // The object is workspace-wide, so only projects everyone can browse are published (#490).
      await removeEvidence(issue, connection.connectionId);
      return { skipped: 'project-restricted' };
    }
    if (isLivecheckIssue(issue)) {
      // A live-check work item (tools/live-check): remove anything published before it was labelled.
      await removeEvidence(issue, connection.connectionId);
      return { skipped: 'livecheck' };
    }
    const baseUrl = await resolveBaseUrl(issue, { siteUrl: opts.siteUrl });
    if (!baseUrl) return { error: "Ghostline couldn't tell this site's address" };
    const obj = buildEvidenceObject({ issue, state: current, baseUrl, now: opts.now ?? Date.now() });
    if (!obj) return { skipped: 'nothing-to-publish' };

    const res = await sendObjects([obj], connection.connectionId, { deadline: opts.deadline ?? Infinity, operationType: 'NORMAL' });
    const at = new Date().toISOString();
    if (res.accepted > 0 && !res.rejected.length && !res.errors.length) {
      await recordStats({ lastPublishedAt: at, lastIssueKey: issueKey });
      return { ok: true, objectId: obj.id };
    }
    const error = [...res.errors, ...res.rejected.map((r) => `${r.id}: ${r.error}`)].join('; ') || (res.unsent ? 'out of time' : 'not accepted');
    await recordStats({ lastError: `${issueKey}: ${clip(error, 300)}`, lastErrorAt: at, lastErrorIssueKey: issueKey, lastErrorProjectKey: projectOf(issueKey) });
    console.warn(`[ghostline] twg: publish ${issueKey} failed: ${error}`);
    return { error };
  } catch (e) {
    console.warn(`[ghostline] twg: publish ${issueKey} failed: ${errMsg(e)}`);
    return { error: errMsg(e) };
  }
}

const projectOf = (issueKey) => (typeof issueKey === 'string' && issueKey.includes('-') ? issueKey.split('-')[0].toUpperCase() : null);

/** Best-effort delete of a work item's evidence object (e.g. after an issue-security level was added). Never throws. */
export async function removeEvidence(issue, connectionId, timeoutMs = 5000) {
  try {
    if (typeof graph.deleteObjectsByExternalId !== 'function') return false;
    const res = await withTimeout(
      graph.deleteObjectsByExternalId({ objectType: EVIDENCE_OBJECT_TYPE, externalIds: [evidenceObjectId(issue)], connectionId }),
      timeoutMs,
      'deleteObjectsByExternalId',
    );
    return Boolean(res?.success);
  } catch (e) {
    console.warn(`[ghostline] twg: could not remove evidence for ${issue?.key}: ${errMsg(e)}`);
    return false;
  }
}

/**
 * Removes a work item's evidence object when its verdict is no longer current (reopened after Done, sample
 * reset), so Rovo stops showing the old result. Does nothing without a connection. Never throws.
 * @param {{id?:string|number, key?:string}} issue  the numeric id names the object (evidenceObjectId)
 */
export async function retractEvidence(issue, timeoutMs = 5000) {
  try {
    const connection = await getConnection();
    if (!connection) return false;
    return await removeEvidence(issue, connection.connectionId, timeoutMs);
  } catch (e) {
    console.warn(`[ghostline] twg: could not remove evidence for ${issue?.key}: ${errMsg(e)}`);
    return false;
  }
}
