// Contract: verifyFix's stored answers vs the panel's "which questions were asked" reading. Unasked
// questions keep the 'uncertain' placeholder; verdict.analysis.unanswered says why, and the panel lib
// (static/panel/src/lib/status.js verdictAnswer) must render them as not checked, never as "Unsure".
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/pipeline/attachments.js', () => ({ downloadAttachment: vi.fn(async (id) => Buffer.from(`raw-${id}`)) }));
vi.mock('../src/pipeline/exif.js', () => ({ readExif: vi.fn(async () => ({ capturedAt: null, gps: null, make: null, model: null })) }));
vi.mock('../src/pipeline/hash.js', () => ({ dhash: vi.fn(async (buf) => (String(buf).includes('100') ? 'aaaaaaaaaaaaaaaa' : 'ffffffffffffffff')) }));
vi.mock('../src/pipeline/forensics.js', () => ({ runForensics: vi.fn(() => []) }));
vi.mock('../src/pipeline/image.js', async () => {
  const real = await vi.importActual('../src/pipeline/image.js');
  return {
    ...real,
    normalize: vi.fn(async (buf) => ({ buffer: Buffer.from(`norm-${buf}`), width: 1000, height: 800, mimeType: 'image/jpeg' })),
    crop: vi.fn(async (buf, box) => ({ buffer: Buffer.from(`crop-${buf}`), width: 200, height: 200, offset: { x: box.x1, y: box.y1 }, scale: 1 })),
  };
});
vi.mock('../src/pipeline/claude.js', () => {
  class ClaudeUnavailableError extends Error {}
  return { ClaudeUnavailableError, callClaude: vi.fn(), hasApiKey: vi.fn(() => true), resolveModel: vi.fn(() => 'live-model') };
});

const claude = await import('../src/pipeline/claude.js');
const { runForensics } = await import('../src/pipeline/forensics.js');
const { verifyFix, UNANSWERED } = await import('../src/pipeline/analyze.js');
const { PAIR_SCHEMA, CROP_COMPARE_SCHEMA, CLAIM_SCHEMA } = await import('../src/pipeline/prompts.js');
const ui = await import('../static/panel/src/lib/status.js');

const issue = { key: 'FAC-7', fields: { summary: 'Oil leak', created: '2026-12-10T09:00:00.000Z' } };
const baseline = {
  before: { attachmentId: '100', analysedSize: { width: 1000, height: 800 } },
  defectLabel: 'oil leak',
  defectBox: { x1: 400, y1: 300, x2: 600, y2: 500 },
};
const args = (extra = {}) => ({ issue, baseline, beforeMeta: { id: '100' }, afterMeta: { id: '200' }, resolutionComment: 'Replaced the gasket.', calibration: { threshold: 70 }, ...extra });
const answers = (pair = {}) => async ({ schema }) => {
  if (schema === PAIR_SCHEMA) return { samePlaceReason: 'Same pump.', samePlace: 'yes', samePlaceConfidence: 92, viewpointChange: 'small', afterRegionBox: { x1: 380, y1: 320, x2: 580, y2: 520 }, ...pair };
  if (schema === CROP_COMPARE_SCHEMA) return { observation: 'Dry.', defectResolved: 'yes', resolvedConfidence: 88, remainingDefectBox: null };
  if (schema === CLAIM_SCHEMA) return { claims: [], claimReason: 'Gasket visible.', claimSupported: 'yes', claimConfidence: 81 };
  throw new Error('unexpected schema');
};
const rows = (v) => Object.fromEntries(ui.QUESTIONS.map((q) => [q.key, ui.verdictAnswer(v, q.key)]));

beforeEach(() => {
  vi.clearAllMocks();
  claude.hasApiKey.mockReturnValue(true);
  claude.callClaude.mockImplementation(answers());
});

describe('verdict.analysis.unanswered', () => {
  it('a full run answers every question (nothing unanswered)', async () => {
    const v = await verifyFix(args());
    expect(v.analysis.unanswered).toEqual({});
    expect(rows(v).claimSupported).toMatchObject({ tone: 'success', text: 'Yes' });
  });

  it('a hard photo-check flag: nothing asked, the panel stops early instead of three Unsure rows', async () => {
    runForensics.mockReturnValueOnce([{ code: 'after_identical_to_before', hard: true, detail: 'identical' }]);
    const v = await verifyFix(args());
    expect(v.verdict).toBe('fail');
    expect(v.analysis.unanswered).toEqual({ samePlace: UNANSWERED.PHOTO_CHECK, defectResolved: UNANSWERED.PHOTO_CHECK, claimSupported: UNANSWERED.PHOTO_CHECK });
    expect(ui.hardFlagsOf(v)).toHaveLength(1);
    expect(Object.values(rows(v)).every((m) => m.tone === 'neutral')).toBe(true);
    // No located box: the panel must not draw a "Still visible" mark (F4).
    expect(v.afterRegionBox).toBeNull();
    expect(v.remainingDefectBox).toBeNull();
  });

  it('no API key: nothing asked', async () => {
    claude.hasApiKey.mockReturnValue(false);
    const v = await verifyFix(args());
    expect(v.analysis.unanswered).toEqual({ samePlace: 'model-unavailable', defectResolved: 'model-unavailable', claimSupported: 'model-unavailable' });
    expect(rows(v).samePlace).toMatchObject({ tone: 'neutral', text: 'Not checked' });
  });

  it('no resolution comment: the claim row reads "No resolution comment to check" on a clean pass', async () => {
    const v = await verifyFix(args({ resolutionComment: '' }));
    expect(v.claimSupported).toBe('uncertain'); // placeholder
    expect(v.analysis.unanswered).toEqual({ claimSupported: UNANSWERED.NO_COMMENT });
    expect(rows(v).claimSupported).toMatchObject({ tone: 'neutral', text: 'No resolution comment to check' });
    expect(rows(v).defectResolved).toMatchObject({ tone: 'success' });
  });

  it('clearly a different place: Fixed? and Matches? are "Not needed", and no box is located', async () => {
    claude.callClaude.mockImplementation(answers({ samePlace: 'no', samePlaceConfidence: 97, afterRegionBox: null }));
    const v = await verifyFix(args());
    expect(v.verdict).toBe('fail');
    expect(v.analysis.unanswered).toEqual({ defectResolved: 'different-place', claimSupported: 'different-place' });
    expect(rows(v).samePlace).toMatchObject({ tone: 'danger' });
    expect(rows(v).defectResolved.text).toBe('Not needed: a different place');
    expect(v.afterRegionBox).toBeNull();
    expect(v.remainingDefectBox).toBeNull();
  });

  it('the model failing part-way: samePlace keeps its answer, the rest did not finish', async () => {
    claude.callClaude.mockImplementation(async (a) => {
      if (a.schema === CROP_COMPARE_SCHEMA) throw new Error('overloaded');
      return answers()(a);
    });
    const v = await verifyFix(args());
    expect(v.verdict).toBe('uncertain');
    expect(v.analysis.unanswered).toEqual({ defectResolved: 'check-failed', claimSupported: 'check-failed' });
    expect(rows(v).samePlace).toMatchObject({ tone: 'success' });
    expect(rows(v).defectResolved.text).toBe('Not checked: the check did not finish');
  });
});
