import { describe, it, expect } from 'vitest';
import { mapLimit } from '../src/resolvers/audit.js';

const tick = () => new Promise((r) => setTimeout(r, 1));

describe('mapLimit', () => {
  it('returns results in input order', async () => {
    const out = await mapLimit([30, 10, 20], 3, async (n) => {
      await new Promise((r) => setTimeout(r, n));
      return n * 2;
    });
    expect(out).toEqual([60, 20, 40]);
  });

  it('passes the index to the function', async () => {
    expect(await mapLimit(['a', 'b'], 2, async (x, i) => `${x}${i}`)).toEqual(['a0', 'b1']);
  });

  it('never runs more than the limit at once', async () => {
    let running = 0;
    let peak = 0;
    await mapLimit([1, 2, 3, 4, 5, 6, 7], 2, async () => {
      running++;
      peak = Math.max(peak, running);
      await tick();
      running--;
    });
    expect(peak).toBe(2);
  });

  it('calls the function once per item', async () => {
    const seen = [];
    await mapLimit([1, 2, 3, 4], 10, async (x) => seen.push(x));
    expect(seen.sort()).toEqual([1, 2, 3, 4]);
  });

  it('returns an empty array for no items', async () => {
    expect(await mapLimit([], 4, async () => 1)).toEqual([]);
  });

  it('rejects when the function throws', async () => {
    await expect(mapLimit([1, 2], 1, async (x) => {
      if (x === 2) throw new Error('bad item');
      return x;
    })).rejects.toThrow('bad item');
  });
});
