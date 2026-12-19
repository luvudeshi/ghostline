import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/pipeline/jira.js', () => ({
  addComment: vi.fn(async () => ({ id: 'c1' })),
  addLabels: vi.fn(async () => {}),
  removeLabels: vi.fn(async () => {}),
  setState: vi.fn(async (k, patch) => patch),
}));
vi.mock('../src/pipeline/attachments.js', () => ({
  downloadAttachment: vi.fn(async (id) => Buffer.from(`img-${id}`)),
  getAttachmentMediaId: vi.fn(async () => '12345678-1234-4234-8234-123456789abc'),
  uploadAttachment: vi.fn(async (key, filename) => ({ id: '999', filename })),
}));
vi.mock('../src/pipeline/image.js', () => ({
  sideBySide: vi.fn(async () => Buffer.from('png')),
}));
// The Done gate is in force unless a test says otherwise (src/pipeline/gateStatus.js, src/settings.js).
vi.mock('../src/pipeline/gateStatus.js', () => ({ gateOn: vi.fn(async () => true) }));
vi.mock('../src/settings.js', () => ({
  getSettings: vi.fn(async () => ({ enforcement: { uncertainPolicy: 'block' } })),
  isEnforcedFor: vi.fn(() => true),
}));

import {
  applyVerdictEffects,
  planEffects,
  buildVerdictComment,
  evidenceBoxes,
  LABELS,
  statusForVerdict,
  doneNoteFor,
  readGate,
} from '../src/jobs/effects.js';
import { gateOn } from '../src/pipeline/gateStatus.js';
import { getSettings, isEnforcedFor } from '../src/settings.js';
import { addComment, addLabels, removeLabels, setState } from '../src/pipeline/jira.js';
import { getAttachmentMediaId, uploadAttachment } from '../src/pipeline/attachments.js';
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
    model: 'claude-sonnet-5-5',
    createdAt: '2026-12-17T10:42:00Z',
    ...over,
  },
});

const allText = (doc) => JSON.stringify(doc);
/** Top-level blocks as plain text: headings and paragraphs as one string, lists as arrays of items. */
const nodeText = (n) => (n.text ?? (n.type === 'status' ? n.attrs?.text ?? '' : '')) + (n.content ?? []).map(nodeText).join('');
const blocks = (doc) => doc.content.map((n) => (n.type === 'bulletList' ? n.content.map(nodeText) : nodeText(n)));
const nodesOfType = (node, type) => {
  const found = [];
  const visit = (value) => {
    if (!value || typeof value !== 'object') return;
    if (value.type === type) found.push(value);
    for (const child of value.content || []) visit(child);
  };
  visit(node);
  return found;
};
const expectNativeComment = (doc, { panelType, mediaId = null }) => {
  expect(doc.content[0]).toMatchObject({ type: 'panel', attrs: { panelType } });
  expect(nodesOfType(doc, 'media')).toEqual(
    mediaId ? [{ type: 'media', attrs: { type: 'file', id: mediaId, collection: '' } }] : [],
  );
  expect(allText(doc)).not.toMatch(/Ghostline:|⛔|⚠️/);
};

