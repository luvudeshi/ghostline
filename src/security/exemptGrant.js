// App-only record that Ghostline itself granted the exempt label to a root-cause work item (#490).
//
// The app adds the label as its own account after a reviewer's click (src/resolvers/panelRootCause.js).
// That account is no human admin, so the Done gate never asks Jira about its permissions: it honours an
// app-added label only when this record, which only the app can write, exists for the work item, the label
// was added by the account stored in it, and the add happened at or after `at`.
//
//   exemptgrant:<issueId> -> { at, appAccountId }
//   appaccountid          -> the app's own Jira account id (GET /myself as the app), cached once
import { kvs } from '@forge/kvs';
import { requestJiraRaw, route } from '../pipeline/jira.js';

const grantKey = (issueId) => `exemptgrant:${String(issueId)}`;
const APP_ACCOUNT_KEY = 'appaccountid';

/** The app's own account id, cached in KVS after the first read; null when Jira does not say (callers fail closed). */
export async function appAccountId() {
  const cached = await kvs.get(APP_ACCOUNT_KEY).catch(() => null);
  if (typeof cached === 'string' && cached) return cached;
  try {
    const res = await requestJiraRaw(route`/rest/api/3/myself`, { headers: { Accept: 'application/json' } });
    if (!res?.ok) return null;
    const id = (await res.json())?.accountId;
    if (typeof id !== 'string' || !id) return null;
    await kvs.set(APP_ACCOUNT_KEY, id).catch(() => {});
    return id;
  } catch {
    return null;
  }
}

/**
 * Record the grant, to be called only after the label add succeeded. `at` is when the label operation
 * started (taken before it), so the add's history entry is never older than the record. Returns false,
 * writing nothing, when the app's own account id is unknown.
 */
export async function writeExemptGrant(issueId, at) {
  const id = await appAccountId();
  if (!id) return false;
  await kvs.set(grantKey(issueId), { at, appAccountId: id });
  return true;
}

/** The record, or null when none; a failed read throws, so the caller can fail closed. */
export async function readExemptGrant(issueId) {
  return (await kvs.get(grantKey(issueId))) ?? null;
}

export async function deleteExemptGrant(issueId) {
  await kvs.delete(grantKey(issueId));
}
