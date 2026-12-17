// Panel: one uploadId per captured photo (lib/capture.js newUploadId), accepted by the resolver.
import { describe, it, expect } from 'vitest';
import { newUploadId } from '../static/panel/src/lib/capture.js';
import { UPLOAD_ID_RE } from '../src/store/uploads.js';

const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('newUploadId', () => {
  it('uses crypto.randomUUID when available', () => {
    expect(newUploadId({ randomUUID: () => 'abcdef12-0000-4000-8000-000000000000' })).toBe('abcdef12-0000-4000-8000-000000000000');
    expect(newUploadId()).toMatch(V4);
  });

  it('falls back to getRandomValues (or Math.random) as a v4 UUID the resolver accepts', () => {
    const viaBytes = newUploadId({ getRandomValues: (b) => b.fill(0xff) });
    expect(viaBytes).toMatch(V4);
    const viaMath = newUploadId({});
    expect(viaMath).toMatch(V4);
    expect(UPLOAD_ID_RE.test(viaMath)).toBe(true);
    expect(newUploadId({})).not.toBe(viaMath);
  });
});
