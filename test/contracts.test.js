import { describe, it, expect } from 'vitest';
import { STATUS, GATE_ALLOWED_STATUSES, FLAGS } from '../src/contracts.js';

describe('contracts', () => {
  it('gate only allows verified statuses', () => {
    expect(GATE_ALLOWED_STATUSES).toEqual([STATUS.PASS, STATUS.OVERRIDDEN_PASS]);
  });
  it('flag codes are unique', () => {
    const codes = Object.values(FLAGS).map((f) => f.code);
    expect(new Set(codes).size).toBe(codes.length);
  });
});
