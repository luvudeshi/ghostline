/**
 * Deterministic forensic checks on a before/after photo pair (pure, no network).
 * Hard flags force a FAIL without spending a model call; soft flags lower confidence.
 */
import { FLAGS, THRESHOLDS } from '../contracts.js';
import { hamming } from './hash.js';
import { distanceMeters } from './exif.js';

const HOUR_MS = 60 * 60 * 1000;

/**
 * EXIF capture times without a recorded UTC offset are the camera's wall clock read as UTC, so they
 * can be off by up to 14 h (UTC-12..UTC+14). Comparisons against an exact instant (ticket creation,
 * or a photo whose offset is known) widen their tolerance by this much, so a time-zone gap can never
 * produce a false hard flag.
 */
export const UNZONED_SLACK_MS = 14 * HOUR_MS;
const zoned = (ref) => ref?.capturedAtZoned === true;

/**
 * Ghost-overlay alignment score (0..1, normalized cross-correlation computed in the panel) below
 * which the after photo is treated as not lined up with the before photo. Matches the panel's
 * POOR_ALIGNMENT warning level (static/panel/src/lib/vision.js).
 */
export const MIN_ALIGNMENT_SCORE = 0.35;

const time = (iso) => {
  if (!iso) return NaN;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : NaN;
};

const flag = (def, detail) => ({ code: def.code, hard: def.hard, detail });

/**
 * Soft companion of FLAGS.AFTER_REUSED_FROM_OTHER_ISSUE: the after photo is close to, but not
 * near-identical with, a photo on another work item (DHASH_IDENTICAL < distance <= DHASH_REUSED).
 */
export const AFTER_SIMILAR_TO_OTHER_ISSUE = { code: 'after_similar_to_other_issue', hard: false };

function fmtDuration(ms) {
  const mins = Math.round(Math.abs(ms) / 60000);
  if (mins < 120) return `${mins} min`;
  const hours = Math.round(mins / 60);
  if (hours < 72) return `${hours} hours`;
  return `${Math.round(hours / 24)} days`;
}

const isHash = (h) => typeof h === 'string' && /^[0-9a-f]{16}$/i.test(h);

/**
 * @param {{before: import('../contracts.js').PhotoRef|null, after: import('../contracts.js').PhotoRef,
 *          issueCreated: string, otherPhotos?: {issueKey:string, attachmentId:string, dhash:string, created?:string, recurrence?:boolean}[],
 *          thresholds?: Partial<typeof THRESHOLDS> & {MIN_ALIGNMENT_SCORE?: number},
 *          alignmentScore?: number|null, captureSource?: 'camera'|'file'|null}} input
 *        `alignmentScore` is the panel's ghost-overlay match for this after photo (absent for photos
 *        attached outside the panel, in which case no alignment check is made).
 * @returns {{code:string, hard:boolean, detail:string}[]}
 */
