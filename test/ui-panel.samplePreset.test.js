// Panel: "Use the sample after photo" goes through the line-up review step (lib/samplePreset.js). Verify
// there must make the very call the one-click path made, so src/resolvers/panelSample.js stays the backend:
// api.useSampleAfterPhoto({ base64, mimeType, comment }), which api.js sends as `sampleUseAfterPhoto`.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { samplePreset, sendPreset, presetBytes, SAMPLE_PRESET_CAPTION, SAMPLE_PRESET_CONFIRM } from '../static/panel/src/lib/samplePreset.js';

/** What lib/sampleAfter.js loadSampleAfter returns. */
const photo = {
  base64: Buffer.from('not really a jpeg').toString('base64'),
  mimeType: 'image/jpeg',
  comment: 'Filled the crack and repainted the wall.',
  previewUrl: '/assets/after-abc123.jpg',
};

/** The panel's api object (static/panel/src/api.js), reduced to the two ways a photo can be sent. */
const api = { useSampleAfterPhoto: vi.fn(), uploadAfterPhoto: vi.fn() };

beforeEach(() => {
  vi.clearAllMocks();
  api.useSampleAfterPhoto.mockResolvedValue({ attachmentId: 20417, uploaded: true, queued: true });
});

describe('sample after photo preset', () => {
  it('carries the words the review step shows', () => {
    const preset = samplePreset(photo);
    expect(preset.photo).toBe(photo);
    expect(preset.caption).toBe('Sample after photo (taken by the technician). Ghost = the before photo.');
    expect(preset.caption).toBe(SAMPLE_PRESET_CAPTION);
    expect(preset.confirmLabel).toBe('Verify with this photo');
    expect(preset.confirmLabel).toBe(SAMPLE_PRESET_CONFIRM);
    expect(preset.backLabel).toBe('Back');
  });

  it('Verify makes the same api call with the same payload as the one-click path did', async () => {
    await sendPreset(api, samplePreset(photo));
    expect(api.useSampleAfterPhoto).toHaveBeenCalledTimes(1);
    // Exactly the three fields api.js forwards to the `sampleUseAfterPhoto` resolver; nothing added.
    expect(api.useSampleAfterPhoto.mock.calls[0]).toEqual([
      { base64: photo.base64, mimeType: 'image/jpeg', comment: 'Filled the crack and repainted the wall.' },
    ]);
  });

  it('never goes through uploadAfterPhoto (that path would skip the repair note)', async () => {
    await sendPreset(api, samplePreset(photo));
    expect(api.uploadAfterPhoto).not.toHaveBeenCalled();
  });

  it('returns the attachment id as a string and passes a comment warning on', async () => {
    expect(await sendPreset(api, samplePreset(photo))).toEqual({ attachmentId: '20417', commentWarning: null });
    api.useSampleAfterPhoto.mockResolvedValue({ attachmentId: '20418', queued: true, commentWarning: 'You cannot comment on this work item.' });
    expect(await sendPreset(api, samplePreset(photo))).toEqual({ attachmentId: '20418', commentWarning: 'You cannot comment on this work item.' });
  });

  it('surfaces a refusal from the resolver, and a reply without the photo, as errors', async () => {
    api.useSampleAfterPhoto.mockRejectedValue(new Error('Only the open work items from "Load sample data" have a sample after photo.'));
    await expect(sendPreset(api, samplePreset(photo))).rejects.toThrow(/Load sample data/);
    api.useSampleAfterPhoto.mockResolvedValue({ queued: true });
    await expect(sendPreset(api, samplePreset(photo))).rejects.toThrow(/did not return the sample after photo/);
  });

  it('presetBytes is the decoded size of the photo', () => {
    for (const text of ['a', 'ab', 'abc', 'not really a jpeg']) {
      const base64 = Buffer.from(text).toString('base64');
      expect(presetBytes(samplePreset({ ...photo, base64 }))).toBe(text.length);
    }
    expect(presetBytes(null)).toBe(0);
  });
});
