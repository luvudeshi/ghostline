// Unit tests: "Reset live samples" planning helpers (src/resolvers/sampleReset.js) and the KVS store
// additions it uses (src/store/kvs.js unindexPhoto / listIssuePhotoIndex / clearJob). The full flow
// against fake Jira + KVS is test/integration/sampleReset.e2e.test.js.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const kv = vi.hoisted(() => new Map());
vi.mock('@forge/kvs', () => {
  const kvs = {
    get: async (k) => kv.get(k),
    set: async (k, v) => void kv.set(k, JSON.parse(JSON.stringify(v))),
    delete: async (k) => void kv.delete(k),
    query: () => {
      let prefix = '';
      const q = {
        where: (_f, cond) => ((prefix = cond.value), q),
        limit: () => q,
        cursor: () => q,
        getMany: async () => ({ results: [...kv.entries()].filter(([k]) => k.startsWith(prefix)).map(([key, value]) => ({ key, value })) }),
      };
      return q;
    },
  };
  return { kvs, default: kvs, WhereConditions: { beginsWith: (value) => ({ condition: 'BEGINS_WITH', value }) } };
});

const { planSampleReset, resetStatePatch, pickReopenTransition, effectsPending, removedSentence, EFFECTS_GRACE_MS, VERDICT_LABELS, LIVE_CASE_RE } = await import('../src/resolvers/sampleReset.js');
const { SAMPLE_RESOLVERS } = await import('../src/resolvers/sampleData.js');
const { indexPhoto, listIssuePhotoIndex, unindexPhoto, listPhotoIndex, setJob, getJob, clearJob } = await import('../src/store/kvs.js');

const att = (id, filename, extra = {}) => ({ id: String(id), filename, mimeType: /\.png$/.test(filename) ? 'image/png' : 'image/jpeg', ...extra });
const issue = ({ attachment = [], labels = ['ghostline-sample', 'ghostline-sample-live-01'], category = 'new' } = {}) => ({
  key: 'GHST-17',
  fields: { attachment, labels, status: { name: category === 'done' ? 'Done' : 'To Do', statusCategory: { key: category } } },
});
const baselined = { status: 'baselined', confidence: null, baseline: { before: { attachmentId: '100' } }, verdict: null, review: null, recurrenceOf: [] };

describe('planSampleReset', () => {
  it('a fresh live sample (before photo only, baselined) needs nothing', () => {
    const p = planSampleReset({ issue: issue({ attachment: [att(100, 'before-live-01.jpg')] }), state: baselined, index: [{ attachmentId: '100', role: 'before' }] });
    expect(p).toMatchObject({ remove: [], unindex: [], reopen: false, labels: [], stateDirty: false, used: false });
    expect(p.before.id).toBe('100');
  });

  it('a used one: removes every picture but the before photo, keeps other files, reopens, drops verdict labels', () => {
    const p = planSampleReset({
      issue: issue({
        category: 'done',
        labels: ['ghostline-sample', 'ghostline-sample-live-01', 'ghostline-verified', 'contractor-acme'],
        attachment: [att(100, 'before-live-01.jpg'), att(101, 'after-live-01.jpg'), att(102, 'ghostline-evidence-1734.png'), att(103, 'ghostline-after-17-abc.jpg'), att(104, 'invoice.pdf', { mimeType: 'application/pdf' })],
      }),
      state: { ...baselined, status: 'pass', confidence: 91, verdict: { verdict: 'pass', after: { attachmentId: '101' } } },
      index: [{ attachmentId: '100', role: 'before' }, { attachmentId: '101', role: 'after' }],
    });
    expect(p.remove.map((a) => a.id)).toEqual(['101', '102', '103']);
    expect(p.unindex).toEqual(['101']);
    expect(p).toMatchObject({ reopen: true, labels: ['ghostline-verified'], stateDirty: true, used: true });
  });

  it('the baseline photo wins over file names; without a baseline the installer\'s before-<case> upload is kept', () => {
    const files = [att(99, 'IMG_1.jpg'), att(100, 'before-live-01.jpg')];
    expect(planSampleReset({ issue: issue({ attachment: files }), state: { ...baselined, baseline: { before: { attachmentId: '99' } } } }).remove.map((a) => a.id)).toEqual(['100']);
    expect(planSampleReset({ issue: issue({ attachment: files }), state: null }).remove.map((a) => a.id)).toEqual(['99']);
    expect(planSampleReset({ issue: issue({ attachment: [att(5, 'IMG_5.jpg')] }), state: null }).before).toBeNull();
  });

  it('stale index entries, a stuck state or a leftover review count as used (idempotent repair)', () => {
    const files = [att(100, 'before-live-01.jpg')];
    expect(planSampleReset({ issue: issue({ attachment: files }), state: baselined, index: [{ attachmentId: '100' }, { attachmentId: '777', role: 'after' }] })).toMatchObject({ unindex: ['777'], used: true });
    expect(planSampleReset({ issue: issue({ attachment: files }), state: { ...baselined, review: { decision: 'approve' } } }).used).toBe(true);
    expect(planSampleReset({ issue: issue({ attachment: files }), state: { ...baselined, priorStatus: 'pass' } }).used).toBe(true);
    expect(planSampleReset({ issue: issue({ attachment: files }), state: { ...baselined, status: 'none' } }).used).toBe(true);
    expect(planSampleReset({ issue: issue({ attachment: files }), state: { ...baselined, reopenedAt: '2026-12-18T00:00:00Z' } }).used).toBe(true);
  });
});

