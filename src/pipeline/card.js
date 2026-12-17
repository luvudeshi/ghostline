/**
 * The evidence card: the PNG Ghostline attaches to a work item after a verdict.
 *
 * Layout (1600 px wide, about 900 high; docs/design/DESIGN_SYSTEM.md section 7):
 *   header band in the verdict fill: verdict stamp, work item key + summary, confidence
 *   before | after photos on the Vellum mat, drafted marks (brackets, revision cloud, callout tags)
 *   three answers as a punch list, top reasons, forensic checks
 *   footer: when it was checked, "Verified by Ghostline"
 *
 * Pure JS on jimp: type is Barlow / Barlow Condensed (SIL OFL, inlined in card-fonts.js) drawn
 * with jimp's vector text; if the fonts cannot be loaded the built-in pixel font is used so the
 * evidence is never lost to a typography problem.
 */
import { Jimp, JimpMime, measureText as measureVector } from 'jimp';
import { loadTTF } from 'jimp/load-ttf';
import { BODY_WOFF, STRONG_WOFF, DISPLAY_WOFF } from './card-fonts.js';
import { clampBox, scaleBox, drawText as drawPixelText, measureText as measurePixelText } from './image.js';

// ---------------------------------------------------------------------------
// Tokens (static/shared/ghostline-tokens.css, light mode)
// ---------------------------------------------------------------------------

export const CARD_COLORS = {
  surface: '#ffffff',
  vellum: '#eef3f5',
  graphite: '#22303a',
  textSubtle: '#44535d',
  textSubtlest: '#5e6c75',
  border: '#d5dee3',
  rule: '#d5dee3',
  bluelineInk: '#1e6a86',
  markGhost: '#8fddf5',
  markHalo: 'rgba(8, 12, 16, 0.72)',
  markLabelText: '#0d1418',
};

/** Verdict styling: bold fill, text on fill, text on white, tint, border, on-photo mark. */
export const VERDICT_STYLE = {
  pass: { word: 'Verified', fill: '#0a6b58', onFill: '#ffffff', text: '#0a6b58', bg: '#e5f4ef', border: '#5fb8a2', mark: '#39e0b2', shape: 'circle' },
  fail: { word: 'Not fixed', fill: '#be1e3a', onFill: '#ffffff', text: '#be1e3a', bg: '#fcebee', border: '#e77a8c', mark: '#ff4d6a', shape: 'square' },
  uncertain: { word: 'Needs review', fill: '#f0b53e', onFill: '#22303a', text: '#855800', bg: '#fbf0d6', border: '#d9a43a', mark: '#ffc54d', shape: 'diamond' },
};

const IDLE_STYLE = { text: '#5e6c75', bg: '#f1f4f6' };
const ANSWER_KIND = { yes: 'pass', no: 'fail', uncertain: 'uncertain' };
const ANSWER_WORD = { yes: 'Yes', no: 'No', uncertain: 'Unsure' };

export const FLAG_TEXT = {
  after_identical_to_before: 'Same image as the before photo',
  after_reused_from_other_issue: 'Already used on another work item',
  after_captured_before_ticket: 'Taken before the problem was reported',
  after_captured_before_before: 'Taken before the before photo',
  gps_mismatch: 'Taken in a different place',
  no_exif: 'No camera time or location',
  low_alignment: 'Not lined up with the before photo',
  after_similar_to_other_issue: 'Looks like a photo on another work item',
};

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

/** Geometry of the card; exported so tests can find the photo slots. */
export function cardLayout({ slotW = 744, slotH = 440 } = {}) {
  const M = 40; // outer margin
  const GAP = 32; // between the photo slots
  const HEADER = 136;
  const width = M * 2 + slotW * 2 + GAP;
  const photoTop = HEADER + 32;
  const captionTop = photoTop + slotH + 12;
  const infoTop = captionTop + 30 + 28;
  const INFO = 196;
  const footerTop = infoTop + INFO + 12;
  const height = footerTop + 52;
  return {
    width,
    height,
    margin: M,
    header: { x: 0, y: 0, w: width, h: HEADER },
    slots: [
      { x: M, y: photoTop, w: slotW, h: slotH },
      { x: M + slotW + GAP, y: photoTop, w: slotW, h: slotH },
    ],
    captionTop,
    infoTop,
    footerTop,
  };
}

// ---------------------------------------------------------------------------
// Type
// ---------------------------------------------------------------------------

let fontsPromise = null;

