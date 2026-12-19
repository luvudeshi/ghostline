import { describe, it, expect } from 'vitest';
import { scenarioMeta, SCENARIO_META } from '../static/audit/src/lib/samplePlan.js';

describe('scenarioMeta (static/audit/src/lib/samplePlan.js)', () => {
  it('returns the stored entry for each known scenario', () => {
    for (const key of Object.keys(SCENARIO_META)) expect(scenarioMeta(key)).toBe(SCENARIO_META[key]);
  });

  it('returns the exact copy for a known scenario', () => {
    expect(scenarioMeta('wrong-place')).toEqual({ label: 'Wrong place', tone: 'danger', hint: 'after photo shows a different spot' });
  });

  it('uses the scenario name as a neutral label when it is unknown', () => {
    expect(scenarioMeta('flooded')).toEqual({ label: 'flooded', tone: 'neutral', hint: '' });
  });

  it('labels a missing scenario Sample', () => {
    expect(scenarioMeta(null)).toEqual({ label: 'Sample', tone: 'neutral', hint: '' });
    expect(scenarioMeta(undefined)).toEqual({ label: 'Sample', tone: 'neutral', hint: '' });
    expect(scenarioMeta('')).toEqual({ label: 'Sample', tone: 'neutral', hint: '' });
  });

  it('is case sensitive', () => {
    expect(scenarioMeta('PASS').tone).toBe('neutral');
  });
});
