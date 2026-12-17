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
import { STATUS, VERDICT, ANSWER } from '../contracts.js';
import { getIssue, getState, requestJiraRaw, route } from '../pipeline/jira.js';
import { getConnection, recordStats } from './connection.js';

export const EVIDENCE_OBJECT_TYPE = 'atlassian:document';
export const SCHEMA_VERSION = '1.0';
/** @forge/teamwork-graph rejects more than 100 objects per setObjects call. */
export const MAX_OBJECTS_PER_CALL = 100;
export const MAX_TEXT_CHARS = 8000;
export const ISSUE_FIELDS = ['summary', 'assignee', 'reporter', 'created', 'status', 'project', 'resolutiondate'];
const PUBLISH_TIMEOUT_MS = 15000;

/** Statuses that carry a verdict worth publishing, with the wording used in the document. */
export const OUTCOMES = {
  [STATUS.PASS]: { label: 'Verified fix', gate: 'The Done transition is allowed by the Ghostline proof-of-fix gate.' },
  [STATUS.FAIL]: { label: 'Fix NOT verified', gate: 'The Done transition is blocked by the Ghostline proof-of-fix gate.' },
  [STATUS.UNCERTAIN]: { label: 'Needs human review', gate: 'Waiting for a reviewer in the Ghostline review queue; Done stays blocked.' },
  [STATUS.OVERRIDDEN_PASS]: { label: 'Fix approved by reviewer', gate: 'A reviewer approved the evidence; the Done transition is allowed.' },
  [STATUS.OVERRIDDEN_FAIL]: { label: 'Fix rejected by reviewer', gate: 'A reviewer rejected the evidence; the Done transition stays blocked.' },
};
export const PUBLISHABLE_STATUSES = Object.keys(OUTCOMES);

const ANSWER_TEXT = { [ANSWER.YES]: 'Yes', [ANSWER.NO]: 'No', [ANSWER.UNCERTAIN]: 'Uncertain' };
const answer = (a) => ANSWER_TEXT[a] || 'Uncertain';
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

