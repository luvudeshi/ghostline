// avi:jira:deleted:issue (#128): when a work item is deleted, Ghostline forgets what it kept about it
// outside Jira. The `ghostline` issue property goes with the work item; everything below would stay:
//   KVS   hash:<PROJECT>:<KEY>:*  photo fingerprints (reuse / recurrence index)
//         crops:<KEY>:*           the compared close-ups ("What the AI saw")
//         job:<KEY>, seal:<KEY>, upload:<KEY>
//         rootcause:<KEY>         the root-cause work item's key, kept when Jira did not link or label it
//         capturer:<ID>:*         who captured each after photo in the panel, by work item id (#338)
//         reclinks:<PROJECT>      recurrence links to or from it
//         guide:liveverdict:<PROJECT>  its live verdict in the audit guide's record
//   SQL   review_decisions row, audit_items + audit_item_evidence rows (audit runs are recounted)
//   Teamwork Graph evidence object (when a connection exists)
// Every step is best-effort and independent: one failure never stops the others. Never throws.
import { kvs, WhereConditions } from '@forge/kvs';
import { capturerPrefix } from '../security/capturer.js';
import { projectOf, forgetRecurrenceLinks } from '../store/kvs.js';
import { forgetLiveVerdict } from '../store/guide.js';
import { deleteIssueRows } from '../store/sql.js';
import { getConnection } from '../graph/connection.js';
import { removeEvidence } from '../graph/publish.js';

const ISSUE_KEY_RE = /^[A-Z][A-Z0-9_]*-\d+$/;
const errMsg = (e) => (e?.message ? String(e.message) : String(e));

/** Delete every KVS key under a prefix (all pages read first, then deleted). Returns the number deleted. */
async function deletePrefix(prefix) {
  const keys = [];
  let cursor;
  for (let page = 0; page < 50; page++) {
    let q = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(100);
    if (cursor) q = q.cursor(cursor);
    const { results = [], nextCursor } = (await q.getMany()) ?? {};
    for (const r of results) keys.push(r.key);
    if (!nextCursor || !results.length) break;
    cursor = nextCursor;
  }
  for (const key of keys) await kvs.delete(key);
  return keys.length;
}

/** The keys a deleted work item leaves behind (pure; exported for tests). */
export function issueKeys(issueKey, projectKey = projectOf(issueKey), issueId = null) {
  return {
    prefixes: [`hash:${projectKey}:${issueKey}:`, `crops:${issueKey}:`, capturerPrefix(issueId)].filter(Boolean),
    keys: [`job:${issueKey}`, `seal:${issueKey.toUpperCase()}`, `upload:${issueKey}`, `rootcause:${issueKey.toUpperCase()}`],
  };
}

/** Forget one deleted work item. @returns {Promise<object>} what was removed, plus `errors` */
export async function forgetIssue({ issueKey, issueId = null, projectKey = null }) {
  const project = projectKey || projectOf(issueKey);
  const { prefixes, keys } = issueKeys(issueKey, project, issueId);
  const out = { issueKey, kvs: 0, recurrenceLinks: 0, auditRuns: 0, graph: false, errors: [] };
  const step = async (name, fn) => {
    try {
      await fn();
    } catch (e) {
      out.errors.push(`${name}: ${errMsg(e)}`);
      console.warn(`[ghostline] cleanup of deleted ${issueKey}: ${name} failed: ${errMsg(e)}`);
    }
  };
  for (const prefix of prefixes) await step(prefix, async () => (out.kvs += await deletePrefix(prefix)));
  for (const key of keys) {
    await step(key, async () => {
      if ((await kvs.get(key)) == null) return;
      await kvs.delete(key);
      out.kvs++;
    });
  }
  await step('recurrence links', async () => (out.recurrenceLinks = await forgetRecurrenceLinks(project, issueKey)));
  await step('guide live verdict', () => forgetLiveVerdict(project, issueKey)); // never throws
  await step('sql', async () => (out.auditRuns = (await deleteIssueRows(issueKey)).runs.length));
  await step('teamwork graph', async () => {
    const connection = await getConnection();
    if (connection) out.graph = await removeEvidence({ id: issueId ?? issueKey, key: issueKey }, connection.connectionId);
  });
  return out;
}

/** Trigger handler for avi:jira:deleted:issue. */
export async function onIssueDeleted(event) {
  try {
    const issueKey = String(event?.issue?.key ?? '').toUpperCase();
    if (!ISSUE_KEY_RE.test(issueKey)) return { ok: false, reason: 'no-issue' };
    const issueId = event?.issue?.id != null ? String(event.issue.id) : null;
    const projectKey = event?.issue?.fields?.project?.key ?? null;
    const out = await forgetIssue({ issueKey, issueId, projectKey });
    console.log(
      `[ghostline] deleted work item ${issueKey}: removed ${out.kvs} stored record(s), ${out.recurrenceLinks} recurrence link(s)${out.graph ? ', the Teamwork Graph evidence' : ''}${out.errors.length ? `; ${out.errors.length} step(s) failed` : ''}`,
    );
    return { ok: out.errors.length === 0, ...out };
  } catch (e) {
    console.warn(`[ghostline] cleanup of a deleted work item failed: ${errMsg(e)}`);
    return { ok: false, error: errMsg(e) };
  }
}
