/**
 * The after photos of the open sample work items ("Load sample data" on the Ghostline Audit page). They live
 * in the audit bundle (static/audit/public/sample); the panel imports them by URL so the build emits them as
 * assets, loaded only when someone presses "Use the sample after photo". The resolution comment comes from
 * the same manifest, so the panel posts exactly what the installer would.
 */
import { stampCaptureTime } from '../../../audit/src/lib/samplePlan.js';

const AFTER_URLS = import.meta.glob('../../../audit/public/sample/live-*/after.{jpg,jpeg,png,webp}', { query: '?url', import: 'default' });

/** Under the 500 KB invoke cap with room for base64 (same budget as the installer). */
const MAX_SEND_BYTES = 340 * 1024;

const CASE_RE = /^live-\d{1,3}$/;

function urlLoaderFor(caseId) {
  const hit = Object.keys(AFTER_URLS).find((k) => k.includes(`/sample/${caseId}/after.`));
  return hit ? AFTER_URLS[hit] : null;
}

/** True when this build carries an after photo for the case (e.g. 'live-02'). */
export function hasSampleAfter(caseId) {
  return CASE_RE.test(String(caseId || '')) && Boolean(urlLoaderFor(caseId));
}

function mimeOf(path) {
  const ext = (/\.([a-z]+)$/i.exec(path)?.[1] || '').toLowerCase();
  return ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
}

function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

async function resolutionComment(caseId) {
  try {
    const manifest = (await import('../../../audit/public/sample/manifest.json')).default;
    const c = (manifest?.cases || []).find((x) => x?.id === caseId);
    return typeof c?.meta?.resolutionComment === 'string' ? c.meta.resolutionComment : '';
  } catch {
    return '';
  }
}

/**
 * { base64, mimeType, comment, previewUrl } for the case's sample after photo. Throws a readable error.
 * The bundled photo's clock is unset, so it is dated now (like the installer's photos and a camera snap);
 * otherwise the photo checks would flag the sample for having no capture time.
 */
export async function loadSampleAfter(caseId) {
  const load = hasSampleAfter(caseId) ? urlLoaderFor(caseId) : null;
  if (!load) throw new Error('This version of Ghostline has no sample after photo for this work item.');
  const url = await load();
  const res = await fetch(url);
  if (!res.ok) throw new Error(`The sample after photo didn’t load (HTTP ${res.status}). Try again.`);
  const blob = await res.blob();
  if (blob.size > MAX_SEND_BYTES) throw new Error('The sample after photo is too large to send.');
  const [bytes, comment] = await Promise.all([blob.arrayBuffer(), resolutionComment(caseId)]);
  return { base64: toBase64(stampCaptureTime(new Uint8Array(bytes), Date.now())), mimeType: mimeOf(url.split('?')[0]), comment, previewUrl: url };
}