/** Site base URL from an issue's `self` link ("https://x.atlassian.net/rest/api/3/issue/1" -> "https://x.atlassian.net"). */
export function baseUrlFromSelf(self) {
  if (typeof self !== 'string') return null;
  const m = self.match(/^(https:\/\/[^/]+(?:\/[^/]+)*?)\/rest\/api\//);
  return m ? m[1] : null;
}

/** Plain-text evidence summary (what Rovo reads and indexes). Pure. */
export function buildEvidenceText(issue, state) {
  const key = issue?.key ?? '?';
  const f = issue?.fields ?? {};
  const v = state?.verdict ?? {};
  const b = state?.baseline ?? {};
  const outcome = OUTCOMES[state?.status] ?? OUTCOMES[STATUS.UNCERTAIN];
  const conf = Number.isFinite(Number(v.confidence ?? state?.confidence)) ? `${Math.round(Number(v.confidence ?? state?.confidence))}%` : 'n/a';
  const lines = [];
  lines.push(`Ghostline proof-of-fix evidence for Jira work item ${key}${f.summary ? `: "${clip(f.summary, 200)}"` : ''}.`);
  lines.push(`Outcome: ${outcome.label.toUpperCase()} (model verdict ${v.verdict || VERDICT.UNCERTAIN}, confidence ${conf}). ${outcome.gate}`);
  if (f.project?.key || f.project?.name) lines.push(`Project: ${[f.project?.name, f.project?.key && `(${f.project.key})`].filter(Boolean).join(' ')}.`);
  if (f.assignee?.displayName) lines.push(`Assignee (who did the repair): ${f.assignee.displayName}.`);
  if (f.status?.name) lines.push(`Jira status: ${f.status.name}.`);
  if (b.defectLabel || b.defectDescription) {
    lines.push(`Reported defect (BEFORE photo): ${clip([b.defectLabel, b.defectDescription].filter(Boolean).join(' - '), 400)}.`);
  }
  if (b.sceneDescription) lines.push(`Location / asset: ${clip(b.sceneDescription, 300)}.`);
  lines.push('');
  lines.push('Verification questions (AFTER photo vs BEFORE photo):');
  lines.push(`- Same place as the BEFORE photo? ${answer(v.samePlace)}`);
  lines.push(`- Is the defect gone? ${answer(v.defectResolved)}`);
  lines.push(`- Does the photo support the resolution comment? ${answer(v.claimSupported)}`);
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
    lines.push('Forensic checks raised:');
    for (const fl of flags) lines.push(`- ${fl.hard ? '[hard fail] ' : '[warning] '}${fl.code}${fl.detail ? `: ${clip(fl.detail, 200)}` : ''}`);
  } else {
    lines.push('Forensic checks (EXIF time, reused-photo hash, GPS): none raised.');
  }
  if (state?.review?.decision) {
    const r = state.review;
    lines.push('');
    lines.push(`Human review: ${r.decision === 'approve' ? 'approved' : 'rejected'}${r.at ? ` on ${r.at.slice(0, 10)}` : ''}${r.note ? `. Note: "${clip(r.note, 300)}"` : ''}.`);
  }
  const rec = (state?.recurrenceOf || []).filter((x) => x && x.issueKey);
  if (rec.length) {
    lines.push('');
    lines.push(`Recurrence: this problem was previously closed as Done in ${rec.map((x) => x.issueKey).join(', ')} (same asset by photo similarity).`);
  }
  if (v.evidenceAttachmentId) lines.push(`Annotated before/after evidence image is attached to ${key} (attachment ${v.evidenceAttachmentId}).`);
  lines.push('');
  lines.push(`Verified by Ghostline${v.model ? ` using ${v.model}` : ''}${v.createdAt ? ` at ${v.createdAt}` : ''}.`);
  const text = lines.join('\n');
  return text.length > MAX_TEXT_CHARS ? `${text.slice(0, MAX_TEXT_CHARS - 1)}…` : text;
}

/**
 * Build the Teamwork Graph `atlassian:document` object for a work item's Ghostline state. Pure.
 * Returns null when the state has nothing to publish (no verdict yet / still verifying).
 *
 * Permissions: the connector does not replicate Jira permissions (no end-user OAuth), so per the
 * connector docs the object is scoped to the Atlassian workspace (ATLASSIAN_WORKSPACE principal).
 * The admin sees `replicatesPermissions: false` before creating the connection.
 *
 * @param {{issue:{id?:string,key:string,self?:string,fields?:object}, state:object, baseUrl:string, now?:number}} args
 */