describe('resetStatePatch / pickReopenTransition', () => {
  it('writes the before-only status and nulls every verdict field (setState merges shallowly)', () => {
    expect(resetStatePatch({ ...baselined, status: 'fail' })).toEqual({ status: 'baselined', confidence: null, verdict: null, review: null, priorStatus: null, reopenedAt: null });
    expect(resetStatePatch({ status: 'fail', baseline: null }).status).toBe('none');
    const patch = resetStatePatch(baselined);
    expect(patch).not.toHaveProperty('baseline');
    expect(patch).not.toHaveProperty('recurrenceOf');
  });

  it('prefers a To Do-category status, then In Progress, never another Done', () => {
    const t = (id, key) => ({ id, to: { name: id, statusCategory: { key } } });
    expect(pickReopenTransition([t('31', 'done'), t('21', 'indeterminate'), t('11', 'new')]).id).toBe('11');
    expect(pickReopenTransition([t('31', 'done'), t('21', 'indeterminate')]).id).toBe('21');
    expect(pickReopenTransition([t('31', 'done')])).toBeNull();
    expect(pickReopenTransition(undefined)).toBeNull();
  });

  it('only live cases qualify, and the verdict labels match the verdict effects', () => {
    expect(LIVE_CASE_RE.test('live-01')).toBe(true);
    expect(LIVE_CASE_RE.test('history-01')).toBe(false);
    expect(VERDICT_LABELS).toEqual(['ghostline-verified', 'ghostline-fail', 'ghostline-review']);
  });

  it('waits while a fresh verdict is still getting its evidence image (verify writes job done first)', () => {
    const now = Date.parse('2026-12-18T10:00:00Z');
    const at = (ms) => new Date(now - ms).toISOString();
    const st = (verdict, extra = {}, ago = 5000) => ({ ...baselined, status: verdict, updatedAt: at(ago), verdict: { verdict, createdAt: at(ago), ...extra } });
    expect(effectsPending(st('pass'), now)).toBe(true);
    expect(effectsPending(st('fail'), now)).toBe(true);
    expect(effectsPending(st('pass', { evidenceAttachmentId: '9' }), now)).toBe(false);
    // Uncertain gets an evidence image only when both photos exist (planEffects).
    expect(effectsPending(st('uncertain', { after: { attachmentId: '2' } }), now)).toBe(true);
    expect(effectsPending({ ...st('uncertain', { after: { attachmentId: '2' } }), baseline: null }, now)).toBe(false);
    expect(effectsPending(st('uncertain'), now)).toBe(false); // no after photo id: nothing to compare
    expect(effectsPending(st('pass', {}, EFFECTS_GRACE_MS + 1000), now)).toBe(false); // it never came: no longer blocks
    expect(effectsPending(baselined, now)).toBe(false);
    expect(effectsPending(null, now)).toBe(false);
  });

  it('names what the reset removed in the work item note', () => {
    expect(removedSentence(['after-live-01.jpg', 'ghostline-evidence-1.png'])).toBe('The after photo and the evidence image were removed');
    expect(removedSentence(['after-live-01.jpg'])).toBe('The after photo was removed');
    expect(removedSentence(['after-live-01.jpg', 'ghostline-after-2.jpg', 'ghostline-evidence-1.png', 'ghostline-evidence-3.png'])).toBe(
      '2 after photos and 2 evidence images were removed',
    );
    expect(removedSentence([])).toBe('The verdict was removed');
  });

  it('is registered with the other sample resolvers', () => {
    expect(typeof SAMPLE_RESOLVERS.sampleResetLive).toBe('function');
    expect(typeof SAMPLE_RESOLVERS.sampleResetAllLive).toBe('function');
  });
});

describe('kvs store: unindexPhoto / listIssuePhotoIndex / clearJob', () => {
  beforeEach(() => kv.clear());

  it('removes exactly one photo from the project index and is idempotent', async () => {
    await indexPhoto({ issueKey: 'GHST-17', attachmentId: '100', role: 'before', dhash: 'aaaaaaaaaaaaaaaa', status: 'baselined' });
    await indexPhoto({ issueKey: 'GHST-17', attachmentId: '101', role: 'after', dhash: 'bbbbbbbbbbbbbbbb', status: 'pass' });
    await indexPhoto({ issueKey: 'GHST-170', attachmentId: '5', role: 'after', dhash: 'cccccccccccccccc', status: 'pass' });
    expect((await listIssuePhotoIndex('GHST-17')).map((e) => e.attachmentId).sort()).toEqual(['100', '101']);
    await unindexPhoto({ issueKey: 'GHST-17', attachmentId: '101' });
    await unindexPhoto({ issueKey: 'GHST-17', attachmentId: 101 });
    expect((await listPhotoIndex('GHST')).map((e) => `${e.issueKey}:${e.attachmentId}`).sort()).toEqual(['GHST-170:5', 'GHST-17:100']);
    await expect(unindexPhoto({ issueKey: 'GHST-17' })).rejects.toThrow(/requires/);
  });

  it('clearJob forgets the job record', async () => {
    await setJob('GHST-17', { kind: 'verify', state: 'done' });
    expect(await getJob('GHST-17')).toMatchObject({ state: 'done' });
    await clearJob('GHST-17');
    expect(await getJob('GHST-17')).toBeNull();
  });
});
