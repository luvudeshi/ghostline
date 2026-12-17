import { describe, expect, it } from 'vitest';
import {
  DESKTOP_STAGE_MAX_H,
  MIN_STAGE_ASPECT,
  UPLOAD_EDGE,
  chooseUploadSize,
  deviceOrientation,
  ghostFrame,
  isNetworkError,
  isPhone,
  nextLocked,
  stageBox,
  stageMaxHeight,
} from '../static/panel/src/lib/mobileCapture.js';
import { coverCrop } from '../static/panel/src/lib/geometry.js';
import { MAX_BASE64_CHARS, base64Length } from '../static/panel/src/lib/jpeg.js';

const close = (a, b, eps = 0.51) => expect(Math.abs(a - b)).toBeLessThanOrEqual(eps);

describe('stageBox', () => {
  it('portrait phone: full width, taller than the ghost so the letterboxed ghost gets context above and below', () => {
    const b = stageBox({ availWidth: 375, maxHeight: 442, videoAspect: 1080 / 1920, ghostAspect: 4 / 3 });
    expect(b).toEqual({ width: 375, height: 442 });
  });

  it('never taller than 3:4 even when the screen allows it', () => {
    const b = stageBox({ availWidth: 375, maxHeight: 2000, videoAspect: 9 / 16, ghostAspect: 4 / 3 });
    expect(b.height).toBe(Math.round(375 / MIN_STAGE_ASPECT));
  });

  it('landscape phone: limited by the screen height and no wider than the video at that height', () => {
    const b = stageBox({ availWidth: 520, maxHeight: 283, videoAspect: 16 / 9, ghostAspect: 4 / 3 });
    expect(b).toEqual({ width: 503, height: 283 });
  });

  it('desktop webcam: keeps the full-width ghost (crops the camera sides) up to the 520px ceiling', () => {
    const b = stageBox({ availWidth: 756, maxHeight: DESKTOP_STAGE_MAX_H, videoAspect: 16 / 9, ghostAspect: 4 / 3 });
    expect(b).toEqual({ width: 756, height: 520 });
  });

  it('falls back to the ghost aspect before the first frame, and to nothing without a width', () => {
    expect(stageBox({ availWidth: 400, maxHeight: 600, videoAspect: null, ghostAspect: 4 / 3 })).toEqual({ width: 400, height: 300 });
    expect(stageBox({ availWidth: 0, maxHeight: 600, videoAspect: 1, ghostAspect: 1 })).toEqual({ width: 0, height: 0 });
  });
});

describe('ghostFrame (letterbox math)', () => {
  it('portrait stream, landscape before photo: letterboxed band, same pixels as the cover crop', () => {
    const g = ghostFrame({ videoW: 1080, videoH: 1920, stageW: 375, stageH: 442, aspect: 4 / 3 });
    expect(g.source).toEqual(coverCrop(1080, 1920, 4 / 3));
    close(g.frame.width, 375);
    close(g.frame.height, 281.25);
    close(g.frame.left, 0);
    close(g.frame.top, (442 - 281.25) / 2);
  });

  it('landscape stream, landscape before photo: pillarboxed, full stage height', () => {
    const g = ghostFrame({ videoW: 1280, videoH: 720, stageW: 503, stageH: 283, aspect: 4 / 3 });
    close(g.frame.height, 283);
    close(g.frame.width, 283 * (4 / 3));
    close(g.frame.left, (503 - 283 * (4 / 3)) / 2);
    expect(g.source.sw / g.source.sh).toBeCloseTo(4 / 3, 2);
  });

  it('portrait before photo on a landscape phone: a tall pillar in the middle', () => {
    const g = ghostFrame({ videoW: 1920, videoH: 1080, stageW: 480, stageH: 270, aspect: 3 / 4 });
    close(g.frame.height, 270);
    close(g.frame.width, 202.5);
    expect(g.source).toEqual(coverCrop(1920, 1080, 3 / 4));
  });

  it('frame and source describe the same pixels (cover-cropped stage)', () => {
    const vw = 1280;
    const vh = 720;
    const sw = 700;
    const sh = 520; // narrower than 16:9: the video's sides are cropped by object-fit: cover
    const g = ghostFrame({ videoW: vw, videoH: vh, stageW: sw, stageH: sh, aspect: 4 / 3 });
    const scale = Math.max(sw / vw, sh / vh);
    const offX = (vw * scale - sw) / 2;
    const offY = (vh * scale - sh) / 2;
    close(g.source.sx * scale - offX, g.frame.left, 1);
    close(g.source.sy * scale - offY, g.frame.top, 1);
    close(g.source.sw * scale, g.frame.width, 1);
    close(g.source.sh * scale, g.frame.height, 1);
    // Never outside the visible part of the video.
    expect(g.frame.left).toBeGreaterThanOrEqual(-0.5);
    expect(g.frame.left + g.frame.width).toBeLessThanOrEqual(sw + 0.5);
  });

  it('equals the old cover crop when the stage has the before photo aspect', () => {
    const g = ghostFrame({ videoW: 1920, videoH: 1080, stageW: 640, stageH: 480, aspect: 4 / 3 });
    expect(g.source).toEqual(coverCrop(1920, 1080, 4 / 3));
    expect(g.frame).toEqual({ left: 0, top: 0, width: 640, height: 480 });
  });

  it('is null until every size is known', () => {
    expect(ghostFrame({ videoW: 0, videoH: 720, stageW: 300, stageH: 200, aspect: 1 })).toBeNull();
    expect(ghostFrame({ videoW: 1280, videoH: 720, stageW: 0, stageH: 200, aspect: 1 })).toBeNull();
    expect(ghostFrame({ videoW: 1280, videoH: 720, stageW: 300, stageH: 200, aspect: 0 })).toBeNull();
  });
});

