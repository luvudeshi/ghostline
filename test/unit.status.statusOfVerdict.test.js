import { describe, it, expect } from 'vitest';
import { statusOfVerdict } from '../src/jobs/status.js';
import { STATUS, VERDICT } from '../src/contracts.js';

describe('statusOfVerdict', () => {
  it('maps a pass verdict to the pass status', () => {
    expect(statusOfVerdict(VERDICT.PASS)).toBe(STATUS.PASS);
  });
  it('maps a fail verdict to the fail status', () => {
    expect(statusOfVerdict(VERDICT.FAIL)).toBe(STATUS.FAIL);
  });
  it('maps an uncertain verdict to the uncertain status', () => {
    expect(statusOfVerdict(VERDICT.UNCERTAIN)).toBe(STATUS.UNCERTAIN);
  });
  it('treats a missing verdict as uncertain', () => {
    expect(statusOfVerdict(undefined)).toBe(STATUS.UNCERTAIN);
    expect(statusOfVerdict(null)).toBe(STATUS.UNCERTAIN);
  });
  it('treats an unknown or differently cased verdict as uncertain', () => {
    expect(statusOfVerdict('PASS')).toBe(STATUS.UNCERTAIN);
    expect(statusOfVerdict('override_pass')).toBe(STATUS.UNCERTAIN);
    expect(statusOfVerdict('')).toBe(STATUS.UNCERTAIN);
  });
});
