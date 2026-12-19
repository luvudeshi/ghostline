/**
 * "Use the sample after photo" opens the line-up review step (components/capture/CaptureFlow.jsx `preset`)
 * instead of uploading straight away, so someone trying Ghostline on a laptop still sees what gives it its
 * name: the before photo as a ghost over the after photo, the alignment score and the retake hint.
 *
 * A preset is an already-loaded photo plus the words the review step shows for it. Verifying it sends the
 * same resolver call as the one-click path did (sampleUseAfterPhoto, src/resolvers/panelSample.js), which
 * attaches the photo as the app, posts the technician's repair note as the user and queues the check.
 */

export const SAMPLE_PRESET_CAPTION = 'Sample after photo (taken by the technician). Ghost = the before photo.';
export const SAMPLE_PRESET_CONFIRM = 'Verify with this photo';
export const SAMPLE_PRESET_NOTE =
  'Ghostline attaches this photo, posts the technician’s repair note as a comment from you and checks the fix.';

/**
 * The CaptureFlow preset for a photo from lib/sampleAfter.js `loadSampleAfter`.
 * @param {{ base64: string, mimeType: string, comment?: string, previewUrl: string }} photo
 */
export function samplePreset(photo) {
  return {
    kind: 'sample',
    photo,
    caption: SAMPLE_PRESET_CAPTION,
    confirmLabel: SAMPLE_PRESET_CONFIRM,
    note: SAMPLE_PRESET_NOTE,
    backLabel: 'Back',
  };
}

/** Size of the photo as sent (decoded from base64), for the honest "Uploading photo, N KB" line. */
export function presetBytes(preset) {
  const b64 = String(preset?.photo?.base64 || '');
  const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((b64.length * 3) / 4) - padding);
}

/**
 * Attach a preset photo and start its verification. Exactly the one-click call: `api.useSampleAfterPhoto`
 * with `{ base64, mimeType, comment }` and nothing else (never `uploadAfterPhoto`, which would skip the
 * repair note). The resolver dedupes by filename, so sending the same preset again is safe.
 * @param {{ useSampleAfterPhoto: (p: { base64: string, mimeType: string, comment?: string }) => Promise<any> }} api
 * @returns {Promise<{ attachmentId: string, commentWarning: string|null }>}
 */
export async function sendPreset(api, preset) {
  const { base64, mimeType, comment } = preset?.photo ?? {};
  const res = await api.useSampleAfterPhoto({ base64, mimeType, comment });
  if (!res?.attachmentId) throw new Error('Jira did not return the sample after photo.');
  return { attachmentId: String(res.attachmentId), commentWarning: res.commentWarning || null };
}
