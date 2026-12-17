#!/usr/bin/env node
/**
 * Generates PLACEHOLDER sample photos for Ghostline's one-click "Load sample data" installer.
 *
 *   node tools/make-sample-placeholders.mjs [--out static/audit/public/sample] [--size 1024x768]
 *
 * Writes static/audit/public/sample/<case>/{before.jpg,after.jpg} and sample/manifest.json from
 * tools/sample-cases.mjs. Scenes are procedural but photo-like (plaster wall, ceiling grid, floor
 * tiles, plant-room pipe) with a visible defect in every before photo. The after photo depends on
 * the case scenario (repaired / still broken / different place / reused bytes / identical to
 * before / dark-rotated-blurred). Deterministic: same input -> same bytes.
 *
 * Replace them with real photos (fixtures/photos) via tools/import-photos-to-sample.mjs.
 */
import { mkdir, writeFile, readFile, rm, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Jimp, JimpMime } from 'jimp';
import { drawText, measureText } from '../src/pipeline/image.js';
import { dhash, hamming } from '../src/pipeline/hash.js';
import { SAMPLE_CASES } from './sample-cases.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
export const DEFAULT_OUT = path.join(REPO, 'static', 'audit', 'public', 'sample');
export const MAX_BYTES = 250 * 1024;

// ---------------------------------------------------------------------------------------------
// Deterministic randomness
// ---------------------------------------------------------------------------------------------

export function hashSeed(str) {
  let h = 2166136261;
  for (const ch of String(str)) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function rngFrom(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  next.range = (lo, hi) => lo + (hi - lo) * next();
  next.int = (lo, hi) => Math.floor(next.range(lo, hi + 1));
  next.pick = (list) => list[Math.floor(next() * list.length)];
  return next;
}

/** Smooth value noise in [-1, 1] with a lattice of `cell` px. */
function valueNoise(rng, w, h, cell) {
  const gw = Math.ceil(w / cell) + 2;
  const gh = Math.ceil(h / cell) + 2;
  const g = new Float32Array(gw * gh).map(() => rng() * 2 - 1);
  const s = (t) => t * t * (3 - 2 * t);
  return (x, y) => {
    const fx = x / cell;
    const fy = y / cell;
    const ix = Math.floor(fx);
    const iy = Math.floor(fy);
    const tx = s(fx - ix);
    const ty = s(fy - iy);
    const i = iy * gw + ix;
    const a = g[i] ?? 0;
    const b = g[i + 1] ?? 0;
    const c = g[i + gw] ?? 0;
    const d = g[i + gw + 1] ?? 0;
    return a + (b - a) * tx + (c - a) * ty + (a - b - c + d) * tx * ty;
  };
}

// ---------------------------------------------------------------------------------------------
// Float RGB canvas
// ---------------------------------------------------------------------------------------------

class Canvas {
  constructor(w, h) {
    this.w = w;
    this.h = h;
    this.px = new Float32Array(w * h * 3);
  }
  get(x, y) {
    const i = (y * this.w + x) * 3;
    return [this.px[i], this.px[i + 1], this.px[i + 2]];
  }
  blend(x, y, rgb, a) {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h || a <= 0) return;
    const i = (y * this.w + x) * 3;
    const k = Math.min(1, a);
    this.px[i] += (rgb[0] - this.px[i]) * k;
    this.px[i + 1] += (rgb[1] - this.px[i + 1]) * k;
    this.px[i + 2] += (rgb[2] - this.px[i + 2]) * k;
  }
  scale(x, y, f) {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const i = (y * this.w + x) * 3;
    this.px[i] *= f;
    this.px[i + 1] *= f;
    this.px[i + 2] *= f;
  }
  fill(fn) {
    for (let y = 0; y < this.h; y++) {
      for (let x = 0; x < this.w; x++) {
        const c = fn(x, y);
        const i = (y * this.w + x) * 3;
        this.px[i] = c[0];
        this.px[i + 1] = c[1];
        this.px[i + 2] = c[2];
      }
    }
  }
  rect(x, y, w, h, rgb, a = 1) {
    const x0 = Math.max(0, Math.round(x));
    const y0 = Math.max(0, Math.round(y));
    const x1 = Math.min(this.w, Math.round(x + w));
    const y1 = Math.min(this.h, Math.round(y + h));
    for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) this.blend(xx, yy, rgb, a);
  }
  disc(cx, cy, r, rgb, a = 1) {
    for (let y = Math.floor(cy - r); y <= cy + r; y++) {
      for (let x = Math.floor(cx - r); x <= cx + r; x++) {
        const d = Math.hypot(x - cx, y - cy);
        if (d <= r) this.blend(x, y, rgb, a * Math.min(1, r - d + 0.5));
      }
    }
  }
  /** Thick line with soft edges. */
  line(x0, y0, x1, y1, width, rgb, a = 1) {
    const len = Math.hypot(x1 - x0, y1 - y0) || 1;
    const steps = Math.ceil(len);
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      this.disc(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, width / 2, rgb, a * 0.35);
    }
  }
  /** Applies fn(x, y, current) -> {rgb, a} for every pixel inside the bbox. */
  each(x0, y0, x1, y1, fn) {
    for (let y = Math.max(0, Math.floor(y0)); y < Math.min(this.h, Math.ceil(y1)); y++) {
      for (let x = Math.max(0, Math.floor(x0)); x < Math.min(this.w, Math.ceil(x1)); x++) fn(x, y);
    }
  }
  grain(rng, amount) {
    for (let i = 0; i < this.px.length; i += 3) {
      const n = (rng() + rng() - 1) * amount;
      this.px[i] += n;
      this.px[i + 1] += n;
      this.px[i + 2] += n * 1.05;
    }
  }
  /** Radial lighting falloff (vignette) + global light tint so it reads like a phone photo. */
  light(cx, cy, strength) {
    const maxD = Math.hypot(this.w, this.h) / 2;
    for (let y = 0; y < this.h; y++) {
      for (let x = 0; x < this.w; x++) {
        const d = Math.hypot(x - cx, y - cy) / maxD;
        this.scale(x, y, 1 - strength * d * d);
      }
    }
  }
  /**
   * Coarse lighting, which is what a 9x8 dHash actually sees: a shadow field fixed to the scene
   * (same spot -> same field) times the photo's own light direction and hotspot. Without it every
   * placeholder hashes almost alike (flat wall + centred vignette) and unrelated tickets look reused.
   */
  relight(sceneSeed, lightSeed) {
    const field = valueNoise(rngFrom(sceneSeed ^ 0x51ad0), this.w, this.h, Math.round(this.w / 5));
    const lr = rngFrom(lightSeed);
    const ang = lr() * Math.PI * 2;
    const slope = lr.range(0.2, 0.32);
    const hx = this.w * lr.range(0.15, 0.85);
    const hy = this.h * lr.range(0.15, 0.85);
    const hot = lr.range(0.22, 0.36);
    const half = Math.hypot(this.w, this.h) / 2;
    const c = Math.cos(ang);
    const sn = Math.sin(ang);
    for (let y = 0; y < this.h; y++) {
      for (let x = 0; x < this.w; x++) {
        const d = Math.hypot(x - hx, y - hy) / half;
        const grad = ((x - this.w / 2) * c + (y - this.h / 2) * sn) / half;
        this.scale(x, y, (1 + 0.35 * field(x, y)) * (1 + slope * grad) * (1 - hot * d * d));
      }
    }
  }
  /** Copies a w x h window centred at (ox + w/2, oy + h/2), magnified by `zoom`, with brightness `gain`. */
  toJimp(ox, oy, w, h, gain = 1, zoom = 1) {
    const img = new Jimp({ width: w, height: h, color: 0x000000ff });
    const { data } = img.bitmap;
    const cx = ox + w / 2;
    const cy = oy + h / 2;
    const at = (x, y, k) => this.px[(Math.min(this.h - 1, Math.max(0, y)) * this.w + Math.min(this.w - 1, Math.max(0, x))) * 3 + k];
    for (let y = 0; y < h; y++) {
      const sy = cy + (y + 0.5 - h / 2) / zoom - 0.5;
      const y0 = Math.floor(sy);
      const fy = sy - y0;
      for (let x = 0; x < w; x++) {
        const sx = cx + (x + 0.5 - w / 2) / zoom - 0.5;
        const x0 = Math.floor(sx);
        const fx = sx - x0;
        const o = (y * w + x) * 4;
        for (let k = 0; k < 3; k++) {
          const v =
            (at(x0, y0, k) * (1 - fx) + at(x0 + 1, y0, k) * fx) * (1 - fy) + (at(x0, y0 + 1, k) * (1 - fx) + at(x0 + 1, y0 + 1, k) * fx) * fy;
          data[o + k] = clamp(v * gain);
        }
        data[o + 3] = 255;
      }
    }
    return img;
  }
}

