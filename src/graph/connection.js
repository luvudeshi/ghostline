// Teamwork Graph connection state, kept in KVS so every function (jobs, resolvers, the connector
// lifecycle handler) sees the same connection.
//
// Keys
//   twg:connection -> { connectionId, name, connectedAt, updatedAt }   set by onConnectionChange
//   twg:stats      -> { lastPublishedAt, lastIssueKey, lastError, lastErrorAt, lastBackfill }
//
// Every reader here is best-effort and never throws: a KVS outage must never break a verify job.
import { kvs } from '@forge/kvs';

export const CONNECTION_KEY = 'twg:connection';
export const STATS_KEY = 'twg:stats';

const errMsg = (e) => (e && e.message ? String(e.message) : String(e));

/** @returns {Promise<{connectionId:string, name:string|null, connectedAt:string|null, updatedAt:string|null}|null>} */
export async function getConnection() {
  try {
    const v = await kvs.get(CONNECTION_KEY);
    return v && typeof v.connectionId === 'string' && v.connectionId ? v : null;
  } catch (e) {
    console.warn(`[ghostline] twg: could not read connection: ${errMsg(e)}`);
    return null;
  }
}

/** Stores (or refreshes) the active connection. Keeps the original connectedAt on UPDATED. */
export async function saveConnection({ connectionId, name }, now = new Date().toISOString()) {
  if (!connectionId) throw new Error('connectionId is required');
  const prev = await getConnection();
  const value = {
    connectionId: String(connectionId),
    name: name ? String(name) : null,
    connectedAt: prev && prev.connectionId === String(connectionId) ? prev.connectedAt : now,
    updatedAt: now,
  };
  await kvs.set(CONNECTION_KEY, value);
  return value;
}

/** Forgets the connection (only if it is the one being deleted, when an id is given). */
export async function clearConnection(connectionId) {
  const prev = await getConnection();
  if (connectionId && prev && prev.connectionId !== String(connectionId)) return false;
  await kvs.delete(CONNECTION_KEY);
  return true;
}

export async function getStats() {
  try {
    return (await kvs.get(STATS_KEY)) || {};
  } catch {
    return {};
  }
}

/** Merge a patch into the publish stats. Never throws. */
export async function recordStats(patch) {
  try {
    const prev = await getStats();
    await kvs.set(STATS_KEY, { ...prev, ...patch });
  } catch (e) {
    console.warn(`[ghostline] twg: could not record stats: ${errMsg(e)}`);
  }
}
