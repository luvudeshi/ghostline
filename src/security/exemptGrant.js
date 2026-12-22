// App-only record that Ghostline itself granted the exempt label to a root-cause work item (#490).
//
// The app adds the label as its own account after a reviewer's click (src/resolvers/panelRootCause.js).
// That account is no human admin, so the Done gate never asks Jira about its permissions: it honours an
// app-added label only when this record, which only the app can write, exists for the work item.
//
//   exemptgrant:<issueId> -> { at }
import { kvs } from '@forge/kvs';

const grantKey = (issueId) => `exemptgrant:${String(issueId)}`;

export async function writeExemptGrant(issueId) {
  await kvs.set(grantKey(issueId), { at: new Date().toISOString() });
}

/** True only when the record exists; a failed read throws, so the caller can fail closed. */
export async function hasExemptGrant(issueId) {
  return (await kvs.get(grantKey(issueId))) != null;
}
