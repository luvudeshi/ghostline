/**
 * The evidence card: the PNG Ghostline attaches to a work item after a verdict.
 *
 * Blueline v2 (docs/design/BLUELINE_V2.md). The card is a drawing sheet, about 2x CSS scale:
 *   title line: work item key (the drawing number) and summary, quiet graphite on white; when the
 *     problem came back, a right-aligned note with the loop glyph and the earlier keys in redline
 *   the vellum sheet: before | after prints, each with a 1px keyline, a 3px role rule, a role tag
 *     on a scrim and a caption under it; drafted marks (brackets, revision cloud, leader + tag)
 *   the review stamp (the one bold object): square, double ruled in the verdict ink, wash body,
 *     the verdict word, what it means for Done, the three outcomes with the chosen one inked,
 *     and "Sure, 91%. Checked 17 Dec 2026, 10:42 UTC"
 *   beside the stamp: the punch list (photo checks + the three answers) and the reasons
 *   footer: which model compared the photos, and the Ghostline wordmark
 * No full-width verdict slab and no bold fills: the photos are the loudest thing on the card.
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
// Tokens (static/shared/ghostline-tokens.css, light mode; the card is a printed sheet in both
// Jira themes, framed by a hairline so it never bleeds into the page)
// ---------------------------------------------------------------------------

export const CARD_COLORS = {
  surface: '#ffffff',
  vellum: '#eef3f5',
  graphite: '#22303a',
  textSubtle: '#44535d',
  textSubtlest: '#5e6c75',
  border: '#d5dee3',
  borderBold: '#74838c',
  rule: '#d5dee3',
  bluelineInk: '#1e6a86',
  redline: '#be1e3a',
  photoKeyline: 'rgba(13, 20, 24, 0.16)',
  scrim: 'rgba(8, 12, 16, 0.56)',
  onScrim: '#ffffff',
  markGhost: '#8fddf5',
  markHalo: 'rgba(8, 12, 16, 0.72)',
  markLabelText: '#0d1418',
};

/**
 * Verdict styling. `ink` (= `text`) draws the stamp rules, glyphs and the after print's role rule;
 * `wash` is the stamp body; `bg` / `border` tint small glyphs; `mark` is the on-photo colour.
 * `fill` / `onFill` are the bold bar fills, kept for charts and callers; the card no longer uses them.
 */
export const VERDICT_STYLE = {
  pass: { word: 'Verified', ink: '#0a6b58', text: '#0a6b58', wash: '#f2faf7', bg: '#e5f4ef', border: '#5fb8a2', fill: '#0a6b58', onFill: '#ffffff', mark: '#39e0b2', shape: 'circle' },
  fail: { word: 'Not fixed', ink: '#be1e3a', text: '#be1e3a', wash: '#fdf4f6', bg: '#fcebee', border: '#e77a8c', fill: '#be1e3a', onFill: '#ffffff', mark: '#ff4d6a', shape: 'square' },
  uncertain: { word: 'Needs review', ink: '#855800', text: '#855800', wash: '#fdf7e8', bg: '#fbf0d6', border: '#d9a43a', fill: '#f0b53e', onFill: '#22303a', mark: '#ffc54d', shape: 'diamond' },
};

const IDLE_STYLE = { text: '#5e6c75', bg: '#f1f4f6' };
const ANSWER_KIND = { yes: 'pass', no: 'fail', uncertain: 'uncertain' };
const ANSWER_WORD = { yes: 'Yes', no: 'No', uncertain: 'Unsure' };
/**
 * A question that was never put to the model (`verdict.analysis.unanswered[key]`, src/pipeline/analyze.js
 * UNANSWERED) in short words, from the panel's NOT_ASKED_TEXT (static/panel/src/lib/status.js). Its
 * answer field holds the 'uncertain' placeholder, which must not read as the model's "Unsure".
 */
export const NOT_ASKED_WORD = {
  'photo-check-failed': 'Not needed',
  'different-place': 'Not needed',
  'no-comment': 'No comment',
  'model-unavailable': 'Not checked',
  'check-failed': 'Not checked',
};
const OUTCOMES = ['pass', 'fail', 'uncertain'];
const CONSEQUENCE = {
  pass: 'Proof of fix accepted. Done is unlocked.',
  fail: 'Done is blocked until a new after photo is verified.',
  uncertain: 'Done stays blocked until a reviewer decides.',
};
/** Where Jira does not block Done (src/jobs/effects.js readGate), the stamp says so instead of "blocked". */
const CONSEQUENCE_DONE_NOTE = {
  notEnforced: 'Checked, never blocked: Done is allowed here.',
  noRule: 'Not blocking yet: nothing stops Done here.',
  allowedUnsure: 'Sent to the review queue. Done is allowed while it waits.',
};

export const FLAG_TEXT = {
  after_identical_to_before: 'Same photo',
  after_reused_from_other_issue: 'Reused photo',
  after_captured_before_ticket: 'Taken before the report',
  after_captured_before_before: 'Taken before the before photo',
  gps_mismatch: 'GPS far from the before photo',
  no_exif: 'No capture time',
  low_alignment: 'Different angle',
  after_similar_to_other_issue: 'Similar photo',
};

/**
 * Hard photo checks that stop the run before the visual check (verdict.js: any hard flag is a
 * FAIL and the model is not asked). The card sets the after print aside and says why with a
 * callout tag: a reason glyph (v2 section 2.2) and the glossary words.
 */
export const PHOTO_STOP = {
  after_reused_from_other_issue: { glyph: 'stack', tag: 'Reused photo' },
  after_identical_to_before: { glyph: 'stack', tag: 'Same as the before photo' },
  after_captured_before_ticket: { glyph: 'clock', tag: 'Taken before the report' },
  after_captured_before_before: { glyph: 'clock', tag: 'Taken before the before photo' },
};
const PHOTO_STOP_REASON = 'Photo check failed.';
const PHOTO_STOP_FOOTER = 'Photo checks only. No visual comparison was needed.';
const VISUAL_NOT_NEEDED = 'Visual check: not needed';
/** Work item key in a flag detail ("The after photo is already attached to FAC-103."). */
const ISSUE_KEY = /\b[A-Z][A-Z0-9_]+-\d+\b/;

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

/** Stamp internals (card px, 2x the CSS tokens: 2px outer rule, 3px gap, 1px inner, 12/16 padding). */
const STAMP = {
  outer: 4,
  gap: 6,
  inner: 2,
  padBlock: 25,
  padInline: 26,
  glyph: 40,
  wordRow: 60,
  reasonLine: 34,
  reasonLines: 2,
  outcomeRow: 30,
  metaRow: 30,
};
STAMP.inset = STAMP.outer + STAMP.gap + STAMP.inner;
STAMP.h = 2 * (STAMP.inset + STAMP.padBlock) + STAMP.wordRow + 6 + STAMP.reasonLines * STAMP.reasonLine + 18 + 2 + 18 + STAMP.outcomeRow + 10 + STAMP.metaRow;