/** Loads the three faces once per runtime. Rejects if the vector fonts are unusable. */
export function loadCardFonts() {
  if (!fontsPromise) {
    fontsPromise = Promise.all([BODY_WOFF, STRONG_WOFF, DISPLAY_WOFF].map((b64) => loadTTF(Buffer.from(b64, 'base64'))))
      .then(([body, strong, display]) => ({ body, strong, display }))
      .catch((err) => {
        fontsPromise = null;
        throw err;
      });
  }
  return fontsPromise;
}

const STYLES = {
  stamp: { face: 'display', size: 54 },
  confidence: { face: 'display', size: 54 },
  key: { face: 'strong', size: 26 },
  summary: { face: 'body', size: 26 },
  heading: { face: 'display', size: 26 },
  body: { face: 'body', size: 22, line: 30 },
  strong: { face: 'strong', size: 22 },
  caption: { face: 'strong', size: 20 },
  captionMeta: { face: 'body', size: 20 },
  small: { face: 'body', size: 19 },
  sub: { face: 'body', size: 21 },
  tag: { face: 'strong', size: 20 },
};

/** Text drawing on top of the vector fonts, or the pixel font when they are unavailable. */
function typesetter(image, fonts) {
  const vector = Boolean(fonts);
  const style = (s) => (typeof s === 'string' ? STYLES[s] : s);
  const pixelScale = (st) => Math.max(1, Math.round(st.size / 9));
  const width = (text, s) => {
    const st = style(s);
    const t = String(text ?? '');
    if (!t) return 0;
    return vector ? measureVector(fonts[st.face], t, { size: st.size }) : measurePixelText(t.replace(/…/g, '...'), pixelScale(st));
  };
  const draw = (text, x, y, s, color) => {
    const st = style(s);
    const t = String(text ?? '');
    if (!t) return;
    if (vector) {
      image.print({ font: fonts[st.face], size: st.size, x: Math.round(x), y: Math.round(y), text: t, color });
    } else {
      const sc = pixelScale(st);
      drawPixelText(image.bitmap, t.replace(/…/g, '...').toUpperCase(), x, y + Math.max(0, (st.size - 7 * sc) / 2), { scale: sc, color: hexToRgba(color) });
    }
  };
  /** Longest prefix (with an ellipsis) that fits `max` px. */
  const fit = (text, max, s) => {
    const t = String(text ?? '').replace(/\s+/g, ' ').trim();
    if (width(t, s) <= max) return t;
    let lo = 0;
    let hi = t.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (width(`${t.slice(0, mid).trimEnd()}…`, s) <= max) lo = mid;
      else hi = mid - 1;
    }
    return lo ? `${t.slice(0, lo).trimEnd()}…` : '';
  };
  /** Greedy word wrap into at most `maxLines` lines; the last line is ellipsised. */
  const wrap = (text, max, s, maxLines = 3) => {
    const words = String(text ?? '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
    const lines = [];
    let cur = '';
    for (let i = 0; i < words.length; i++) {
      const next = cur ? `${cur} ${words[i]}` : words[i];
      if (width(next, s) <= max || !cur) {
        cur = next;
        continue;
      }
      lines.push(cur);
      cur = words[i];
      if (lines.length === maxLines) {
        cur = null;
        lines[maxLines - 1] = fit(`${lines[maxLines - 1]} ${words.slice(i).join(' ')}`, max, s);
        if (!lines[maxLines - 1].endsWith('…')) lines[maxLines - 1] = fit(`${lines[maxLines - 1]}…`, max, s);
        break;
      }
    }
    if (cur) lines.push(width(cur, s) <= max ? cur : fit(cur, max, s));
    return lines;
  };
  return { vector, width, draw, fit, wrap };
}

function hexToRgba(color) {
  const m = /^#([0-9a-f]{6})$/i.exec(String(color));
  if (!m) return [34, 48, 58, 255];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 255];
}

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

const line = (img, d, stroke, strokeWidth, extra = {}) => img.drawPath({ path: d, stroke, strokeWidth, cap: 'butt', join: 'miter', ...extra });

/** Stroke drawn twice: a dark halo, then the colour (marks sit on arbitrary pixels). */
function haloStroke(img, d, color, w = 4, extra = {}) {
  line(img, d, CARD_COLORS.markHalo, w + 4, extra);
  line(img, d, color, w, extra);
}

function bracketsPath({ x1, y1, x2, y2 }, arm) {
  return [
    `M ${x1} ${y1 + arm} L ${x1} ${y1} L ${x1 + arm} ${y1}`,
    `M ${x2 - arm} ${y1} L ${x2} ${y1} L ${x2} ${y1 + arm}`,
    `M ${x2} ${y2 - arm} L ${x2} ${y2} L ${x2 - arm} ${y2}`,
    `M ${x1 + arm} ${y2} L ${x1} ${y2} L ${x1} ${y2 - arm}`,
  ].join(' ');
}

