// Live verification: concurrent claim + crop compare, per-step effort, stage progress, compared crops.
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/pipeline/attachments.js', () => ({ downloadAttachment: vi.fn(async (id) => Buffer.from(`raw-${id}`)) }));
vi.mock('../src/pipeline/exif.js', () => ({ readExif: vi.fn(async () => ({ capturedAt: null, gps: null, make: null, model: null })) }));
vi.mock('../src/pipeline/hash.js', () => ({ dhash: vi.fn(async (buf) => (String(buf).includes('100') ? 'aaaaaaaaaaaaaaaa' : 'ffffffffffffffff')) }));
vi.mock('../src/pipeline/forensics.js', () => ({ runForensics: vi.fn(() => []) }));
vi.mock('../src/pipeline/image.js', async () => {
  const real = await vi.importActual('../src/pipeline/image.js');
  return {
    ...real,
    normalize: vi.fn(),
    crop: vi.fn(async (buf, box) => ({
      buffer: Buffer.from(`crop-${buf}`),
      width: (box.x2 - box.x1) * 2,
      height: (box.y2 - box.y1) * 2,
      offset: { x: box.x1, y: box.y1 },
      scale: 2,
    })),
  };
});
vi.mock('../src/pipeline/claude.js', () => {
  class ClaudeUnavailableError extends Error {}
  return { ClaudeUnavailableError, callClaude: vi.fn(), hasApiKey: vi.fn(() => true), resolveModel: vi.fn(() => 'live-model') };
});

const { normalize } = await import('../src/pipeline/image.js');
const claude = await import('../src/pipeline/claude.js');
const { verifyFix, EFFORT, PAIR_EDGE, VERIFY_STAGES } = await import('../src/pipeline/analyze.js');
const { PAIR_SCHEMA, CROP_COMPARE_SCHEMA, CLAIM_SCHEMA } = await import('../src/pipeline/prompts.js');

const issue = { key: 'FAC-7', fields: { summary: 'Oil leak under pump 3', created: '2026-12-10T09:00:00.000Z' } };
const baseline = {
  before: { attachmentId: '100', analysedSize: { width: 1000, height: 800 } },
  defectLabel: 'oil leak under pump 3',
  defectBox: { x1: 400, y1: 300, x2: 600, y2: 500 },
  sceneDescription: 'pump room',
};
const args = { issue, baseline, beforeMeta: { id: '100' }, afterMeta: { id: '200' }, resolutionComment: 'Replaced the gasket.', calibration: { threshold: 70 } };
const ANSWERS = {
  pair: { samePlaceReason: 'Same nameplate.', samePlace: 'yes', samePlaceConfidence: 92, viewpointChange: 'small', afterRegionBox: { x1: 380, y1: 320, x2: 580, y2: 520 } },
  compare: { observation: 'Flange dry, new gasket.', defectResolved: 'yes', resolvedConfidence: 88, remainingDefectBox: null },
  claim: { claims: [], claimReason: 'New gasket visible.', claimSupported: 'yes', claimConfidence: 81 },
};

function deferred() {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  vi.clearAllMocks();
  claude.hasApiKey.mockReturnValue(true);
  normalize.mockImplementation(async (buf, opts = {}) => {
    // Photos are 2000x1600 when loaded; a re-normalise to maxEdge (the pair step) halves them.
    const small = opts.maxEdge && opts.maxEdge < 2000;
    return { buffer: Buffer.from(`${small ? 'small' : 'norm'}-${buf}`), width: small ? 1000 : 2000, height: small ? 800 : 1600, mimeType: 'image/jpeg' };
  });
});

