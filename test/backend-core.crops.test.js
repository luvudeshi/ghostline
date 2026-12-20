// "What the AI saw": compared crops stored small in KVS and served by the panel's getCrops resolver.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { scaled } from './support/timing.js'; // time limits stretch on a busy machine: test/README.md
import { Jimp, JimpMime } from 'jimp';

const m = vi.hoisted(() => ({ store: new Map(), getState: vi.fn() }));

vi.mock('@forge/kvs', () => ({
  kvs: {
    set: vi.fn(async (k, v) => void m.store.set(k, JSON.parse(JSON.stringify(v)))),
    get: vi.fn(async (k) => m.store.get(k)),
  },
  WhereConditions: { beginsWith: () => ({}) },
}));
vi.mock('@forge/api', () => ({ default: { asUser: () => ({}), asApp: () => ({}) }, route: () => ({}) }));
vi.mock('../src/pipeline/jira.js', () => ({ getIssue: vi.fn(), getState: m.getState, setState: vi.fn(), transitionToDone: vi.fn() }));
vi.mock('../src/jobs/enqueue.js', () => ({ enqueueBaseline: vi.fn(), enqueueVerify: vi.fn() }));

const { encodeCrops, saveCrops, getCrops, cropsKey, MAX_CROPS_BYTES, CROP_STORE_EDGE } = await import('../src/store/crops.js');
const { handleGetCrops, boxInRegion } = await import('../src/resolvers/panel.js');

/** Random-noise JPEG: the worst case for JPEG size. */
async function noiseJpeg(w, h, seed = 1) {
  const img = new Jimp({ width: w, height: h, color: 0x000000ff });
  let x = seed;
  const d = img.bitmap.data;
  for (let i = 0; i < d.length; i += 4) {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    d[i] = x & 255;
    d[i + 1] = (x >> 8) & 255;
    d[i + 2] = (x >> 16) & 255;
  }
  return img.getBuffer(JimpMime.jpeg, { quality: 95 });
}

const req = (payload) => ({ payload, context: { extension: { issue: { key: 'FAC-7' } } } });

let crops;
beforeEach(async () => {
  m.store.clear();
  m.getState.mockReset();
  crops ??= {
    before: { buffer: await noiseJpeg(512, 512, 1), width: 512, height: 512, region: { x1: 100, y1: 100, x2: 500, y2: 500 } },
    after: { buffer: await noiseJpeg(512, 384, 2), width: 512, height: 384, region: { x1: 200, y1: 100, x2: 600, y2: 400 } },
  };
});

// jimp encodes in pure JS: generous timeouts for a loaded parallel test run.
describe('crops store', { timeout: scaled(30000) }, () => {
  it('re-encodes the crops to at most CROP_STORE_EDGE and stays under the KVS cap', async () => {
    const v = await encodeCrops(crops);
    expect(Math.max(v.before.width, v.before.height)).toBeLessThanOrEqual(CROP_STORE_EDGE);
    expect(Math.max(v.after.width, v.after.height)).toBeLessThanOrEqual(CROP_STORE_EDGE);
    expect(Buffer.byteLength(JSON.stringify(v))).toBeLessThanOrEqual(MAX_CROPS_BYTES);
    expect(MAX_CROPS_BYTES).toBeLessThan(240 * 1024);
    expect(v.after.region).toEqual({ x1: 200, y1: 100, x2: 600, y2: 400 });
  });

  it('downscales until the value fits a tighter cap, and refuses when it never can', async () => {
    const roomy = await encodeCrops(crops);
    const cap = Math.floor(Buffer.byteLength(JSON.stringify(roomy)) / 3);
    const tight = await encodeCrops(crops, { maxBytes: cap });
    expect(Buffer.byteLength(JSON.stringify(tight))).toBeLessThanOrEqual(cap);
    expect(tight.before.width).toBeLessThan(roomy.before.width);
    await expect(encodeCrops(crops, { maxBytes: 200 })).rejects.toThrow(/do not fit/);
  });

  it('saves under crops:<issueKey>:<afterAttachmentId> and reads back', async () => {
    await saveCrops('FAC-7', 200, crops);
    expect(m.store.has(cropsKey('FAC-7', '200'))).toBe(true);
    const back = await getCrops('FAC-7', '200');
    expect(back.before.b64.length).toBeGreaterThan(100);
    expect(await getCrops('FAC-7', '201')).toBeNull();
  });
});

