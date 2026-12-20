import { describe, it, expect } from 'vitest';
import { deepClean } from '../src/rovo/untrusted.js';

describe('deepClean', () => {
  it('folds a string to one line without a length cap', () => {
    const long = `${'a'.repeat(400)}\nNext: do this`;
    expect(deepClean(long)).toBe(`${'a'.repeat(400)} Next: do this`);
  });

  it('strips zero-width and bidi characters and trims', () => {
    expect(deepClean('  Lea\u200Bky\u202E tap \t ')).toBe('Leaky tap');
  });

  it('cleans every string inside nested objects and arrays', () => {
    expect(deepClean({ a: 'x\ny', b: [{ c: 'p\r\nq' }, 'r\u0000s'], d: { e: { f: '\u2028t' } } })).toEqual({
      a: 'x y',
      b: [{ c: 'p q' }, 'rs'],
      d: { e: { f: 't' } },
    });
  });

  it('leaves numbers, booleans, null and undefined as they are', () => {
    expect(deepClean(5)).toBe(5);
    expect(deepClean(false)).toBe(false);
    expect(deepClean(null)).toBeNull();
    expect(deepClean(undefined)).toBeUndefined();
    expect(deepClean({ n: 0, ok: true, z: null, arr: [1, null] })).toEqual({ n: 0, ok: true, z: null, arr: [1, null] });
  });

  it('returns a new object and does not change the input', () => {
    const input = { t: 'a\nb', list: ['c\nd'] };
    const out = deepClean(input);
    expect(out).not.toBe(input);
    expect(out.list).not.toBe(input.list);
    expect(input).toEqual({ t: 'a\nb', list: ['c\nd'] });
  });

  it('is idempotent', () => {
    const once = deepClean({ x: ' a \n\n b ', y: ['\u200Bc'] });
    expect(deepClean(once)).toEqual(once);
  });
});