const clamp = (v) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const shade = (c, f) => [c[0] * f, c[1] * f, c[2] * f];

/** Random-walk crack polyline from (x, y) heading `angle`. */
function crackPath(rng, x, y, angle, length, step = 7) {
  const pts = [[x, y]];
  let a = angle;
  for (let d = 0; d < length; d += step) {
    a += rng.range(-0.45, 0.45);
    a = angle + Math.max(-0.7, Math.min(0.7, a - angle));
    x += Math.cos(a) * step;
    y += Math.sin(a) * step;
    pts.push([x, y]);
  }
  return pts;
}

function drawCrack(cv, pts, width, color, alpha = 1) {
  for (let i = 1; i < pts.length; i++) {
    const t = i / pts.length;
    const wdt = Math.max(1.2, width * (1 - 0.65 * t));
    // shadow + lit edge so it reads as a real fissure rather than a pen line
    cv.line(pts[i - 1][0] + 1.5, pts[i - 1][1] + 1.5, pts[i][0] + 1.5, pts[i][1] + 1.5, wdt + 1.5, shade(color, 1.6), alpha * 0.35);
    cv.line(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1], wdt, color, alpha);
  }
}

function bbox(pts, pad = 0) {
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return [Math.min(...xs) - pad, Math.min(...ys) - pad, Math.max(...xs) + pad, Math.max(...ys) + pad];
}

/** Irregular blob membership: returns 0..1 coverage and edge factor. */
function blobField(rng, cx, cy, r) {
  const harmonics = Array.from({ length: 5 }, (_, k) => ({ f: k + 2, p: rng() * Math.PI * 2, a: rng.range(0.04, 0.12) }));
  return (x, y) => {
    const ang = Math.atan2(y - cy, x - cx);
    let rr = r;
    for (const hm of harmonics) rr *= 1 + hm.a * Math.sin(hm.f * ang + hm.p);
    const d = Math.hypot(x - cx, y - cy) / rr;
    return d;
  };
}

