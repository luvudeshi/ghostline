import { describe, it, expect } from 'vitest';
import { runForensics, hasHardFlag } from '../src/pipeline/forensics.js';
import { FLAGS } from '../src/contracts.js';

const BEFORE_HASH = '0f0f0f0f0f0f0f0f';
const FAR_HASH = 'f0f0f0f0f0f0f0f0'; // 64 bits away
const flip = (hex, nBits) => {
  // Flip the lowest nBits of the hash.
  let v = BigInt(`0x${hex}`) ^ ((1n << BigInt(nBits)) - 1n);
  return v.toString(16).padStart(16, '0');
};

const photo = (over = {}) => ({
  attachmentId: '1',
  filename: 'p.jpg',
  mimeType: 'image/jpeg',
  created: '2026-12-01T10:00:00.000Z',
  authorAccountId: 'u1',
  capturedAt: '2026-12-01T09:55:00.000Z',
  gps: { lat: 40.7128, lon: -74.006 },
  dhash: BEFORE_HASH,
  analysedSize: { width: 1568, height: 1176 },
  ...over,
});

const before = photo();
const goodAfter = photo({ attachmentId: '2', capturedAt: '2026-12-02T15:00:00.000Z', dhash: FAR_HASH, gps: { lat: 40.7129, lon: -74.0061 } });
const issueCreated = '2026-12-01T10:00:00.000Z';
const codes = (flags) => flags.map((f) => f.code);

