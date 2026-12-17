// Contract: getImage (audit page / panel) for list thumbnails. The audit page asks for ~360 px thumbs
// for every row, wall tile and queue row at once; those must come from Jira's rendered thumbnail, not
// a multi-MB original decoded per call. Larger requests still decode the original.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => ({ requestJira: vi.fn(), thumb: vi.fn(), decodable: vi.fn() }));
vi.mock('@forge/api', () => {
  const route = (strings, ...vals) => ({ value: strings.reduce((acc, s, i) => acc + s + (i < vals.length ? String(vals[i]) : ''), '') });
  const api = { asUser: () => ({ requestJira: m.requestJira }), asApp: () => ({ requestJira: m.requestJira }) };
  return { default: api, route, asUser: api.asUser, asApp: api.asApp };
});
vi.mock('../src/pipeline/attachments.js', async (orig) => ({ ...(await orig()), downloadAttachmentThumbnail: m.thumb }));
vi.mock('../src/pipeline/photoSource.js', () => ({ downloadAttachmentDecodable: m.decodable }));
vi.mock('../src/pipeline/image.js', () => ({
  normalize: vi.fn(async (buf, { maxEdge }) => ({ buffer: Buffer.from(`n-${buf}`), width: maxEdge, height: Math.round(maxEdge * 0.75), mimeType: 'image/jpeg' })),
  toDataUrl: (buf, mime) => `data:${mime};base64,${buf.toString('base64')}`,
}));

const { loadImageDataUrl, FAST_THUMB_EDGE } = await import('../src/resolvers/panel.js');

beforeEach(() => {
  vi.clearAllMocks();
  m.requestJira.mockResolvedValue({ ok: true, status: 200, json: async () => ({ id: '5' }) }); // attachment visible
  m.thumb.mockResolvedValue({ buffer: Buffer.from('thumb'), mimeType: 'image/jpeg' });
  m.decodable.mockImplementation(async (id, { decode }) => ({ buffer: Buffer.from('orig'), decoded: await decode(Buffer.from('orig')) }));
});

describe('getImage thumbnails', () => {
  it(`a ${FAST_THUMB_EDGE}px-or-smaller request uses Jira's thumbnail and never downloads the original`, async () => {
    const r = await loadImageDataUrl('5', 360);
    expect(m.thumb).toHaveBeenCalledWith('5', { width: 360, height: 360 });
    expect(m.decodable).not.toHaveBeenCalled();
    expect(r).toMatchObject({ width: 360, height: 270 });
    expect(r.dataUrl).toMatch(/^data:image\/jpeg;base64,/);
  });
  it('falls back to the original when Jira has no thumbnail; large requests decode the original', async () => {
    m.thumb.mockRejectedValueOnce(new Error('404'));
    await loadImageDataUrl('5', 360);
    expect(m.decodable).toHaveBeenCalledTimes(1);
    await loadImageDataUrl('5', 1024);
    expect(m.thumb).toHaveBeenCalledTimes(1);
    expect(m.decodable).toHaveBeenCalledTimes(2);
  });
});