function assetPlate(cv, x, y, text, { bg = [246, 246, 240], ink = [25, 30, 40], scale = 3 } = {}) {
  const tw = measureText(text, scale);
  const w = tw + 28;
  const hgt = 7 * scale + 22;
  cv.rect(x + 3, y + 4, w, hgt, [0, 0, 0], 0.25);
  cv.rect(x, y, w, hgt, bg, 1);
  cv.rect(x, y, w, 4, [200, 40, 40], 1);
  const tmp = { width: w, height: hgt, data: Buffer.alloc(w * hgt * 4) };
  drawText(tmp, text, 14, 12, { scale, color: [...ink, 255] });
  for (let yy = 0; yy < hgt; yy++) {
    for (let xx = 0; xx < w; xx++) {
      const o = (yy * w + xx) * 4;
      if (tmp.data[o + 3]) cv.blend(Math.round(x + xx), Math.round(y + yy), ink, 1);
    }
  }
  return { w, h: hgt };
}

// ---------------------------------------------------------------------------------------------
// Scenes. state: 'defect' | 'still' | 'repaired' | 'clean'
// ---------------------------------------------------------------------------------------------

function wallScene(cv, seed, state, tag, defectSeed) {
  const rng = rngFrom(seed);
  const base = rng.pick([
    [226, 218, 200],
    [214, 220, 224],
    [232, 226, 214],
    [205, 212, 196],
    [222, 214, 222],
  ]);
  const n1 = valueNoise(rng, cv.w, cv.h, 220);
  const n2 = valueNoise(rng, cv.w, cv.h, 40);
  cv.fill((x, y) => shade(base, 1 + n1(x, y) * 0.035 + n2(x, y) * 0.015));

  // door frame or column edge
  const frameX = rng() < 0.5 ? rng.int(30, 140) : rng.int(cv.w - 180, cv.w - 70);
  const frameC = rng.pick([[150, 110, 70], [235, 235, 232], [90, 95, 105]]);
  cv.rect(frameX, 0, 46, cv.h, frameC, 1);
  cv.rect(frameX + 46, 0, 5, cv.h, [0, 0, 0], 0.18);
  cv.rect(frameX + 6, 0, 3, cv.h, [255, 255, 255], 0.2);

  // skirting
  const sk = rng.int(60, 90);
  const skC = rng.pick([[245, 245, 242], [120, 100, 80], [70, 72, 78]]);
  cv.rect(0, cv.h - sk, cv.w, sk, skC, 1);
  cv.rect(0, cv.h - sk, cv.w, 4, [0, 0, 0], 0.2);
  cv.rect(0, cv.h - sk + 4, cv.w, 3, [255, 255, 255], 0.25);

  // outlet / switch plate
  const ox = frameX < cv.w / 2 ? rng.int(frameX + 160, cv.w - 380) : rng.int(120, frameX - 420);
  const oy = rng.int(cv.h * 0.35, cv.h * 0.62);
  cv.rect(ox + 4, oy + 5, 78, 118, [0, 0, 0], 0.22);
  cv.rect(ox, oy, 78, 118, [244, 244, 240], 1);
  cv.rect(ox + 22, oy + 26, 8, 22, [40, 40, 40], 1);
  cv.rect(ox + 48, oy + 26, 8, 22, [40, 40, 40], 1);
  cv.rect(ox + 22, oy + 70, 8, 22, [40, 40, 40], 1);
  cv.rect(ox + 48, oy + 70, 8, 22, [40, 40, 40], 1);
  // conduit / cable tray along the top
  if (rng() < 0.6) {
    const cy = rng.int(40, 120);
    cv.rect(0, cy, cv.w, 22, [200, 202, 205], 1);
    cv.rect(0, cy + 22, cv.w, 4, [0, 0, 0], 0.15);
  }
  // the defect: crack from near the outlet heading down/right
  const dr = rngFrom(defectSeed);
  const sx = ox + dr.range(90, 260);
  const sy = oy + dr.range(-120, 40);
  const main = crackPath(dr, sx, sy, dr.range(0.6, 1.3), dr.range(300, 420));
  const branches = [0.35, 0.6].map((f) => {
    const p = main[Math.floor(main.length * f)];
    return crackPath(dr, p[0], p[1], dr.range(-0.4, 2.4), dr.range(60, 130), 6);
  });
  if (state === 'defect' || state === 'still') {
    const col = [62, 56, 50];
    drawCrack(cv, main, 5.5, col);
    for (const b of branches) drawCrack(cv, b, 3, col, 0.9);
    if (state === 'still') {
      // quick lick of paint over part of it; the crack still shows through
      const [x0, y0, x1, y1] = bbox(main.slice(0, Math.floor(main.length / 2)), 18);
      cv.each(x0, y0, x1, y1, (x, y) => cv.blend(x, y, mix(base, [255, 255, 255], 0.12), 0.45));
    }
  } else if (state === 'repaired') {
    const [x0, y0, x1, y1] = bbox([...main, ...branches.flat()], 26);
    const edge = valueNoise(dr, cv.w, cv.h, 18);
    const patch = mix(base, [255, 255, 255], 0.1);
    cv.each(x0 - 10, y0 - 10, x1 + 10, y1 + 10, (x, y) => {
      const inside = Math.min(x - x0, x1 - x, y - y0, y1 - y) + edge(x, y) * 8;
      if (inside > 0) cv.blend(x, y, patch, Math.min(0.85, inside / 10));
    });
  }
  assetPlate(cv, ox + 100, oy - 10, tag);
}

