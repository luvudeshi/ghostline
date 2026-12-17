import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/pipeline/jira.js', () => ({
  addComment: vi.fn(async () => ({ id: 'c1' })),
  addLabels: vi.fn(async () => {}),
  removeLabels: vi.fn(async () => {}),
  setState: vi.fn(async (k, patch) => patch),
}));
vi.mock('../src/pipeline/attachments.js', () => ({
  downloadAttachment: vi.fn(async (id) => Buffer.from(`img-${id}`)),
  uploadAttachment: vi.fn(async (key, filename) => ({ id: '999', filename })),
}));
vi.mock('../src/pipeline/image.js', () => ({
  sideBySide: vi.fn(async () => Buffer.from('png')),
}));

import { applyVerdictEffects, planEffects, buildVerdictComment, evidenceBoxes, LABELS, statusForVerdict } from '../src/jobs/effects.js';
import { addComment, addLabels, removeLabels, setState } from '../src/pipeline/jira.js';
import { uploadAttachment } from '../src/pipeline/attachments.js';
import { sideBySide } from '../src/pipeline/image.js';

const baseline = {
  before: { attachmentId: '100', analysedSize: { width: 1000, height: 750 } },
  defectLabel: 'oil leak under pump 3',
  defectBox: { x1: 10, y1: 10, x2: 100, y2: 100 },
};
const mkState = (over = {}) => ({
  status: over.verdict || 'pass',
  baseline,
  verdict: {
    verdict: 'pass',
    confidence: 91,
    samePlace: 'yes',
    defectResolved: 'yes',
    claimSupported: 'yes',
    reasons: ['Pump base is dry'],
    flags: [],
    afterRegionBox: { x1: 20, y1: 20, x2: 120, y2: 120 },
    remainingDefectBox: null,
    after: { attachmentId: '200', analysedSize: { width: 800, height: 600 } },
    ...over,
  },
});

const allText = (doc) => JSON.stringify(doc);

describe('planEffects', () => {
  it('PASS: evidence, verified label, clears fail/review', () => {
    expect(planEffects(mkState())).toEqual({ verdict: 'pass', evidence: true, comment: true, addLabels: [LABELS.VERIFIED], removeLabels: [LABELS.FAIL, LABELS.REVIEW] });
  });
  it('FAIL: evidence + fail label', () => {
    const p = planEffects(mkState({ verdict: 'fail' }));
    expect(p.evidence).toBe(true);
    expect(p.addLabels).toEqual([LABELS.FAIL]);
  });
  it('UNCERTAIN: review label, no evidence', () => {
    const p = planEffects(mkState({ verdict: 'uncertain' }));
    expect(p.evidence).toBe(false);
    expect(p.addLabels).toEqual([LABELS.REVIEW]);
  });
  it('maps verdicts to statuses', () => {
    expect(statusForVerdict('pass')).toBe('pass');
    expect(statusForVerdict('fail')).toBe('fail');
    expect(statusForVerdict('weird')).toBe('uncertain');
  });
});

describe('evidenceBoxes', () => {
  it('PASS draws the region green', () => {
    const { beforeBoxes, afterBoxes } = evidenceBoxes(mkState().verdict, baseline);
    expect(beforeBoxes[0]).toMatchObject({ color: 'red', box: baseline.defectBox });
    expect(afterBoxes[0]).toMatchObject({ color: 'green', label: 'fixed' });
  });
  it('FAIL boxes the remaining defect in red', () => {
    const v = mkState({ verdict: 'fail', remainingDefectBox: { x1: 1, y1: 2, x2: 3, y2: 4 } }).verdict;
    expect(evidenceBoxes(v, baseline).afterBoxes).toEqual([{ box: { x1: 1, y1: 2, x2: 3, y2: 4 }, color: 'red', label: 'still visible' }]);
  });
  it('FAIL with only the region box (defect framed out) is a fail mark, not the unsure cloud', () => {
    const v = mkState({ verdict: 'fail', remainingDefectBox: null }).verdict;
    expect(evidenceBoxes(v, baseline).afterBoxes).toEqual([{ box: v.afterRegionBox, color: 'red', label: 'not fixed', kind: 'fail' }]);
  });
  it('UNCERTAIN region is an uncertain mark; PASS is a pass mark', () => {
    expect(evidenceBoxes(mkState({ verdict: 'uncertain' }).verdict, baseline).afterBoxes[0]).toMatchObject({ kind: 'uncertain', color: 'amber' });
    expect(evidenceBoxes(mkState().verdict, baseline).afterBoxes[0]).toMatchObject({ kind: 'pass' });
  });
});

