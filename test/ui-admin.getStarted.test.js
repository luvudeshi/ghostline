import { describe, it, expect } from 'vitest';
import { tourAction } from '../static/admin/src/lib/getStarted.js';
import { guideRequest } from '../static/audit/src/lib/firstRun.js';

describe('Get started main button', () => {
  it('sample data loaded: takes the tour without opening the installer', () => {
    const a = tourAction({ items: { sampleData: { ok: true } } });
    expect(a).toEqual({ label: 'Take the tour', path: '/?guide=open' });
    expect(guideRequest(a.path)).toBe('open');
  });
  it('fresh install: loads sample data', () => {
    const a = tourAction({ items: { sampleData: { ok: false } } });
    expect(a).toEqual({ label: 'Load sample data', path: '/?guide=sample' });
    expect(guideRequest(a.path)).toBe('sample');
  });
  it('while the check loads or after it fails: keeps the fresh-install wording, so the label never flips', () => {
    for (const setup of [null, undefined, {}, { items: {} }]) {
      expect(tourAction(setup)).toEqual({ label: 'Load sample data', path: '/?guide=sample' });
    }
  });
});