function ceilingScene(cv, seed, state, tag, defectSeed) {
  const rng = rngFrom(seed);
  const s = rng.int(170, 230);
  const offX = rng.int(0, s);
  const offY = rng.int(0, s);
  const tile = rng.pick([[238, 236, 230], [232, 233, 230], [240, 238, 234]]);
  const n1 = valueNoise(rng, cv.w, cv.h, 160);
  cv.fill((x, y) => shade(tile, 1 + n1(x, y) * 0.03));
  // fissured speckle
  const speck = Math.floor((cv.w * cv.h) / 120);
  for (let i = 0; i < speck; i++) {
    const x = rng.int(0, cv.w - 1);
    const y = rng.int(0, cv.h - 1);
    cv.blend(x, y, [150, 148, 140], rng.range(0.2, 0.6));
    if (rng() < 0.3) cv.blend(x + 1, y, [150, 148, 140], 0.3);
  }
  const cell = (cx, cy) => [offX + cx * s - s, offY + cy * s - s];
  // fixtures: light panel and vent in seeded cells
  const cols = Math.ceil(cv.w / s) + 1;
  const rows = Math.ceil(cv.h / s) + 1;
  const lightCell = [rng.int(1, cols - 2), rng.int(1, rows - 2)];
  let ventCell = [rng.int(1, cols - 2), rng.int(1, rows - 2)];
  if (ventCell[0] === lightCell[0] && ventCell[1] === lightCell[1]) ventCell = [ventCell[0] + 1, ventCell[1]];
  {
    const [x, y] = cell(...lightCell);
    cv.rect(x + 6, y + 6, s - 12, s - 12, [252, 252, 248], 1);
    for (let k = 1; k < 6; k++) cv.rect(x + 6 + ((s - 12) * k) / 6, y + 6, 3, s - 12, [205, 205, 205], 1);
    cv.rect(x + 6, y + 6, s - 12, 6, [210, 210, 210], 1);
  }
  {
    const [x, y] = cell(...ventCell);
    cv.rect(x + 20, y + 20, s - 40, s - 40, [222, 223, 224], 1);
    for (let k = 0; k < 8; k++) cv.rect(x + 30, y + 30 + ((s - 70) * k) / 7, s - 60, 4, [120, 122, 125], 0.8);
  }
  // grid
  for (let gx = offX - s; gx < cv.w + s; gx += s) {
    cv.rect(gx - 4, 0, 8, cv.h, [214, 214, 212], 1);
    cv.rect(gx + 4, 0, 2, cv.h, [0, 0, 0], 0.12);
  }
  for (let gy = offY - s; gy < cv.h + s; gy += s) {
    cv.rect(0, gy - 4, cv.w, 8, [214, 214, 212], 1);
    cv.rect(0, gy + 4, cv.w, 2, [0, 0, 0], 0.12);
  }
  // sprinkler head
  const [spx, spy] = cell(lightCell[0] + (lightCell[0] > 1 ? -1 : 1), lightCell[1]);
  cv.disc(spx + s / 2, spy + s / 2, 14, [190, 190, 192]);
  cv.disc(spx + s / 2, spy + s / 2, 6, [200, 60, 50]);
  // tag on the grid
  assetPlate(cv, offX + s * 0.15, Math.min(cv.h - 60, offY + s * 2 + 12), tag, { scale: 2 });

  const dr = rngFrom(defectSeed);
  const cellOf = (px, py) => [Math.floor((px - offX + s) / s), Math.floor((py - offY + s) / s)];
  let stainCell = cellOf(cv.w * dr.range(0.3, 0.7), cv.h * dr.range(0.35, 0.65));
  if (stainCell[0] === lightCell[0] && stainCell[1] === lightCell[1]) stainCell = [stainCell[0] + 1, stainCell[1]];
  const [sx0, sy0] = cell(...stainCell);
  const cx = sx0 + s * dr.range(0.35, 0.65);
  const cy = sy0 + s * dr.range(0.35, 0.65);
  const r = dr.range(90, 135) * (state === 'still' ? 1.08 : 1);
  if (state === 'defect' || state === 'still') {
    const field = blobField(dr, cx, cy, r);
    const mottle = valueNoise(dr, cv.w, cv.h, 22);
    cv.each(cx - r * 1.5, cy - r * 1.5, cx + r * 1.5, cy + r * 1.5, (x, y) => {
      const d = field(x, y);
      if (d > 1) return;
      const ring = d > 0.84 ? 0.75 : 0;
      const a = 0.42 + 0.16 * mottle(x, y) + ring * (1 - Math.abs(d - 0.92) * 8);
      cv.blend(x, y, ring ? [118, 78, 38] : [158, 118, 66], Math.max(0, Math.min(0.8, a)) * (state === 'still' ? 0.85 : 1));
    });
  } else if (state === 'repaired') {
    // new tile in the stained cell: cleaner, slightly whiter
    cv.each(sx0 + 4, sy0 + 4, sx0 + s - 4, sy0 + s - 4, (x, y) => cv.blend(x, y, [247, 246, 242], 0.65));
  }
}

