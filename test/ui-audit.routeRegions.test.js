import { describe, it, expect } from 'vitest';
import { buildSearch, hasRoute, parseRoute } from '../static/audit/src/lib/route.js';
import { boxFraction, coverFrame, detailRegions, normalizeEvidence, tileRegion } from '../static/audit/src/lib/regions.js';
import { normalizeItem } from '../static/audit/src/lib/report.js';

describe('audit route (gadget deep link)', () => {
  it('reads the gadget link: project, person and verdict filter', () => {
    // static/gadget/src/nav.js builds this with URLSearchParams.
    const gadget = new URLSearchParams({ project: 'FAC', assignee: 'Northside HVAC Ltd', status: 'broken' }).toString();
    expect(parseRoute(`/?${gadget}`)).toEqual({ project: 'FAC', assignee: 'Northside HVAC Ltd', status: 'fail', tab: 'audit' });
    expect(parseRoute('?project=fac&status=review&tab=calibration')).toEqual({ project: 'FAC', assignee: null, status: 'uncertain', tab: 'calibration' });
  });

  it('drops bad values and keeps unknown parameters out', () => {
    expect(parseRoute('?project=FAC%20OR%201%3D1&status=nope&tab=admin&scenario=done')).toEqual({ project: null, assignee: null, status: 'all', tab: 'audit' });
    expect(parseRoute('')).toEqual({ project: null, assignee: null, status: 'all', tab: 'audit' });
    expect(hasRoute('?scenario=done')).toBe(false);
    expect(hasRoute('?assignee=Ann')).toBe(true);
  });

  it('writes friendly words, leaves defaults out, and round-trips', () => {
    expect(buildSearch({ project: 'FAC', assignee: null, status: 'all', tab: 'audit' })).toBe('?project=FAC');
    const s = buildSearch({ project: 'FAC', assignee: 'Marco Ruiz', status: 'fail', tab: 'audit' });
    expect(s).toBe('?project=FAC&assignee=Marco+Ruiz&status=broken');
    expect(parseRoute(s)).toEqual({ project: 'FAC', assignee: 'Marco Ruiz', status: 'fail', tab: 'audit' });
    for (const status of ['uncertain', 'pass', 'flagged', 'reused', 'recurring', 'skipped']) expect(parseRoute(buildSearch({ status })).status).toBe(status);
    expect(buildSearch({})).toBe('');
  });
});

const EVIDENCE = {
  v: 1,
  answers: { samePlace: 'yes', defectResolved: 'no', claimSupported: null },
  defectLabel: 'water leaking at the tap base',
  before: { attachmentId: '1', analysedSize: { width: 1000, height: 750 }, defectBox: { x1: 100, y1: 150, x2: 300, y2: 450 } },
  after: { attachmentId: '2', analysedSize: { width: 1000, height: 750 }, afterRegionBox: { x1: 500, y1: 300, x2: 900, y2: 700 }, remainingDefectBox: { x1: 600, y1: 400, x2: 800, y2: 600 } },
};

describe('audit region marks from item evidence', () => {
  it('normalizes items with evidence and a closed date; older rows have neither', () => {
    const it1 = normalizeItem({ issueKey: 'FAC-1', verdict: 'fail', evidence: EVIDENCE, resolvedAt: '2026-11-06T09:14:00.000Z' });
    expect(it1.resolvedAt).toBe('2026-11-06T09:14:00.000Z');
    expect(it1.evidence.after.remainingDefectBox).toEqual({ x1: 600, y1: 400, x2: 800, y2: 600 });
    const old = normalizeItem({ issueKey: 'FAC-2', verdict: 'fail', resolvedAt: 'not a date' });
    expect(old.evidence).toBe(null);
    expect(old.resolvedAt).toBe(null);
    expect(tileRegion(old)).toBe(null);
    expect(detailRegions(old)).toBe(null);
  });

  it('rejects broken boxes and sizes', () => {
    expect(boxFraction({ x1: 5, y1: 5, x2: 5, y2: 9 }, { width: 10, height: 10 })).toBe(null);
    expect(boxFraction({ x1: 1, y1: 1, x2: 5, y2: 5 }, { width: 0, height: 10 })).toBe(null);
    expect(normalizeEvidence({ after: { analysedSize: { width: 10, height: 10 }, remainingDefectBox: { x1: 'a' } } }).after.remainingDefectBox).toBe(null);
  });

  it('a fail tile marks the remaining defect; needs review marks the area in question', () => {
    const fail = normalizeItem({ issueKey: 'FAC-1', verdict: 'fail', evidence: EVIDENCE });
    const f = tileRegion(fail).frac;
    expect([f.x1, f.y1, f.x2, f.y2].map((n) => Math.round(n * 1000) / 1000)).toEqual([0.6, 0.533, 0.8, 0.8]);
    const review = normalizeItem({ issueKey: 'FAC-3', verdict: 'uncertain', evidence: EVIDENCE });
    expect(tileRegion(review).frac.x1).toBe(0.5);
    // A photo check stopped the run before the visual check: no after box, the tile frames the whole photo.
    const stopped = normalizeItem({ issueKey: 'FAC-4', verdict: 'fail', evidence: { ...EVIDENCE, after: { ...EVIDENCE.after, afterRegionBox: null, remainingDefectBox: null } } });
    expect(tileRegion(stopped)).toBe(null);
  });

  it('cover framing keeps the region in view and maps it into the tile', () => {
    // Same shape as the tile: no crop, the inset is the region itself.
    const same = coverFrame({ x1: 0.6, y1: 0.5, x2: 0.8, y2: 0.8 }, 4 / 3, 4 / 3);
    expect(same.objectPosition).toBe('50% 50%');
    expect(same.inset.l).toBeCloseTo(0.6);
    expect(same.inset.r).toBeCloseTo(0.2);
    // A portrait photo in a 4:3 tile: cropped vertically, shifted so a region near the bottom stays in frame.
    const portrait = coverFrame({ x1: 0.3, y1: 0.85, x2: 0.7, y2: 0.95 }, 3 / 4, 4 / 3);
    expect(portrait.objectPosition).toBe('50% 100%');
    expect(portrait.inset.t).toBeGreaterThan(0.02);
    expect(1 - portrait.inset.b).toBeLessThanOrEqual(1);
    expect(coverFrame(null, 1, 1)).toBe(null);
  });

  it('evidence view: reported problem on the before photo, the verdict mark on the after photo', () => {
    const fail = detailRegions(normalizeItem({ issueKey: 'FAC-1', verdict: 'fail', evidence: EVIDENCE }));
    expect(fail.before[0]).toMatchObject({ tone: 'ghost', kind: 'brackets', tag: 'Water leaking at the' });
    expect(fail.after[0]).toMatchObject({ tone: 'fail', kind: 'brackets', box: EVIDENCE.after.remainingDefectBox });
    const review = detailRegions(normalizeItem({ issueKey: 'FAC-3', verdict: 'uncertain', evidence: EVIDENCE }));
    expect(review.after[0]).toMatchObject({ tone: 'uncertain', kind: 'cloud', box: EVIDENCE.after.afterRegionBox });
    const pass = detailRegions(normalizeItem({ issueKey: 'FAC-5', verdict: 'pass', evidence: EVIDENCE }));
    expect(pass.after[0]).toMatchObject({ tone: 'pass', tag: 'Fixed' });
  });
});
