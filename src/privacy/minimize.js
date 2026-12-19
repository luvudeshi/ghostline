// Data minimisation for the `ghostline` issue property (#128).
//
// Anyone who can see a work item can read (and write) its `ghostline` property, so it keeps only what
// the checks and the UI need:
//   - photo records (baseline.before, verdict.after) keep no account IDs and no GPS coordinates;
//   - the location check keeps only its result: verdict.gpsDistanceMeters, the distance in whole metres
//     between the before and after photo (null when one of them has no GPS position);
//   - the review keeps the decision, note and time, not the reviewer's account ID (the calibration row
//     in Forge SQL keeps it, and the weekly personal-data report covers that copy, see personalData.js).
// The jobs still read GPS and authors from the attachments themselves on every check, so the verdict
// logic is unchanged: only what is written back is smaller.

/** Photo-record fields that identify a person or a precise place. */
export const PHOTO_PERSONAL_FIELDS = Object.freeze(['authorAccountId', 'gps']);

const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);

const EARTH_RADIUS_M = 6371008.8; // same haversine as src/pipeline/exif.js distanceMeters (no exifr import here)
const rad = (d) => (d * Math.PI) / 180;

/** Whole metres between two {lat, lon} points (haversine), or null when either is missing. */
export function gpsDistance(a, b) {
  if (!a || !b) return null;
  const [lat1, lon1, lat2, lon2] = [a.lat, a.lon, b.lat, b.lon].map((v) => (v == null || v === '' ? NaN : Number(v)));
  if (![lat1, lon1, lat2, lon2].every(Number.isFinite)) return null;
  const h = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lon2 - lon1) / 2) ** 2;
  return Math.round(2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h))));
}

/** A photo record without account IDs or coordinates (other fields unchanged). */
export function minimizePhotoRef(ref) {
  if (!isObj(ref)) return ref;
  if (!PHOTO_PERSONAL_FIELDS.some((k) => k in ref)) return ref;
  const out = { ...ref };
  for (const k of PHOTO_PERSONAL_FIELDS) delete out[k];
  return out;
}

/**
 * The state as it may be stored in the issue property. Pure; never mutates its input.
 * Older properties (written before #128) are cleaned on their next write: their location result is
 * computed from the coordinates they still carry before those are dropped.
 */
export function minimizeState(state) {
  if (!isObj(state)) return state;
  const out = { ...state };
  if (isObj(out.verdict)) {
    const v = { ...out.verdict };
    if (v.gpsDistanceMeters === undefined && isObj(v.after) && 'gps' in v.after) {
      v.gpsDistanceMeters = gpsDistance(out.baseline?.before?.gps, v.after.gps);
    }
    if (isObj(v.after)) v.after = minimizePhotoRef(v.after);
    if (isObj(v.before)) v.before = minimizePhotoRef(v.before);
    out.verdict = v;
  }
  if (isObj(out.baseline) && isObj(out.baseline.before)) {
    out.baseline = { ...out.baseline, before: minimizePhotoRef(out.baseline.before) };
  }
  if (isObj(out.review) && 'reviewerAccountId' in out.review) {
    const { reviewerAccountId: _drop, ...review } = out.review;
    out.review = review;
  }
  return out;
}
