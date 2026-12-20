/**
 * Pure helpers for capturing on a phone (no DOM; unit-tested in test/ui-panel.mobileCapture.test.js).
 *
 * The capture stage shows the live camera edge to edge and letterboxes the ghost inside it: a phone held
 * upright streams a tall portrait frame while most before photos are landscape, so the ghost frame is the
 * largest box of the before photo's aspect that fits inside the visible video. The same rectangle, mapped
 * back to video pixels, is what gets scored and snapped, so "Lined up" means what the technician sees.
 */

/** Visible box ratio limits: never taller than 3:4 portrait, so the shutter and meter stay on screen. */
export const MIN_STAGE_ASPECT = 3 / 4;

/**
 * Size of the camera stage.
 * Full available width, as tall as the video (or the ghost, whichever is taller) needs up to `maxHeight`,
 * and never taller than 3:4. Never wider than the wider of the video and the ghost at that height (a
 * landscape phone would otherwise get a thin, over-cropped band).
 * @param {{availWidth:number, maxHeight:number, videoAspect?:number|null, ghostAspect:number}} p
 * @returns {{width:number, height:number}}
 */
export function stageBox({ availWidth, maxHeight, videoAspect, ghostAspect }) {
  const ga = ghostAspect > 0 ? ghostAspect : 4 / 3;
  const va = videoAspect > 0 ? videoAspect : ga;
  const W = Math.max(0, availWidth || 0);
  const H = maxHeight > 0 ? maxHeight : Infinity;
  if (!W) return { width: 0, height: 0 };
  const width = Math.min(W, H * Math.max(va, ga, MIN_STAGE_ASPECT));
  // Tall enough for the full-width ghost frame (cropping the camera's sides if needed), or for the whole
  // camera frame when that is taller (context above and below a letterboxed ghost), within the limits.
  const height = Math.min(width / Math.max(Math.min(va, ga), MIN_STAGE_ASPECT), H);
  return { width: Math.round(width), height: Math.round(height) };
}

/**
 * Where the ghost sits on the stage, and which video pixels that is.
 * The video is drawn with `object-fit: cover` into the stage; the ghost frame is the largest box of
 * `aspect` centered inside the visible part of the video (letterboxed or pillarboxed).
 * @param {{videoW:number, videoH:number, stageW:number, stageH:number, aspect:number}} p
 * @returns {{frame:{left:number, top:number, width:number, height:number}, source:{sx:number, sy:number, sw:number, sh:number}} | null}
 *   frame in stage CSS pixels, source in video pixels. Null until every size is known.
 */
export function ghostFrame({ videoW, videoH, stageW, stageH, aspect }) {
  if (!(videoW > 0 && videoH > 0 && stageW > 0 && stageH > 0 && aspect > 0)) return null;
  const scale = Math.max(stageW / videoW, stageH / videoH); // object-fit: cover
  const visW = stageW / scale;
  const visH = stageH / scale;
  // Largest `aspect` box inside the visible region (contain).
  let sw = visW;
  let sh = visW / aspect;
  if (sh > visH) {
    sh = visH;
    sw = visH * aspect;
  }
  const sx = (videoW - sw) / 2;
  const sy = (videoH - sh) / 2;
  const fw = sw * scale;
  const fh = sh * scale;
  return {
    frame: { left: (stageW - fw) / 2, top: (stageH - fh) / 2, width: fw, height: fh },
    source: { sx: Math.round(sx), sy: Math.round(sy), sw: Math.round(sw), sh: Math.round(sh) },
  };
}

/**
 * Device orientation from the *screen*, not the iframe: the Jira issue panel iframe grows with its content,
 * so its own viewport (and the CSS orientation media query) says nothing about how the phone is held.
 * iOS keeps screen.width/height in portrait terms whatever the rotation, so prefer the orientation APIs.
 * @param {{screenW?:number, screenH?:number, orientationType?:string|null, windowOrientation?:number|null}} p
 */
export function deviceOrientation({ screenW = 0, screenH = 0, orientationType = null, windowOrientation = null } = {}) {
  let landscape;
  if (typeof orientationType === 'string' && orientationType) landscape = orientationType.startsWith('landscape');
  else if (Number.isFinite(windowOrientation)) landscape = Math.abs(windowOrientation) === 90;
  else landscape = screenW > screenH;
  const shortSide = Math.min(screenW, screenH) || 0;
  const longSide = Math.max(screenW, screenH) || 0;
  return { landscape, shortSide, longSide, width: landscape ? longSide : shortSide, height: landscape ? shortSide : longSide };
}

/** A phone: touch-first pointer and a short screen side of a phone (tablets keep the desktop layout). */
export function isPhone({ coarse, shortSide }) {
  return Boolean(coarse) && shortSide > 0 && shortSide <= 540;
}

/** Room the browser chrome, Jira's header and the capture title take from the screen height. */
const CHROME_PORTRAIT = 150;
const CHROME_LANDSCAPE = 92;
/**
 * Below the stage on a portrait phone: the ghost controls (docked under the stage on a phone, so they never
 * cover the bottom of the ghost frame), the meter, the shutter and the secondary row.
 */
const BELOW_STAGE_PORTRAIT = 276;
/** Desktop: the stage keeps the old 520px ceiling. */
export const DESKTOP_STAGE_MAX_H = 520;

/**
 * Tallest the camera stage may be so the shutter stays on screen without scrolling.
 * @param {{phone:boolean, landscape:boolean, screenHeight:number}} p  screenHeight in the current orientation
 */
export function stageMaxHeight({ phone, landscape, screenHeight }) {
  if (!phone || !(screenHeight > 0)) return DESKTOP_STAGE_MAX_H;
  if (landscape) return Math.max(180, Math.round(screenHeight - CHROME_LANDSCAPE));
  return Math.max(240, Math.round(screenHeight - CHROME_PORTRAIT - BELOW_STAGE_PORTRAIT));
}

/**
 * "Lined up" with hysteresis, so a score hovering on the threshold doesn't flicker (or buzz the phone).
 * @returns {boolean} the new locked state
 */
export function nextLocked(wasLocked, score, threshold, release = 0.05) {
  if (!Number.isFinite(score)) return false;
  return wasLocked ? score >= threshold - release : score >= threshold;
}

/** Slow links start the JPEG search smaller: fewer bytes on 2G or Data Saver, same detail on 3G and up. */
export const UPLOAD_EDGE = { default: 1600, slow: 1280 };

/**
 * Longest edge to encode the after photo at (never upscales).
 * @param {{width:number, height:number}} size  the frozen photo
 * @param {{effectiveType?:string, saveData?:boolean}|null} [connection] navigator.connection, when present
 * @returns {{width:number, height:number, scale:number}}
 */
export function chooseUploadSize({ width, height }, connection = null) {
  const slow = Boolean(connection?.saveData) || /(^|-)2g$/.test(String(connection?.effectiveType || ''));
  const maxEdge = slow ? UPLOAD_EDGE.slow : UPLOAD_EDGE.default;
  const long = Math.max(width || 0, height || 0);
  if (!long) return { width: 0, height: 0, scale: 1 };
  const scale = Math.min(1, maxEdge / long);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), scale };
}

/** Upload failures worth an automatic "wait for the network" rather than a plain error. */
export function isNetworkError(err, online = true) {
  if (!online) return true;
  const m = String(err?.message || err || '');
  return /network|failed to fetch|load failed|timed? ?out|timeout|took too long|offline|connection/i.test(m);
}