describe('planEffects', () => {
  it('PASS: evidence, verified label, clears fail/review', () => {
    expect(planEffects(mkState())).toEqual({ verdict: 'pass', evidence: true, comment: true, addLabels: [LABELS.VERIFIED], removeLabels: [LABELS.FAIL, LABELS.REVIEW] });
  });
  it('FAIL: evidence + fail label', () => {
    const p = planEffects(mkState({ verdict: 'fail' }));
    expect(p.evidence).toBe(true);
    expect(p.addLabels).toEqual([LABELS.FAIL]);
  });
  it('UNCERTAIN: review label and evidence', () => {
    const p = planEffects(mkState({ verdict: 'uncertain' }));
    expect(p.evidence).toBe(true);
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
  it('PASS: success panel, inline media, one-line status answers and plain footer', () => {
    const mediaId = '12345678-1234-4234-8234-123456789abc';
    const doc = buildVerdictComment(mkState().verdict, {
      baseline,
      evidenceFilename: 'ghostline-evidence-FAC-1-verified-1.png',
      evidenceMediaId: mediaId,
    });
    expectNativeComment(doc, { panelType: 'success', mediaId });
    expect(blocks(doc)).toEqual([
      'Verified. The after photo shows "oil leak under pump 3" is fixed, in the same place.Done is allowed.',
      '',
      'Same place? Yes  Fixed? Yes  Matches the comment? Yes',
      'Why',
      ['Pump base is dry'],
      'Sure, 91%. Checked by Ghostline with photo checks and Claude vision, 17 Dec 2026, 10:42 UTC.',
    ]);
    expect(nodesOfType(doc, 'status').map((n) => n.attrs)).toEqual([
      { text: 'Yes', color: 'green' },
      { text: 'Yes', color: 'green' },
      { text: 'Yes', color: 'green' },
    ]);
  });
  it('FAIL: error panel, filename fallback, mixed statuses, photo checks and next step', () => {
    const doc = buildVerdictComment(
      mkState({
        verdict: 'fail',
        confidence: 88,
        samePlace: 'yes',
        defectResolved: 'no',
        claimSupported: 'uncertain',
        reasons: ['Oil is still visible'],
        flags: [{ code: 'low_alignment', hard: false }],
      }).verdict,
      { baseline, evidenceFilename: 'ghostline-evidence-FAC-1-not-fixed-1.png' },
    );
    expectNativeComment(doc, { panelType: 'error' });
    expect(blocks(doc)).toEqual([
      'Not fixed. The after photo doesn\'t show "oil leak under pump 3" fixed yet.Done is blocked until a new after photo shows the fix.',
      'Evidence image: ghostline-evidence-FAC-1-not-fixed-1.png, attached to this work item.',
      'Same place? Yes  Fixed? No  Matches the comment? Unsure',
      'Why',
      ['Oil is still visible'],
      'Photo checks',
      ['Check The after photo was taken from a noticeably different angle than the before photo.'],
      'Next step: finish the repair, then capture a new after photo in the Ghostline panel, lined up with the ghost.',
      'Sure, 88%. Checked by Ghostline with photo checks and Claude vision, 17 Dec 2026, 10:42 UTC.',
    ]);
    expect(nodesOfType(doc, 'status').map((n) => n.attrs)).toEqual([
      { text: 'Yes', color: 'green' },
      { text: 'No', color: 'red' },
      { text: 'Unsure', color: 'yellow' },
      { text: 'Check', color: 'yellow' },
    ]);
  });
  it('UNCERTAIN: warning panel, inline media and review queue line', () => {
    const mediaId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const doc = buildVerdictComment(mkState({ verdict: 'uncertain', confidence: 55, claimSupported: 'uncertain' }).verdict, {
      evidenceMediaId: mediaId,
    });
    expectNativeComment(doc, { panelType: 'warning', mediaId });
    expect(blocks(doc).slice(0, 3)).toEqual([
      "Needs review. Ghostline isn't sure the reported problem is fixed.Sent to the review queue. Done stays blocked until a reviewer approves.",
      '',
      'Same place? Yes  Fixed? Yes  Matches the comment? Unsure',
    ]);
  });

  it('hard-flag stop uses the photo-check reason, no visual lozenges and no still-visible claim', () => {
    const doc = buildVerdictComment(
      mkState({
        verdict: 'fail',
        confidence: 95,
        samePlace: 'uncertain',
        defectResolved: 'uncertain',
        claimSupported: 'uncertain',
        reasons: ['The after photo is the same picture as the before photo.'],
        flags: [{ code: 'after_identical_to_before', hard: true, detail: 'The after photo is the same picture as the before photo.' }],
        model: 'none',
      }).verdict,
      { baseline },
    );
    expectNativeComment(doc, { panelType: 'error' });
    expect(blocks(doc)).toEqual([
      'Not fixed. A photo check stopped the run: the after photo is the same picture as the before photo.Done is blocked until a new after photo shows the fix.',
      'Stopped before the visual check, because a photo check failed.',
      'Why',
      ['The after photo is the same picture as the before photo.'],
      'Photo checks',
      ['Failed The after photo is the same picture as the before photo.'],
      'Next step: finish the repair, then capture a new after photo in the Ghostline panel, lined up with the ghost.',
      'Sure, 95%. Checked by Ghostline with photo checks, 17 Dec 2026, 10:42 UTC.',
    ]);
    expect(nodesOfType(doc, 'status').map((n) => n.attrs)).toEqual([{ text: 'Failed', color: 'red' }]);
    expect(allText(doc)).not.toMatch(/still visible|doesn't show .* fixed/);
  });
});

describe('buildVerdictComment: only promises a block Jira enforces (the panel gate note)', () => {
  const gateLine = (doc) => nodeText(doc.content[0].content[1]);
  const fail = mkState({ verdict: 'fail', defectResolved: 'no' }).verdict;
  const unsure = mkState({ verdict: 'uncertain', claimSupported: 'uncertain' }).verdict;
  it('keeps the usual wording when the gate is on or unknown', () => {
    for (const gate of [undefined, null, { on: true, enforced: true, uncertainPolicy: 'block' }, { on: null, enforced: null }]) {
      expect(gateLine(buildVerdictComment(fail, { gate }))).toBe('Done is blocked until a new after photo shows the fix.');
      expect(gateLine(buildVerdictComment(unsure, { gate }))).toBe('Sent to the review queue. Done stays blocked until a reviewer approves.');
    }
  });
  it('no rule on the workflow: says nothing stops Done', () => {
    const gate = { on: false, enforced: true, uncertainPolicy: 'block' };
    expect(gateLine(buildVerdictComment(fail, { gate }))).toBe(
      'Not blocking yet: the Done gate rule isn’t on this project’s workflow, so nothing stops Done here.',
    );
    expect(gateLine(buildVerdictComment(unsure, { gate }))).toBe(
      'Sent to the review queue. Not blocking yet: the Done gate rule isn’t on this project’s workflow, so nothing stops Done here.',
    );
  });
  it('project not enforced: checked, never blocked (wins over the rule answer)', () => {
    const gate = { on: false, enforced: false, uncertainPolicy: 'block' };
    expect(gateLine(buildVerdictComment(fail, { gate }))).toBe(
      'Checked, never blocked: Ghostline’s settings check this project but don’t block Done on it.',
    );
  });
  it('unsure checks allowed: Done is allowed while it waits; a fail stays blocked', () => {
    const gate = { on: true, enforced: true, uncertainPolicy: 'allow' };
    expect(gateLine(buildVerdictComment(unsure, { gate }))).toBe(
      'Sent to the review queue. Done is allowed while it waits: Ghostline’s settings let unsure checks through.',
    );
    expect(gateLine(buildVerdictComment(fail, { gate }))).toBe('Done is blocked until a new after photo shows the fix.');
  });
  it('a pass is always "Done is allowed."', () => {
    expect(gateLine(buildVerdictComment(mkState().verdict, { gate: { on: false, enforced: false } }))).toBe('Done is allowed.');
  });
});

describe('doneNoteFor (the evidence card stamp)', () => {
  it('picks the card line from the same rules', () => {
    expect(doneNoteFor('pass', { on: false })).toBe(null);
    expect(doneNoteFor('fail', { on: true, enforced: true, uncertainPolicy: 'allow' })).toBe(null);
    expect(doneNoteFor('fail', { on: false })).toBe('noRule');
    expect(doneNoteFor('uncertain', { on: false, enforced: false })).toBe('notEnforced');
    expect(doneNoteFor('uncertain', { on: true, uncertainPolicy: 'allow' })).toBe('allowedUnsure');
    expect(doneNoteFor('fail', null)).toBe(null);
  });
});

describe('readGate', () => {
  beforeEach(() => vi.clearAllMocks());
  it('asks for the project of the work item, with its issue type', async () => {
    expect(await readGate('fac-12', { issueTypeId: '10001' })).toEqual({ on: true, enforced: true, uncertainPolicy: 'block' });
    expect(gateOn).toHaveBeenCalledWith('FAC', { issueTypeId: '10001' });
    expect(isEnforcedFor).toHaveBeenCalledWith(expect.any(Object), 'FAC');
  });
  it('unknown when the settings cannot be read', async () => {
    getSettings.mockRejectedValueOnce(new Error('kvs down'));
    gateOn.mockResolvedValueOnce(null);
    expect(await readGate('FAC-1')).toEqual({ on: null, enforced: null, uncertainPolicy: null });
  });
});

describe('applyVerdictEffects', () => {
  beforeEach(() => vi.clearAllMocks());

  it('FAIL where the Done gate rule is not on the workflow: comment and card do not claim a block', async () => {
    gateOn.mockResolvedValueOnce(false);
    await applyVerdictEffects('FAC-1', mkState({ verdict: 'fail', defectResolved: 'no' }), { issueTypeId: '10001' });
    expect(gateOn).toHaveBeenCalledWith('FAC', { issueTypeId: '10001' });
    expect(sideBySide).toHaveBeenCalledWith(expect.objectContaining({ doneNote: 'noRule' }));
    const doc = addComment.mock.calls[0][1];
    expect(allText(doc)).not.toMatch(/Done is blocked/);
    expect(allText(doc)).toContain('Not blocking yet');
  });

  it('FAIL where the gate is on: the usual "Done is blocked" comment and card', async () => {
    await applyVerdictEffects('FAC-1', mkState({ verdict: 'fail', defectResolved: 'no' }));
    expect(sideBySide).toHaveBeenCalledWith(expect.objectContaining({ doneNote: null }));
    expect(allText(addComment.mock.calls[0][1])).toMatch(/Done is blocked/);
  });

  it('PASS uploads evidence, stores its id, comments and swaps labels', async () => {
    const r = await applyVerdictEffects('FAC-1', mkState());
    expect(r.errors).toEqual([]);
    expect(r.evidenceAttachmentId).toBe('999');
    expect(sideBySide).toHaveBeenCalledWith(expect.objectContaining({ beforeSize: { width: 1000, height: 750 }, afterSize: { width: 800, height: 600 } }));
    expect(uploadAttachment).toHaveBeenCalledWith('FAC-1', expect.stringMatching(/^ghostline-evidence-FAC-1-verified-\d+\.png$/), expect.any(Buffer), 'image/png');
    expect(getAttachmentMediaId).toHaveBeenCalledWith('999');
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

  it('passes the earlier work items this one repeats, for the "Came back" note on the card', async () => {
    await applyVerdictEffects('FAC-1', { ...mkState(), recurrenceOf: [{ issueKey: 'FAC-0', distance: 6 }, 'FAC-7'] });
    expect(sideBySide).toHaveBeenCalledWith(expect.objectContaining({ recurrenceOf: ['FAC-0', 'FAC-7'] }));
    vi.clearAllMocks();
    await applyVerdictEffects('FAC-1', mkState());
    expect(sideBySide).toHaveBeenCalledWith(expect.objectContaining({ recurrenceOf: [] }));
  });

  it('FAIL labels ghostline-fail and still comments if the image step fails', async () => {
    sideBySide.mockRejectedValueOnce(new Error('HEIC photos cannot be decoded'));
    const r = await applyVerdictEffects('FAC-1', mkState({ verdict: 'fail' }));
    expect(r.errors[0]).toMatch(/evidence: HEIC/);
    expect(addComment).toHaveBeenCalledTimes(1);
    expect(addLabels).toHaveBeenCalledWith('FAC-1', [LABELS.FAIL]);
    expect(setState).not.toHaveBeenCalled();
  });

  it('UNCERTAIN uploads evidence and adds the review label', async () => {
    const r = await applyVerdictEffects('FAC-1', mkState({ verdict: 'uncertain' }));
    expect(uploadAttachment).toHaveBeenCalledWith('FAC-1', expect.stringMatching(/^ghostline-evidence-FAC-1-needs-review-\d+\.png$/), expect.any(Buffer), 'image/png');
    expect(addLabels).toHaveBeenCalledWith('FAC-1', [LABELS.REVIEW]);
    expect(r.actions).toEqual(['evidence', 'store-evidence-id', 'evidence-media', 'comment', 'remove-labels', 'add-labels']);
  });

  it('UNCERTAIN without a before photo skips evidence quietly and still comments', async () => {
    const s = mkState({ verdict: 'uncertain' });
    s.baseline = { ...baseline, before: null };
    const r = await applyVerdictEffects('FAC-1', s);
    expect(r.errors).toEqual([]);
    expect(uploadAttachment).not.toHaveBeenCalled();
    expect(r.actions).toEqual(['comment', 'remove-labels', 'add-labels']);
  });

  it('still comments with the filename fallback when the media id cannot be found', async () => {
    getAttachmentMediaId.mockResolvedValueOnce(null);
    await applyVerdictEffects('FAC-1', mkState());
    const doc = addComment.mock.calls[0][1];
    expect(nodesOfType(doc, 'media')).toEqual([]);
    expect(nodeText(doc)).toContain('Evidence image: ghostline-evidence-FAC-1-verified-');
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
