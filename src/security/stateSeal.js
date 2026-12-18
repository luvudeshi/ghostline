// App-only seal of the `ghostline` issue property (security review).
//
// The issue property is readable AND writable by any user with Edit Issues (PUT
// /rest/api/3/issue/{key}/properties/ghostline), so it cannot be the source of truth for the Done gate.
// Every app write (pipeline/jira.js setState) also records the gate-relevant fields in Forge KVS,
// which only the app can write. The gate only trusts a passing status when the property still
// matches this seal; a forged or hand-edited property fails closed.
//
//   seal:<issueKey> -> { status, afterId, at }
import { kvs } from '@forge/kvs';

const sealKey = (issueKey) => `seal:${String(issueKey).toUpperCase()}`;

/** The gate-relevant projection of a state. */
export function sealOf(state) {
  return {
    status: state?.status ?? null,
    afterId: state?.verdict?.after?.attachmentId != null ? String(state.verdict.after.attachmentId) : null,
  };
}

/** Records the seal for a state the app just wrote. */
export async function writeStateSeal(issueKey, state) {
  await kvs.set(sealKey(issueKey), { ...sealOf(state), at: new Date().toISOString() });
}

export async function readStateSeal(issueKey) {
  return (await kvs.get(sealKey(issueKey))) ?? null;
}

/** Pure: true when the property's status and verified AFTER photo match what the app last wrote. */
export function sealMatches(state, seal) {
  if (!state || !seal) return false;
  const s = sealOf(state);
  return seal.status === s.status && (seal.afterId ?? null) === s.afterId;
}