describe('runForensics', () => {
  it('raises nothing for a clean, plausible pair', () => {
    expect(runForensics({ before, after: goodAfter, issueCreated, otherPhotos: [] })).toEqual([]);
  });

  it('flags an after photo identical to before (within DHASH_IDENTICAL) as hard', () => {
    const flags = runForensics({ before, after: { ...goodAfter, dhash: flip(BEFORE_HASH, 4) }, issueCreated });
    expect(codes(flags)).toEqual([FLAGS.AFTER_IDENTICAL_TO_BEFORE.code]);
    expect(flags[0].hard).toBe(true);
    expect(flags[0].detail).toBe('The after photo is the same picture as the before photo.');
    // 5 bits away is no longer "identical".
    expect(runForensics({ before, after: { ...goodAfter, dhash: flip(BEFORE_HASH, 5) }, issueCreated })).toEqual([]);
  });

  it('a close but not near-identical match is a soft warning, never an automatic FAIL', () => {
    const otherPhotos = [{ issueKey: 'FAC-9', attachmentId: '900', dhash: flip(FAR_HASH, 7) }];
    const flags = runForensics({ before, after: goodAfter, issueCreated, otherPhotos });
    expect(codes(flags)).toEqual(['after_similar_to_other_issue']);
    expect(flags[0].hard).toBe(false);
    expect(flags[0].detail).toBe(
      'The after photo closely resembles a photo on FAC-9. It may be the same thing photographed again for another work item, or a recycled photo.',
    );
  });

  it('flags reuse from another issue with the closest issue key in the detail', () => {
    const otherPhotos = [
      { issueKey: 'FAC-9', attachmentId: '900', dhash: flip(FAR_HASH, 8) },
      { issueKey: 'FAC-3', attachmentId: '300', dhash: flip(FAR_HASH, 2) },
      { issueKey: 'FAC-7', attachmentId: '700', dhash: BEFORE_HASH },
    ];
    const flags = runForensics({ before, after: goodAfter, issueCreated, otherPhotos });
    expect(codes(flags)).toEqual([FLAGS.AFTER_REUSED_FROM_OTHER_ISSUE.code]);
    expect(flags[0].hard).toBe(true);
    expect(flags[0].detail).toBe('The after photo is already attached to FAC-3. It also looks like photos on FAC-9.');
    expect(flags[0].detail).not.toMatch(/FAC-7/);
    // Only the near-identical match is the same photo: FAC-9 (8 bits away) is only similar.
    expect(flags[0].sources).toEqual(['FAC-3']);
  });

  it('lists every near-identical match as a source of the reused photo, and no merely similar one', () => {
    const otherPhotos = [
      { issueKey: 'FAC-2', attachmentId: '200', dhash: FAR_HASH },
      { issueKey: 'FAC-9', attachmentId: '900', dhash: flip(FAR_HASH, 6) },
      { issueKey: 'FAC-14', attachmentId: '1400', dhash: flip(FAR_HASH, 3) },
    ];
    const flags = runForensics({ before, after: goodAfter, issueCreated, otherPhotos });
    expect(flags[0].detail).toBe('The after photo is already attached to FAC-2. It also looks like photos on FAC-14, FAC-9.');
    expect(flags[0].sources).toEqual(['FAC-2', 'FAC-14']);
  });

  it('a recurrence source tolerates a similar photo but a near-identical copy is still reuse (ghost fix)', () => {
    // B is linked as a recurrence of FAC-4: a re-shot of the same spot is expected, no flag.
    const similar = [{ issueKey: 'FAC-4', attachmentId: '400', dhash: flip(FAR_HASH, 7), recurrence: true }];
    expect(runForensics({ before, after: goodAfter, issueCreated, otherPhotos: similar })).toEqual([]);
    // B's AFTER is a byte copy of FAC-4's old AFTER: hard reuse flag despite the recurrence link.
    for (const dhash of [FAR_HASH, flip(FAR_HASH, 4)]) {
      const flags = runForensics({ before, after: goodAfter, issueCreated, otherPhotos: [{ issueKey: 'FAC-4', attachmentId: '400', dhash, recurrence: true }] });
      expect(codes(flags)).toEqual([FLAGS.AFTER_REUSED_FROM_OTHER_ISSUE.code]);
      expect(hasHardFlag(flags)).toBe(true);
    }
  });

  it('ignores the after photo itself and photos beyond DHASH_REUSED', () => {
    const otherPhotos = [
      { issueKey: 'FAC-1', attachmentId: '2', dhash: FAR_HASH }, // same attachment id as after
      { issueKey: 'FAC-2', attachmentId: '22', dhash: flip(FAR_HASH, 9) },
      { issueKey: 'FAC-3', attachmentId: '23', dhash: 'garbage' },
    ];
    expect(runForensics({ before, after: goodAfter, issueCreated, otherPhotos })).toEqual([]);
  });

  it('flags an after photo captured more than 1h before the ticket', () => {
    const after = { ...goodAfter, capturedAt: '2026-12-01T08:30:00.000Z', capturedAtZoned: true };
    const flags = runForensics({ before: { ...before, capturedAt: null }, after, issueCreated });
    expect(codes(flags)).toEqual([FLAGS.AFTER_CAPTURED_BEFORE_TICKET.code]);
    expect(flags[0].detail).toBe('The after photo was taken 90 min before this work item was reported.');
    // 59 minutes earlier is tolerated (clock skew / photo taken while filing).
    const ok = { ...goodAfter, capturedAt: '2026-12-01T09:01:00.000Z', capturedAtZoned: true };
    expect(runForensics({ before: { ...before, capturedAt: null }, after: ok, issueCreated })).toEqual([]);
  });

  it('flags an after photo taken before the before photo', () => {
    const after = { ...goodAfter, capturedAt: '2026-12-01T09:50:00.000Z' };
    const flags = runForensics({ before, after, issueCreated });
    expect(codes(flags)).toEqual([FLAGS.AFTER_CAPTURED_BEFORE_BEFORE.code]);
    expect(hasHardFlag(flags)).toBe(true);
  });

  it('flags a GPS mismatch beyond GPS_MAX_METERS as soft', () => {
    const after = { ...goodAfter, gps: { lat: 40.72, lon: -74.006 } }; // ~800 m north
    const flags = runForensics({ before, after, issueCreated });
    expect(codes(flags)).toEqual([FLAGS.GPS_MISMATCH.code]);
    expect(flags[0].hard).toBe(false);
    expect(flags[0].detail).toMatch(/^The after photo was taken \d+ m from the before photo\. Ghostline allows up to \d+ m\.$/);
    expect(hasHardFlag(flags)).toBe(false);
  });

  it('flags missing EXIF on the after photo as soft and skips time/GPS checks', () => {
    const after = { ...goodAfter, capturedAt: null, gps: null };
    const flags = runForensics({ before, after, issueCreated });
    expect(codes(flags)).toEqual([FLAGS.NO_EXIF.code]);
    expect(flags[0].hard).toBe(false);
  });

  it('says only that the capture time is missing when the after photo still has a location', () => {
    const after = { ...goodAfter, capturedAt: null };
    const flags = runForensics({ before, after, issueCreated });
    expect(codes(flags)).toEqual([FLAGS.NO_EXIF.code]);
    expect(flags[0].detail).toBe(
      "The after photo has no capture time, so Ghostline can't date it. Screenshots, edited photos and some uploads lose this.",
    );
  });

  it('flags a missing capture time even when the photo has a location (#490)', () => {
    const after = { ...goodAfter, capturedAt: null };
    expect(codes(runForensics({ before, after, issueCreated }))).toEqual([FLAGS.NO_EXIF.code]);
  });

  it('does not flag a photo that carries a capture time, as panel camera and sample photos do', () => {
    expect(codes(runForensics({ before, after: goodAfter, issueCreated, captureSource: 'camera' }))).not.toContain(FLAGS.NO_EXIF.code);
  });

  it('combines several flags and tolerates missing before / hashes / dates', () => {
    const after = { ...goodAfter, dhash: BEFORE_HASH, capturedAt: '2026-11-01T00:00:00.000Z', gps: { lat: 41, lon: -74 } };
    const flags = runForensics({ before, after, issueCreated });
    expect(codes(flags)).toEqual([
      FLAGS.AFTER_IDENTICAL_TO_BEFORE.code,
      FLAGS.AFTER_CAPTURED_BEFORE_TICKET.code,
      FLAGS.AFTER_CAPTURED_BEFORE_BEFORE.code,
      FLAGS.GPS_MISMATCH.code,
    ]);
    expect(flags.find((f) => f.code === FLAGS.GPS_MISMATCH.code).detail).toMatch(/km/);
    expect(runForensics({ before: null, after: { ...goodAfter, dhash: null }, issueCreated: 'not a date' })).toEqual([]);
    expect(runForensics({ before, after: null, issueCreated })).toEqual([]);
    expect(runForensics()).toEqual([]);
  });

  it('honours threshold overrides', () => {
    const after = { ...goodAfter, dhash: flip(BEFORE_HASH, 6) };
    expect(runForensics({ before, after, issueCreated, thresholds: { DHASH_IDENTICAL: 6 } }).map((f) => f.code)).toEqual([
      FLAGS.AFTER_IDENTICAL_TO_BEFORE.code,
    ]);
  });

  it('flags a panel capture that was not lined up with the ghost (soft) and ignores absent scores', () => {
    const low = runForensics({ before, after: goodAfter, issueCreated, alignmentScore: 0.2, captureSource: 'camera' });
    expect(codes(low)).toEqual([FLAGS.LOW_ALIGNMENT.code]);
    expect(low[0].hard).toBe(false);
    expect(low[0].detail).toBe(
      'The camera photo lined up with the ghost of the before photo at 20%, below the 35% needed, so it may show a different view.',
    );
    expect(runForensics({ before, after: goodAfter, issueCreated, alignmentScore: 0.5 })).toEqual([]);
    expect(runForensics({ before, after: goodAfter, issueCreated, alignmentScore: null })).toEqual([]);
    expect(runForensics({ before, after: goodAfter, issueCreated, alignmentScore: 0.5, thresholds: { MIN_ALIGNMENT_SCORE: 0.6 } })[0].code).toBe(
      FLAGS.LOW_ALIGNMENT.code,
    );
  });

  it('never raises a time hard flag from a time-zone gap when the camera did not record its UTC offset', () => {
    // Wall-clock EXIF (no offset) read as UTC: a phone in UTC-8 shooting at 09:00 local (17:00Z) looks like 09:00Z,
    // 7.5 h "before" a ticket created at 16:30Z. That is within the 14 h zone slack, so no flag.
    const wallClock = { ...goodAfter, capturedAt: '2026-12-01T09:00:00.000Z', capturedAtZoned: false };
    expect(runForensics({ before: null, after: wallClock, issueCreated: '2026-12-01T16:30:00.000Z' })).toEqual([]);
    // A genuinely old photo is still caught.
    const old = { ...goodAfter, capturedAt: '2026-11-20T09:00:00.000Z', capturedAtZoned: false };
    expect(codes(runForensics({ before: null, after: old, issueCreated: '2026-12-01T16:30:00.000Z' }))).toEqual([
      FLAGS.AFTER_CAPTURED_BEFORE_TICKET.code,
    ]);
    // Mixed conventions (panel capture is exact, before photo is wall clock in UTC+5:30): no false before/after flag.
    const beforeWall = { ...before, capturedAt: '2026-12-01T10:00:00.000Z', capturedAtZoned: false };
    const panelShot = { ...goodAfter, capturedAt: '2026-12-01T06:30:00.000Z', capturedAtZoned: true };
    expect(codes(runForensics({ before: beforeWall, after: panelShot, issueCreated: '2026-12-01T04:00:00.000Z' }))).toEqual([]);
    // Same convention on both sides compares directly.
    const afterWall = { ...goodAfter, capturedAt: '2026-12-01T09:50:00.000Z', capturedAtZoned: false };
    expect(codes(runForensics({ before: beforeWall, after: afterWall, issueCreated: '2026-12-01T04:00:00.000Z' }))).toEqual([
      FLAGS.AFTER_CAPTURED_BEFORE_BEFORE.code,
    ]);
  });
});
