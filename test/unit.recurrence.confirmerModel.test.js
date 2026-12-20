import { describe, it, expect, vi, beforeEach } from 'vitest';

// The "problem came back" same-place call uses the model the admin chose for the mode, like every
// other model call (src/settings.js modelForMode: admin setting > Forge variable > default).
vi.mock('../src/pipeline/claude.js', () => ({
  hasApiKey: vi.fn(() => true),
  resolveModel: vi.fn((mode) => (mode === 'audit' ? 'env-audit-model' : 'env-live-model')),
  callClaude: vi.fn(async () => ({ samePlace: 'yes', samePlaceConfidence: 95 })),
}));
vi.mock('../src/settings.js', () => ({ modelForMode: vi.fn() }));
vi.mock('../src/pipeline/photoSource.js', () => ({
  downloadAttachmentDecodable: vi.fn(async () => ({ decoded: { buffer: Buffer.from('earlier'), width: 800, height: 600 } })),
}));
vi.mock('../src/pipeline/image.js', () => ({
  normalize: vi.fn(async (b) => ({ buffer: b, width: 800, height: 600 })),
  toBase64: (b) => Buffer.from(b).toString('base64'),
}));
vi.mock('../src/store/kvs.js', () => ({ listPhotoIndex: vi.fn(async () => []) }));
vi.mock('../src/pipeline/jira.js', () => ({ getIssue: vi.fn() }));

const { modelSamePlaceConfirmer } = await import('../src/pipeline/recurrence.js');
const { callClaude, resolveModel } = await import('../src/pipeline/claude.js');
const { modelForMode } = await import('../src/settings.js');

const args = (mode) => ({
  issue: { fields: { summary: 'Leak' } },
  baseline: { defectLabel: 'leak' },
  beforeImage: { buffer: Buffer.from('before'), width: 800, height: 600 },
  ...(mode ? { mode } : {}),
});

describe('modelSamePlaceConfirmer: model choice', () => {
  beforeEach(() => vi.clearAllMocks());

  it('live: asks Claude with the admin live model', async () => {
    modelForMode.mockResolvedValue('claude-haiku-5-5');
    const confirm = modelSamePlaceConfirmer(args());
    expect(await confirm({ attachmentId: '7' })).toMatchObject({ confirmed: true });
    expect(modelForMode).toHaveBeenCalledWith('live', resolveModel);
    expect(callClaude).toHaveBeenCalledWith(expect.objectContaining({ model: 'claude-haiku-5-5', label: 'recurrence' }));
  });

  it('audit: asks Claude with the admin audit model, read once for all candidates', async () => {
    modelForMode.mockResolvedValue('claude-sonnet-5-5');
    const confirm = modelSamePlaceConfirmer(args('audit'));
    await confirm({ attachmentId: '7' });
    await confirm({ attachmentId: '8' });
    expect(modelForMode).toHaveBeenCalledTimes(1);
    expect(modelForMode).toHaveBeenCalledWith('audit', resolveModel);
    expect(callClaude.mock.calls.map((c) => c[0].model)).toEqual(['claude-sonnet-5-5', 'claude-sonnet-5-5']);
  });

  it('no admin choice: falls back to the Forge variable or default (resolveModel)', async () => {
    modelForMode.mockImplementation(async (mode, fallback) => fallback(mode));
    const confirm = modelSamePlaceConfirmer(args());
    await confirm({ attachmentId: '7' });
    expect(callClaude).toHaveBeenCalledWith(expect.objectContaining({ model: 'env-live-model' }));
  });
});
