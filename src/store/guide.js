// The audit page's getting-started guide (static/audit/src/lib/firstRun.js): which work items of a project
// got a verdict from a live check, so step 3 "Verify a fix live" is done only after a real one finished.
// An after photo alone (attached by hand or by "Use the sample after photo") is not enough, and neither is an
// audit verdict or a verdict written by a seeder: only the live verify job (src/jobs/verify.js) records here.
//
// Key
//   guide:liveverdict:<projectKey> -> { items: [{ issueKey, verdict: 'pass'|'fail'|'uncertain', at }] }  (newest last)
//
// Every function here never throws: the guide is a convenience and must never fail a verification or a reset.
import { kvs } from '@forge/kvs';

export const MAX_LIVE_VERDICTS = 20;
const LIVE_VERDICTS = new Set(['pass', 'fail', 'uncertain']);
export const liveVerdictKey = (projectKey) => `guide:liveverdict:${projectKey}`;

function readItems(value) {
  const items = Array.isArray(value?.items) ? value.items : [];
  return items.filter((it) => it && typeof it.issueKey === 'string' && it.issueKey && LIVE_VERDICTS.has(it.verdict));
}

/** Records that the live verify job stored a verdict on a work item. Returns the entry, or null when skipped or failed. */
export async function recordLiveVerdict({ projectKey, issueKey, verdict, at } = {}) {
  const v = String(verdict || '').toLowerCase();
  if (!projectKey || !issueKey || !LIVE_VERDICTS.has(v)) return null;
  try {
    const entry = { issueKey: String(issueKey), verdict: v, at: at || new Date().toISOString() };
    const items = readItems(await kvs.get(liveVerdictKey(projectKey))).filter((it) => it.issueKey !== entry.issueKey);
    items.push(entry);
    await kvs.set(liveVerdictKey(projectKey), { items: items.slice(-MAX_LIVE_VERDICTS) });
    return entry;
  } catch (e) {
    console.warn(`[ghostline] could not record the live verdict of ${issueKey} for the guide: ${e?.message || e}`);
    return null;
  }
}

/** The newest live verdict recorded in a project ({issueKey, verdict, at}), or null (none, or KVS unavailable). */
export async function latestLiveVerdict(projectKey) {
  if (!projectKey) return null;
  try {
    const items = readItems(await kvs.get(liveVerdictKey(projectKey)));
    return items.length ? items[items.length - 1] : null;
  } catch {
    return null;
  }
}

/** Forgets a work item's live verdict (sample reset removed it). Returns true when one was removed. */
export async function forgetLiveVerdict(projectKey, issueKey) {
  if (!projectKey || !issueKey) return false;
  try {
    const items = readItems(await kvs.get(liveVerdictKey(projectKey)));
    const kept = items.filter((it) => it.issueKey !== String(issueKey));
    if (kept.length === items.length) return false;
    if (kept.length) await kvs.set(liveVerdictKey(projectKey), { items: kept });
    else await kvs.delete(liveVerdictKey(projectKey));
    return true;
  } catch (e) {
    console.warn(`[ghostline] could not forget the live verdict of ${issueKey} for the guide: ${e?.message || e}`);
    return false;
  }
}