describe('verifyFix concurrency and effort', () => {
  it('starts the claim check alongside the crop comparison and combines only after both finish', async () => {
    const cmp = deferred();
    const clm = deferred();
    claude.callClaude.mockImplementation(async ({ schema }) => {
      if (schema === PAIR_SCHEMA) return { ...ANSWERS.pair };
      if (schema === CROP_COMPARE_SCHEMA) return cmp.promise;
      if (schema === CLAIM_SCHEMA) return clm.promise;
      throw new Error('unexpected schema');
    });
    let settled = false;
    const run = verifyFix({ ...args, baseline: { ...baseline, before: { ...baseline.before, analysedSize: { width: 2000, height: 1600 } } } }).then((v) => {
      settled = true;
      return v;
    });
    for (let i = 0; i < 10; i++) await tick();
    // Both started before either answered.
    const schemas = claude.callClaude.mock.calls.map(([a]) => a.schema);
    expect(schemas).toEqual([PAIR_SCHEMA, CROP_COMPARE_SCHEMA, CLAIM_SCHEMA]);
    // The claim prompt reads the crops itself instead of waiting for the comparison's observation.
    const claimCall = claude.callClaude.mock.calls[2][0];
    expect(JSON.stringify(claimCall.content)).toContain('judge the defect area yourself');
    expect(claimCall.content.filter((b) => b.type === 'image')).toHaveLength(2);

    clm.resolve({ ...ANSWERS.claim });
    for (let i = 0; i < 10; i++) await tick();
    expect(settled).toBe(false); // claim alone does not decide
    cmp.resolve({ ...ANSWERS.compare });
    const v = await run;
    expect(v).toMatchObject({ verdict: 'pass', samePlace: 'yes', defectResolved: 'yes', claimSupported: 'yes' });
    // Reasons stay in question order whatever finished first.
    expect(v.reasons.filter((r) => /^(Same place|Defect area|Resolution comment):/.test(r)).map((r) => r.split(':')[0])).toEqual([
      'Same place',
      'Defect area',
      'Resolution comment',
    ]);
  });

  it('uses the per-step effort table and a downsized pair', async () => {
    claude.callClaude.mockImplementation(async ({ schema }) =>
      schema === PAIR_SCHEMA ? { ...ANSWERS.pair } : schema === CROP_COMPARE_SCHEMA ? { ...ANSWERS.compare } : { ...ANSWERS.claim },
    );
    const v = await verifyFix({ ...args, baseline: { ...baseline, before: { ...baseline.before, analysedSize: { width: 2000, height: 1600 } } } });
    const bySchema = new Map(claude.callClaude.mock.calls.map(([a]) => [a.schema, a]));
    expect(bySchema.get(PAIR_SCHEMA).effort).toBe(EFFORT.pair);
    expect(bySchema.get(CROP_COMPARE_SCHEMA).effort).toBe(EFFORT.compare);
    expect(bySchema.get(CLAIM_SCHEMA).effort).toBe(EFFORT.claim);
    expect(EFFORT).toMatchObject({ pair: 'high', compare: 'high', claim: 'medium' });
    // Pair images were re-normalised to PAIR_EDGE; the prompt states the downsized pixel space.
    expect(normalize.mock.calls.some(([, o]) => o?.maxEdge === PAIR_EDGE)).toBe(true);
    expect(JSON.stringify(bySchema.get(PAIR_SCHEMA).content)).toContain('1000×800 px');
    // The model's region (pair space, 1000x800) is mapped back to the analysed after photo (2000x1600).
    expect(v.afterRegionBox).toEqual({ x1: 760, y1: 640, x2: 1160, y2: 1040 });
    // ... and the crops use the full-size images.
    const { crop } = await import('../src/pipeline/image.js');
    expect(crop.mock.calls[1][1]).toEqual({ x1: 760, y1: 640, x2: 1160, y2: 1040 });
    expect(String(crop.mock.calls[0][0])).toMatch(/^norm-/);
  });

  it('a failing claim call still waits for the comparison and degrades to uncertain', async () => {
    const cmp = deferred();
    claude.callClaude.mockImplementation(async ({ schema }) => {
      if (schema === PAIR_SCHEMA) return { ...ANSWERS.pair };
      if (schema === CROP_COMPARE_SCHEMA) return cmp.promise;
      throw new claude.ClaudeUnavailableError('overloaded');
    });
    let settled = false;
    const run = verifyFix(args).then((v) => ((settled = true), v));
    for (let i = 0; i < 10; i++) await tick();
    expect(settled).toBe(false);
    cmp.resolve({ ...ANSWERS.compare });
    const v = await run;
    expect(v.verdict).toBe('uncertain');
    expect(v.reasons.join(' ')).toMatch(/overloaded/);
  });
});

