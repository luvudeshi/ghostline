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

const { sealOf, writeStateSeal, readStateSeal, sealMatches } = await import('../src/security/stateSeal.js');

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
});