export function buildEvidenceObject({ issue, state, baseUrl, now = Date.now() }) {
  if (!issue?.key || !state || !OUTCOMES[state.status] || !state.verdict) return null;
  if (!baseUrl) return null;
  const nowIso = new Date(now).toISOString();
  const f = issue.fields ?? {};
  const outcome = OUTCOMES[state.status];
  const createdAt = isoOr(state.baseline?.createdAt, f.created, state.verdict?.createdAt, nowIso);
  let lastUpdatedAt = isoOr(state.review?.at, state.updatedAt, state.verdict?.createdAt, nowIso);
  if (Date.parse(lastUpdatedAt) < Date.parse(createdAt)) lastUpdatedAt = createdAt;
  const summary = f.summary ? ` ${clip(f.summary, 120)}` : '';
  const conf = Number(state.verdict?.confidence ?? state.confidence);
  return {
    schemaVersion: SCHEMA_VERSION,
    id: evidenceObjectId(issue),
    // Strictly increasing per object: later publishes always win over earlier ones.
    updateSequenceNumber: Math.max(1, Math.floor(now)),
    displayName: clip(`Proof-of-fix evidence ${issue.key}${summary}: ${outcome.label}`, 255),
    description: clip(
      `Ghostline ${outcome.label.toLowerCase()} for ${issue.key}${Number.isFinite(conf) ? ` (${Math.round(conf)}% confidence)` : ''}. ${outcome.gate}`,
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

/** Site base URL: from the issue's self link, else /serverInfo (cached per function instance). */
export async function resolveBaseUrl(issue) {
  const fromSelf = baseUrlFromSelf(issue?.self);
  if (fromSelf) return fromSelf;
  if (cachedBaseUrl) return cachedBaseUrl;
  try {
    const res = await requestJiraRaw(route`/rest/api/3/serverInfo`, { headers: { Accept: 'application/json' } });
    if (res.ok) {
      const body = await res.json();
      if (typeof body?.baseUrl === 'string' && body.baseUrl.startsWith('https://')) cachedBaseUrl = body.baseUrl.replace(/\/+$/, '');
    }
  } catch (e) {
    console.warn(`[ghostline] twg: serverInfo failed: ${errMsg(e)}`);
  }
  return cachedBaseUrl;
}

/** Test hook. */
export function _resetBaseUrlCache() {
  cachedBaseUrl = null;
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
 * @returns {Promise<{accepted:number, rejected:{id:string, error:string}[], errors:string[]}>}
 */
export async function sendObjects(objects, connectionId) {
  const out = { accepted: 0, rejected: [], errors: [] };
  for (let i = 0; i < objects.length; i += MAX_OBJECTS_PER_CALL) {
    const batch = objects.slice(i, i + MAX_OBJECTS_PER_CALL);
    try {
      const res = await withTimeout(graph.setObjects({ objects: batch, connectionId }), PUBLISH_TIMEOUT_MS, 'setObjects');
      if (!res?.success) {
        out.errors.push(res?.error ? String(res.error) : 'setObjects failed');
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

function rejectedId(r) {
  const id = r?.entityId ?? r?.key ?? r?.id;
  if (id && typeof id === 'object') return String(id.id ?? id.entityId ?? Object.values(id)[0] ?? '?');
  return String(id ?? '?');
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
 * @param {{issue?:object, connection?:object, now?:number}} [opts]
 * @returns {Promise<{ok:true, objectId:string}|{skipped:string}|{error:string}>}
 */
export async function publishEvidence(issueKey, state, opts = {}) {
  try {
    if (!issueKey) return { error: 'issueKey is required' };
    const connection = opts.connection ?? (await getConnection());
    if (!connection) return { skipped: 'no-connection' };
    const current = state ?? (await getState(issueKey));
    if (!current?.verdict || !OUTCOMES[current.status]) return { skipped: 'nothing-to-publish' };
    const issue = opts.issue ?? (await getIssue(issueKey, ISSUE_FIELDS));
    if (!issue) return { error: `work item ${issueKey} not found` };
    const baseUrl = await resolveBaseUrl(issue);
    if (!baseUrl) return { error: 'could not determine the Jira site URL' };
    const obj = buildEvidenceObject({ issue, state: current, baseUrl, now: opts.now ?? Date.now() });
    if (!obj) return { skipped: 'nothing-to-publish' };

    const res = await sendObjects([obj], connection.connectionId);
    const at = new Date().toISOString();
    if (res.accepted > 0 && !res.rejected.length && !res.errors.length) {
      await recordStats({ lastPublishedAt: at, lastIssueKey: issueKey });
      return { ok: true, objectId: obj.id };
    }
    const error = [...res.errors, ...res.rejected.map((r) => `${r.id}: ${r.error}`)].join('; ') || 'not accepted';
    await recordStats({ lastError: `${issueKey}: ${clip(error, 300)}`, lastErrorAt: at });
    console.warn(`[ghostline] twg: publish ${issueKey} failed: ${error}`);
    return { error };
  } catch (e) {
    console.warn(`[ghostline] twg: publish ${issueKey} failed: ${errMsg(e)}`);
    return { error: errMsg(e) };
  }
}
