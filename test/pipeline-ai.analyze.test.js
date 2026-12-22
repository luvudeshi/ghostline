import { describe, it, expect, vi, beforeEach } from 'vitest';

// --- mocks for every sibling module analyze.js depends on -------------------------------------
vi.mock('../src/pipeline/attachments.js', () => ({ downloadAttachment: vi.fn() }));
vi.mock('../src/pipeline/exif.js', () => ({ readExif: vi.fn() }));
vi.mock('../src/pipeline/hash.js', () => ({ dhash: vi.fn() }));
vi.mock('../src/pipeline/forensics.js', () => ({ runForensics: vi.fn() }));
vi.mock('../src/pipeline/image.js', () => ({
  normalize: vi.fn(),
  crop: vi.fn(),
  toBase64: (b) => Buffer.from(b).toString('base64'),
  clampBox: (box, w, h) => {
    if (!box) return null;
    let { x1, y1, x2, y2 } = box;
    x1 = Math.max(0, Math.min(w, x1));
    x2 = Math.max(0, Math.min(w, x2));
    y1 = Math.max(0, Math.min(h, y1));
    y2 = Math.max(0, Math.min(h, y2));
    if (x2 - x1 < 1 || y2 - y1 < 1) return null;
    return { x1: Math.round(x1), y1: Math.round(y1), x2: Math.round(x2), y2: Math.round(y2) };
  },
  scaleBox: (box, from, to) =>
    box && { x1: (box.x1 * to.width) / from.width, y1: (box.y1 * to.height) / from.height, x2: (box.x2 * to.width) / from.width, y2: (box.y2 * to.height) / from.height },
  cropBoxToImage: (box, { offset, scale }) => ({
    x1: Math.round(box.x1 / scale + offset.x),
    y1: Math.round(box.y1 / scale + offset.y),
    x2: Math.round(box.x2 / scale + offset.x),
    y2: Math.round(box.y2 / scale + offset.y),
  }),
}));
vi.mock('../src/pipeline/claude.js', async () => {
  class ClaudeUnavailableError extends Error {}
  return {
    ClaudeUnavailableError,
    callClaude: vi.fn(),
    hasApiKey: vi.fn(() => true),
    resolveModel: vi.fn((mode) => (mode === 'audit' ? 'audit-model' : 'live-model')),
  };
});

const { downloadAttachment } = await import('../src/pipeline/attachments.js');
const { readExif } = await import('../src/pipeline/exif.js');
const { dhash } = await import('../src/pipeline/hash.js');
const { runForensics } = await import('../src/pipeline/forensics.js');
const { normalize, crop } = await import('../src/pipeline/image.js');
const claude = await import('../src/pipeline/claude.js');
const { analyzeBaseline, verifyFix, adfToText, centerBox, mapCropBoxToImage, AI_UNAVAILABLE } = await import(
  '../src/pipeline/analyze.js'
);
const { BASELINE_SCHEMA, PAIR_SCHEMA, CROP_COMPARE_SCHEMA, CLAIM_SCHEMA } = await import('../src/pipeline/prompts.js');

const issue = {
  key: 'FAC-7',
  fields: {
    summary: 'Oil leak under pump 3',
    description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Puddle by the flange' }] }] },
    created: '2026-12-10T09:00:00.000+0000',
  },
};
const beforeMeta = { id: '100', filename: 'before.jpg', mimeType: 'image/jpeg', created: '2026-12-10T09:01:00.000Z', authorAccountId: 'rep' };
const afterMeta = { id: '200', filename: 'ghostline-after-1.jpg', mimeType: 'image/jpeg', created: '2026-12-11T09:01:00.000Z', authorAccountId: 'tech' };
const baseline = {
  before: { attachmentId: '100', analysedSize: { width: 1000, height: 800 } },
  defectLabel: 'oil leak under pump 3',
  defectDescription: 'dark pool',
  defectBox: { x1: 400, y1: 300, x2: 600, y2: 500 },
  sceneDescription: 'pump room',
};

// Crop mock: region = box padded by 0, scaled to 2x.
const CROP_SCALE = 2;
function mockCrop(buf, box) {
  return Promise.resolve({
    buffer: Buffer.from(`crop-${buf.toString()}`),
    width: (box.x2 - box.x1) * CROP_SCALE,
    height: (box.y2 - box.y1) * CROP_SCALE,
    offset: { x: box.x1, y: box.y1 },
    scale: CROP_SCALE,
  });
}

const meta = (model) => (obj) => Object.defineProperty(obj, '_meta', { value: { model }, enumerable: false });