/** Dashed outline of a rectangle as one path of short segments. */
function dashedRectPath({ x1, y1, x2, y2 }, dash = 10, gap = 8) {
  const segs = [];
  const edge = (ax, ay, bx, by) => {
    const len = Math.hypot(bx - ax, by - ay);
    for (let t = 0; t < len; t += dash + gap) {
      const e = Math.min(len, t + dash);
      segs.push(`M ${ax + ((bx - ax) * t) / len} ${ay + ((by - ay) * t) / len} L ${ax + ((bx - ax) * e) / len} ${ay + ((by - ay) * e) / len}`);
    }
  };
  edge(x1, y1, x2, y1);
  edge(x2, y1, x2, y2);
  edge(x2, y2, x1, y2);
  edge(x1, y2, x1, y1);
  return segs.join(' ');
}

/** Revision cloud: scallops bulging outward, walked clockwise. */
function cloudPath({ x1, y1, x2, y2 }, target = 16) {
  const parts = [`M ${x1} ${y1}`];
  const edge = (ax, ay, bx, by) => {
    const len = Math.hypot(bx - ax, by - ay);
    const n = Math.max(2, Math.round(len / (target * 2)));
    const r = (len / n / 2) * 1.15;
    for (let i = 1; i <= n; i++) parts.push(`A ${r} ${r} 0 0 1 ${ax + ((bx - ax) * i) / n} ${ay + ((by - ay) * i) / n}`);
  };
  edge(x1, y1, x2, y1);
  edge(x2, y1, x2, y2);
  edge(x2, y2, x1, y2);
  edge(x1, y2, x1, y1);
  return parts.join(' ');
}

/** Verdict glyph: circle + check, square + cross, diamond + question mark. */
function glyph(img, T, kind, cx, cy, size, { stroke, fill, strokeWidth = Math.max(2, size / 12) }) {
  const r = size / 2;
  const sw = strokeWidth;
  if (kind === 'pass') {
    img.drawEllipse({ cx, cy, rx: r - sw / 2, ry: r - sw / 2, fill, stroke, strokeWidth: sw });
    line(img, `M ${cx - r * 0.42} ${cy + r * 0.02} L ${cx - r * 0.1} ${cy + r * 0.34} L ${cx + r * 0.44} ${cy - r * 0.3}`, stroke, sw * 1.1, { join: 'miter', cap: 'square' });
  } else if (kind === 'idle') {
    img.drawEllipse({ cx, cy, rx: r - sw / 2, ry: r - sw / 2, fill, stroke, strokeWidth: sw });
    line(img, `M ${cx - r * 0.38} ${cy} L ${cx + r * 0.38} ${cy}`, stroke, sw * 1.1);
  } else if (kind === 'fail') {
    const h = r - sw / 2;
    img.drawRect({ x: cx - h, y: cy - h, w: 2 * h, h: 2 * h, fill, stroke, strokeWidth: sw });
    const k = r * 0.36;
    line(img, `M ${cx - k} ${cy - k} L ${cx + k} ${cy + k} M ${cx + k} ${cy - k} L ${cx - k} ${cy + k}`, stroke, sw * 1.1, { cap: 'square' });
  } else {
    const h = r * 1.02;
    img.drawPolygon({ points: [{ x: cx, y: cy - h }, { x: cx + h, y: cy }, { x: cx, y: cy + h }, { x: cx - h, y: cy }], fill, stroke, strokeWidth: sw });
    const st = { face: 'strong', size: Math.round(size * 0.62) };
    T.draw('?', cx - T.width('?', st) / 2, cy - st.size * 0.62, st, stroke);
  }
}

// ---------------------------------------------------------------------------
// Marks on a photo (card coordinates)
// ---------------------------------------------------------------------------

function markKind(item, side) {
  if (item.kind) return item.kind;
  if (side === 'before') return 'reported';
  const c = String(item.color ?? '').toLowerCase();
  if (c === 'green' || c === 'pass') return 'pass';
  if (c === 'red' || c === 'fail') return 'fail';
  return 'uncertain';
}

const sentence = (s) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t ? t[0].toUpperCase() + t.slice(1) : t;
};