describe('getCrops resolver', { timeout: scaled(30000) }, () => {
  it('returns data URLs for the verdict photo and maps the remaining defect into the after crop', async () => {
    await saveCrops('FAC-7', '200', crops);
    m.getState.mockResolvedValue({ verdict: { verdict: 'fail', after: { attachmentId: '200' }, remainingDefectBox: { x1: 300, y1: 175, x2: 400, y2: 250 } } });
    const { crops: out } = await handleGetCrops(req({}));
    expect(out.afterAttachmentId).toBe('200');
    expect(out.before.dataUrl).toMatch(/^data:image\/jpeg;base64,\/9j\//);
    expect(out.after.dataUrl).toMatch(/^data:image\/jpeg;base64,/);
    expect(out.after.width).toBeLessThanOrEqual(CROP_STORE_EDGE);
    expect(out.remainingDefectBox).toEqual({ x1: 0.25, y1: 0.25, x2: 0.5, y2: 0.5 });
  });

  it('no box on pass; null when nothing is stored; rejects a bad id', async () => {
    await saveCrops('FAC-7', '200', crops);
    m.getState.mockResolvedValue({ verdict: { verdict: 'pass', after: { attachmentId: '200' }, remainingDefectBox: null } });
    expect((await handleGetCrops(req({}))).crops.remainingDefectBox).toBeNull();
    expect(await handleGetCrops(req({ afterAttachmentId: '999' }))).toEqual({ crops: null });
    m.getState.mockResolvedValue(null);
    expect(await handleGetCrops(req({}))).toEqual({ crops: null });
    await expect(handleGetCrops(req({ afterAttachmentId: '../x' }))).rejects.toThrow(/couldn't tell which after photo/);
  });

  it('remaining defect only on a settled fail: a reviewer approval or an uncertain verdict gets no red box', async () => {
    await saveCrops('FAC-7', '200', crops);
    const v = { verdict: 'fail', after: { attachmentId: '200' }, remainingDefectBox: { x1: 300, y1: 175, x2: 400, y2: 250 } };
    m.getState.mockResolvedValue({ status: 'override_pass', verdict: v });
    expect((await handleGetCrops(req({}))).crops.remainingDefectBox).toBeNull();
    m.getState.mockResolvedValue({ status: 'uncertain', verdict: { ...v, verdict: 'uncertain' } });
    expect((await handleGetCrops(req({}))).crops.remainingDefectBox).toBeNull();
    m.getState.mockResolvedValue({ status: 'override_fail', verdict: v });
    expect((await handleGetCrops(req({}))).crops.remainingDefectBox).toEqual({ x1: 0.25, y1: 0.25, x2: 0.5, y2: 0.5 });
    // A re-verification in flight keeps the settled (prior) status.
    m.getState.mockResolvedValue({ status: 'verifying', priorStatus: 'fail', verdict: v });
    expect((await handleGetCrops(req({}))).crops.remainingDefectBox).toEqual({ x1: 0.25, y1: 0.25, x2: 0.5, y2: 0.5 });
  });

  it('no crops for a verdict that compared none (stale crops of an earlier run on the same photo)', async () => {
    await saveCrops('FAC-7', '200', crops);
    m.getState.mockResolvedValue({ status: 'fail', verdict: { verdict: 'fail', after: { attachmentId: '200' }, analysis: { afterCropRegion: null } } });
    expect(await handleGetCrops(req({}))).toEqual({ crops: null });
    m.getState.mockResolvedValue({ status: 'pass', verdict: { verdict: 'pass', after: { attachmentId: '200' }, analysis: { afterCropRegion: { x1: 200, y1: 100, x2: 600, y2: 400 } } } });
    expect((await handleGetCrops(req({}))).crops).not.toBeNull();
  });

  it('reported box uses the defect box stored with the crops (crop pixel space), not the baseline space', async () => {
    await saveCrops('FAC-7', '200', { ...crops, before: { ...crops.before, defectBox: { x1: 200, y1: 200, x2: 300, y2: 300 } } });
    // The baseline box is in a different (stored) pixel space; the stored one wins.
    m.getState.mockResolvedValue({ status: 'pass', baseline: { defectBox: { x1: 10, y1: 10, x2: 20, y2: 20 } }, verdict: { verdict: 'pass', after: { attachmentId: '200' } } });
    expect((await handleGetCrops(req({}))).crops.reportedBox).toEqual({ x1: 0.25, y1: 0.25, x2: 0.5, y2: 0.5 });
  });

  it('boxInRegion clamps to the crop and drops boxes outside it', () => {
    const r = { x1: 0, y1: 0, x2: 100, y2: 100 };
    expect(boxInRegion({ x1: -10, y1: 50, x2: 50, y2: 150 }, r)).toEqual({ x1: 0, y1: 0.5, x2: 0.5, y2: 1 });
    expect(boxInRegion({ x1: 200, y1: 200, x2: 300, y2: 300 }, r)).toBeNull();
    expect(boxInRegion(null, r)).toBeNull();
  });
});
