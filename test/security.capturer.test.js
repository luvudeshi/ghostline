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

const { recordCapturer, wasCapturedBy, capturerOf, capturerPrefix, CAPTURER_PREFIX } = await import('../src/security/capturer.js');

const FILE = 'ghostline-after-1766217600000-ab12cd34.jpg';

beforeEach(() => {
  store.clear();
  broken = false;
});

const ID = '10007';

describe('capture record', () => {
  it('keeps one record per photo, under the work item id and the file name the panel chose', async () => {
    expect(await recordCapturer(ID, FILE, 'acc-tech')).toBe(true);
    expect([...store.keys()]).toEqual([`capturer:10007:${FILE}`]);
    expect(store.get(`capturer:10007:${FILE}`)).toEqual({ by: 'acc-tech', at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) });
    expect(capturerPrefix(ID)).toBe('capturer:10007:');
    expect(capturerPrefix(10007)).toBe('capturer:10007:');
    expect(capturerPrefix(ID).startsWith(CAPTURER_PREFIX)).toBe(true);
    // Not a work item id (a key, nothing): no prefix, so a cleanup can never match every record.
    for (const bad of ['FAC-7', '', null, undefined, '10007:', '1 OR 1']) expect(capturerPrefix(bad), String(bad)).toBeNull();
  });

  it('answers only for the account that captured that photo on that work item', async () => {
    await recordCapturer(ID, FILE, 'acc-tech');
    expect(await capturerOf(ID, FILE)).toBe('acc-tech');
    expect(await wasCapturedBy(ID, FILE, 'acc-tech')).toBe(true);
    expect(await wasCapturedBy(10007, FILE.toUpperCase(), ' acc-tech ')).toBe(true);
    expect(await wasCapturedBy(ID, FILE, 'acc-reviewer')).toBe(false);
    expect(await wasCapturedBy(ID, 'ghostline-after-2.jpg', 'acc-tech')).toBe(false);
    expect(await capturerOf(ID, 'ghostline-after-2.jpg')).toBeNull();
    // 1000 is not 10007 (and 100070 is not either): ids are compared whole.
    expect(await wasCapturedBy('1000', FILE, 'acc-tech')).toBe(false);
    expect(await wasCapturedBy('100070', FILE, 'acc-tech')).toBe(false);
  });

  it('a later capture under another file name leaves the first record alone', async () => {
    await recordCapturer(ID, FILE, 'acc-tech');
    await recordCapturer(ID, 'ghostline-after-2.jpg', 'acc-other');
    expect(await wasCapturedBy(ID, FILE, 'acc-tech')).toBe(true);
    expect(await wasCapturedBy(ID, FILE, 'acc-other')).toBe(false);
    expect(await wasCapturedBy(ID, 'ghostline-after-2.jpg', 'acc-other')).toBe(true);
  });

  it('records nothing, and matches nobody, without an account', async () => {
    for (const who of [undefined, null, '  ', 42]) {
      expect(await recordCapturer(ID, FILE, who), String(who)).toBe(false);
      expect(await wasCapturedBy(ID, FILE, who), String(who)).toBe(false);
    }
    expect(store.size).toBe(0);
  });

  it('with an account but no work item id or file name it throws, so the caller stops the upload', async () => {
    for (const [id, file] of [[undefined, FILE], ['FAC-7', FILE], ['', FILE], [ID, ''], [ID, null]]) {
      await expect(recordCapturer(id, file, 'acc-tech'), `${id} ${file}`).rejects.toThrow(/no work item id or filename/);
      expect(await capturerOf(id, file)).toBeNull();
      expect(await wasCapturedBy(id, file, 'acc-tech')).toBe(false);
    }
    expect(store.size).toBe(0);
  });

  it('matches nobody when the record is missing, erased or not a record', async () => {
    expect(await wasCapturedBy(ID, FILE, 'acc-tech')).toBe(false);
    for (const value of [null, 'acc-tech', { by: null, at: 'x' }, { by: '', at: 'x' }, { at: 'x' }, { by: ['acc-tech'] }]) {
      store.set(`capturer:10007:${FILE}`, value);
      expect(await wasCapturedBy(ID, FILE, 'acc-tech'), JSON.stringify(value)).toBe(false);
      expect(await capturerOf(ID, FILE), JSON.stringify(value)).toBeNull();
    }
  });

  it('a file name with other characters still gets a key the store accepts, and is found again', async () => {
    const odd = 'Ghostline After (1) ü.JPG';
    await recordCapturer(ID, odd, 'acc-tech');
    expect([...store.keys()][0]).toMatch(/^capturer:10007:[a-z0-9._-]+$/);
    expect(await wasCapturedBy(ID, odd, 'acc-tech')).toBe(true);
  });

  it('a storage failure throws from all three: no photo lands unrecorded, no review passes unchecked', async () => {
    broken = true;
    await expect(recordCapturer(ID, FILE, 'acc-tech')).rejects.toThrow('KVS unavailable');
    await expect(capturerOf(ID, FILE)).rejects.toThrow('KVS unavailable');
    await expect(wasCapturedBy(ID, FILE, 'acc-tech')).rejects.toThrow('KVS unavailable');
  });
});