function drawMark(img, T, b, kind, label, clip) {
  const short = Math.min(b.x2 - b.x1, b.y2 - b.y1);
  const arm = Math.max(18, Math.min(52, Math.round(short * 0.2)));
  const color = kind === 'reported' ? CARD_COLORS.markGhost : VERDICT_STYLE[kind]?.mark ?? VERDICT_STYLE.uncertain.mark;

  if (kind === 'reported') {
    line(img, dashedRectPath(b), CARD_COLORS.markHalo, 4);
    line(img, dashedRectPath(b), color, 2);
    haloStroke(img, bracketsPath(b, arm), color, 4, { cap: 'square' });
  } else if (kind === 'uncertain') {
    haloStroke(img, cloudPath(b, Math.max(9, Math.min(16, short / 9))), color, 3.5, { join: 'round', cap: 'round' });
  } else {
    haloStroke(img, bracketsPath(b, arm), color, 4, { cap: 'square' });
  }

  // Callout tag above the region (below it, or inside its top-left corner, when there is no room).
  const text = sentence(label);
  if (!text) return;
  const prefix = kind === 'pass' ? 'check' : kind === 'uncertain' ? 'question' : null;
  const icon = prefix === 'check' ? 20 : prefix ? 9 : 0;
  const padX = 10;
  const tagH = 34;
  const tagText = T.fit(text, Math.min(320, clip.x2 - clip.x1 - 2 * padX - icon - 12), 'tag');
  const tagW = Math.round(T.width(tagText, 'tag') + 2 * padX + (icon ? icon + 6 : 0));
  const lift = 18; // leader length
  let tx = Math.max(clip.x1 + 6, Math.min(b.x1, clip.x2 - tagW - 6));
  let ty;
  let leader = null;
  if (b.y1 - lift - tagH >= clip.y1 + 6) {
    ty = b.y1 - lift - tagH;
    leader = [b.x1 + 2, b.y1 - 4, b.x1 + 2, ty + tagH];
  } else if (b.y2 + lift + tagH <= clip.y2 - 6) {
    ty = b.y2 + lift;
    leader = [b.x1 + 2, b.y2 + 4, b.x1 + 2, ty];
  } else {
    tx = Math.min(b.x1 + 10, clip.x2 - tagW - 6);
    ty = Math.min(b.y1 + 10, clip.y2 - tagH - 6);
  }
  if (leader && leader[0] >= tx && leader[0] <= tx + tagW) {
    const [ax, ay, bx, by] = leader;
    haloStroke(img, `M ${ax} ${ay} L ${bx} ${by}`, color, 2);
  }
  img.drawRect({ x: tx - 2, y: ty - 2, w: tagW + 4, h: tagH + 4, fill: CARD_COLORS.markHalo, radius: 5 });
  img.drawRect({ x: tx, y: ty, w: tagW, h: tagH, fill: color, radius: 3 });
  let textX = tx + padX;
  if (prefix === 'check') {
    line(img, `M ${textX + 1} ${ty + 17} L ${textX + 7} ${ty + 23} L ${textX + 18} ${ty + 11}`, CARD_COLORS.markLabelText, 3, { cap: 'square' });
    textX += icon + 6;
  } else if (prefix === 'question') {
    T.draw('?', textX, ty + 5, 'tag', CARD_COLORS.markLabelText);
    textX += icon + 6;
  }
  T.draw(tagText, textX, ty + 5, 'tag', CARD_COLORS.markLabelText);
}

/** Shrinks a mark box so `pad` px of stroke/halo stays inside `photo`; keeps at least 8 px. */
export function insetToPhoto(b, photo, pad) {
  const axis = (lo, hi, min, max) => {
    let a = Math.max(lo, min + pad);
    let z = Math.min(hi, max - pad);
    if (z - a < 8) {
      const mid = Math.min(Math.max((lo + hi) / 2, min + 4), max - 4);
      a = Math.max(min, mid - 4);
      z = Math.min(max, mid + 4);
    }
    return [a, z];
  };
  const [x1, x2] = axis(b.x1, b.x2, photo.x1, photo.x2);
  const [y1, y2] = axis(b.y1, b.y2, photo.y1, photo.y2);
  return { x1, y1, x2, y2 };
}

/**
 * Fits reasons into the "Why" column: each reason wrapped to 3 lines (2 when there are three or
 * more), `gap` px between reasons. When they do not all fit, the last line is kept for an
 * "and N more" note and the last reason that fits is shortened to the lines left (pure).
 * @returns {{drawn:string[][], more:number}}
 */