function tileScene(cv, seed, state, tag, defectSeed) {
  const rng = rngFrom(seed);
  const t = rng.int(115, 165);
  const g = rng.int(4, 7);
  const base = rng.pick([[178, 182, 188], [196, 186, 170], [150, 160, 170], [210, 205, 195], [120, 125, 120]]);
  const grout = shade(base, 0.62);
  const offX = rng.int(0, t);
  const offY = rng.int(0, t);
  const mottle = valueNoise(rng, cv.w, cv.h, 14);
  const cols = Math.ceil(cv.w / t) + 2;
  const tint = Array.from({ length: cols * (Math.ceil(cv.h / t) + 2) }, () => rng.range(0.94, 1.06));
  const tileAt = (x, y) => [Math.floor((x - offX + t) / t), Math.floor((y - offY + t) / t)];
  cv.fill((x, y) => {
    const [i, j] = tileAt(x, y);
    const lx = (x - offX + t) % t;
    const ly = (y - offY + t) % t;
    if (lx < g || ly < g) return grout;
    const f = tint[j * cols + i] ?? 1;
    const edge = lx < g + 3 || ly < g + 3 ? 0.93 : 1;
    return shade(base, f * edge * (1 + mottle(x, y) * 0.035));
  });
  // threshold strip / drain
  if (rng() < 0.5) {
    const y = rng.int(30, 140);
    cv.rect(0, y, cv.w, 34, [170, 172, 176], 1);
    for (let x = 0; x < cv.w; x += 12) cv.rect(x, y + 6, 6, 22, [120, 122, 126], 1);
  } else {
    const dx = rng.int(120, cv.w - 120);
    const dy = rng.int(cv.h * 0.6, cv.h - 100);
    cv.disc(dx, dy, 46, [140, 142, 146]);
    for (let k = -30; k <= 30; k += 12) cv.rect(dx + k - 2, dy - 30, 4, 60, [40, 40, 40], 1);
  }
  assetPlate(cv, rng.int(40, cv.w - 340), rng.int(cv.h - 130, cv.h - 80), tag, { scale: 2, bg: [250, 220, 60] });

  const dr = rngFrom(defectSeed);
  const [ti, tj] = tileAt(cv.w * dr.range(0.35, 0.65), cv.h * dr.range(0.38, 0.6));
  const x0 = offX + ti * t - t + g;
  const y0 = offY + tj * t - t + g;
  const sz = t - g;
  if (state === 'defect' || state === 'still') {
    const ix = x0 + sz * dr.range(0.3, 0.7);
    const iy = y0 + sz * dr.range(0.3, 0.7);
    const rays = dr.int(4, 6);
    for (let k = 0; k < rays; k++) {
      const a = (k / rays) * Math.PI * 2 + dr.range(-0.3, 0.3);
      const pts = crackPath(dr, ix, iy, a, sz * 0.9, 5).filter(([x, y]) => x > x0 && x < x0 + sz && y > y0 && y < y0 + sz);
      drawCrack(cv, pts, 4.2, [40, 40, 44]);
    }
    // missing corner chip
    const cxr = dr() < 0.5 ? x0 : x0 + sz;
    const cyr = dr() < 0.5 ? y0 : y0 + sz;
    const chip = sz * dr.range(0.38, 0.5);
    cv.each(Math.min(cxr, cxr + (cxr === x0 ? chip : -chip)), Math.min(cyr, cyr + (cyr === y0 ? chip : -chip)), Math.max(cxr, cxr + (cxr === x0 ? chip : -chip)), Math.max(cyr, cyr + (cyr === y0 ? chip : -chip)), (x, y) => {
      const d = Math.abs(x - cxr) + Math.abs(y - cyr) + mottle(x * 3, y * 3) * 6;
      if (d < chip) cv.blend(x, y, d > chip - 5 ? [45, 42, 40] : [92, 86, 78], 1);
    });
    if (state === 'still') cv.each(ix - 30, iy - 30, ix + 30, iy + 30, (x, y) => cv.blend(x, y, grout, 0.25));
  } else if (state === 'repaired') {
    const fresh = mix(base, [255, 255, 255], 0.08);
    cv.each(x0, y0, x0 + sz, y0 + sz, (x, y) => cv.blend(x, y, shade(fresh, 1 + mottle(x, y) * 0.02), 1));
    // fresh (lighter) grout around the new tile
    const fg = mix(grout, [255, 255, 255], 0.3);
    cv.rect(x0 - g, y0 - g, sz + 2 * g, g, fg);
    cv.rect(x0 - g, y0 + sz, sz + 2 * g, g, fg);
    cv.rect(x0 - g, y0, g, sz, fg);
    cv.rect(x0 + sz, y0, g, sz, fg);
  }
}

