// #503: what the Audit page says about how much of the project it looked at.
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { QUEUED_STALL_MS, RUN_STALL_MS, isRunStalled, runStallMs, scopeSentences } from '../static/audit/src/lib/report.js';
import { queueWords } from '../static/audit/src/components/copy.js';

const get = vi.hoisted(() => vi.fn());
vi.mock('@forge/kvs', async (importOriginal) => ({ ...(await importOriginal()), kvs: { get } }));
const { QUEUED_REUSE_MS, withTruncation } = await import('../src/jobs/audit.js');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8').replace(/\s+/g, ' ');

describe('scopeSentences', () => {
  it('says how many closed work items had both photos', () => {
    expect(scopeSentences({ total: 58, eligible: 49 })).toBe('58 closed as Done, 49 had both photos.');
  });
  it('says nothing when every closed work item had both, or none was found', () => {
    expect(scopeSentences({ total: 49, eligible: 49 })).toBeNull();
    expect(scopeSentences({ total: 58, eligible: 0 })).toBeNull(); // the headline says that already
    expect(scopeSentences(null)).toBeNull();
  });
  it("counts photos before the admin's cap, then names the cap", () => {
    expect(scopeSentences({ total: 900, eligible: 150, truncatedFrom: 812 })).toBe(
      '900 closed as Done, 812 had both photos. Audited the 150 most recent of 812 Done work items with both photos.',
    );
  });
  it('says when the search stopped at its limit, with or without photos', () => {
    expect(scopeSentences({ total: 1000, eligible: 0, scanLimit: 1000 })).toBe('Only the 1,000 most recently resolved work items were looked at.');
    expect(scopeSentences({ total: 1000, eligible: 40, scanLimit: 1000 })).toContain('1000 closed as Done, 40 had both photos.');
  });
});

describe('withTruncation reads both limits back for a later page load', () => {
  it('adds only what was stored', async () => {
    get.mockResolvedValueOnce({ scanLimit: 1000, audited: 40 });
    expect(await withTruncation({ id: 'r' })).toEqual({ id: 'r', scanLimit: 1000 });
    get.mockResolvedValueOnce({ truncatedFrom: 812, scanLimit: 1000, audited: 150 });
    expect(await withTruncation({ id: 'r' })).toEqual({ id: 'r', truncatedFrom: 812, scanLimit: 1000 });
    get.mockResolvedValueOnce(undefined);
    expect(await withTruncation({ id: 'r' })).toEqual({ id: 'r' });
  });
});

describe('a queued run stalls when the backend would replace it', () => {
  const now = Date.parse('2026-12-21T12:00:00Z');
  const ago = (min) => new Date(now - min * 60e3).toISOString();
  it('uses the same 5 minutes as startAudit, and 20 once running', () => {
    expect(QUEUED_STALL_MS).toBe(QUEUED_REUSE_MS);
    expect(runStallMs({ state: 'running' })).toBe(RUN_STALL_MS);
    expect(isRunStalled({ state: 'queued', startedAt: ago(4) }, 0, now)).toBe(false);
    expect(isRunStalled({ state: 'queued', startedAt: ago(6) }, 0, now)).toBe(true);
    expect(isRunStalled({ state: 'running', startedAt: ago(6) }, 0, now)).toBe(false);
  });
});

describe('page wording', () => {
  it('the review queue says when older work items wait', () => {
    expect(queueWords(1)).toBe('1 work item is waiting.');
    expect(queueWords(7)).toBe('7 work items are waiting, least certain first.');
    expect(queueWords(50, true)).toBe('Showing the 50 most recently updated, least certain first. Older ones appear as you decide on these.');
  });
  it('never says a new audit finishes the old one', () => {
    const tab = read('static/audit/src/components/AuditTab.jsx');
    expect(tab).not.toMatch(/again to finish/i);
    expect(tab).toContain('Run a new audit (it replaces these results)');
  });
  it('the footer does not claim closed work items are never changed', () => {
    const app = read('static/audit/src/App.jsx');
    expect(app).not.toContain('never changes a closed work item');
    expect(app).toContain("Items it can't settle are marked Needs review.");
  });
});