function scriptClaude(answers) {
  claude.callClaude.mockImplementation(async ({ schema }) => {
    if (schema === BASELINE_SCHEMA) return meta('live-model')({ ...answers.baseline });
    if (schema === PAIR_SCHEMA) return meta('live-model')({ ...answers.pair });
    if (schema === CROP_COMPARE_SCHEMA) return meta('live-model')({ ...answers.compare });
    if (schema === CLAIM_SCHEMA) return meta('live-model')({ ...answers.claim });
    throw new Error('unexpected schema');
  });
}

const PASS_ANSWERS = {
  pair: { samePlaceReason: 'Same pump nameplate and red valve.', samePlace: 'yes', samePlaceConfidence: 92, viewpointChange: 'small', afterRegionBox: { x1: 380, y1: 320, x2: 580, y2: 520 } },
  compare: { observation: 'Floor and flange are dry; new gasket visible.', defectResolved: 'yes', resolvedConfidence: 88, remainingDefectBox: null },
  claim: { claims: [{ claim: 'replaced gasket', assessment: 'supported', evidence: 'new gasket' }], claimReason: 'New gasket is visible.', claimSupported: 'yes', claimConfidence: 81 },
};

beforeEach(() => {
  vi.clearAllMocks();
  claude.hasApiKey.mockReturnValue(true);
  downloadAttachment.mockImplementation(async (id) => Buffer.from(`raw-${id}`));
  readExif.mockImplementation(async (buf) =>
    buf.toString() === 'raw-200'
      ? { capturedAt: '2026-12-11T09:00:00.000Z', gps: null, make: 'X', model: 'Y' }
      : { capturedAt: '2026-12-10T09:00:30.000Z', gps: null, make: 'X', model: 'Y' },
  );
  normalize.mockImplementation(async (buf) => ({ buffer: Buffer.from(`norm-${buf.toString()}`), width: 1000, height: 800, mimeType: 'image/jpeg' }));
  dhash.mockImplementation(async (buf) => (buf.toString().includes('100') ? 'aaaaaaaaaaaaaaaa' : 'ffffffffffffffff'));
  runForensics.mockReturnValue([]);
  crop.mockImplementation(mockCrop);
});

describe('helpers', () => {
  it('adfToText flattens ADF and passes strings through', () => {
    expect(adfToText(issue.fields.description).trim()).toBe('Puddle by the flange');
    expect(adfToText('plain')).toBe('plain');
    expect(adfToText(null)).toBe('');
  });
  it('centerBox and mapCropBoxToImage', () => {
    expect(centerBox(1000, 800)).toEqual({ x1: 200, y1: 160, x2: 800, y2: 640 });
    const c = { width: 400, height: 400, offset: { x: 100, y: 50 }, scale: 2 };
    expect(mapCropBoxToImage({ x1: 20, y1: 40, x2: 220, y2: 240 }, c, { width: 1000, height: 800 })).toEqual({ x1: 110, y1: 70, x2: 210, y2: 170 });
    expect(mapCropBoxToImage(null, c, { width: 1000, height: 800 })).toBeNull();
  });
});

describe('analyzeBaseline', () => {
  it('returns a Baseline with a clamped box and PhotoRef', async () => {
    scriptClaude({
      baseline: { sceneDescription: 'pump room', defectLabel: 'oil leak under pump 3', defectDescription: 'pool', defectVisible: 'yes', defectBox: { x1: 900, y1: 700, x2: 1200, y2: 900 } },
    });
    const b = await analyzeBaseline({ issue, beforeMeta });
    expect(b).toMatchObject({
      defectLabel: 'oil leak under pump 3',
      defectVisible: 'yes',
      defectBox: { x1: 900, y1: 700, x2: 1000, y2: 800 },
      model: 'live-model',
      analysisError: null,
      before: { attachmentId: '100', dhash: 'aaaaaaaaaaaaaaaa', capturedAt: '2026-12-10T09:00:30.000Z', analysedSize: { width: 1000, height: 800 } },
    });
    const call = claude.callClaude.mock.calls[0][0];
    expect(call.model).toBe('live-model');
    expect(JSON.stringify(call.content)).toContain('Puddle by the flange');
  });

  it('degrades without an API key', async () => {
    claude.hasApiKey.mockReturnValue(false);
    const b = await analyzeBaseline({ issue, beforeMeta });
    expect(b.defectLabel).toBe('Oil leak under pump 3');
    expect(b.defectBox).toBeNull();
    expect(b.analysisError).toBe(AI_UNAVAILABLE);
    expect(claude.callClaude).not.toHaveBeenCalled();
  });

  it('degrades when Claude fails', async () => {
    claude.callClaude.mockRejectedValue(new claude.ClaudeUnavailableError('down'));
    const b = await analyzeBaseline({ issue, beforeMeta });
    expect(b.analysisError).toMatch(/AI analysis unavailable: down/);
  });
});

