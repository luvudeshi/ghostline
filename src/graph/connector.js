// graph:connector lifecycle handler (manifest: graph:connector.datasource.onConnectionChange).
//
// A site admin creates the connection in Atlassian Administration → Apps → Connected apps →
// Ghostline → Connections → Teamwork Graph connectors → Connect. Atlassian then calls this function
// with { action: 'CREATED' | 'UPDATED' | 'DELETED', name, connectionId, configProperties? }.
//
//   CREATED  store the connectionId in KVS (twg:connection), then backfill existing verdicts
//            (time-boxed; the rest can be published from the audit page)
//   UPDATED  refresh the stored name / id
//   DELETED  forget the connection. Atlassian deletes the connection's objects from the graph
//            itself, so no object cleanup is needed here.
import { saveConnection, clearConnection } from './connection.js';
import { backfillEvidence } from './backfill.js';

/** Time budget for the initial backfill, well inside the function timeout. */
export const CONNECT_BACKFILL_BUDGET_MS = 15000;

const errMsg = (e) => (e && e.message ? String(e.message) : String(e));

/**
 * @param {{action?:string, name?:string, connectionId?:string, configProperties?:object}} request
 * @returns {Promise<{success:boolean, message:string}>}
 */
export async function onConnectionChange(request) {
  const action = String(request?.action || '').toUpperCase();
  const connectionId = request?.connectionId;
  try {
    if (action === 'DELETED') {
      await clearConnection(connectionId);
      console.log(`[ghostline] twg: connection ${connectionId} deleted`);
      return { success: true, message: 'Connection DELETED handled successfully' };
    }
    if (action !== 'CREATED' && action !== 'UPDATED') {
      return { success: false, message: `Unsupported connection action: ${action || '(none)'}` };
    }
    if (!connectionId) return { success: false, message: 'connectionId missing from the request' };

    const connection = await saveConnection({ connectionId, name: request?.name });
    if (action === 'UPDATED') return { success: true, message: 'Connection UPDATED handled successfully' };

    const r = await backfillEvidence({ connection, budgetMs: CONNECT_BACKFILL_BUDGET_MS });
    const summary = r.error
      ? `backfill skipped: ${r.error}`
      : `published ${r.published} of ${r.total} existing Ghostline verdicts${r.truncated ? ' (more remain: use "Publish to Teamwork Graph" on the audit page)' : ''}`;
    console.log(`[ghostline] twg: connection ${connectionId} created; ${summary}`);
    // The connection itself is stored even if the backfill had trouble: new verdicts will publish.
    return { success: true, message: `Connection CREATED handled successfully; ${summary}` };
  } catch (e) {
    console.error(`[ghostline] twg: connection ${action} failed: ${errMsg(e)}`);
    return { success: false, message: 'Connection change failed.' };
  }
}