export function planReasons(why, { width, avail, lineH, gap, wrap }) {
  const cap = why.length >= 3 ? 2 : 3;
  const wrapped = why.map((r) => wrap(sentence(r), width, cap));
  const cost = (ls) => ls.reduce((h, l, i) => h + l.length * lineH + (i ? gap : 0), 0);
  if (cost(wrapped) <= avail) return { drawn: wrapped, more: 0 };
  const room = avail - lineH; // the note's line
  const drawn = [];
  for (let i = 0; i < wrapped.length; i++) {
    const left = Math.floor((room - cost(drawn) - (drawn.length ? gap : 0)) / lineH);
    if (left < 1) break;
    drawn.push(wrapped[i].length <= left ? wrapped[i] : wrap(sentence(why[i]), width, left));
  }
  return { drawn, more: why.length - drawn.length };
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * "17 Dec 2026, 10:42 UTC" (null for missing / invalid input). With `zoned: false` the value is an
 * EXIF wall-clock time with no offset tag (exif.js stores it as if it were UTC), so it is shown as
 * "17 Dec 2026, 09:30 (camera time)" rather than claiming a time zone it does not have.
 */
export function formatWhen(value, { zoned = true } = {}) {
  if (value == null || value === '') return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${hh}:${mm} ${zoned === false ? '(camera time)' : 'UTC'}`;
}

/** "claude-opus-5-5" -> "Claude Opus 5.5" (anything else is shown as given). */
export function modelName(id) {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:$|-)/i.exec(String(id));
  if (!m) return String(id);
  return `Claude ${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ''}`;
}

function normalizeAnswer(a) {
  if (a === undefined || a === null || a === '') return null; // not recorded
  const s = String(a).toLowerCase();
  return s === 'yes' || s === 'no' ? s : 'uncertain';
}

function flagLine(f) {
  const code = String(f.code);
  return {
    hard: Boolean(f.hard),
    text: FLAG_TEXT[code] ?? sentence(code.replace(/_/g, ' ')),
    detail: f.detail ? String(f.detail) : '',
  };
}

// ---------------------------------------------------------------------------
// Card
// ---------------------------------------------------------------------------

/**
 * Renders the evidence card from two decoded jimp images.
 * @param {object} o
 * @param {import('jimp').JimpInstance} o.beforeImg
 * @param {import('jimp').JimpInstance} o.afterImg
 * @param {Array} o.beforeBoxes  [{box, color?, label?, kind?}] in `beforeSize` space (or decoded space)
 * @param {Array} o.afterBoxes
 * @param {object} o.verdict     Verdict (contracts.js); answers / reasons / flags / createdAt default to it
 * @param {'pass'|'fail'|'uncertain'} o.kind
 * @param {boolean} [o.beforeZoned=true] false when `beforeAt` is an EXIF time with no offset tag
 * @param {boolean} [o.afterZoned=true]  same for `afterAt`
 * @param {boolean} [o.vectorText=true]  false forces the pixel-font fallback (tests)
 *
 * Note: effects.js only attaches cards for PASS and FAIL (planEffects: evidence:false for
 * UNCERTAIN), so the 'uncertain' card is produced by tools and tests, not posted to Jira.
 */
export async function renderEvidenceCard({
  beforeImg,
  afterImg,
  beforeBoxes = [],
  afterBoxes = [],
  beforeSize = null,
  afterSize = null,
  verdict = {},
  kind = 'uncertain',
  issueKey = null,
  summary = null,
  answers = null,
  reasons = null,
  flags = null,
  createdAt = null,
  beforeAt = null,
  afterAt = null,
  beforeZoned = true,
  afterZoned = true,
  slotW = 744,
  slotH = 440,
  vectorText = true,
}) {
  let fonts = null;
  if (vectorText) {
    try {
      fonts = await loadCardFonts();
    } catch (err) {
      console.warn(`[ghostline] evidence card fonts unavailable, using the pixel font: ${err?.message ?? err}`);
    }
  }
  const L = cardLayout({ slotW, slotH });
  const V = VERDICT_STYLE[kind] ?? VERDICT_STYLE.uncertain;
  const card = new Jimp({ width: L.width, height: L.height, color: 0xffffffff });
  const T = typesetter(card, fonts);
  const M = L.margin;
  const C = CARD_COLORS;

  // ---- Header band: stamp | key + summary | confidence ---------------------------------------
  const H = L.header;
  card.drawRect({ x: 0, y: 0, w: L.width, h: H.h, fill: V.fill });
  const stampH = 76;
  const stampY = Math.round((H.h - stampH) / 2);
  const word = V.word;
  const glyphSize = 40;
  const stampW = Math.round(28 + 14 + glyphSize + 16 + T.width(word, 'stamp') + 28);
  // Tag outline with clipped left corners and a punched eyelet: the inspection tag stamp.
  const sx = M;
  const notch = 16;
  const tagPath = `M ${sx + notch} ${stampY} L ${sx + stampW} ${stampY} L ${sx + stampW} ${stampY + stampH} L ${sx + notch} ${stampY + stampH} L ${sx} ${stampY + stampH - notch} L ${sx} ${stampY + notch} Z`;
  card.drawPath({ path: tagPath, stroke: V.onFill, strokeWidth: 3, join: 'miter' });
  card.drawEllipse({ cx: sx + 20, cy: stampY + stampH / 2, rx: 6, ry: 6, stroke: V.onFill, strokeWidth: 3 });
  glyph(card, T, kind, sx + 42 + glyphSize / 2, stampY + stampH / 2, glyphSize, { stroke: V.onFill, fill: V.fill, strokeWidth: 3.5 });
  T.draw(word, sx + 42 + glyphSize + 16, stampY + stampH / 2 - 33, 'stamp', V.onFill);

  // Confidence (right).
  const confValue = Number(verdict?.confidence);
  const hasConf = verdict?.confidence !== null && verdict?.confidence !== undefined && Number.isFinite(confValue);
  let confX = L.width - M;
  if (hasConf) {
    const confText = `${Math.round(Math.max(0, Math.min(100, confValue)))}%`;
    confX -= Math.max(T.width(confText, 'confidence'), T.width('Confidence', 'small'));
    T.draw('Confidence', L.width - M - T.width('Confidence', 'small'), 26, 'small', V.onFill);
    T.draw(confText, L.width - M - T.width(confText, 'confidence'), 46, 'confidence', V.onFill);
  }

  // Work item key + summary (middle).
  const midX = sx + stampW + 36;
  const midW = confX - 48 - midX;
  const key = issueKey ? String(issueKey) : null;
  const title = sentence(summary || verdict?.defectLabel || '');
  const subtitle = { pass: 'Proof-of-fix check passed. Done is unlocked.', fail: 'Done is blocked until a new after photo is verified.', uncertain: 'Done stays blocked until a reviewer decides.' }[kind];
  if (key || title) {
    const keyW = key ? T.width(key, 'key') + 14 : 0;
    if (key) T.draw(key, midX, 30, 'key', V.onFill);
    if (title) {
      const lines = T.wrap(title, midW - keyW, 'summary', 1);
      T.draw(lines[0], midX + keyW, 30, 'summary', V.onFill);
    }
    T.draw(T.fit(subtitle, midW, 'sub'), midX, 74, 'sub', V.onFill);
  } else {
    T.draw(subtitle, midX, 52, 'key', V.onFill);
  }

  // ---- Photos ----------------------------------------------------------------------------------
  const sides = [
    { side: 'before', img: beforeImg, boxes: beforeBoxes, space: beforeSize, rule: C.bluelineInk, label: 'Before', when: formatWhen(beforeAt, { zoned: beforeZoned }) },
    { side: 'after', img: afterImg, boxes: afterBoxes, space: afterSize, rule: V.fill, label: 'After', when: formatWhen(afterAt, { zoned: afterZoned }) },
  ];
  const legends = [];
  sides.forEach(({ side, img, boxes, space, rule, label, when }, i) => {
    const s = L.slots[i];
    card.drawRect({ x: s.x, y: s.y, w: s.w, h: s.h, fill: C.vellum });
    const orig = { width: img.bitmap.width, height: img.bitmap.height };
    const scale = Math.min(s.w / orig.width, s.h / orig.height);
    const pw = Math.max(1, Math.round(orig.width * scale));
    const ph = Math.max(1, Math.round(orig.height * scale));
    if (pw !== orig.width || ph !== orig.height) img.resize({ w: pw, h: ph });
    const ox = s.x + Math.floor((s.w - pw) / 2);
    const oy = s.y + Math.floor((s.h - ph) / 2);
    card.composite(img, ox, oy);
    // Top rule: blueline ink on the before photo, verdict colour on the after photo.
    card.drawRect({ x: s.x, y: s.y, w: s.w, h: 4, fill: rule });

    const from = space?.width && space?.height ? space : orig;
    const shown = { width: pw, height: ph };
    const clip = { x1: s.x, y1: s.y + 4, x2: s.x + s.w, y2: s.y + s.h };
    const kinds = new Set();
    for (const item of boxes ?? []) {
      if (!item) continue;
      const local = clampBox(scaleBox(item.box ?? item, from, shown), pw, ph);
      if (!local) continue;
      const k = markKind(item, side);
      // Keep the stroke, its halo and (for the cloud) the outward scallops inside the photo, so a
      // box touching the image edge does not spill over the top rule, the mat or the caption.
      const b = insetToPhoto({ x1: local.x1 + ox, y1: local.y1 + oy, x2: local.x2 + ox, y2: local.y2 + oy }, { x1: ox, y1: Math.max(oy, s.y + 4), x2: ox + pw, y2: oy + ph }, k === 'uncertain' ? 14 : 4); // below the top rule
      kinds.add(k);
      drawMark(card, T, b, k, item.label, clip);
    }

    // Caption below the photo: role word, when; legend for the marks on the right.
    const cy = L.captionTop;
    T.draw(label, s.x, cy, 'caption', C.graphite);
    if (when) T.draw(when, s.x + T.width(label, 'caption') + 10, cy, 'captionMeta', C.textSubtlest);
    legends.push({ s, kinds });
  });
  for (const { s, kinds } of legends) {
    const items = [...kinds].map((k) => ({
      k,
      text: { reported: 'Reported problem', pass: 'Fixed', fail: 'Still visible', uncertain: 'Unsure' }[k],
      color: k === 'reported' ? C.markGhost : VERDICT_STYLE[k].mark,
    }));
    let lx = s.x + s.w;
    for (const it of items.reverse()) {
      const tw = T.width(it.text, 'captionMeta');
      lx -= tw;
      T.draw(it.text, lx, L.captionTop, 'captionMeta', C.textSubtle);
      lx -= 30;
      const y = L.captionTop + 3;
      const sw = { x1: lx - 4, y1: y, x2: lx + 20, y2: y + 18 };
      if (it.k === 'uncertain') haloStroke(card, cloudPath(sw, 4), it.color, 2, { join: 'round' });
      else haloStroke(card, bracketsPath(sw, 6), it.color, 2.5, { cap: 'square' });
      lx -= 28;
    }
  }

  // ---- Information: answers | reasons | forensic checks ----------------------------------------
  const top = L.infoTop;
  card.drawRect({ x: M, y: top - 20, w: L.width - 2 * M, h: 1, fill: C.rule });
  const colGap = 48;
  const col1 = { x: M, w: 380 };
  const col3 = { w: 420 };
  col3.x = L.width - M - col3.w;
  const col2 = { x: col1.x + col1.w + colGap, w: col3.x - colGap - (col1.x + col1.w + colGap) };
  [col1, col2, col3].forEach((c, i) => {
    if (i) card.drawRect({ x: c.x - colGap / 2, y: top, w: 1, h: 176, fill: C.rule });
  });

  // Answers (punch list).
  const a = answers ?? {};
  const rows = [
    ['Same place', a.samePlace ?? verdict?.samePlace],
    ['Fixed', a.defectResolved ?? a.fixed ?? verdict?.defectResolved],
    ['Matches claim', a.claimSupported ?? a.matchesClaim ?? verdict?.claimSupported],
  ];
  T.draw('Checks', col1.x, top, 'heading', C.graphite);
  rows.forEach(([q, raw], i) => {
    const ans = normalizeAnswer(raw);
    const k = ans ? ANSWER_KIND[ans] : 'idle';
    const st = VERDICT_STYLE[k] ?? IDLE_STYLE;
    const ry = top + 44 + i * 44;
    glyph(card, T, k, col1.x + 12, ry + 15, 24, { stroke: st.text, fill: st.bg, strokeWidth: 2.25 });
    T.draw(q, col1.x + 38, ry + 1, 'body', C.graphite);
    const w = ans ? ANSWER_WORD[ans] : 'Not recorded';
    T.draw(w, col1.x + col1.w - T.width(w, 'strong'), ry + 1, 'strong', st.text);
    if (i < rows.length - 1) card.drawRect({ x: col1.x, y: ry + 37, w: col1.w, h: 1, fill: C.rule });
  });

  // Why (top reasons, wrapped). Reasons that do not fit are counted, never silently dropped.
  const why = (reasons ?? verdict?.reasons ?? []).filter(Boolean).map(String);
  T.draw('Why', col2.x, top, 'heading', C.graphite);
  let wy = top + 44;
  const LH = STYLES.body.line;
  if (!why.length) T.draw('No reasons were recorded.', col2.x, wy, 'body', C.textSubtlest);
  const whyPlan = planReasons(why, { width: col2.w - 22, avail: 5 * LH + 6, lineH: LH, gap: 8, wrap: (t, w, n) => T.wrap(t, w, 'body', n) });
  for (const lines of whyPlan.drawn) {
    card.drawRect({ x: col2.x + 2, y: wy + 12, w: 7, h: 7, fill: V.text });
    lines.forEach((ln, j) => T.draw(ln, col2.x + 22, wy + j * LH, 'body', C.graphite));
    wy += lines.length * LH + 8;
  }
  if (whyPlan.more) T.draw(`and ${whyPlan.more} more in the comment`, col2.x + 22, wy, 'small', C.textSubtlest);

  // Forensic checks.
  const rawFlags = flags ?? verdict?.flags;
  const fl = (Array.isArray(rawFlags) ? rawFlags : []).filter((f) => f && f.code).map(flagLine).sort((x, y) => Number(y.hard) - Number(x.hard));
  T.draw('Forensic checks', col3.x, top, 'heading', C.graphite);
  if (!Array.isArray(rawFlags)) {
    glyph(card, T, 'idle', col3.x + 12, top + 59, 24, { stroke: IDLE_STYLE.text, fill: IDLE_STYLE.bg, strokeWidth: 2.25 });
    T.draw('Not recorded for this check', col3.x + 38, top + 45, 'body', C.textSubtle);
  } else if (!fl.length) {
    glyph(card, T, 'pass', col3.x + 12, top + 59, 24, { stroke: VERDICT_STYLE.pass.text, fill: VERDICT_STYLE.pass.bg, strokeWidth: 2.25 });
    T.draw('No problems with the photos', col3.x + 38, top + 45, 'body', C.graphite);
    T.wrap('Times, places and image fingerprints all match', col3.w - 38, 'small', 2).forEach((ln, j) => T.draw(ln, col3.x + 38, top + 74 + j * 25, 'small', C.textSubtlest));
  } else {
    let fy = top + 44;
    const shown = fl.slice(0, 3);
    for (const f of shown) {
      const k = f.hard ? 'fail' : 'uncertain';
      const st = VERDICT_STYLE[k];
      glyph(card, T, k, col3.x + 12, fy + 15, 24, { stroke: st.text, fill: st.bg, strokeWidth: 2.25 });
      const lines = T.wrap(f.text, col3.w - 38, 'body', shown.length > 2 ? 1 : 2);
      lines.forEach((ln, j) => T.draw(ln, col3.x + 38, fy + j * LH, 'body', C.graphite));
      fy += lines.length * LH;
      if (f.detail && shown.length <= 2) {
        const detail = T.wrap(f.detail, col3.w - 38, 'small', shown.length === 1 ? 2 : 1);
        detail.forEach((ln, j) => T.draw(ln, col3.x + 38, fy + 2 + j * 25, 'small', C.textSubtlest));
        fy += detail.length * 25 + 3;
      }
      fy += 10;
    }
    if (fl.length > shown.length) T.draw(`and ${fl.length - shown.length} more in the comment`, col3.x + 38, fy, 'small', C.textSubtlest);
  }

  // ---- Footer ----------------------------------------------------------------------------------
  const fy = L.footerTop;
  card.drawRect({ x: 0, y: fy, w: L.width, h: L.height - fy, fill: C.vellum });
  card.drawRect({ x: 0, y: fy, w: L.width, h: 1, fill: C.border });
  const when = formatWhen(createdAt ?? verdict?.createdAt) ?? formatWhen(new Date().toISOString());
  const model = verdict?.model && verdict.model !== 'none' ? `, ${modelName(verdict.model)}` : '';
  T.draw(T.fit(`Checked ${when}${model}`, L.width / 2, 'small'), M, fy + 16, 'small', C.textSubtle);
  const brand = kind === 'pass' ? 'Verified by Ghostline' : 'Checked by Ghostline';
  const bw = T.width(brand, 'caption');
  const bx = L.width - M - bw;
  T.draw(brand, bx, fy + 15, 'caption', C.graphite);
  // Ghost glyph: two offset frames, the back one in blueline.
  card.drawRect({ x: bx - 34, y: fy + 17, w: 18, h: 14, stroke: C.markGhost, strokeWidth: 2 });
  card.drawRect({ x: bx - 28, y: fy + 22, w: 18, h: 14, stroke: C.graphite, strokeWidth: 2 });

  // Hairline frame so the white body does not bleed into Jira's white page.
  card.drawRect({ x: 0, y: 0, w: L.width, h: L.height, stroke: C.border, strokeWidth: 1, strokeAlign: 'inside' });

  return card.getBuffer(JimpMime.png);
}
