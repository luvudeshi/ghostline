/**
 * verifyFix wired to the REAL image / hash / exif / forensics modules (only Jira and Claude are
 * mocked). Checks the localize -> crop -> compare coordinate round trip on actual JPEG bytes and
 * that a re-uploaded before photo is caught by the hash without any model call.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Jimp, JimpMime } from 'jimp';

vi.mock('../src/pipeline/attachments.js', () => ({ downloadAttachment: vi.fn() }));
vi.mock('../src/pipeline/claude.js', async () => {
  class ClaudeUnavailableError extends Error {}
  return {
    ClaudeUnavailableError,
    callClaude: vi.fn(),
    hasApiKey: vi.fn(() => true),
    resolveModel: vi.fn(() => 'live-model'),
  };
});

const { downloadAttachment } = await import('../src/pipeline/attachments.js');
const claude = await import('../src/pipeline/claude.js');
const { verifyFix } = await import('../src/pipeline/analyze.js');
const { PAIR_SCHEMA, CROP_COMPARE_SCHEMA, CLAIM_SCHEMA } = await import('../src/pipeline/prompts.js');

/** 400x300 grey scene with a dark "stain" square; `fixed` paints the stain over with grey. */
async function scene({ fixed = false, shift = 0, bg = 0x9a9a9aff, gradient = false } = {}) {
  const img = new Jimp({ width: 400, height: 300, color: bg });
  if (gradient) for (let y = 0; y < 300; y += 1) for (let x = 0; x < 400; x += 1) {
    const g = Math.round(60 + (x / 400) * 150);
    img.setPixelColor(((g << 24) | (g << 16) | (g << 8) | 0xff) >>> 0, x, y);
  }
  for (let y = 0; y < 300; y += 1) for (let x = 0; x < 400; x += 1) {
    if ((x + shift) % 50 < 4) img.setPixelColor(0x303030ff, x, y); // "tile grout" landmarks
  }
  if (!fixed) for (let y = 120; y < 180; y += 1) for (let x = 160; x < 240; x += 1) img.setPixelColor(0x201008ff, x, y);
  return img.getBuffer(JimpMime.jpeg, { quality: 90 });
}

const issue = { key: 'FAC-1', fields: { summary: 'Stain on floor', description: 'dark stain', created: '2026-12-01T00:00:00.000Z' } };
const baseline = {
  before: { attachmentId: '1', analysedSize: { width: 400, height: 300 } },
  defectLabel: 'stain on floor',
  defectBox: { x1: 160, y1: 120, x2: 240, y2: 180 },
  sceneDescription: 'grey tiled floor',
};

beforeEach(() => vi.clearAllMocks());

describe('verifyFix with real image modules', () => {
  it('crops the real images and maps the remaining defect box back to after-image pixels', async () => {
    const before = await scene();
    const after = await scene({ shift: 25, gradient: true }); // new lighting, same unfixed stain
    const afterDifferentBytes = await (await Jimp.fromBuffer(after)).getBuffer(JimpMime.jpeg, { quality: 70 });
    downloadAttachment.mockImplementation(async (id) => (id === '1' ? before : afterDifferentBytes));

    let compareCropSize;
    claude.callClaude.mockImplementation(async ({ schema, content }) => {
      if (schema === PAIR_SCHEMA) {
        return { samePlaceReason: 'same grout', samePlace: 'yes', samePlaceConfidence: 90, viewpointChange: 'small', afterRegionBox: { x1: 160, y1: 120, x2: 240, y2: 180 } };
      }
      if (schema === CROP_COMPARE_SCHEMA) {
        const m = content[2].text.match(/(\d+)×(\d+) px/);
        compareCropSize = { width: Number(m[1]), height: Number(m[2]) };
        // Report the whole after crop's central half as the remaining defect.
        const { width: w, height: h } = compareCropSize;
        return { observation: 'stain still there', defectResolved: 'no', resolvedConfidence: 90, remainingDefectBox: { x1: Math.round(w / 4), y1: Math.round(h / 4), x2: Math.round((3 * w) / 4), y2: Math.round((3 * h) / 4) } };
      }
      if (schema === CLAIM_SCHEMA) return { claims: [], claimReason: 'contradicted', claimSupported: 'no', claimConfidence: 80 };
      throw new Error('unexpected');
    });

    const v = await verifyFix({ issue, baseline, afterMeta: { id: '2' }, resolutionComment: 'cleaned', otherPhotos: [] });
    expect(v.flags.filter((f) => f.hard)).toEqual([]);
    expect(v.verdict).toBe('fail');
    expect(compareCropSize.width).toBeGreaterThan(80); // zoomed in
    const r = v.remainingDefectBox;
    // Central half of the crop around the stain maps back near the stain centre (200,150).
    expect((r.x1 + r.x2) / 2).toBeGreaterThan(190);
    expect((r.x1 + r.x2) / 2).toBeLessThan(210);
    expect((r.y1 + r.y2) / 2).toBeGreaterThan(140);
    expect((r.y1 + r.y2) / 2).toBeLessThan(160);
    expect(r.x2 - r.x1).toBeLessThan(400);
  });

  it('flags a re-uploaded before photo by hash and never calls the model', async () => {
    const before = await scene();
    const reencoded = await (await Jimp.fromBuffer(before)).getBuffer(JimpMime.jpeg, { quality: 60 });
    downloadAttachment.mockImplementation(async (id) => (id === '1' ? before : reencoded));
    const v = await verifyFix({ issue, baseline, afterMeta: { id: '2' }, resolutionComment: 'fixed', otherPhotos: [] });
    expect(v.verdict).toBe('fail');
    expect(v.flags.map((f) => f.code)).toContain('after_identical_to_before');
    expect(claude.callClaude).not.toHaveBeenCalled();
  });
});