function pipeScene(cv, seed, state, tag, defectSeed) {
  const rng = rngFrom(seed);
  const wall = rng.pick([[168, 168, 162], [182, 176, 168], [150, 156, 160]]);
  const n1 = valueNoise(rng, cv.w, cv.h, 90);
  const n2 = valueNoise(rng, cv.w, cv.h, 9);
  cv.fill((x, y) => shade(wall, 1 + n1(x, y) * 0.06 + n2(x, y) * 0.03));
  // formwork lines
  for (let y = rng.int(60, 180); y < cv.h; y += rng.int(180, 260)) cv.rect(0, y, cv.w, 2, [0, 0, 0], 0.12);
  const paint = rng.pick([[60, 110, 170], [175, 62, 52], [80, 140, 88], [200, 200, 205]]);
  const d = rng.int(70, 100);
  const py = rng.int(cv.h * 0.22, cv.h * 0.42);
  const drawPipe = (y, dia, col) => {
    cv.rect(0, y + dia + 6, cv.w, 14, [0, 0, 0], 0.18);
    for (let k = 0; k < dia; k++) {
      const f = 0.55 + 0.6 * Math.sin((k / dia) * Math.PI) ** 0.7 + (k < dia * 0.3 ? 0.12 : 0);
      cv.rect(0, y + k, cv.w, 1, shade(col, f), 1);
    }
  };
  drawPipe(py, d, paint);
  // second, thinner pipe
  const p2 = rng() < 0.7 ? py + d + rng.int(60, 140) : null;
  if (p2) drawPipe(p2, Math.round(d * 0.55), rng.pick([[120, 120, 125], [210, 180, 60]]));
  // brackets
  for (let x = rng.int(40, 140); x < cv.w; x += rng.int(260, 360)) {
    cv.rect(x, py - 18, 14, d + 36, [80, 82, 86], 1);
    cv.rect(x - 10, py - 26, 34, 10, [90, 92, 96], 1);
  }
  // valve wheel
  const vx = rng.int(120, cv.w - 160);
  cv.rect(vx - 8, py - 70, 16, 70, [70, 70, 74], 1);
  cv.disc(vx, py - 80, 36, [190, 40, 40]);
  cv.disc(vx, py - 80, 26, wall);
  cv.disc(vx, py - 80, 8, [190, 40, 40]);
  // joint position away from the valve
  const dr = rngFrom(defectSeed);
  let jx = rng.int(160, cv.w - 160);
  if (Math.abs(jx - vx) < 140) jx = (jx + cv.w / 2) % (cv.w - 200) + 100;
  const flange = (col) => {
    cv.rect(jx - 16, py - 12, 32, d + 24, col, 1);
    for (const by of [py - 4, py + d + 2]) for (const bx of [jx - 10, jx + 6]) cv.disc(bx + 2, by + 2, 4, [40, 40, 40]);
  };
  assetPlate(cv, Math.min(cv.w - 320, jx + 60), py + Math.round(d * 0.25), tag, { scale: 2, bg: [250, 220, 60] });

  if (state === 'defect' || state === 'still') {
    flange([110, 96, 84]);
    // rust streak + wet patch below the joint
    const len = dr.range(220, 320);
    const streak = valueNoise(dr, cv.w, cv.h, 6);
    cv.each(jx - 40, py + d, jx + 40, py + d + len, (x, y) => {
      const t = (y - py - d) / len;
      const half = 24 * (1 - t * 0.6) + streak(x, y) * 6;
      const dx = Math.abs(x - jx - Math.sin(y / 40) * 6);
      if (dx < half) cv.blend(x, y, [128, 70, 34], 0.55 * (1 - t) * (1 - dx / half) + 0.1);
    });
    const field = blobField(dr, jx + dr.range(-30, 30), py + d + len * 0.85, dr.range(80, 110));
    cv.each(jx - 200, py + d, jx + 200, py + d + len + 160, (x, y) => {
      const f = field(x, y);
      if (f < 1) cv.scale(x, y, 0.72 + 0.2 * f);
    });
    for (let k = 0; k < 5; k++) cv.disc(jx + dr.range(-10, 10), py + d + 14 + k * dr.range(18, 30), 4, [70, 90, 110], 0.7);
    if (state === 'still') cv.rect(jx - 18, py - 14, 36, 10, [200, 200, 205], 0.8); // new-looking cap, leak continues
  } else if (state === 'repaired') {
    flange([196, 198, 204]);
    cv.rect(jx - 20, py + 10, 40, d - 20, [215, 217, 222], 1); // new stainless clamp
    cv.rect(jx - 20, py + 10, 40, 4, [255, 255, 255], 0.5);
    cv.each(jx - 30, py + d, jx + 30, py + d + 200, (x, y) => cv.blend(x, y, [128, 70, 34], 0.06)); // faint residue
  } else {
    flange([110, 112, 118]);
  }
}

const RENDERERS = { wall: wallScene, ceiling: ceilingScene, tile: tileScene, pipe: pipeScene };

// ---------------------------------------------------------------------------------------------
// Photos
// ---------------------------------------------------------------------------------------------

export async function encodeJpeg(img, maxBytes = MAX_BYTES) {
  for (const q of [82, 76, 70, 64, 58, 52, 46, 40]) {
    const buf = await img.getBuffer(JimpMime.jpeg, { quality: q });
    if (buf.length <= maxBytes) return buf;
  }
  img.resize({ w: Math.round(img.bitmap.width * 0.75), h: Math.round(img.bitmap.height * 0.75) });
  return img.getBuffer(JimpMime.jpeg, { quality: 60 });
}

/**
 * Renders one photo of a scene. `shot` = {dx, dy, zoom?, gain, grainSeed, lightSeed}.
 */
export function renderPhoto({ scene, seed, state, tag, defectSeed, W, H, M, shot }) {
  const cv = new Canvas(W + 2 * M, H + 2 * M);
  RENDERERS[scene](cv, seed, state, tag, defectSeed);
  cv.relight(seed, shot.lightSeed ?? shot.grainSeed);
  cv.grain(rngFrom(shot.grainSeed), 7);
  return cv.toJimp(M + shot.dx, M + shot.dy, W, H, shot.gain, shot.zoom ?? 1);
}

