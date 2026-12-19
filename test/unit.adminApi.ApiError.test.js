// The admin page's error type (static/admin/src/api.js ApiError).
import { describe, it, expect, vi } from 'vitest';

vi.mock('@forge/bridge', () => ({ invoke: vi.fn(), router: { open: vi.fn() } }));

import { ApiError } from '../static/admin/src/api.js';

describe('ApiError', () => {
  it('is an Error with the given message', () => {
    const e = new ApiError('Save failed');
    expect(e).toBeInstanceOf(Error);
    expect(e).toBeInstanceOf(ApiError);
    expect(e.message).toBe('Save failed');
  });

  it('defaults code and errors to null', () => {
    const e = new ApiError('x');
    expect(e.code).toBeNull();
    expect(e.errors).toBeNull();
  });

  it('keeps the code and field errors it is given', () => {
    const errors = [{ field: 'passMin', message: 'Too high' }];
    const e = new ApiError('Invalid', { code: 'invalid', errors });
    expect(e.code).toBe('invalid');
    expect(e.errors).toBe(errors);
  });

  it('accepts a partial options object', () => {
    expect(new ApiError('x', { code: 'conflict' })).toMatchObject({ code: 'conflict', errors: null });
    expect(new ApiError('x', { errors: [] })).toMatchObject({ code: null, errors: [] });
  });

  it('can be thrown and caught like any error', () => {
    expect(() => {
      throw new ApiError('boom', { code: 'c' });
    }).toThrow('boom');
  });
});