/** Geometry of the card; exported so tests can find the photo slots, the stamp and the columns. */
export function cardLayout({ slotW = 736, slotH = 552 } = {}) {
  const M = 40; // outer margin
  const PAD = 16; // vellum around the prints (--gl-sheet-pad at 2x)
  const GAP = 16; // between the two prints
  const width = M * 2 + PAD * 2 + slotW * 2 + GAP;
  const contentW = width - 2 * M;
  const header = { x: 0, y: 0, w: width, h: 88 };
  const sheetTop = header.h + 8;
  const slotTop = sheetTop + PAD;
  const captionTop = slotTop + slotH + 14;
  const sheetH = captionTop + 28 + 14 - sheetTop;
  const sheet = { x: M, y: sheetTop, w: contentW, h: sheetH };
  const infoTop = sheetTop + sheetH + 36;
  const colGap = 44;
  const wide = contentW >= 1300;
  const stamp = { x: M, y: infoTop, w: wide ? 560 : Math.min(560, Math.round(contentW * 0.56)), h: STAMP.h };
  const checks = { x: stamp.x + stamp.w + colGap, y: infoTop, w: wide ? 408 : contentW - stamp.w - colGap, h: STAMP.h };
  const whyH = 4 * 32 + 44;
  const why = wide
    ? { x: checks.x + checks.w + colGap, y: infoTop, w: width - M - (checks.x + checks.w + colGap), h: STAMP.h }
    : { x: M, y: infoTop + STAMP.h + 32, w: contentW, h: whyH };
  const infoBottom = Math.max(stamp.y + stamp.h, why.y + why.h);
  const footerTop = infoBottom + 32;
  const height = footerTop + 60;
  return {
    width,
    height,
    margin: M,
    header,
    sheet,
    slots: [
      { x: M + PAD, y: slotTop, w: slotW, h: slotH },
      { x: M + PAD + slotW + GAP, y: slotTop, w: slotW, h: slotH },
    ],
    captionTop,
    infoTop,
    stamp,
    columns: { checks, why },
    footerTop,
  };
}