/** Asset tag of the neighbouring asset (last number + 4): FLR-2-208 -> FLR-2-212, AHU-2-CND -> AHU-6-CND. */
export function neighbourTag(tag) {
  const s = String(tag);
  const m = /(\d+)(?!.*\d)/.exec(s);
  if (!m) return `${s}-B`;
  const next = String(Number(m[1]) + 4).padStart(m[1].length, '0');
  return s.slice(0, m.index) + next + s.slice(m.index + m[1].length);
}

/**
 * Plans the before/after render (or copy) for each case. Pure; exported for tests.
 * `variants[caseId]` re-seeds a case (generate() bumps it until the photo hashes are far enough
 * apart from every other case's; see photoHashProblems).
 */
export function planPhotos(cases, variants = {}) {
  const byId = new Map(cases.map((c) => [c.id, c]));
  const seedOf = (id) => hashSeed(variants[id] ? `${id}~${variants[id]}` : id);
  // The repair visit: a different time of day (light), a step to the side and a bit closer.
  const repairShot = (id) => {
    const sd = seedOf(id);
    const r = rngFrom(sd ^ 0xa5a5);
    return { dx: r.int(-30, 30), dy: r.int(-24, 24), zoom: r.range(1.08, 1.18), gain: r.range(0.94, 1.06), grainSeed: sd ^ 2, lightSeed: sd ^ 0xb00b };
  };
  return cases.map((c) => {
    const seed = seedOf(c.id);
    const tag = c.meta.assetTag || c.id.toUpperCase();
    const src = c.scenario === 'recurrence' ? byId.get(c.meta.recurrenceOf) : null;
    const sceneSeed = src ? seedOf(src.id) : seed;
    const before = { scene: c.scene, seed: sceneSeed, state: 'defect', tag, defectSeed: sceneSeed ^ 0x5eed, shot: { dx: 0, dy: 0, zoom: 1, gain: 1, grainSeed: seed ^ 1, lightSeed: seed ^ 0x1e1e } };
    // Came back: shot from where the earlier repair photo was taken, so it matches that ticket.
    if (src) {
      const prev = repairShot(src.id);
      before.shot = { ...prev, dx: prev.dx + 9, dy: prev.dy - 6, gain: 0.97, grainSeed: seed ^ 3 };
    }
    const jitter = repairShot(c.id);
    const r = rngFrom(seed ^ 0x5a5a);
    let after;
    switch (c.scenario) {
      case 'pass':
        after = { render: { ...before, state: 'repaired', shot: jitter } };
        break;
      case 'recurrence':
        // Wider, recentred framing: must not look like a copy of the earlier ticket's after photo.
        after = { render: { ...before, state: 'repaired', shot: { ...jitter, dx: -Math.sign(before.shot.dx || 1) * 28, zoom: 1.3 } } };
        break;
      case 'fail':
        // Partial repair (paint over part of the crack / a cleaner edge) seen from a clearly different spot.
        after = { render: { ...before, state: 'still', shot: { ...jitter, zoom: jitter.zoom + 0.1 } } };
        break;
      case 'wrong-place':
        // The neighbouring asset: different room layout and a different asset plate.
        after = { render: { ...before, seed: seed ^ 0x777, defectSeed: seed ^ 0x778, tag: neighbourTag(tag), state: 'clean', shot: jitter } };
        break;
      case 'uncertain':
        after = { render: { ...before, state: 'repaired', shot: { ...jitter, zoom: 1, gain: 0.32 } }, degrade: { rotate: r.pick([-24, 21, 27]), zoom: 0.58, blur: 5 } };
        break;
      case 'identical':
        after = { copyOf: { id: c.id, which: 'before' } };
        break;
      case 'reused':
        after = { copyOf: { id: c.meta.reuseAfterFrom, which: 'after' } };
        break;
      default:
        throw new Error(`Unknown scenario ${c.scenario} for ${c.id}`);
    }
    return { id: c.id, before, after };
  });
}

/** Rotate + off-centre crop + blur: the "can't tell" after photo. */
function degrade(img, { rotate, zoom, blur }, W, H) {
  img.rotate(rotate);
  const cw = Math.round(img.bitmap.width * zoom);
  const ch = Math.round(img.bitmap.height * zoom);
  img.crop({ x: Math.round((img.bitmap.width - cw) * 0.8), y: Math.round((img.bitmap.height - ch) * 0.25), w: cw, h: ch });
  img.resize({ w: W, h: H });
  img.blur(blur);
  return img;
}

/** Builds the manifest the Audit UI reads (static/audit/public/sample/manifest.json). */
export function buildManifest(cases, { source = 'placeholder', files = {} } = {}) {
  const ordered = [...cases.filter((c) => c.kind === 'history'), ...cases.filter((c) => c.kind !== 'history')];
  return {
    version: 1,
    source,
    generatedAt: new Date().toISOString(),
    cases: ordered.map((c) => ({
      id: c.id,
      kind: c.kind,
      scenario: c.scenario ?? null,
      meta: c.meta,
      before: files[c.id]?.before ?? `sample/${c.id}/before.jpg`,
      after: files[c.id]?.after === null ? null : files[c.id]?.after ?? `sample/${c.id}/after.jpg`,
    })),
  };
}