export function runForensics({
  before = null,
  after,
  issueCreated,
  otherPhotos = [],
  thresholds = {},
  alignmentScore = null,
  captureSource = null,
} = {}) {
  const T = { ...THRESHOLDS, MIN_ALIGNMENT_SCORE, ...thresholds };
  const flags = [];
  if (!after) return flags;

  // 1. After is the same picture as before (re-uploaded / re-cropped / re-compressed).
  if (before && isHash(before.dhash) && isHash(after.dhash)) {
    const d = hamming(before.dhash, after.dhash);
    if (d <= T.DHASH_IDENTICAL) {
      flags.push(
        flag(
          FLAGS.AFTER_IDENTICAL_TO_BEFORE,
          'The after photo is the same picture as the before photo.',
        ),
      );
    }
  }

  // 2. After photo recycled from another issue.
  if (isHash(after.dhash) && Array.isArray(otherPhotos) && otherPhotos.length) {
    const ownIds = new Set([after.attachmentId, before?.attachmentId].filter(Boolean).map(String));
    // A copy uploaded to another issue AFTER this photo is not evidence against this photo (it is the
    // original): order-independent, so re-verifying or auditing the honest issue never blames it.
    const afterUploaded = time(after.created);
    const uploadedLater = (p) => Number.isFinite(afterUploaded) && time(p.created) > afterUploaded;
    const matches = otherPhotos
      .filter((p) => p && isHash(p.dhash) && !ownIds.has(String(p.attachmentId)) && !uploadedLater(p))
      .map((p) => ({ ...p, distance: hamming(after.dhash, p.dhash) }))
      .filter((p) => p.distance <= T.DHASH_REUSED)
      // Photos of an earlier work item this one is a recurrence of (`recurrence: true`) show the same
      // asset from the same viewpoint on purpose: a merely similar photo there is expected and not
      // flagged. A near-identical one is still a recycled AFTER photo (the classic ghost fix).
      .filter((p) => !(p.recurrence === true && p.distance > Math.min(T.DHASH_IDENTICAL, T.DHASH_REUSED)))
      .sort((a, b) => a.distance - b.distance);
    if (matches.length) {
      const keys = [...new Set(matches.map((m) => m.issueKey))];
      const best = matches[0];
      const also = keys.length > 1 ? ` It also looks like photos on ${keys.slice(1, 6).join(', ')}.` : '';
      // Only a near-identical match is proof of a recycled photo. Two genuine photos of the same asset
      // for different tickets (re-shot from the same viewpoint, which the ghost overlay encourages) can
      // land a few bits apart on the coarse 64-bit hash: that is a warning for the model and the
      // reviewer, never an automatic FAIL.
      const identical = Math.min(T.DHASH_IDENTICAL, T.DHASH_REUSED);
      if (best.distance <= identical) {
        // `sources`: the work items whose photo is near-identical, i.e. the same photo. The "also looks like" keys in
        // the detail can be merely similar, so the audit's "Same photo on ..." groups go by this list, not the text.
        const sources = [...new Set(matches.filter((m) => m.distance <= identical).map((m) => m.issueKey))];
        flags.push({
          ...flag(FLAGS.AFTER_REUSED_FROM_OTHER_ISSUE, `The after photo is already attached to ${best.issueKey}.${also}`),
          sources,
        });
      } else {
        flags.push(
          flag(
            AFTER_SIMILAR_TO_OTHER_ISSUE,
            `The after photo closely resembles a photo on ${best.issueKey}.${also} It may be the same thing photographed again for another work item, or a recycled photo.`,
          ),
        );
      }
    }
  }

  // 3. Capture-time checks (EXIF DateTimeOriginal).
  const afterTaken = time(after.capturedAt);
  const created = time(issueCreated);
  const ticketSlack = HOUR_MS + (zoned(after) ? 0 : UNZONED_SLACK_MS);
  if (Number.isFinite(afterTaken) && Number.isFinite(created) && created - afterTaken > ticketSlack) {
    flags.push(
      flag(
        FLAGS.AFTER_CAPTURED_BEFORE_TICKET,
        `The after photo was taken ${fmtDuration(created - afterTaken)} before this work item was reported.`,
      ),
    );
  }
  const beforeTaken = time(before?.capturedAt);
  // Same camera clock convention on both sides (both zoned, or both wall clock at the same site):
  // compare directly. Mixed: allow the time-zone slack.
  const pairSlack = zoned(after) === zoned(before) ? 0 : UNZONED_SLACK_MS;
  if (Number.isFinite(afterTaken) && Number.isFinite(beforeTaken) && beforeTaken - afterTaken > pairSlack) {
    flags.push(
      flag(
        FLAGS.AFTER_CAPTURED_BEFORE_BEFORE,
        `The after photo was taken ${fmtDuration(beforeTaken - afterTaken)} earlier than the before photo.`,
      ),
    );
  }

  // 4. Location check.
  if (before?.gps && after.gps) {
    const meters = distanceMeters(before.gps, after.gps);
    if (Number.isFinite(meters) && meters > T.GPS_MAX_METERS) {
      const shown = meters >= 1000 ? `${(meters / 1000).toFixed(1)} km` : `${Math.round(meters)} m`;
      flags.push(
        flag(FLAGS.GPS_MISMATCH, `The after photo was taken ${shown} from the before photo. Ghostline allows up to ${T.GPS_MAX_METERS} m.`),
      );
    }
  }

  // 5. No capture time on the after photo (#490). verdict.js never passes a photo with this flag. Panel camera
  // photos and the sample after photo are stamped with a capture time when sent (capture.js, sampleAfter.js), so
  // they carry one; an upload with its metadata stripped does not.
  if (!after.capturedAt) {
    flags.push(
      flag(FLAGS.NO_EXIF, "The after photo has no capture time or location, so Ghostline can't date it. Screenshots, edited photos and some uploads lose this."),
    );
  }

  // 6. Panel capture that was not lined up with the ghost of the before photo.
  const score = alignmentScore == null || alignmentScore === '' ? NaN : Number(alignmentScore);
  if (Number.isFinite(score) && score < T.MIN_ALIGNMENT_SCORE) {
    const how = captureSource === 'file' ? 'The uploaded photo' : 'The camera photo';
    flags.push(
      flag(
        FLAGS.LOW_ALIGNMENT,
        `${how} lined up with the ghost of the before photo at ${Math.round(score * 100)}%, below the ${Math.round(T.MIN_ALIGNMENT_SCORE * 100)}% needed, so it may show a different view.`,
      ),
    );
  }

  return flags;
}

/** Convenience: true if any flag is hard. */
export function hasHardFlag(flags) {
  return Array.isArray(flags) && flags.some((f) => f && f.hard);
}