describe('verifyFix', () => {
  const args = { issue, baseline, beforeMeta, afterMeta, resolutionComment: 'Replaced the flange gasket.', otherPhotos: [], calibration: { threshold: 70, exemplars: [] } };

  it('happy path: pair -> crops -> compare -> claim -> pass', async () => {
    scriptClaude(PASS_ANSWERS);
    const v = await verifyFix(args);
    expect(v).toMatchObject({
      verdict: 'pass',
      confidence: 81,
      samePlace: 'yes',
      defectResolved: 'yes',
      claimSupported: 'yes',
      flags: [],
      afterRegionBox: { x1: 380, y1: 320, x2: 580, y2: 520 },
      remainingDefectBox: null,
      resolutionComment: 'Replaced the flange gasket.',
      model: 'live-model',
      evidenceAttachmentId: null,
      after: { attachmentId: '200', dhash: 'ffffffffffffffff' },
    });
    expect(v.reasons).toContain('Same place? Same pump nameplate and red valve.');
    expect(claude.callClaude).toHaveBeenCalledTimes(3);
    // crops at the baseline box (before) and the model's region (after)
    expect(crop.mock.calls[0][1]).toEqual(baseline.defectBox);
    expect(crop.mock.calls[1][1]).toEqual(PASS_ANSWERS.pair.afterRegionBox);
    // forensics got hashed refs
    expect(runForensics.mock.calls[0][0]).toMatchObject({ issueCreated: issue.fields.created, before: { dhash: 'aaaaaaaaaaaaaaaa' }, after: { dhash: 'ffffffffffffffff' } });
  });

  it('hard forensic flag short-circuits: no model calls, fail', async () => {
    runForensics.mockReturnValue([{ code: 'after_identical_to_before', hard: true, detail: 'The after photo is visually identical to the before photo.' }]);
    const v = await verifyFix(args);
    expect(v.verdict).toBe('fail');
    expect(v.confidence).toBe(95);
    expect(v.reasons[0]).toBe('The after photo is visually identical to the before photo.');
    expect(claude.callClaude).not.toHaveBeenCalled();
    expect(crop).not.toHaveBeenCalled();
  });

  it('maps remainingDefectBox from crop coordinates back to the after image', async () => {
    scriptClaude({
      ...PASS_ANSWERS,
      compare: { observation: 'Flange still wet.', defectResolved: 'no', resolvedConfidence: 90, remainingDefectBox: { x1: 40, y1: 60, x2: 140, y2: 160 } },
    });
    const v = await verifyFix(args);
    expect(v.verdict).toBe('fail');
    // after crop offset (380,320), scale 2 -> (380+20, 320+30, 380+70, 320+80)
    expect(v.remainingDefectBox).toEqual({ x1: 400, y1: 350, x2: 450, y2: 400 });
  });

  it('different place with high confidence skips crops and claim', async () => {
    scriptClaude({ ...PASS_ANSWERS, pair: { ...PASS_ANSWERS.pair, samePlace: 'no', samePlaceConfidence: 85, afterRegionBox: null } });
    const v = await verifyFix(args);
    expect(v.verdict).toBe('fail');
    expect(v.defectResolved).toBe('uncertain');
    expect(crop).not.toHaveBeenCalled();
    expect(claude.callClaude).toHaveBeenCalledTimes(1);
  });

  it('no resolution comment: claim skipped, uncertain claim, pass still possible', async () => {
    scriptClaude(PASS_ANSWERS);
    const v = await verifyFix({ ...args, resolutionComment: '   ' });
    expect(claude.callClaude).toHaveBeenCalledTimes(2);
    expect(v.claimSupported).toBe('uncertain');
    expect(v.analysis.claimReason).toBe('no resolution comment');
    expect(v.verdict).toBe('pass');
    expect(v.confidence).toBe(88);
  });

  it('uses the centre region and relative after region when nothing was localised', async () => {
    scriptClaude({ ...PASS_ANSWERS, pair: { ...PASS_ANSWERS.pair, afterRegionBox: null } });
    await verifyFix({ ...args, baseline: { ...baseline, defectBox: null } });
    expect(crop.mock.calls[0][1]).toEqual({ x1: 200, y1: 160, x2: 800, y2: 640 });
    expect(crop.mock.calls[1][1]).toEqual({ x1: 200, y1: 160, x2: 800, y2: 640 });
  });

  it('passes calibration exemplars and threshold through', async () => {
    scriptClaude(PASS_ANSWERS);
    const v = await verifyFix({ ...args, calibration: { threshold: 85, exemplars: [{ defectLabel: 'stain', modelVerdict: 'pass', decision: 'reject', note: 'painted over' }] } });
    expect(v.verdict).toBe('uncertain');
    const compareCall = claude.callClaude.mock.calls.find(([a]) => a.schema === CROP_COMPARE_SCHEMA)[0];
    expect(JSON.stringify(compareCall.content)).toContain('painted over');
  });

  it('degrades to uncertain when Claude is unavailable', async () => {
    claude.callClaude.mockRejectedValue(new claude.ClaudeUnavailableError('overloaded'));
    const v = await verifyFix(args);
    expect(v.verdict).toBe('uncertain');
    expect(v.reasons[0]).toBe('The visual check is unavailable right now, so a reviewer will decide');
    expect(v.reasons.join(' ')).toMatch(/overloaded/);
  });

  it('degrades to uncertain without an API key but still runs forensics', async () => {
    claude.hasApiKey.mockReturnValue(false);
    runForensics.mockReturnValue([{ code: 'no_exif', hard: false, detail: 'No metadata.' }]);
    const v = await verifyFix(args);
    expect(v.verdict).toBe('uncertain');
    expect(v.reasons).toEqual(['The visual check is unavailable right now, so a reviewer will decide', 'No metadata.']);
    expect(v.flags).toHaveLength(1);
  });

  it('re-derives a missing baseline', async () => {
    scriptClaude({
      ...PASS_ANSWERS,
      baseline: { sceneDescription: 's', defectLabel: 'leak', defectDescription: 'd', defectVisible: 'yes', defectBox: { x1: 10, y1: 10, x2: 50, y2: 50 } },
    });
    const v = await verifyFix({ ...args, baseline: null });
    expect(v.verdict).toBe('pass');
    expect(claude.callClaude).toHaveBeenCalledTimes(4);
    expect(crop.mock.calls[0][1]).toEqual({ x1: 10, y1: 10, x2: 50, y2: 50 });
  });

  it('a before photo that does not show the problem goes to a reviewer, stored or read again (#501)', async () => {
    scriptClaude(PASS_ANSWERS);
    const stored = await verifyFix({ ...args, baseline: { ...baseline, defectVisible: 'no', defectBox: null } });
    expect(stored.verdict).toBe('uncertain');
    expect(stored.reasons[0]).toMatch(/^The before photo doesn't show the reported problem/);
    scriptClaude({ ...PASS_ANSWERS, baseline: { sceneDescription: 's', defectLabel: 'leak', defectDescription: 'd', defectVisible: 'no', defectBox: null } });
    expect((await verifyFix({ ...args, baseline: null })).verdict).toBe('uncertain');
  });

  it('returns an uncertain verdict when the after photo cannot be read', async () => {
    downloadAttachment.mockImplementation(async (id) => {
      if (id === '200') throw new Error('404');
      return Buffer.from(`raw-${id}`);
    });
    const v = await verifyFix(args);
    expect(v.verdict).toBe('uncertain');
    expect(v.reasons[0]).toBe("Ghostline couldn't read the after photo (404). Upload a JPEG or PNG photo and verify the fix again.");
    expect(v.after.attachmentId).toBe('200');
  });

  it('reuses precomputed after photo from the job instead of downloading it again', async () => {
    scriptClaude(PASS_ANSWERS);
    const afterRef = { attachmentId: '200', dhash: '0123456789abcdef', capturedAt: null, gps: null, analysedSize: { width: 1000, height: 800 } };
    const afterImage = { buffer: Buffer.from('norm-raw-200'), width: 1000, height: 800, mimeType: 'image/jpeg' };
    const v = await verifyFix({ ...args, afterRef, afterImage, beforeRef: baseline.before });
    expect(v.verdict).toBe('pass');
    expect(downloadAttachment.mock.calls.map((c) => c[0])).toEqual(['100']);
    expect(v.after.dhash).toBe('0123456789abcdef');
  });

  it('analyzeBaseline reuses a precomputed before photo', async () => {
    scriptClaude({ baseline: { sceneDescription: 's', defectLabel: 'leak', defectDescription: 'd', defectVisible: 'no', defectBox: { x1: 1, y1: 1, x2: 5, y2: 5 } } });
    const beforeRef = { attachmentId: '100', dhash: 'aaaaaaaaaaaaaaaa', analysedSize: { width: 1000, height: 800 } };
    const b = await analyzeBaseline({ issue, beforeMeta, beforeRef, beforeImage: { buffer: Buffer.from('x'), width: 1000, height: 800 } });
    expect(downloadAttachment).not.toHaveBeenCalled();
    expect(b.defectBox).toBeNull(); // defect not visible -> no box
    expect(b.before).toBe(beforeRef);
  });

  it('rescales a stored baseline box when the analysed size changed', async () => {
    scriptClaude(PASS_ANSWERS);
    await verifyFix({ ...args, baseline: { ...baseline, before: { attachmentId: '100', analysedSize: { width: 500, height: 400 } }, defectBox: { x1: 200, y1: 150, x2: 300, y2: 250 } } });
    expect(crop.mock.calls[0][1]).toEqual({ x1: 400, y1: 300, x2: 600, y2: 500 });
  });
});