/** dHash limits the bundled set must meet (src/contracts.js THRESHOLDS: IDENTICAL 4, REUSED 8, RECURRENCE_CANDIDATE 18). */
export const PHOTO_HASH_RULES = Object.freeze({
  afterVsOtherCase: 12, // > this: an after photo never looks reused from an unrelated ticket
  beforeVsOtherCase: 18, // > this: unrelated tickets are never recurrence candidates
  beforeVsAfter: 10, // >= this for rendered afters: never "identical to before" (DHASH_IDENTICAL 4), with margin
  recurrenceBeforeVsSourceAfter: 18, // <= this: the came-back ticket is found as a candidate
});

/** Cases whose photos are meant to match (recurrence pair). */
const relatedPair = (a, b) => a.meta?.recurrenceOf === b.id || b.meta?.recurrenceOf === a.id;

/**
 * Hash problems of case `c` (photo hashes hb/ha) against already-accepted photos `hashes`
 * (Map `${id}/${which}` -> dhash). Pure; exported for tests. Returns human-readable problems.
 */
export function photoHashProblems(c, { before: hb, after: ha }, hashes, casesById) {
  const R = PHOTO_HASH_RULES;
  const problems = [];
  for (const [k, h] of hashes) {
    const [id, which] = k.split('/');
    if (id === c.id) continue;
    const other = casesById.get(id);
    const related = other && relatedPair(c, other);
    const reusePair = c.meta?.reuseAfterFrom === id || other?.meta?.reuseAfterFrom === c.id;
    const db = hamming(hb, h);
    if (!related && db <= R.beforeVsOtherCase) problems.push(`${c.id}/before ~ ${k} = ${db}`);
    if (ha) {
      const da = hamming(ha, h);
      const intended = (reusePair && which === 'after') || (c.scenario === 'reused' && c.meta?.reuseAfterFrom === id);
      if (!intended && da <= R.afterVsOtherCase) problems.push(`${c.id}/after ~ ${k} = ${da}`);
    }
    if (related && c.meta?.recurrenceOf === id && which === 'after' && db > R.recurrenceBeforeVsSourceAfter) {
      problems.push(`${c.id}/before vs ${k} = ${db} (recurrence not detectable)`);
    }
  }
  if (ha && !['identical', 'reused'].includes(c.scenario)) {
    const d = hamming(hb, ha);
    if (d < R.beforeVsAfter) problems.push(`${c.id} before ~ after = ${d}`);
  }
  return problems;
}

export async function generate({ out = DEFAULT_OUT, W = 1024, H = 768, cases = SAMPLE_CASES, log = console.log, maxVariants = 40 } = {}) {
  const M = 40;
  await mkdir(out, { recursive: true });
  // drop stale case folders (keeps anything that isn't a generated case dir)
  for (const e of await readdir(out).catch(() => [])) {
    if (/^(history|live)-\d+$/.test(e) && !cases.some((c) => c.id === e)) await rm(path.join(out, e), { recursive: true, force: true });
  }
  const casesById = new Map(cases.map((c) => [c.id, c]));
  const variants = {};
  const bytes = new Map(); // `${id}/${which}` -> Buffer
  const hashes = new Map(); // `${id}/${which}` -> dhash
  // Sources (reused / recurrence) come first in SAMPLE_CASES, so copies can read their bytes.
  for (const c of cases) {
    let best = null;
    for (let v = 0; v < maxVariants; v++) {
      variants[c.id] = v;
      const p = planPhotos(cases, variants).find((x) => x.id === c.id);
      const before = await encodeJpeg(renderPhoto({ ...p.before, W, H, M }));
      let after = null;
      if (p.after.render) {
        let img = renderPhoto({ ...p.after.render, W, H, M });
        if (p.after.degrade) img = degrade(img, p.after.degrade, W, H);
        after = await encodeJpeg(img);
      } else if (p.after.copyOf.id === c.id) {
        after = before;
      } else {
        after = bytes.get(`${p.after.copyOf.id}/${p.after.copyOf.which}`);
        if (!after) throw new Error(`${c.id}: copy source ${p.after.copyOf.id} must come earlier in the case list`);
      }
      const h = { before: await dhash(before), after: await dhash(after) };
      const problems = photoHashProblems(c, h, hashes, casesById);
      if (!best || problems.length < best.problems.length) best = { v, before, after, h, problems };
      if (!problems.length) break;
    }
    if (best.problems.length) log(`WARN ${c.id}: ${best.problems.join('; ')}`);
    variants[c.id] = best.v;
    for (const [which, buf] of [['before', best.before], ['after', best.after]]) {
      await mkdir(path.join(out, c.id), { recursive: true });
      await writeFile(path.join(out, c.id, `${which}.jpg`), buf);
      bytes.set(`${c.id}/${which}`, buf);
      hashes.set(`${c.id}/${which}`, best.h[which]);
    }
  }
  const manifest = buildManifest(cases);
  await writeFile(path.join(out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  let total = 0;
  for (const [k, b] of bytes) {
    total += b.length;
    if (b.length > MAX_BYTES) log(`WARN ${k} is ${Math.round(b.length / 1024)} KB`);
  }
  log(`Wrote ${bytes.size} photos (${Math.round(total / 1024)} KB) for ${cases.length} cases + manifest.json to ${path.relative(REPO, out)}`);
  log(`Variants: ${JSON.stringify(Object.fromEntries(Object.entries(variants).filter(([, v]) => v)))}`);
  return manifest;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const opt = (name) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : null;
  };
  const size = (opt('--size') || '1024x768').split('x').map(Number);
  generate({ out: opt('--out') ? path.resolve(opt('--out')) : DEFAULT_OUT, W: size[0], H: size[1] }).catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
