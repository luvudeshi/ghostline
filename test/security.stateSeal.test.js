// The app-only seal of the `ghostline` issue property (src/security/stateSeal.js). The Done gate, the
// review resolver and the Rovo answers only trust a passing status when the property still matches it,
// so every way a hand-edited property can differ from the seal must fail closed.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const store = new Map();
vi.mock('@forge/kvs', () => ({
  kvs: {
    get: async (key) => (store.has(key) ? structuredClone(store.get(key)) : undefined),
    set: async (key, value) => void store.set(key, structuredClone(value)),
  },
}));

const { sealOf, writeStateSeal, readStateSeal, sealMatches, graphSealMatches, reviewSealMatches } = await import('../src/security/stateSeal.js');

const pass = (afterId = '200', status = 'pass') => ({ status, verdict: { verdict: 'pass', after: { attachmentId: afterId } } });

beforeEach(() => store.clear());

describe('state seal', () => {
  it('is stored under the upper-cased work item key, so a lower-case caller reads the same seal', async () => {
    await writeStateSeal('fac-1', pass());
    expect([...store.keys()]).toEqual(['seal:FAC-1']);
    expect(await readStateSeal('FAC-1')).toMatchObject({ status: 'pass', afterId: '200', at: expect.any(String) });
    expect(await readStateSeal('fac-1')).toMatchObject({ status: 'pass', afterId: '200' });
    // No seal at all is null, never an empty object a caller could mistake for a seal.
    expect(await readStateSeal('FAC-2')).toBeNull();
  });

  it('a seal the app wrote matches the state it wrote, whether the photo id is a number or a string', async () => {
    await writeStateSeal('FAC-1', pass(200));
    const seal = await readStateSeal('FAC-1');
    expect(seal.afterId).toBe('200');
    expect(sealMatches(pass('200'), seal)).toBe(true);
    expect(sealMatches(pass(200), seal)).toBe(true);
    // The verdict text, reasons or confidence are not part of the seal: only status and photo.
    expect(sealMatches({ ...pass('200'), confidence: 12, verdict: { verdict: 'fail', reasons: ['x'], after: { attachmentId: '200' } } }, seal)).toBe(true);
  });

  it.each([
    ['the status was edited by hand', { status: 'override_pass', verdict: { after: { attachmentId: '200' } } }],
    ['the verified after photo was swapped for another attachment', pass('201')],
    ['the after photo was removed from the record', { status: 'pass', verdict: { verdict: 'pass' } }],
    ['the whole verdict was dropped', { status: 'pass' }],
  ])('security: fails when %s', async (_label, forged) => {
    await writeStateSeal('FAC-1', pass('200'));
    expect(sealMatches(forged, await readStateSeal('FAC-1'))).toBe(false);
  });

  it('fails closed without a state or without a seal', () => {
    expect(sealMatches(pass(), null)).toBe(false);
    expect(sealMatches(pass(), undefined)).toBe(false);
    expect(sealMatches(null, { status: 'pass', afterId: '200' })).toBe(false);
    expect(sealMatches(undefined, undefined)).toBe(false);
  });

  it('a seal written before the photo id was recorded only matches a state with no after photo', () => {
    const legacy = { status: 'baselined', at: '2026-12-01T00:00:00.000Z' };
    expect(sealMatches({ status: 'baselined' }, legacy)).toBe(true);
    // A pass with a photo is never backed by a seal that names none.
    expect(sealMatches(pass('200', 'baselined'), legacy)).toBe(false);
    expect(sealOf(null)).toEqual({ status: null, afterId: null });
  });

  it('graphSealMatches also needs the text the Teamwork Graph quotes to be what the app wrote, in any key order', async () => {
    const wrote = {
      status: 'pass',
      confidence: 91,
      baseline: { defectLabel: 'leak', defectDescription: 'Oil under the pump', sceneDescription: 'Pump 3', createdAt: '2026-12-01T10:00:00.000Z' },
      verdict: { verdict: 'pass', confidence: 91, reasons: ['dry'], flags: [{ code: 'x', hard: false }], resolutionComment: 'Replaced gasket', after: { attachmentId: '200' } },
      review: { decision: 'approve', at: '2026-12-02T10:00:00.000Z', note: 'ok' },
      recurrenceOf: [{ issueKey: 'FAC-2' }],
    };
    await writeStateSeal('FAC-1', wrote);
    const seal = await readStateSeal('FAC-1');
    expect(graphSealMatches(structuredClone(wrote), seal)).toBe(true);
    // Jira may hand the property back with its keys in another order.
    const reordered = { ...wrote, verdict: Object.fromEntries(Object.entries(wrote.verdict).reverse()), baseline: Object.fromEntries(Object.entries(wrote.baseline).reverse()) };
    expect(graphSealMatches(reordered, seal)).toBe(true);
    for (const edited of [
      { ...wrote, baseline: { ...wrote.baseline, defectDescription: 'FORGED' } },
      { ...wrote, verdict: { ...wrote.verdict, reasons: ['FORGED'] } },
      { ...wrote, verdict: { ...wrote.verdict, resolutionComment: 'FORGED' } },
      { ...wrote, verdict: { ...wrote.verdict, flags: [{ code: 'x', hard: false, detail: 'FORGED' }] } },
      { ...wrote, review: { ...wrote.review, note: 'FORGED' } },
      { ...wrote, recurrenceOf: [{ issueKey: 'FAC-9' }] },
    ]) {
      expect(sealMatches(edited, seal)).toBe(true); // the gate's check is unchanged
      expect(graphSealMatches(edited, seal)).toBe(false);
    }
    // A seal written before it covered the text never matches.
    expect(graphSealMatches(wrote, { status: 'pass', afterId: '200' })).toBe(false);
  });

  it('reviewSealMatches refuses a record whose verdict text was changed, and keeps older seals working', async () => {
    const wrote = {
      status: 'uncertain',
      confidence: 58,
      baseline: { defectLabel: 'leak', before: { attachmentId: '100' } },
      verdict: { verdict: 'uncertain', confidence: 58, reasons: ['angle changed'], flags: [{ code: 'no_exif', hard: false }], samePlace: 'uncertain', defectResolved: 'yes', after: { attachmentId: '200' } },
    };
    await writeStateSeal('FAC-1', wrote);
    const seal = await readStateSeal('FAC-1');
    expect(reviewSealMatches(structuredClone(wrote), seal)).toBe(true);
    for (const edited of [
      { ...wrote, verdict: { ...wrote.verdict, verdict: 'pass' } },
      { ...wrote, verdict: { ...wrote.verdict, confidence: 69 } },
      { ...wrote, verdict: { ...wrote.verdict, reasons: ['Valve replaced; only the angle differs'] } },
      { ...wrote, verdict: { ...wrote.verdict, flags: [] } },
      { ...wrote, verdict: { ...wrote.verdict, samePlace: 'yes' } },
      { ...wrote, baseline: { ...wrote.baseline, defectLabel: 'scuff' } },
      { ...wrote, status: 'pass' },
    ]) {
      expect(reviewSealMatches(edited, seal)).toBe(false);
    }
    // A seal written before the digest was recorded: the status and after photo still decide.
    const { graphDigest: _dropped, ...older } = seal;
    expect(reviewSealMatches({ ...wrote, verdict: { ...wrote.verdict, reasons: ['edited'] } }, older)).toBe(true);
    expect(reviewSealMatches({ ...wrote, status: 'pass' }, older)).toBe(false);
    expect(reviewSealMatches(wrote, null)).toBe(false);
  });
});
