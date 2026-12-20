// The audit guide's live verdict record (src/store/guide.js): written by the live verify job, read by
// sampleStatus, forgotten by a sample reset. Never throws.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => ({ kv: new Map(), fail: false }));

vi.mock('@forge/kvs', () => {
  const guard = () => {
    if (m.fail) throw new Error('KVS down');
  };
  const kvs = {
    get: async (k) => (guard(), m.kv.get(k)),
    set: async (k, v) => (guard(), void m.kv.set(k, JSON.parse(JSON.stringify(v)))),
    delete: async (k) => (guard(), void m.kv.delete(k)),
  };
  return { kvs, default: kvs };
});

const { recordLiveVerdict, latestLiveVerdict, forgetLiveVerdict, liveVerdictKey, MAX_LIVE_VERDICTS } = await import('../src/store/guide.js');

beforeEach(() => {
  m.kv.clear();
  m.fail = false;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('live verdict record for the audit guide', () => {
  it('records pass, fail and uncertain per project; the newest wins', async () => {
    expect(await latestLiveVerdict('GHST')).toBe(null);
    expect(await recordLiveVerdict({ projectKey: 'GHST', issueKey: 'GHST-17', verdict: 'pass', at: 't1' })).toEqual({ issueKey: 'GHST-17', verdict: 'pass', at: 't1' });
    await recordLiveVerdict({ projectKey: 'GHST', issueKey: 'GHST-18', verdict: 'FAIL', at: 't2' });
    await recordLiveVerdict({ projectKey: 'FAC', issueKey: 'FAC-1', verdict: 'uncertain', at: 't3' });
    expect(await latestLiveVerdict('GHST')).toEqual({ issueKey: 'GHST-18', verdict: 'fail', at: 't2' });
    expect(await latestLiveVerdict('FAC')).toEqual({ issueKey: 'FAC-1', verdict: 'uncertain', at: 't3' });
    // The same work item checked again moves to the end, once.
    await recordLiveVerdict({ projectKey: 'GHST', issueKey: 'GHST-17', verdict: 'fail', at: 't4' });
    expect(m.kv.get(liveVerdictKey('GHST')).items.map((i) => i.issueKey)).toEqual(['GHST-18', 'GHST-17']);
  });

  it('skips anything that is not a live verdict, and keeps the list short', async () => {
    for (const bad of [{}, { projectKey: 'GHST', issueKey: 'GHST-1' }, { projectKey: 'GHST', issueKey: 'GHST-1', verdict: 'override_pass' }, { issueKey: 'GHST-1', verdict: 'pass' }]) {
      expect(await recordLiveVerdict(bad)).toBe(null);
    }
    expect(m.kv.size).toBe(0);
    for (let i = 1; i <= MAX_LIVE_VERDICTS + 5; i++) await recordLiveVerdict({ projectKey: 'GHST', issueKey: `GHST-${i}`, verdict: 'pass' });
    const items = m.kv.get(liveVerdictKey('GHST')).items;
    expect(items).toHaveLength(MAX_LIVE_VERDICTS);
    expect(items.at(-1).issueKey).toBe(`GHST-${MAX_LIVE_VERDICTS + 5}`);
    // A malformed stored value reads as nothing.
    m.kv.set(liveVerdictKey('BAD'), { items: [{ issueKey: 'BAD-1', verdict: 'skipped' }, null] });
    expect(await latestLiveVerdict('BAD')).toBe(null);
  });

  it('a reset forgets only its own work item; the last one removes the key', async () => {
    await recordLiveVerdict({ projectKey: 'GHST', issueKey: 'GHST-17', verdict: 'pass', at: 't1' });
    await recordLiveVerdict({ projectKey: 'GHST', issueKey: 'GHST-18', verdict: 'fail', at: 't2' });
    expect(await forgetLiveVerdict('GHST', 'GHST-20')).toBe(false);
    expect(await forgetLiveVerdict('GHST', 'GHST-18')).toBe(true);
    expect(await latestLiveVerdict('GHST')).toEqual({ issueKey: 'GHST-17', verdict: 'pass', at: 't1' });
    expect(await forgetLiveVerdict('GHST', 'GHST-17')).toBe(true);
    expect(m.kv.has(liveVerdictKey('GHST'))).toBe(false);
    expect(await latestLiveVerdict('GHST')).toBe(null);
  });

  it('never throws when KVS fails', async () => {
    m.fail = true;
    expect(await recordLiveVerdict({ projectKey: 'GHST', issueKey: 'GHST-17', verdict: 'pass' })).toBe(null);
    expect(await latestLiveVerdict('GHST')).toBe(null);
    expect(await forgetLiveVerdict('GHST', 'GHST-17')).toBe(false);
  });
});
