// Who captured an after photo in the panel (src/security/capturer.js, #338), against an in-memory KVS.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const store = new Map();
let broken = false;
vi.mock('@forge/kvs', () => ({
  kvs: {
    get: async (key) => {
      if (broken) throw new Error('KVS unavailable');
      return store.has(key) ? structuredClone(store.get(key)) : undefined;
    },
    set: async (key, value) => {
      if (broken) throw new Error('KVS unavailable');
      store.set(key, structuredClone(value));
    },
  },
}));

const { recordCapturer, wasCapturedBy, capturerPrefix, CAPTURER_PREFIX } = await import('../src/security/capturer.js');

const FILE = 'ghostline-after-1766217600000-ab12cd34.jpg';

beforeEach(() => {
  store.clear();
  broken = false;
});

describe('capture record', () => {
  it('keeps one record per photo, under the work item and the file name the panel chose', async () => {
    expect(await recordCapturer('fac-7', FILE, 'acc-tech')).toBe(true);
    expect([...store.keys()]).toEqual([`capturer:FAC-7:${FILE}`]);
    expect(store.get(`capturer:FAC-7:${FILE}`)).toEqual({ by: 'acc-tech', at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) });
    expect(capturerPrefix('fac-7')).toBe('capturer:FAC-7:');
    expect(capturerPrefix('FAC-7').startsWith(CAPTURER_PREFIX)).toBe(true);
  });

  it('answers only for the account that captured that photo on that work item', async () => {
    await recordCapturer('FAC-7', FILE, 'acc-tech');
    expect(await wasCapturedBy('FAC-7', FILE, 'acc-tech')).toBe(true);
    expect(await wasCapturedBy('fac-7', FILE.toUpperCase(), ' acc-tech ')).toBe(true);
    expect(await wasCapturedBy('FAC-7', FILE, 'acc-reviewer')).toBe(false);
    expect(await wasCapturedBy('FAC-7', 'ghostline-after-2.jpg', 'acc-tech')).toBe(false);
    expect(await wasCapturedBy('FAC-70', FILE, 'acc-tech')).toBe(false);
  });

  it('a later capture under another file name leaves the first record alone', async () => {
    await recordCapturer('FAC-7', FILE, 'acc-tech');
    await recordCapturer('FAC-7', 'ghostline-after-2.jpg', 'acc-other');
    expect(await wasCapturedBy('FAC-7', FILE, 'acc-tech')).toBe(true);
    expect(await wasCapturedBy('FAC-7', FILE, 'acc-other')).toBe(false);
    expect(await wasCapturedBy('FAC-7', 'ghostline-after-2.jpg', 'acc-other')).toBe(true);
  });

  it('records nothing, and matches nobody, without an account, a work item or a file name', async () => {
    for (const args of [['FAC-7', FILE, undefined], ['FAC-7', FILE, '  '], ['FAC-7', FILE, 42], ['FAC-7', '', 'acc-tech'], ['', FILE, 'acc-tech']]) {
      expect(await recordCapturer(...args), JSON.stringify(args)).toBe(false);
      expect(await wasCapturedBy(...args), JSON.stringify(args)).toBe(false);
    }
    expect(store.size).toBe(0);
  });

  it('matches nobody when the record is missing, erased or not a record', async () => {
    expect(await wasCapturedBy('FAC-7', FILE, 'acc-tech')).toBe(false);
    for (const value of [null, 'acc-tech', { by: null, at: 'x' }, { at: 'x' }, { by: ['acc-tech'] }]) {
      store.set(`capturer:FAC-7:${FILE}`, value);
      expect(await wasCapturedBy('FAC-7', FILE, 'acc-tech'), JSON.stringify(value)).toBe(false);
    }
  });

  it('a file name with other characters still gets a key the store accepts, and is found again', async () => {
    const odd = 'Ghostline After (1) ü.JPG';
    await recordCapturer('FAC-7', odd, 'acc-tech');
    expect([...store.keys()][0]).toMatch(/^capturer:FAC-7:[a-z0-9._-]+$/);
    expect(await wasCapturedBy('FAC-7', odd, 'acc-tech')).toBe(true);
  });

  it('a storage failure throws from both: no photo lands unrecorded, no review passes unchecked', async () => {
    broken = true;
    await expect(recordCapturer('FAC-7', FILE, 'acc-tech')).rejects.toThrow('KVS unavailable');
    await expect(wasCapturedBy('FAC-7', FILE, 'acc-tech')).rejects.toThrow('KVS unavailable');
  });
});