describe('deviceOrientation / isPhone / stageMaxHeight', () => {
  it('iOS: screen size stays portrait, the orientation API says landscape', () => {
    const o = deviceOrientation({ screenW: 375, screenH: 812, orientationType: 'landscape-primary' });
    expect(o).toMatchObject({ landscape: true, width: 812, height: 375, shortSide: 375 });
  });

  it('older iOS: window.orientation', () => {
    expect(deviceOrientation({ screenW: 375, screenH: 812, windowOrientation: -90 }).landscape).toBe(true);
    expect(deviceOrientation({ screenW: 375, screenH: 812, windowOrientation: 0 }).landscape).toBe(false);
  });

  it('falls back to the screen shape', () => {
    expect(deviceOrientation({ screenW: 896, screenH: 414 }).landscape).toBe(true);
    expect(deviceOrientation({}).landscape).toBe(false);
  });

  it('phones only: touch and a short side up to 540px', () => {
    expect(isPhone({ coarse: true, shortSide: 320 })).toBe(true);
    expect(isPhone({ coarse: true, shortSide: 414 })).toBe(true);
    expect(isPhone({ coarse: true, shortSide: 820 })).toBe(false); // tablet
    expect(isPhone({ coarse: false, shortSide: 375 })).toBe(false);
  });

  it('leaves room for the shutter on a phone and keeps 520px on desktop', () => {
    expect(stageMaxHeight({ phone: false, landscape: false, screenHeight: 900 })).toBe(DESKTOP_STAGE_MAX_H);
    const portrait = stageMaxHeight({ phone: true, landscape: false, screenHeight: 812 });
    expect(portrait).toBeGreaterThan(375 * 0.75); // a full-width 4:3 ghost still fits on a 375x812 phone
    expect(portrait).toBeLessThan(812 - 56 * 3);
    expect(stageMaxHeight({ phone: true, landscape: false, screenHeight: 568 })).toBe(240);
    const land = stageMaxHeight({ phone: true, landscape: true, screenHeight: 375 });
    expect(land).toBeLessThan(375);
    expect(land).toBeGreaterThanOrEqual(180);
  });
});

describe('nextLocked (haptic hysteresis)', () => {
  it('locks at the threshold and releases only clearly below it', () => {
    expect(nextLocked(false, 0.59, 0.6)).toBe(false);
    expect(nextLocked(false, 0.6, 0.6)).toBe(true);
    expect(nextLocked(true, 0.57, 0.6)).toBe(true); // jitter does not unlock (or buzz again)
    expect(nextLocked(true, 0.54, 0.6)).toBe(false);
    expect(nextLocked(true, NaN, 0.6)).toBe(false);
  });

  it('one lock per approach for a jittery score', () => {
    const scores = [0.4, 0.55, 0.61, 0.58, 0.62, 0.59, 0.6, 0.63];
    let locked = false;
    let buzzes = 0;
    for (const s of scores) {
      const next = nextLocked(locked, s, 0.6);
      if (next && !locked) buzzes += 1;
      locked = next;
    }
    expect(buzzes).toBe(1);
  });
});

describe('chooseUploadSize (downscale size choice)', () => {
  it('caps the long edge at 1600 and never upscales', () => {
    expect(chooseUploadSize({ width: 4032, height: 3024 })).toMatchObject({ width: 1600, height: 1200 });
    expect(chooseUploadSize({ width: 3024, height: 4032 })).toMatchObject({ width: 1200, height: 1600 });
    expect(chooseUploadSize({ width: 1280, height: 960 })).toEqual({ width: 1280, height: 960, scale: 1 });
  });

  it('starts smaller on 2G or with Data Saver; 3G and 4G keep full detail', () => {
    expect(chooseUploadSize({ width: 1600, height: 1200 }, { effectiveType: '2g' }).width).toBe(UPLOAD_EDGE.slow);
    expect(chooseUploadSize({ width: 1600, height: 1200 }, { effectiveType: 'slow-2g' }).width).toBe(UPLOAD_EDGE.slow);
    expect(chooseUploadSize({ width: 1600, height: 1200 }, { saveData: true }).width).toBe(UPLOAD_EDGE.slow);
    expect(chooseUploadSize({ width: 1600, height: 1200 }, { effectiveType: '3g' }).width).toBe(1600);
    expect(chooseUploadSize({ width: 1600, height: 1200 }, { effectiveType: '4g' }).width).toBe(1600);
  });

  it('handles empty sizes', () => {
    expect(chooseUploadSize({ width: 0, height: 0 })).toEqual({ width: 0, height: 0, scale: 1 });
  });

  it('the upload budget is a JPEG well under 350 KB', () => {
    // MAX_BASE64_CHARS bounds the payload; the JPEG it decodes to is 3/4 of that.
    expect(base64Length(350 * 1024)).toBeGreaterThan(MAX_BASE64_CHARS);
    expect((MAX_BASE64_CHARS * 3) / 4).toBeLessThanOrEqual(350 * 1024);
  });
});

describe('isNetworkError', () => {
  it('recognises dropped connections and timeouts, not resolver errors', () => {
    expect(isNetworkError(new Error('Network problem talking to Jira. Check your connection and try again.'))).toBe(true);
    expect(isNetworkError(new Error('Jira took too long to respond. Please try again.'))).toBe(true);
    expect(isNetworkError(new Error('Load failed'))).toBe(true);
    expect(isNetworkError(new Error('You do not have permission to add attachments to this work item.'))).toBe(false);
    expect(isNetworkError(new Error('anything'), false)).toBe(true);
  });
});