describe('buildVerdictComment', () => {
  it('PASS heading, answers table, confidence and reasons', () => {
    const doc = buildVerdictComment(mkState().verdict, { baseline, evidenceFilename: 'ghostline-evidence-1.png' });
    expect(doc.type).toBe('doc');
    expect(doc.content[0]).toMatchObject({ type: 'heading', content: [{ text: 'Ghostline: verified fix ✅' }] });
    expect(doc.content.some((n) => n.type === 'table')).toBe(true);
    const s = allText(doc);
    expect(s).toContain('91%');
    expect(s).toContain('Pump base is dry');
    expect(s).toContain('ghostline-evidence-1.png');
  });
  it('FAIL explains the blocked transition and lists flags', () => {
    const doc = buildVerdictComment(mkState({ verdict: 'fail', flags: [{ code: 'after_identical_to_before', hard: true, detail: 'distance 0' }] }).verdict, { baseline });
    const s = allText(doc);
    expect(s).toContain('transition to Done is blocked');
    expect(s).toContain('after_identical_to_before');
  });
  it('UNCERTAIN says a reviewer will check', () => {
    expect(allText(buildVerdictComment(mkState({ verdict: 'uncertain' }).verdict, { baseline }))).toContain('A reviewer will check');
  });
});

describe('applyVerdictEffects', () => {
  beforeEach(() => vi.clearAllMocks());

  it('PASS uploads evidence, stores its id, comments and swaps labels', async () => {
    const r = await applyVerdictEffects('FAC-1', mkState());
    expect(r.errors).toEqual([]);
    expect(r.evidenceAttachmentId).toBe('999');
    expect(sideBySide).toHaveBeenCalledWith(expect.objectContaining({ beforeSize: { width: 1000, height: 750 }, afterSize: { width: 800, height: 600 } }));
    expect(uploadAttachment).toHaveBeenCalledWith('FAC-1', expect.stringMatching(/^ghostline-evidence-\d+\.png$/), expect.any(Buffer), 'image/png');
    expect(setState).toHaveBeenCalledWith('FAC-1', { verdict: expect.objectContaining({ evidenceAttachmentId: '999' }) });
    expect(addComment).toHaveBeenCalledTimes(1);
    expect(removeLabels).toHaveBeenCalledWith('FAC-1', [LABELS.FAIL, LABELS.REVIEW]);
    expect(addLabels).toHaveBeenCalledWith('FAC-1', [LABELS.VERIFIED]);
  });

  it('passes the evidence card its header, answers, reasons, flags and times', async () => {
    await applyVerdictEffects('FAC-1', mkState(), { summary: 'Oil leak under pump 3, plant room' });
    expect(sideBySide).toHaveBeenCalledWith(
      expect.objectContaining({
        issueKey: 'FAC-1',
        summary: 'Oil leak under pump 3, plant room',
        answers: { samePlace: 'yes', defectResolved: 'yes', claimSupported: 'yes' },
        reasons: ['Pump base is dry'],
        flags: [],
      }),
    );
    vi.clearAllMocks();
    // Without a summary the defect label heads the card.
    await applyVerdictEffects('FAC-1', mkState());
    expect(sideBySide).toHaveBeenCalledWith(expect.objectContaining({ summary: 'oil leak under pump 3' }));
  });

  it('marks EXIF times without an offset tag as camera time, not UTC', async () => {
    const s = mkState({ after: { attachmentId: '200', capturedAt: '2026-12-17T09:30:00.000Z', capturedAtZoned: false } });
    s.baseline = { ...baseline, before: { ...baseline.before, capturedAt: '2026-12-03T09:14:00+01:00', capturedAtZoned: true } };
    await applyVerdictEffects('FAC-1', s);
    expect(sideBySide).toHaveBeenCalledWith(expect.objectContaining({ beforeZoned: true, afterZoned: false }));
    vi.clearAllMocks();
    // Falling back to Jira's created timestamp is zoned.
    await applyVerdictEffects('FAC-1', mkState({ after: { attachmentId: '200', created: '2026-12-17T10:00:00.000+0000' } }));
    expect(sideBySide).toHaveBeenCalledWith(expect.objectContaining({ afterZoned: true }));
  });

  it('FAIL labels ghostline-fail and still comments if the image step fails', async () => {
    sideBySide.mockRejectedValueOnce(new Error('HEIC photos cannot be decoded'));
    const r = await applyVerdictEffects('FAC-1', mkState({ verdict: 'fail' }));
    expect(r.errors[0]).toMatch(/evidence: HEIC/);
    expect(addComment).toHaveBeenCalledTimes(1);
    expect(addLabels).toHaveBeenCalledWith('FAC-1', [LABELS.FAIL]);
    expect(setState).not.toHaveBeenCalled();
  });

  it('UNCERTAIN adds the review label without evidence', async () => {
    const r = await applyVerdictEffects('FAC-1', mkState({ verdict: 'uncertain' }));
    expect(uploadAttachment).not.toHaveBeenCalled();
    expect(addLabels).toHaveBeenCalledWith('FAC-1', [LABELS.REVIEW]);
    expect(r.actions).toEqual(['comment', 'remove-labels', 'add-labels']);
  });

  it('never throws when Jira calls fail', async () => {
    addComment.mockRejectedValueOnce(new Error('403'));
    const r = await applyVerdictEffects('FAC-1', mkState({ verdict: 'uncertain' }));
    expect(r.errors).toEqual(['comment: 403']);
  });

  it('no verdict -> nothing to do', async () => {
    expect((await applyVerdictEffects('FAC-1', { status: 'none' })).errors).toEqual(['no verdict to apply']);
  });
});