/** Where a photo of `w`x`h` lands inside a slot (contain, centred): the print rectangle. */
export function printRect(slot, w, h) {
  const scale = Math.min(slot.w / w, slot.h / h);
  const pw = Math.max(1, Math.round(w * scale));
  const ph = Math.max(1, Math.round(h * scale));
  return { x: slot.x + Math.floor((slot.w - pw) / 2), y: slot.y + Math.floor((slot.h - ph) / 2), w: pw, h: ph };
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

// Sizes are 2x the CSS scale (12/14/16/20/28 -> 24/28/32/40/56).
const STYLES = {
  docKey: { face: 'display', size: 40 },
  docTitle: { face: 'body', size: 30 },
  historyNote: { face: 'strong', size: 26 },
  stampWord: { face: 'display', size: 56 },
  stampReason: { face: 'body', size: 26 },
  outcome: { face: 'body', size: 23 },
  outcomeOn: { face: 'strong', size: 23 },
  stampMeta: { face: 'body', size: 22 },
  heading: { face: 'display', size: 34 },
  body: { face: 'body', size: 24, line: 32 },
  strong: { face: 'strong', size: 24 },
  caption: { face: 'strong', size: 24 },
  captionMeta: { face: 'body', size: 24 },
  small: { face: 'body', size: 22 },
  tag: { face: 'strong', size: 24 },
  roleTag: { face: 'strong', size: 24 },
  brand: { face: 'display', size: 28 },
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

/** Stroke drawn twice: a dark halo (twice the width, v2 marks), then the colour. */
function haloStroke(img, d, color, w = 5, extra = {}) {
  line(img, d, CARD_COLORS.markHalo, w * 2, extra);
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
function dashedRectPath({ x1, y1, x2, y2 }, dash = 12, gap = 8) {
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

/**
 * Revision cloud: scallops bulging outward, walked clockwise. The arc radius alternates by a
 * pixel either way so the cloud reads as drawn rather than stamped (v2 section 2.2).
 */
function cloudPath({ x1, y1, x2, y2 }, target = 16) {
  const parts = [`M ${x1} ${y1}`];
  let k = 0;
  const edge = (ax, ay, bx, by) => {
    const len = Math.hypot(bx - ax, by - ay);
    const n = Math.max(2, Math.round(len / (target * 2)));
    const half = len / n / 2;
    for (let i = 1; i <= n; i++) {
      const r = Math.max(half * 1.02, half * 1.15 + (k++ % 2 ? -1.5 : 1.5));
      parts.push(`A ${r} ${r} 0 0 1 ${ax + ((bx - ax) * i) / n} ${ay + ((by - ay) * i) / n}`);
    }
  };
  edge(x1, y1, x2, y1);
  edge(x2, y1, x2, y2);
  edge(x2, y2, x1, y2);
  edge(x1, y2, x1, y1);
  return parts.join(' ');
}

/**
 * Verdict glyph: circle + check, square + cross, diamond + question mark (idle: circle + dash).
 * `symbol` colours the check / cross / question mark (defaults to the stroke).
 */
function glyph(img, T, kind, cx, cy, size, { stroke, fill, symbol = stroke, strokeWidth = Math.max(2, size / 12) }) {
  const r = size / 2;
  const sw = strokeWidth;
  if (kind === 'pass') {
    img.drawEllipse({ cx, cy, rx: r - sw / 2, ry: r - sw / 2, fill, stroke, strokeWidth: sw });
    line(img, `M ${cx - r * 0.42} ${cy + r * 0.02} L ${cx - r * 0.1} ${cy + r * 0.34} L ${cx + r * 0.44} ${cy - r * 0.3}`, symbol, sw * 1.1, { join: 'miter', cap: 'square' });
  } else if (kind === 'idle') {
    img.drawEllipse({ cx, cy, rx: r - sw / 2, ry: r - sw / 2, fill, stroke, strokeWidth: sw });
    line(img, `M ${cx - r * 0.38} ${cy} L ${cx + r * 0.38} ${cy}`, symbol, sw * 1.1);
  } else if (kind === 'fail') {
    const h = r - sw / 2;
    img.drawRect({ x: cx - h, y: cy - h, w: 2 * h, h: 2 * h, fill, stroke, strokeWidth: sw });
    const k = r * 0.36;
    line(img, `M ${cx - k} ${cy - k} L ${cx + k} ${cy + k} M ${cx + k} ${cy - k} L ${cx - k} ${cy + k}`, symbol, sw * 1.1, { cap: 'square' });
  } else {
    const h = r * 1.02;
    img.drawPolygon({ points: [{ x: cx, y: cy - h }, { x: cx + h, y: cy }, { x: cx, y: cy + h }, { x: cx - h, y: cy }], fill, stroke, strokeWidth: sw });
    const st = { face: 'strong', size: Math.round(size * 0.62) };
    T.draw('?', cx - T.width('?', st) / 2, cy - st.size * 0.62, st, symbol);
  }
}

/**
 * Reason glyphs on the icon set's 16px grid (1.5px stroke, square caps, miter joins), the same
 * path data as the apps' Icons.jsx: stacked frames (Reused photo) and the clock (Taken before
 * the report), drawn on the loop glyph's grid. (x, y) is the top-left of the `size` box.
 */
function reasonGlyph(img, name, x, y, size, color, strokeWidth = (1.5 * size) / 16) {
  const u = size / 16;
  const X = (v) => x + v * u;
  const Y = (v) => y + v * u;
  const opts = { cap: 'square', join: 'miter' };
  if (name === 'clock') {
    img.drawEllipse({ cx: X(8), cy: Y(8), rx: 6.25 * u, ry: 6.25 * u, stroke: color, strokeWidth });
    line(img, `M ${X(8)} ${Y(4.5)} L ${X(8)} ${Y(8)} L ${X(10.5)} ${Y(9.5)}`, color, strokeWidth, opts);
  } else {
    line(img, `M ${X(4.5)} ${Y(2.5)} L ${X(13.5)} ${Y(2.5)} L ${X(13.5)} ${Y(11.5)}`, color, strokeWidth, opts);
    line(img, `M ${X(2.5)} ${Y(4.5)} L ${X(11.5)} ${Y(4.5)} L ${X(11.5)} ${Y(13.5)} L ${X(2.5)} ${Y(13.5)} Z`, color, strokeWidth, opts);
  }
}

/** The wordmark glyph: two offset frames, the back one in blueline ink (v2 section 3.2). */
function wordmarkGlyph(img, x, y, s, front) {
  const sw = Math.max(2, s / 10);
  img.drawRect({ x, y, w: s * 0.72, h: s * 0.56, stroke: CARD_COLORS.bluelineInk, strokeWidth: sw, strokeAlign: 'inside' });
  img.drawRect({ x: x + s * 0.28, y: y + s * 0.3, w: s * 0.72, h: s * 0.56, stroke: front, strokeWidth: sw, strokeAlign: 'inside' });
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

/** Mark weights by the print's rendered width (v2 section 2.2, at 2x). */
function markScale(printW) {
  if (printW >= 560) return { stroke: 5, arm: [28, 64], cloud: 18, leader: 2, dot: 6 };
  if (printW >= 320) return { stroke: 4, arm: [20, 56], cloud: 14, leader: 2, dot: 5 };
  return { stroke: 3, arm: [12, 24], cloud: 10, leader: 0, dot: 0 };
}

/**
 * One drafted mark: brackets / revision cloud, a leader that ends in a dot at the bracket corner,
 * and a callout tag. `print` is the photo rectangle (x1..y2); tags stay inside it, below the role
 * rule, and out of the bottom 12% where cameras burn in their timestamp.
 */
function drawMark(img, T, b, kind, label, print, scale) {
  const short = Math.min(b.x2 - b.x1, b.y2 - b.y1);
  const arm = Math.max(scale.arm[0], Math.min(scale.arm[1], Math.round(short * 0.18)));
  const color = kind === 'reported' ? CARD_COLORS.markGhost : VERDICT_STYLE[kind]?.mark ?? VERDICT_STYLE.uncertain.mark;
  const sw = scale.stroke;

  if (kind === 'reported') {
    line(img, dashedRectPath(b), CARD_COLORS.markHalo, 4);
    line(img, dashedRectPath(b), color, 2);
    haloStroke(img, bracketsPath(b, arm), color, sw, { cap: 'square' });
  } else if (kind === 'uncertain') {
    haloStroke(img, cloudPath(b, Math.max(9, Math.min(scale.cloud, short / 9))), color, sw - 1, { join: 'round', cap: 'round' });
  } else {
    haloStroke(img, bracketsPath(b, arm), color, sw, { cap: 'square' });
  }

  // Callout tag above the region (below it, or inside its top-left corner, when there is no room).
  const text = sentence(label);
  if (!text || !scale.leader) return;
  const clip = { x1: print.x1 + 10, y1: print.y1 + 10, x2: print.x2 - 10, y2: print.y1 + Math.floor((print.y2 - print.y1) * 0.88) };
  const prefix = kind === 'pass' ? 'check' : kind === 'uncertain' ? 'question' : null;
  const icon = prefix === 'check' ? 20 : prefix ? 12 : 0;
  const padX = 12;
  const tagH = 40;
  const tagText = T.fit(text, Math.min(360, clip.x2 - clip.x1 - 2 * padX - icon - 12), 'tag');
  const tagW = Math.round(T.width(tagText, 'tag') + 2 * padX + (icon ? icon + 8 : 0));
  const lift = 22; // leader length
  let tx = Math.max(clip.x1, Math.min(b.x1 - 10, clip.x2 - tagW));
  let ty;
  let leader = null;
  if (b.y1 - lift - tagH >= clip.y1) {
    ty = b.y1 - lift - tagH;
    leader = { x: b.x1, y1: ty + tagH, y2: b.y1, dot: b.y1 };
  } else if (b.y2 + lift + tagH <= clip.y2) {
    ty = b.y2 + lift;
    leader = { x: b.x1, y1: b.y2, y2: ty, dot: b.y2 };
  } else {
    tx = Math.max(clip.x1, Math.min(b.x1 + 14, clip.x2 - tagW));
    ty = Math.max(clip.y1, Math.min(b.y1 + 14, clip.y2 - tagH));
  }
  if (leader && leader.x >= tx + 4 && leader.x <= tx + tagW - 4) {
    haloStroke(img, `M ${leader.x} ${leader.y1} L ${leader.x} ${leader.y2}`, color, scale.leader);
    const cy = leader.dot;
    img.drawEllipse({ cx: leader.x, cy, rx: scale.dot + 2, ry: scale.dot + 2, fill: CARD_COLORS.markHalo });
    img.drawEllipse({ cx: leader.x, cy, rx: scale.dot, ry: scale.dot, fill: color });
  }
  // Tag: mark-colour fill with a 2px inked keyline (a hairline halo, not elevation).
  img.drawRect({ x: tx - 2, y: ty - 2, w: tagW + 4, h: tagH + 4, fill: CARD_COLORS.markHalo, radius: 6 });
  img.drawRect({ x: tx, y: ty, w: tagW, h: tagH, fill: color, radius: 4 });
  let textX = tx + padX;
  const textY = ty + (tagH - STYLES.tag.size) / 2 - 1;
  if (prefix === 'check') {
    line(img, `M ${textX + 1} ${ty + 20} L ${textX + 7} ${ty + 26} L ${textX + 18} ${ty + 13}`, CARD_COLORS.markLabelText, 3.5, { cap: 'square' });
    textX += icon + 8;
  } else if (prefix === 'question') {
    T.draw('?', textX, textY, 'tag', CARD_COLORS.markLabelText);
    textX += icon + 8;
  }
  T.draw(tagText, textX, textY, 'tag', CARD_COLORS.markLabelText);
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
 * more and 3 do not fit), `gap` px between reasons. When they do not all fit, the last line is kept for an
 * "and N more" note and the last reason that fits is shortened to the lines left (pure).
 * @returns {{drawn:string[][], more:number}}
 */
export function planReasons(why, { width, avail, lineH, gap, wrap }) {
  const cost = (ls) => ls.reduce((h, l, i) => h + l.length * lineH + (i ? gap : 0), 0);
  const roomy = why.map((r) => wrap(sentence(r), width, 3));
  if (cost(roomy) <= avail) return { drawn: roomy, more: 0 };
  const cap = why.length >= 3 ? 2 : 3;
  const wrapped = why.map((r) => wrap(sentence(r), width, cap));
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

/** Certainty in words first, as the panel says it (static/panel ui.jsx certaintyWord). */
export function certaintyWord(value) {
  const v = Number(value);
  if (value == null || value === '' || !Number.isFinite(v)) return null;
  if (v >= 85) return 'Sure';
  if (v >= 60) return 'Fairly sure';
  return 'Unsure';
}

function normalizeAnswer(a) {
  if (a === undefined || a === null || a === '') return null; // not recorded
  const s = String(a).toLowerCase();
  return s === 'yes' || s === 'no' ? s : 'uncertain';
}

function flagLine(f) {
  const code = String(f.code);
  return {
    code,
    hard: Boolean(f.hard),
    text: FLAG_TEXT[code] ?? sentence(code.replace(/_/g, ' ')),
    detail: f.detail ? String(f.detail) : '',
  };
}

// ---------------------------------------------------------------------------
// The review stamp (v2 section 2.3): the card's one bold object
// ---------------------------------------------------------------------------

/**
 * The hard photo check that decided a FAIL, or null: what the tag says, its glyph, the full
 * sentence for the punch list and, for a reused photo, the other work item's key.
 */
export function photoStop(flagLines, kind) {
  if (kind !== 'fail') return null;
  const f = flagLines.find((x) => x.hard);
  if (!f) return null;
  const info = PHOTO_STOP[f.code] ?? { glyph: null, tag: f.text };
  const detail = f.detail.trim();
  const key = f.code === 'after_reused_from_other_issue' ? (ISSUE_KEY.exec(detail)?.[0] ?? null) : null;
  // A detail is the forensics sentence, or (older verdicts) just the other work item's key.
  let full = `${f.text}.`;
  if (/\s/.test(detail)) full = detail;
  else if (key) full = `The after photo is already attached to ${key}.`;
  else if (detail) full = `${f.text} (${detail}).`;
  return { ...info, code: f.code, full, note: key ? `Also attached to ${key}` : null };
}

/**
 * Sets the after print aside when a photo check stopped the run: the scrim at a light alpha, a
 * redline frame inside the keyline, a callout tag (reason glyph + words) in the top-left corner,
 * and a note line on the scrim under it.
 */
function drawPhotoStop(img, T, P, stop, top, role) {
  const C = CARD_COLORS;
  const red = VERDICT_STYLE.fail;
  const sx = P.x + 18;
  const padX = 12;
  const tagH = 40;
  const g = stop.glyph ? 24 : 0;
  const chrome = 2 * padX + (g ? g + 10 : 0);
  // Beside the "After" role tag (top-right) when the words fit there; on a narrow (portrait) print
  // the tag drops to its own row under the role tag rather than cutting the words off.
  const beside = role ? role.x - 16 - sx : P.w - 36;
  const below = P.w - 36;
  let maxW = beside;
  if (role && T.width(stop.tag, 'tag') + chrome > beside && P.h > top - P.y + role.h + 12 + tagH + 70) {
    top += role.h + 12;
    maxW = below;
  }
  const words = T.fit(stop.tag, maxW - chrome, 'tag');
  const tagW = Math.round(T.width(words, 'tag') + 2 * padX + (g ? g + 10 : 0));
  img.drawRect({ x: sx - 2, y: top - 2, w: tagW + 4, h: tagH + 4, fill: C.markHalo, radius: 6 });
  img.drawRect({ x: sx, y: top, w: tagW, h: tagH, fill: red.mark, radius: 4 });
  let textX = sx + padX;
  if (g) {
    reasonGlyph(img, stop.glyph, textX, top + (tagH - g) / 2, g, C.markLabelText, 2.75);
    textX += g + 10;
  }
  T.draw(words, textX, top + (tagH - STYLES.tag.size) / 2 - 1, 'tag', C.markLabelText);
  if (stop.note) {
    const nh = 38;
    const ny = top + tagH + 12;
    const text = T.fit(stop.note, P.w - 36 - 24, 'body');
    img.drawRect({ x: sx, y: ny, w: Math.round(T.width(text, 'body') + 24), h: nh, fill: C.scrim, radius: 4 });
    T.draw(text, sx + 12, ny + (nh - STYLES.body.size) / 2 - 1, 'body', C.onScrim);
  }
}

/** The scrim colour at another alpha (the set-aside wash over a stopped after print). */
const scrimAt = (alpha) => CARD_COLORS.scrim.replace(/[\d.]+\)$/, `${alpha})`);

/** Earlier work item keys from `recurrenceOf` ({issueKey} entries or strings), deduped, in order. */
function recurrenceKeys(recurrenceOf) {
  const list = Array.isArray(recurrenceOf) ? recurrenceOf : [];
  return [...new Set(list.map((r) => (typeof r === 'string' ? r : r?.issueKey)).filter(Boolean).map(String))];
}

/** How many earlier work items the list counts without naming them: its `{ unnamed: n }` entries (#448). */
function unnamedCount(recurrenceOf) {
  const list = Array.isArray(recurrenceOf) ? recurrenceOf : [];
  return list.reduce((n, r) => n + (r && typeof r === 'object' && Number.isInteger(r.unnamed) && r.unnamed > 0 ? r.unnamed : 0), 0);
}

/**
 * The "Came back" note for the title line as text runs (`key: true` runs are drawn in redline ink):
 * "Came back. Closed as fixed before in FAC-104." with at most `max` keys, then "+n more".
 * A `{ unnamed: n }` entry stands for n earlier work items that may not be named: each counts towards
 * "+n more", and when no key may be named the note says "another work item" or "n other work items".
 * Null when there is no earlier work item.
 */
export function recurrenceNote(recurrenceOf, max = 2) {
  const keys = recurrenceKeys(recurrenceOf);
  const unnamed = unnamedCount(recurrenceOf);
  if (!keys.length && !unnamed) return null;
  const runs = [{ text: 'Came back. Closed as fixed before in ' }];
  if (!keys.length) {
    runs.push({ text: unnamed === 1 ? 'another work item' : `${unnamed} other work items` });
  } else {
    const shown = keys.slice(0, Math.max(1, max));
    const more = keys.length - shown.length + unnamed;
    shown.forEach((k, i) => {
      if (i) runs.push({ text: more ? ', ' : ' and ' });
      runs.push({ text: k, key: true });
    });
    if (more) runs.push({ text: ` +${more} more` });
  }
  runs.push({ text: '.' });
  return runs;
}

/** Loop glyph (the panel's 16px LoopIcon path) centred on cx, cy at `scale` card px per unit. */
function loopGlyph(img, cx, cy, scale, ink, strokeWidth) {
  const p = (x, y) => `${(cx + (x - 8) * scale).toFixed(2)} ${(cy + (y - 7.4) * scale).toFixed(2)}`;
  const r = (4.75 * scale).toFixed(2);
  line(img, `M ${p(12.5, 9.5)} A ${r} ${r} 0 1 1 ${p(11, 4.6)}`, ink, strokeWidth, { cap: 'round', join: 'round' });
  line(img, `M ${p(11.5, 1.75)} L ${p(11.5, 5)} L ${p(8.25, 5)}`, ink, strokeWidth, { cap: 'square', join: 'miter' });
}

/**
 * Right-aligned "Came back" note on the title line: the loop glyph in a 40px circle (white fill,
 * 2px redline ring), then 26px strong graphite text with the earlier keys in redline ink. It is the
 * only redline object in a Verified card's header. Returns the x where it starts (the title ends
 * before it), or `right` when there is nothing to draw.
 */
function drawHistoryNote(card, T, recurrenceOf, { right, cy, maxW }) {
  const D = 40;
  const GAP = 14;
  const runsWidth = (runs) => runs.reduce((w, r) => w + T.width(r.text, 'historyNote'), 0);
  let runs = recurrenceNote(recurrenceOf, 2);
  if (!runs) return right;
  if (D + GAP + runsWidth(runs) > maxW) runs = recurrenceNote(recurrenceOf, 1);
  const w = D + GAP + runsWidth(runs);
  const x = right - w;
  card.drawEllipse({ cx: x + D / 2, cy, rx: D / 2 - 1, ry: D / 2 - 1, fill: CARD_COLORS.surface, stroke: CARD_COLORS.redline, strokeWidth: 2 });
  loopGlyph(card, x + D / 2, cy, 1.75, CARD_COLORS.redline, 2.75);
  let tx = x + D + GAP;
  const ty = cy - STYLES.historyNote.size * 0.62;
  for (const r of runs) {
    T.draw(r.text, tx, ty, 'historyNote', r.key ? CARD_COLORS.redline : CARD_COLORS.graphite);
    tx += T.width(r.text, 'historyNote');
  }
  return x;
}

function drawStamp(card, T, S, kind, { reason, meta }) {
  const V = VERDICT_STYLE[kind] ?? VERDICT_STYLE.uncertain;
  const C = CARD_COLORS;
  const ink = V.ink;
  // Body in the wash, then the double rule: 4px outer, 6px gap, 2px inner, all in the verdict ink.
  card.drawRect({ x: S.x, y: S.y, w: S.w, h: S.h, fill: V.wash });
  card.drawRect({ x: S.x, y: S.y, w: S.w, h: S.h, stroke: ink, strokeWidth: STAMP.outer, strokeAlign: 'inside' });
  const o = STAMP.outer + STAMP.gap;
  card.drawRect({ x: S.x + o, y: S.y + o, w: S.w - 2 * o, h: S.h - 2 * o, stroke: ink, strokeWidth: STAMP.inner, strokeAlign: 'inside' });

  const x = S.x + STAMP.inset + STAMP.padInline;
  const innerW = S.w - 2 * (STAMP.inset + STAMP.padInline);
  let y = S.y + STAMP.inset + STAMP.padBlock;

  // Glyph + word, then what the verdict means for the work item. A one-line reason is centred in
  // the two-line slot so the head of the stamp stays balanced over the rule.
  const reasonLines = T.wrap(reason, innerW, 'stampReason', STAMP.reasonLines);
  const settle = Math.round(((STAMP.reasonLines - reasonLines.length) * STAMP.reasonLine) / 2);
  const gcy = y + settle + STAMP.wordRow / 2;
  glyph(card, T, kind, x + STAMP.glyph / 2, gcy, STAMP.glyph, { stroke: ink, fill: V.wash, strokeWidth: 3.5 });
  T.draw(V.word, x + STAMP.glyph + 16, gcy - STYLES.stampWord.size * 0.6, 'stampWord', C.graphite);
  reasonLines.forEach((ln, i) => T.draw(ln, x, y + settle + STAMP.wordRow + 6 + i * STAMP.reasonLine, 'stampReason', C.graphite));
  y += STAMP.wordRow + 6 + STAMP.reasonLines * STAMP.reasonLine + 18;

  // Rule in the verdict border colour.
  card.drawRect({ x, y, w: innerW, h: 2, fill: V.border });
  y += 2 + 18;

  // Outcome row: all three outcomes, the chosen one inked with a filled glyph.
  const g = 24;
  const all = OUTCOMES.map((k) => ({ k, word: VERDICT_STYLE[k].word, on: k === kind }));
  const allW = all.reduce((w, it) => w + g + 10 + T.width(it.word, it.on ? 'outcomeOn' : 'outcome'), 32);
  // All three outcomes when they fit (they do with the vector fonts); the chosen one alone otherwise.
  const items = allW <= innerW ? all : all.filter((it) => it.on);
  const widths = items.map((it) => g + 10 + T.width(it.word, it.on ? 'outcomeOn' : 'outcome'));
  const gap = Math.max(16, Math.min(36, (innerW - widths.reduce((a, b) => a + b, 0)) / 2));
  let ox = x;
  const ocy = y + STAMP.outcomeRow / 2;
  items.forEach((it, i) => {
    const st = VERDICT_STYLE[it.k];
    if (it.on) glyph(card, T, it.k, ox + g / 2, ocy, g, { stroke: st.ink, fill: st.ink, symbol: '#ffffff', strokeWidth: 2.5 });
    else glyph(card, T, it.k, ox + g / 2, ocy, g, { stroke: C.textSubtlest, fill: V.wash, strokeWidth: 2 });
    T.draw(it.word, ox + g + 10, ocy - STYLES.outcome.size * 0.62, it.on ? 'outcomeOn' : 'outcome', it.on ? st.ink : C.textSubtlest);
    ox += widths[i] + gap;
  });
  y += STAMP.outcomeRow + 10;

  // "Sure, 91%. Checked 17 Dec 2026, 10:42 UTC"
  if (meta) T.draw(T.fit(meta, innerW, 'stampMeta'), x, y + 2, 'stampMeta', C.textSubtle);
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
 * @param {(string|{issueKey:string})[]} [o.recurrenceOf] earlier work items this one repeats: adds
 *        the "Came back" note to the title line
 * @param {'notEnforced'|'noRule'|'allowedUnsure'|null} [o.doneNote] Done is not blocked here: the stamp
 *        says why instead of "Done is blocked" (fail and uncertain only; null keeps the usual line)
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
  recurrenceOf = null,
  doneNote = null,
  slotW = 736,
  slotH = 552,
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
  if (!VERDICT_STYLE[kind]) kind = 'uncertain';
  const L = cardLayout({ slotW, slotH });
  const V = VERDICT_STYLE[kind];
  const card = new Jimp({ width: L.width, height: L.height, color: 0xffffffff });
  const T = typesetter(card, fonts);
  const M = L.margin;
  const C = CARD_COLORS;

  // ---- Title line: the drawing number (work item key) and its title ---------------------------
  const key = issueKey ? String(issueKey) : null;
  const title = sentence(summary || verdict?.defectLabel || '');
  const titleY = 30;
  let tx = M;
  if (key) {
    T.draw(key, tx, titleY - 4, 'docKey', C.graphite);
    tx += T.width(key, 'docKey') + 18;
  }
  // "Came back" note, right-aligned in the same 88px band on the title's optical middle; the title
  // is fitted before it.
  const noteX = drawHistoryNote(card, T, recurrenceOf, { right: L.width - M, cy: Math.round(titleY + 2 + STYLES.docTitle.size * 0.62), maxW: Math.round((L.width - 2 * M) * 0.56) });
  const titleEnd = noteX < L.width - M ? noteX - 32 : L.width - M;
  if (title && titleEnd - tx > 40) T.draw(T.fit(title, titleEnd - tx, 'docTitle'), tx, titleY + 2, 'docTitle', C.textSubtle);
  if (!key && !title) T.draw(T.fit('Proof-of-fix check', titleEnd - M, 'docKey'), M, titleY - 4, 'docKey', C.graphite);

  // Photo checks: hard ones first. A hard check that stopped the run sets the after print aside.
  const rawFlags = flags ?? verdict?.flags;
  const fl = (Array.isArray(rawFlags) ? rawFlags : []).filter((f) => f && f.code).map(flagLine).sort((x, y) => Number(y.hard) - Number(x.hard));
  const hard = fl.some((f) => f.hard);
  const stop = photoStop(fl, kind);

  // ---- The vellum sheet with both prints --------------------------------------------------------
  const Sh = L.sheet;
  card.drawRect({ x: Sh.x, y: Sh.y, w: Sh.w, h: Sh.h, fill: C.vellum, radius: 12 });
  const sides = [
    { side: 'before', img: beforeImg, boxes: beforeBoxes, space: beforeSize, rule: C.bluelineInk, label: 'Before', when: formatWhen(beforeAt, { zoned: beforeZoned }) },
    { side: 'after', img: afterImg, boxes: afterBoxes, space: afterSize, rule: V.ink, label: 'After', when: formatWhen(afterAt, { zoned: afterZoned }) },
  ];
  sides.forEach(({ side, img, boxes, space, rule, label, when }, i) => {
    const s = L.slots[i];
    const orig = { width: img.bitmap.width, height: img.bitmap.height };
    const P = printRect(s, orig.width, orig.height);
    if (P.w !== orig.width || P.h !== orig.height) img.resize({ w: P.w, h: P.h });
    card.composite(img, P.x, P.y);
    const setAside = Boolean(stop) && side === 'after';
    if (setAside) card.drawRect({ x: P.x, y: P.y, w: P.w, h: P.h, fill: scrimAt(0.35) });
    // The print's edge: a 2px inset keyline (no shadow), then the 6px role rule along its top.
    card.drawRect({ x: P.x, y: P.y, w: P.w, h: P.h, stroke: C.photoKeyline, strokeWidth: 2, strokeAlign: 'inside' });
    // A set-aside print also gets a redline frame inside the keyline.
    if (setAside) card.drawRect({ x: P.x + 2, y: P.y + 2, w: P.w - 4, h: P.h - 4, stroke: VERDICT_STYLE.fail.ink, strokeWidth: 4, strokeAlign: 'inside' });
    const RULE = 6;
    card.drawRect({ x: P.x, y: P.y, w: P.w, h: RULE, fill: rule });

    // Marks, placed first so the role tag can keep clear of them.
    const from = space?.width && space?.height ? space : orig;
    const shown = { width: P.w, height: P.h };
    const scale = markScale(P.w);
    const photo = { x1: P.x, y1: P.y + RULE, x2: P.x + P.w, y2: P.y + P.h };
    const marks = [];
    // A set-aside print was never compared, so it carries no verdict marks.
    for (const item of setAside ? [] : (boxes ?? [])) {
      if (!item) continue;
      const local = clampBox(scaleBox(item.box ?? item, from, shown), P.w, P.h);
      if (!local) continue;
      const k = markKind(item, side);
      // Keep the stroke, its halo and (for the cloud) the outward scallops inside the photo, so a
      // box touching the image edge does not spill over the role rule, the sheet or the caption.
      const box = insetToPhoto({ x1: local.x1 + P.x, y1: local.y1 + P.y, x2: local.x2 + P.x, y2: local.y2 + P.y }, photo, k === 'uncertain' ? 16 : scale.stroke + 2);
      marks.push({ k, box, label: item.label });
    }

    // Role tag on a scrim in the print's outer top corner (Before top-left, After top-right),
    // switching to the other top corner when a mark sits under it.
    const rw = Math.round(T.width(label, 'roleTag') + 24);
    const rh = 38;
    const ry = P.y + RULE + 12;
    const corners = side === 'before' ? [P.x + 14, P.x + P.w - 14 - rw] : [P.x + P.w - 14 - rw, P.x + 14];
    const hits = (x) => marks.some(({ box }) => box.x1 - 24 < x + rw && box.x2 + 24 > x && box.y1 - 24 < ry + rh && box.y2 + 24 > ry);
    const rx = corners.find((x) => !hits(x)) ?? corners[0];
    const roleShown = P.w > rw + 28 && P.h > rh + 40;
    if (roleShown) {
      card.drawRect({ x: rx, y: ry, w: rw, h: rh, fill: C.scrim, radius: 4 });
      T.draw(label, rx + 12, ry + (rh - STYLES.roleTag.size) / 2 - 1, 'roleTag', C.onScrim);
    }
    const kinds = new Set();
    for (const m of marks) {
      kinds.add(m.k);
      drawMark(card, T, m.box, m.k, m.label, photo, scale);
    }
    if (setAside && P.w > 320 && P.h > 160) {
      drawPhotoStop(card, T, P, stop, ry - 1, roleShown && rx > P.x + P.w / 2 ? { x: rx, h: rh } : null);
      kinds.add('stop');
    }

    // Caption under the print: "Before, 3 Dec 2026, 09:14 UTC" (role 600, the rest 500 subtle),
    // from the print's left edge so a narrow (portrait) print keeps its caption under it. The
    // legend for the marks ends at the print's right edge; when both do not fit, the caption wins.
    const cy = L.captionTop;
    const cx = P.x;
    const labelW = T.width(label, 'caption');
    const legend = [...kinds].map((k) => ({
      k,
      text: k === 'stop' ? stop.tag : { reported: 'Reported problem', pass: 'Fixed', fail: 'Still visible', uncertain: 'Unsure' }[k],
      color: k === 'reported' ? C.markGhost : k === 'stop' ? VERDICT_STYLE.fail.mark : VERDICT_STYLE[k].mark,
    }));
    const legendW = legend.reduce((w, it) => w + T.width(it.text, 'captionMeta') + 64, -30);
    const metaFull = when ? `, ${when}` : '';
    const room = s.x + s.w - cx - labelW;
    const showLegend = legend.length && T.width(metaFull, 'captionMeta') + 32 + legendW <= room;
    const meta = metaFull ? T.fit(metaFull, showLegend ? room - 32 - legendW : room, 'captionMeta') : '';
    T.draw(label, cx, cy, 'caption', C.graphite);
    if (meta) T.draw(meta, cx + labelW, cy, 'captionMeta', C.textSubtle);
    if (showLegend) {
      const captionEnd = cx + labelW + T.width(meta, 'captionMeta');
      let lx = Math.min(s.x + s.w, Math.max(P.x + P.w, captionEnd + 32 + legendW));
      for (const it of legend.reverse()) {
        lx -= T.width(it.text, 'captionMeta');
        T.draw(it.text, lx, cy, 'captionMeta', C.textSubtle);
        lx -= 34;
        const sw = { x1: lx - 4, y1: cy + 3, x2: lx + 22, y2: cy + 23 };
        if (it.k === 'stop') {
          // A small copy of the tag: mark fill, inked keyline, the same reason glyph.
          card.drawRect({ x: sw.x1 - 4, y: sw.y1 - 5, w: 34, h: 32, fill: C.markHalo, radius: 5 });
          card.drawRect({ x: sw.x1 - 2, y: sw.y1 - 3, w: 30, h: 28, fill: it.color, radius: 3 });
          if (stop.glyph) reasonGlyph(card, stop.glyph, sw.x1 + 1, sw.y1, 22, C.markLabelText, 2);
        } else if (it.k === 'uncertain') haloStroke(card, cloudPath(sw, 4), it.color, 2, { join: 'round' });
        else haloStroke(card, bracketsPath(sw, 7), it.color, 3, { cap: 'square' });
        lx -= 30;
      }
    }
  });

  // ---- The review stamp ----------------------------------------------------------------------
  const confValue = Number(verdict?.confidence);
  const hasConf = verdict?.confidence !== null && verdict?.confidence !== undefined && verdict?.confidence !== '' && Number.isFinite(confValue);
  const checked = formatWhen(createdAt ?? verdict?.createdAt) ?? formatWhen(new Date().toISOString());
  const pct = hasConf ? Math.round(Math.max(0, Math.min(100, confValue))) : null;
  // A hard photo flag decides the verdict before the visual check, so certainty is not shown (panel rule).
  const meta = hasConf && !hard ? `${certaintyWord(pct)}, ${pct}%. Checked ${checked}` : `Checked ${checked}`;
  const consequence = (kind !== 'pass' && CONSEQUENCE_DONE_NOTE[doneNote]) || CONSEQUENCE[kind];
  drawStamp(card, T, L.stamp, kind, { reason: stop ? `${PHOTO_STOP_REASON} ${consequence}` : consequence, meta });

  // ---- Punch list: photo checks, then the three answers ---------------------------------------
  const P1 = L.columns.checks;
  const top = L.infoTop;
  const a = answers ?? {};
  const notAsked = a.unanswered ?? verdict?.analysis?.unanswered ?? {};
  const qs = [
    ['samePlace', 'Same place?', a.samePlace ?? verdict?.samePlace, 'samePlace'],
    ['fixed', 'Fixed?', a.defectResolved ?? a.fixed ?? verdict?.defectResolved, 'defectResolved'],
    ['claim', 'Matches the comment?', a.claimSupported ?? a.matchesClaim ?? verdict?.claimSupported, 'claimSupported'],
  ].map(([id, q, raw, key]) => ({ id, q, ans: normalizeAnswer(raw), notAsked: notAsked?.[key] || null }));
  // The answer that set the verdict gets the larger glyph (v2 panel brief, punch list). A question
  // that was never asked never set it.
  const deciding = hard
    ? 'photos'
    : kind === 'pass'
      ? 'fixed'
      : (qs.find((r) => !r.notAsked && r.ans === (kind === 'fail' ? 'no' : 'uncertain'))?.id ?? null);
  T.draw('Checks', P1.x, top - 4, 'heading', C.graphite);
  const ROW = 46;
  let ry = top + 48;
  const rowRule = (yy) => card.drawRect({ x: P1.x, y: yy, w: P1.w, h: 1, fill: C.rule });
  const answerRow = (id, q, k, word, wordColor, wordStyle = 'strong') => {
    const st = VERDICT_STYLE[k] ?? IDLE_STYLE;
    const big = deciding === id;
    // A photo check that stopped the run is the decisive row at full weight (v2 4a, punch list).
    const stopRow = big && stop && id === 'photos';
    const gs = stopRow ? 34 : big ? 30 : 24;
    glyph(card, T, k, P1.x + 15, ry + 16, gs, { stroke: st.text, fill: st.bg, strokeWidth: big ? 2.75 : 2.25 });
    const ww = T.width(word, wordStyle);
    const qStyle = stopRow ? 'strong' : 'body';
    T.draw(T.fit(q, P1.w - 42 - ww - 14, qStyle), P1.x + 42, ry + 2, qStyle, C.graphite);
    T.draw(word, P1.x + P1.w - ww, ry + 2, wordStyle, wordColor ?? st.text);
  };
  // Photo checks (forensics).
  if (stop) {
    // The check that stopped the run is the decisive row: the full sentence under it, then any
    // other photo check, then one muted row for the visual check that was never needed.
    answerRow('photos', 'Photo checks', 'fail', `${fl.length} ${fl.length === 1 ? 'problem' : 'problems'}`);
    ry += 36;
    for (const ln of T.wrap(stop.full, P1.w - 42, 'small', 2)) {
      T.draw(ln, P1.x + 42, ry, 'small', C.textSubtle);
      ry += 28;
    }
    const rest = fl.filter((f) => f.code !== stop.code);
    if (rest.length) {
      ry += 4;
      const also = rest.length === 1 ? `Also: ${rest[0].text[0].toLowerCase()}${rest[0].text.slice(1)}` : `and ${rest.length} more in the comment`;
      T.draw(T.fit(also, P1.w - 42, 'small'), P1.x + 42, ry, 'small', C.textSubtlest);
      ry += 28;
    }
    ry += 10;
    rowRule(ry - 7);
    glyph(card, T, 'idle', P1.x + 15, ry + 16, 24, { stroke: C.textSubtlest, fill: C.surface, strokeWidth: 2.25 });
    T.draw(T.fit(VISUAL_NOT_NEEDED, P1.w - 42, 'body'), P1.x + 42, ry + 2, 'body', C.textSubtlest);
    ry += ROW;
  } else if (!Array.isArray(rawFlags)) {
    answerRow('photos', 'Photo checks', 'idle', 'Not recorded', C.textSubtle);
    ry += ROW;
  } else if (!fl.length) {
    answerRow('photos', 'Photo checks', 'pass', 'Passed');
    ry += ROW;
  } else {
    answerRow('photos', 'Photo checks', hard ? 'fail' : 'uncertain', `${fl.length} ${fl.length === 1 ? 'problem' : 'problems'}`);
    ry += 36;
    const shown = fl.length > 2 ? fl.slice(0, 1) : fl;
    for (const f of shown) {
      // The detail rides along only when it fits whole; a cut-off detail reads as a broken sentence.
      const withDetail = f.detail ? `${f.text} (${f.detail.replace(/\.$/, '')})` : f.text;
      const textLine = T.width(withDetail, 'small') <= P1.w - 42 ? withDetail : T.fit(f.text, P1.w - 42, 'small');
      T.draw(textLine, P1.x + 42, ry, 'small', C.textSubtle);
      ry += 28;
    }
    if (fl.length > shown.length) {
      T.draw(`and ${fl.length - shown.length} more in the comment`, P1.x + 42, ry, 'small', C.textSubtlest);
      ry += 28;
    }
    ry += 10;
  }
  for (const r of stop ? [] : qs) {
    rowRule(ry - 7);
    // Muted and in body weight, like the "Visual check: not needed" row: it is not an answer.
    if (r.notAsked) answerRow(r.id, r.q, 'idle', NOT_ASKED_WORD[r.notAsked] || 'Not checked', C.textSubtle, 'body');
    else answerRow(r.id, r.q, r.ans ? ANSWER_KIND[r.ans] : 'idle', r.ans ? ANSWER_WORD[r.ans] : 'No answer');
    ry += ROW;
  }

  // ---- Why (reasons, wrapped). Reasons that do not fit are counted, never silently dropped. ----
  const W2 = L.columns.why;
  const why = (reasons ?? verdict?.reasons ?? []).filter(Boolean).map(String);
  T.draw('Why', W2.x, W2.y - 4, 'heading', C.graphite);
  let wy = W2.y + 48;
  const LH = STYLES.body.line;
  const RG = 6; // between reasons
  if (!why.length) T.draw('No reasons were recorded.', W2.x, wy, 'body', C.textSubtlest);
  const whyPlan = planReasons(why, { width: W2.w - 24, avail: W2.h - 48, lineH: LH, gap: RG, wrap: (t, w, n) => T.wrap(t, w, 'body', n) });
  for (const lines of whyPlan.drawn) {
    card.drawRect({ x: W2.x + 1, y: wy + 12, w: 8, h: 8, fill: V.ink });
    lines.forEach((ln, j) => T.draw(ln, W2.x + 24, wy + j * LH, 'body', C.graphite));
    wy += lines.length * LH + RG;
  }
  if (whyPlan.more) T.draw(`and ${whyPlan.more} more in the comment`, W2.x + 24, wy, 'small', C.textSubtlest);

  // ---- Footer: who compared the photos, and the wordmark ---------------------------------------
  const fy = L.footerTop;
  card.drawRect({ x: M, y: fy, w: L.width - 2 * M, h: 1, fill: C.border });
  if (stop) T.draw(T.fit(PHOTO_STOP_FOOTER, L.width / 2, 'small'), M, fy + 19, 'small', C.textSubtle);
  else if (verdict?.model && verdict.model !== 'none') T.draw(T.fit(`Photos compared by ${modelName(verdict.model)}`, L.width / 2, 'small'), M, fy + 19, 'small', C.textSubtle);
  const brand = kind === 'pass' ? 'Verified by Ghostline' : 'Checked by Ghostline';
  const bw = T.width(brand, 'brand');
  const bx = L.width - M - bw;
  T.draw(brand, bx, fy + 14, 'brand', C.graphite);
  wordmarkGlyph(card, bx - 42, fy + 17, 30, C.graphite);

  // Hairline frame so the white sheet does not bleed into Jira's page in either theme.
  card.drawRect({ x: 0, y: 0, w: L.width, h: L.height, stroke: C.border, strokeWidth: 2, strokeAlign: 'inside' });

  return card.getBuffer(JimpMime.png);
}
