// #128 privacy hardening: pure parts (state minimisation, panel upload EXIF, personal-data helpers).
import { describe, it, expect } from 'vitest';
import exifr from 'exifr';
import { Jimp } from 'jimp';
import { minimizeState, minimizePhotoRef, gpsDistance } from '../src/privacy/minimize.js';
import { isScopeError, MIN_GAP_MS, CYCLE_MS } from '../src/privacy/personalData.js';
import { issueKeys } from '../src/triggers/issueDeleted.js';
import { buildExifSegment, insertExif } from '../static/panel/src/lib/jpeg.js';
import { uploadExifSegment, readFileMeta } from '../static/panel/src/lib/capture.js';

const HOME = { lat: 51.5007, lon: -0.1246 };
const NEARBY = { lat: 51.501, lon: -0.1246 };
const photo = (over = {}) => ({ attachmentId: '1', filename: 'a.jpg', mimeType: 'image/jpeg', created: 'c', authorAccountId: 'acc-1', capturedAt: null, gps: HOME, dhash: 'f'.repeat(16), analysedSize: { width: 1, height: 1 }, ...over });

describe('minimizeState', () => {
  it('drops account IDs and coordinates from both photo records and the review', () => {
    const state = {
      status: 'override_pass',
      baseline: { before: photo(), defectLabel: 'crack' },
      verdict: { verdict: 'pass', after: photo({ attachmentId: '2', authorAccountId: 'acc-2', gps: NEARBY }), gpsDistanceMeters: 33, flags: [] },
      review: { reviewerAccountId: 'acc-3', decision: 'approve', note: 'ok', at: 't' },
    };
    const out = minimizeState(state);
    const json = JSON.stringify(out);
    expect(json).not.toMatch(/acc-\d|"gps"|51\.50/);
    expect(out.baseline).toMatchObject({ defectLabel: 'crack', before: { attachmentId: '1', dhash: 'f'.repeat(16) } });
    expect(out.verdict).toMatchObject({ verdict: 'pass', gpsDistanceMeters: 33, after: { attachmentId: '2' } });
    expect(out.review).toEqual({ decision: 'approve', note: 'ok', at: 't' });
    // Pure: the caller's objects are untouched.
    expect(state.baseline.before.gps).toEqual(HOME);
    expect(state.review.reviewerAccountId).toBe('acc-3');
  });

  it('keeps the location result of a legacy verdict before dropping its coordinates', () => {
    const out = minimizeState({ baseline: { before: photo() }, verdict: { after: photo({ gps: NEARBY }) } });
    expect(out.verdict.gpsDistanceMeters).toBe(gpsDistance(HOME, NEARBY));
    expect(out.verdict.gpsDistanceMeters).toBeGreaterThan(25);
    const noGps = minimizeState({ baseline: { before: photo({ gps: null }) }, verdict: { after: photo({ gps: NEARBY }) } });
    expect(noGps.verdict.gpsDistanceMeters).toBeNull();
  });

  it('leaves states without personal data, and non-objects, as they are', () => {
    expect(minimizeState(null)).toBeNull();
    const clean = { status: 'none', baseline: null, verdict: null, review: null };
    expect(minimizeState(clean)).toEqual(clean);
    const ref = { attachmentId: '1' };
    expect(minimizePhotoRef(ref)).toBe(ref);
  });

  it('gpsDistance: whole metres, null when a point is missing', () => {
    expect(gpsDistance(HOME, HOME)).toBe(0);
    expect(gpsDistance(HOME, { lat: 51.51, lon: -0.1246 })).toBeGreaterThan(1000);
    expect(gpsDistance(HOME, null)).toBeNull();
    expect(gpsDistance({ lat: null, lon: 1 }, HOME)).toBeNull();
  });
});

describe('panel upload EXIF (#128: no GPS in the after photo)', () => {
  async function jpegWithGps() {
    const img = new Jimp({ width: 16, height: 16, color: 0x808080ff });
    const jpeg = new Uint8Array(await img.getBuffer('image/jpeg'));
    return insertExif(jpeg, buildExifSegment({ capturedAt: '2026-12-17T10:20:30Z', gps: HOME }));
  }

  it('writes the capture time but never a location, even when one is passed in', async () => {
    const img = new Jimp({ width: 16, height: 16, color: 0x808080ff });
    const out = insertExif(new Uint8Array(await img.getBuffer('image/jpeg')), uploadExifSegment({ capturedAt: '2026-12-17T10:20:30Z', gps: HOME }));
    const tags = await exifr.parse(Buffer.from(out), { tiff: true, exif: true, gps: true });
    expect(tags.DateTimeOriginal).toBeInstanceOf(Date);
    expect(tags.latitude).toBeUndefined();
    expect(tags.GPSLatitude).toBeUndefined();
  });

  it("readFileMeta keeps a picked file's capture time and drops its GPS", async () => {
    const src = await jpegWithGps();
    expect((await exifr.gps(Buffer.from(src))).latitude).toBeCloseTo(HOME.lat, 4); // the file has one
    const meta = await readFileMeta(Buffer.from(src));
    expect(meta.gps).toBeNull();
    expect(meta.capturedAt).toMatch(/^2026-12-17T/);
  });
});

describe('personal data report helpers', () => {
  it('recognises a missing-scope refusal from the reporting API', () => {
    expect(isScopeError({ status: 403 })).toBe(true);
    expect(isScopeError({ status: 401 })).toBe(true);
    expect(isScopeError(new Error('Missing scope report:personal-data'))).toBe(true);
    expect(isScopeError({ status: 500 })).toBe(false);
  });

  it('never reports more often than the 7-day cycle', () => {
    expect(CYCLE_MS).toBe(7 * 24 * 3600 * 1000);
    expect(MIN_GAP_MS).toBeLessThan(CYCLE_MS);
    expect(MIN_GAP_MS).toBeGreaterThan(6 * 24 * 3600 * 1000);
  });
});

describe('deleted work item cleanup keys', () => {
  it('scopes every key to the work item (FAC-1 never matches FAC-10)', () => {
    const { prefixes, keys } = issueKeys('FAC-1');
    expect(prefixes).toEqual(['hash:FAC:FAC-1:', 'crops:FAC-1:']);
    expect(keys).toEqual(['job:FAC-1', 'seal:FAC-1', 'upload:FAC-1']);
    expect('crops:FAC-10:5'.startsWith(prefixes[1])).toBe(false);
  });
});
