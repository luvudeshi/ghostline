import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as auditImpact from '../static/audit/src/lib/impact.js';
import * as gadgetImpact from '../static/gadget/src/lib/impact.js';
import { computeHeadline, normalizeItem } from '../static/audit/src/lib/report.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8');

// #77: the audit page and the dashboard gadget build separately, so each has its own copy. Run every case on both.
describe.each([
  ['audit', auditImpact],
  ['gadget', gadgetImpact],
])('%s estimateRepeatVisits / repeatVisitsCopy', (_app, { estimateRepeatVisits, repeatVisitsCopy, VISITS_PER_MISSED_FIX }) => {
  it('uses the 1.6 visits per missed fix benchmark by default', () => {
    expect(VISITS_PER_MISSED_FIX).toBe(1.6);
    expect(estimateRepeatVisits({ stillBroken: 13 })).toEqual({ stillBroken: 13, visitsPerMissedFix: 1.6, visits: 21 });
  });

  it('0 still broken (or missing, negative, junk) is 0 visits and no line', () => {
    for (const stillBroken of [0, undefined, null, -3, NaN, 'abc', Infinity]) {
      const e = estimateRepeatVisits({ stillBroken });
      expect(e, String(stillBroken)).toEqual({ stillBroken: 0, visitsPerMissedFix: 1.6, visits: 0 });
      expect(repeatVisitsCopy(e)).toBeNull();
    }
    expect(estimateRepeatVisits()).toMatchObject({ visits: 0 });
    expect(repeatVisitsCopy(null)).toBeNull();
  });

  it('rounds to the nearest whole visit, without float noise', () => {
    const visits = (n) => estimateRepeatVisits({ stillBroken: n }).visits;
    expect(visits(1)).toBe(2); // 1.6
    expect(visits(2)).toBe(3); // 3.2
    expect(visits(3)).toBe(5); // 4.8
    expect(visits(5)).toBe(8); // 8.000000000000002 in floats
    expect(visits(10)).toBe(16);
    expect(visits(49)).toBe(78); // 78.4
    // A custom rate that lands on .5 rounds half up; a bad rate falls back to the benchmark.
    expect(estimateRepeatVisits({ stillBroken: 5, visitsPerMissedFix: 1.5 }).visits).toBe(8); // 7.5
    expect(estimateRepeatVisits({ stillBroken: 5, visitsPerMissedFix: 0 }).visitsPerMissedFix).toBe(1.6);
    expect(estimateRepeatVisits({ stillBroken: 5, visitsPerMissedFix: -2 }).visits).toBe(8);
    for (const visitsPerMissedFix of [NaN, Infinity, -Infinity]) {
      expect(estimateRepeatVisits({ stillBroken: 5, visitsPerMissedFix })).toEqual({
        stillBroken: 5,
        visitsPerMissedFix: 1.6,
        visits: 8,
      });
    }
    // A count of work items is whole.
    expect(estimateRepeatVisits({ stillBroken: 2.9 })).toMatchObject({ stillBroken: 2, visits: 3 });
    expect(estimateRepeatVisits({ stillBroken: '13' }).visits).toBe(21);
  });

  it('says "estimated", shows the multiplication and names the source', () => {
    const c = repeatVisitsCopy(estimateRepeatVisits({ stillBroken: 13 }));
    expect(c.lead).toBe('An estimated 21 repeat visits');
    expect(c.math).toBe('13 still broken × 1.6 extra visits per missed fix (Aberdeen benchmark).');
    expect(c.line).toBe('An estimated 21 repeat visits: 13 still broken × 1.6 extra visits per missed fix (Aberdeen benchmark).');
    expect(repeatVisitsCopy(estimateRepeatVisits({ stillBroken: 1, visitsPerMissedFix: 1 })).lead).toBe('An estimated 1 repeat visit');
  });

  it('follows the copy rules: no hype words, no middle dots, no dashes as labels, no money', () => {
    const c = repeatVisitsCopy(estimateRepeatVisits({ stillBroken: 7 }));
    const text = [c.line, ...auditImpact.IMPACT_METHOD].join(' ');
    expect(text).not.toMatch(/\b(AI|magic|smart|powered by|seamless|effortless)/i);
    expect(text).not.toMatch(/[·—→$€£]|\bticket|\bissue\b/);
  });
});

describe('repeat visits: which work items count', () => {
  const raw = (verdict, i) => ({ issueKey: `GHST-${i}`, summary: 's', assignee: 'Ann', verdict, confidence: 80, flags: [], reasons: [] });

  it('counts Not fixed and reviewer-Rejected work items, never Needs review, Verified or Not checked', () => {
    const verdicts = ['fail', 'fail', 'override_fail', 'uncertain', 'uncertain', 'uncertain', 'pass', 'override_pass', 'skipped'];
    const items = verdicts.map((v, i) => normalizeItem(raw(v, i)));
    const h = computeHeadline({ run: { counts: {} }, items, summary: {} });
    expect(h.counts).toMatchObject({ fail: 3, uncertain: 3, pass: 2, skipped: 1 });
    // What AuditTab passes: the headline's still-broken count.
    expect(auditImpact.estimateRepeatVisits({ stillBroken: h.counts.fail })).toMatchObject({ stillBroken: 3, visits: 5 });
  });

  it('a project where everything left only needs review shows no estimate', () => {
    const items = ['uncertain', 'uncertain', 'pass'].map((v, i) => normalizeItem(raw(v, i)));
    const h = computeHeadline({ run: { counts: {} }, items, summary: {} });
    expect(auditImpact.repeatVisitsCopy(auditImpact.estimateRepeatVisits({ stillBroken: h.counts.fail }))).toBeNull();
  });
});

describe('repeat visits: sourced and in sync', () => {
  it('the gadget copy is byte-for-byte the audit copy', () => {
    expect(read('static/gadget/src/lib/impact.js')).toBe(read('static/audit/src/lib/impact.js'));
  });

  it('the benchmark and its source are the ones in PROJECT_BRIEF section 2 (no unsourced numbers)', () => {
    const brief = read('docs/PROJECT_BRIEF.md');
    const line = brief.split('\n').find((l) => /missed first-time fix/i.test(l));
    expect(line).toMatch(/\*\*1\.6 extra visits\*\*/);
    expect(line).toMatch(/\(Aberdeen\)/);
    expect(auditImpact.IMPACT_SOURCE).toMatch(/^Aberdeen /);
    expect(auditImpact.IMPACT_METHOD.join(' ')).toMatch(/Aberdeen's field-service benchmark .* about 1\.6 extra visits/);
  });

  it('both surfaces render the line from the shared helper, the audit with the source disclosure', () => {
    const tab = read('static/audit/src/components/AuditTab.jsx');
    expect(tab).toMatch(/<RepeatVisits stillBroken=\{counts\.fail\} \/>/);
    expect(tab).toMatch(/How is this estimated\?/);
    expect(tab).toMatch(/IMPACT_METHOD/);
    const gadget = read('static/gadget/src/components/FixRateView.jsx');
    expect(gadget).toMatch(/estimateRepeatVisits\(\{ stillBroken: broken \}\)/);
  });
});