describe('verifyFix progress and crops', () => {
  it('reports stages in order with the answers known so far', async () => {
    claude.callClaude.mockImplementation(async ({ schema }) =>
      schema === PAIR_SCHEMA ? { ...ANSWERS.pair } : schema === CROP_COMPARE_SCHEMA ? { ...ANSWERS.compare } : { ...ANSWERS.claim },
    );
    const events = [];
    const onCrops = vi.fn();
    await verifyFix({ ...args, onProgress: (stage, partial) => events.push({ stage, partial }), onCrops });
    const stages = events.map((e) => e.stage);
    expect(stages[0]).toBe('forensics');
    expect(stages[1]).toBe('same-place');
    expect(stages.at(-1)).toBe('deciding');
    for (const s of stages) expect(VERIFY_STAGES).toContain(s);
    const afterPair = events.find((e) => e.partial.samePlace);
    expect(afterPair).toMatchObject({ stage: 'fixed', partial: { samePlace: 'yes', samePlaceReason: 'Same nameplate.' } });
    expect(events.at(-1).partial).toMatchObject({ samePlace: 'yes', defectResolved: 'yes', claimSupported: 'yes', forensics: { flags: 0, hard: false } });
    // samePlace is known before defectResolved / claimSupported.
    const idx = (k) => events.findIndex((e) => e.partial[k] !== undefined);
    expect(idx('samePlace')).toBeLessThan(idx('defectResolved'));
    expect(idx('samePlace')).toBeLessThan(idx('claimSupported'));
    // The compared crops are handed over once with their source regions.
    expect(onCrops).toHaveBeenCalledTimes(1);
    const crops = onCrops.mock.calls[0][0];
    // Photos load at 2000x1600: the stored 1000x800 baseline box and the pair-space region scale x2.
    expect(crops.before).toMatchObject({ width: 800, height: 800, region: { x1: 800, y1: 600, x2: 1200, y2: 1000 } });
    expect(crops.after.region).toEqual({ x1: 760, y1: 640, x2: 1160, y2: 1040 });
    expect(Buffer.isBuffer(crops.after.buffer)).toBe(true);
  });

  it('hard forensic flags jump straight to deciding; a throwing callback never breaks verification', async () => {
    const { runForensics } = await import('../src/pipeline/forensics.js');
    runForensics.mockReturnValueOnce([{ code: 'after_identical_to_before', hard: true, detail: 'identical' }]);
    const stages = [];
    const v = await verifyFix({
      ...args,
      onProgress: (s) => {
        stages.push(s);
        throw new Error('boom');
      },
    });
    expect(v.verdict).toBe('fail');
    expect(stages).toEqual(['forensics', 'deciding']);
  });

  it('a failed model call stores no crops and the verdict points at none', async () => {
    claude.callClaude.mockImplementation(async ({ schema }) => {
      if (schema === PAIR_SCHEMA) return { ...ANSWERS.pair };
      if (schema === CROP_COMPARE_SCHEMA) return { ...ANSWERS.compare };
      throw new claude.ClaudeUnavailableError('overloaded');
    });
    const onCrops = vi.fn();
    const v = await verifyFix({ ...args, onCrops });
    expect(v.verdict).toBe('uncertain');
    expect(onCrops).not.toHaveBeenCalled();
    expect(v.analysis.afterCropRegion).toBeNull();
    expect(v.analysis.beforeCropRegion).toBeNull();
  });

  it('the stored crops carry the reported defect box in the crop region pixel space', async () => {
    claude.callClaude.mockImplementation(async ({ schema }) =>
      schema === PAIR_SCHEMA ? { ...ANSWERS.pair } : schema === CROP_COMPARE_SCHEMA ? { ...ANSWERS.compare } : { ...ANSWERS.claim },
    );
    const onCrops = vi.fn();
    const v = await verifyFix({ ...args, onCrops });
    expect(onCrops).toHaveBeenCalledTimes(1);
    expect(onCrops.mock.calls[0][0].before.defectBox).toEqual(v.analysis.beforeBox);
  });

  it('no resolution comment: claim marked skipped, no claim call', async () => {
    claude.callClaude.mockImplementation(async ({ schema }) => (schema === PAIR_SCHEMA ? { ...ANSWERS.pair } : { ...ANSWERS.compare }));
    const events = [];
    await verifyFix({ ...args, resolutionComment: '', onProgress: (stage, partial) => events.push({ stage, partial }) });
    expect(claude.callClaude).toHaveBeenCalledTimes(2);
    expect(events.at(-1).partial).toMatchObject({ claimSupported: 'skipped', defectResolved: 'yes' });
  });
});
