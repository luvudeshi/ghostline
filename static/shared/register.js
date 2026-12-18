/**
 * Automatic photo registration: estimates the similarity transform (shift, scale, small rotation) that lines the
 * AFTER photo up with the BEFORE photo, so the wipe and ghost views compare the same pixels even when the
 * technician stood a little to the side or a step closer.
 *
 * Pure maths, no DOM: runs in a Web Worker, on the main thread, or in node (unit-tested in
 * test/ui-shared.register.test.js). Source of truth is static/shared/register.js; each app gets a generated copy
 * at src/lib/register.js (node static/shared/sync-tokens.mjs).
 *
 * Method (all on downscaled grayscale):
 *  1. Band-pass each image (small blur minus large blur), so lighting changes and flat walls do not dominate.
 *  2. Coarse search on a 64px pyramid level: for a grid of scales (0.8 to 1.25) and rotations (-6 to 6 degrees),
 *     warp the after image and find the best shift by phase correlation (FFT). The strongest peaks are checked
 *     with normalized cross-correlation (NCC).
 *  3. Refine all four parameters by pattern search on NCC at 128px and 256px.
 *  4. Confidence comes from the NCC of the lined-up band-passed images and how much of the frame overlaps.
 *     Unrelated photos stay near zero.
 *
 * Coordinates: each photo is centred and divided by its own width, so u runs -0.5..0.5 and v runs
 * -h/2w..h/2w. The transform maps an after-photo point to the before-photo point that shows the same thing:
 *    P_before = (tx, ty) + scale * R(rotation) * P_after
 * R is a rotation in image axes (y down), so a positive rotation turns clockwise on screen, like CSS rotate().
 */

/** Confidence at or above which the UI lines the photos up by default. */
export const GOOD_REGISTRATION = 0.5;

const DEFAULTS = {
  coarseEdge: 64,
  levels: [128, 256],
  scaleRange: [0.8, 1.25],
  scaleSteps: 9,
  rotationRange: [-6, 6], // degrees
  rotationSteps: 7,
  maxShift: 0.3, // in widths
  candidates: 4,
};

const LIMITS = { logScale: Math.log(1.4), rotation: 0.2, shift: 0.38 };

/* ------------------------------------------------------------------ small image helpers */

/** RGBA bytes to luminance (Rec. 601). */
export function grayFromRGBA(rgba, w, h) {
  const n = w * h;
  const out = new Float32Array(n);
  for (let i = 0, p = 0; i < n; i += 1, p += 4) out[i] = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
  return out;
}

/** Per output index: the input indices and coverage weights of an area (box) resample from n to nn. */
function spans(n, nn) {
  const scale = n / nn;
  const idx = [];
  const wts = [];
  const start = new Uint32Array(nn + 1);
  for (let o = 0; o < nn; o += 1) {
    start[o] = idx.length;
    const a = o * scale;
    const b = Math.min(n, a + scale);
    let total = 0;
    const from = idx.length;
    for (let i = Math.floor(a); i < b; i += 1) {
      const k = Math.min(b, i + 1) - Math.max(a, i);
      if (k <= 1e-9) continue;
      idx.push(i);
      wts.push(k);
      total += k;
    }
    if (!total) {
      idx.push(Math.min(n - 1, Math.floor(a)));
      wts.push(1);
      total = 1;
    }
    for (let k = from; k < wts.length; k += 1) wts[k] /= total;
  }
  start[nn] = idx.length;
  return { start, idx: Uint32Array.from(idx), wts: Float32Array.from(wts) };
}

/** Area-weighted resize (exact box filter for downscaling). */
export function resizeArea(src, w, h, nw, nh) {
  const sx = spans(w, nw);
  const tmp = new Float32Array(nw * h);
  for (let y = 0; y < h; y += 1) {
    const row = y * w;
    const orow = y * nw;
    for (let x = 0; x < nw; x += 1) {
      let acc = 0;
      for (let k = sx.start[x]; k < sx.start[x + 1]; k += 1) acc += src[row + sx.idx[k]] * sx.wts[k];
      tmp[orow + x] = acc;
    }
  }
  const sy = spans(h, nh);
  const out = new Float32Array(nw * nh);
  for (let y = 0; y < nh; y += 1) {
    const orow = y * nw;
    for (let k = sy.start[y]; k < sy.start[y + 1]; k += 1) {
      const wt = sy.wts[k];
      const irow = sy.idx[k] * nw;
      for (let x = 0; x < nw; x += 1) out[orow + x] += tmp[irow + x] * wt;
    }
  }
  return out;
}

/** Separable box blur with clamped edges (running sums). */
function boxBlur(src, w, h, r) {
  if (r < 1) return Float32Array.from(src);
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  const n = 2 * r + 1;
  for (let y = 0; y < h; y += 1) {
    const row = y * w;
    let acc = 0;
    for (let k = -r; k <= r; k += 1) acc += src[row + Math.min(w - 1, Math.max(0, k))];
    for (let x = 0; x < w; x += 1) {
      tmp[row + x] = acc / n;
      acc += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x += 1) {
    let acc = 0;
    for (let k = -r; k <= r; k += 1) acc += tmp[Math.min(h - 1, Math.max(0, k)) * w + x];
    for (let y = 0; y < h; y += 1) {
      out[y * w + x] = acc / n;
      acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
  return out;
}

/** Band-pass: light smoothing minus a wide (two-pass box, near Gaussian) blur. */
function bandPass(g, w, h) {
  const edge = Math.max(w, h);
  const fine = boxBlur(g, w, h, Math.max(1, Math.round(edge / 192)));
  const r = Math.max(2, Math.round(edge / 40));
  const wide = boxBlur(boxBlur(g, w, h, r), w, h, r);
  const out = new Float32Array(w * h);
  for (let i = 0; i < out.length; i += 1) out[i] = fine[i] - wide[i];
  return out;
}

/**
 * One pyramid level of an image: band-passed pixels plus the factors that turn pixel centres into normalized
 * coordinates (u = (x + 0.5 - w/2) / fx, v = (y + 0.5 - h/2) / fy). fx = w and fy = h / aspect, so u and v share
 * one unit (the image width) even when rounding made the level a fraction of a pixel off the true aspect.
 */
function makeLevel(img, edge) {
  const aspect = img.aspect || img.height / img.width;
  const k = Math.min(1, edge / Math.max(img.width, img.height));
  const w = Math.max(8, Math.round(img.width * k));
  const h = Math.max(8, Math.round(img.height * k));
  const g = w === img.width && h === img.height ? img.data : resizeArea(img.data, img.width, img.height, w, h);
  return { data: bandPass(g, w, h), w, h, fx: w, fy: h / aspect };
}

/**
 * Gray pyramid source: the photo reduced once to the finest working edge, remembering the true aspect, so every
 * level is resampled from a small image instead of the full photo.
 */
function workingCopy(img, edge) {
  const aspect = img.height / img.width;
  const k = Math.min(1, edge / Math.max(img.width, img.height));
  const w = Math.max(8, Math.round(img.width * k));
  const h = Math.max(8, Math.round(img.height * k));
  if (w === img.width && h === img.height) return { data: img.data, width: w, height: h, aspect };
  return { data: resizeArea(img.data, img.width, img.height, w, h), width: w, height: h, aspect };
}

/* ------------------------------------------------------------------ warping and scoring */

/**
 * Affine map from before-level pixel indices (i, j) to after-level pixel indices (continuous; pixel k's centre
 * sits at k), for the transform p = {tx, ty, ls (log scale), th}. Returns [x0, xi, xj, y0, yi, yj].
 */
function pixelMap(p, B, A) {
  const s = Math.exp(p.ls);
  const c = Math.cos(p.th) / s;
  const sn = Math.sin(p.th) / s;
  const at = (i, j) => {
    const qx = (i + 0.5 - B.w / 2) / B.fx - p.tx;
    const qy = (j + 0.5 - B.h / 2) / B.fy - p.ty;
    // R(-th) / s
    const ua = c * qx + sn * qy;
    const va = -sn * qx + c * qy;
    return [ua * A.fx + A.w / 2 - 0.5, va * A.fy + A.h / 2 - 0.5];
  };
  const o = at(0, 0);
  const di = at(1, 0);
  const dj = at(0, 1);
  return [o[0], di[0] - o[0], dj[0] - o[0], o[1], di[1] - o[1], dj[1] - o[1]];
}

/**
 * NCC between the before level and the after level warped by `p`, over the pixels where both exist.
 * @returns {{ncc:number, overlap:number}}
 */
function nccAt(p, B, A, stride = 1) {
  const [x0, xi, xj, y0, yi, yj] = pixelMap(p, B, A);
  const aw = A.w;
  const xmax = A.w - 1;
  const ymax = A.h - 1;
  const ad = A.data;
  const bd = B.data;
  let n = 0;
  let total = 0;
  let sa = 0;
  let sb = 0;
  let saa = 0;
  let sbb = 0;
  let sab = 0;
  for (let j = 0; j < B.h; j += stride) {
    let x = x0 + xj * j;
    let y = y0 + yj * j;
    const dx = xi * stride;
    const dy = yi * stride;
    const row = j * B.w;
    for (let i = 0; i < B.w; i += stride, x += dx, y += dy) {
      total += 1;
      if (x < 0 || y < 0 || x >= xmax || y >= ymax) continue;
      const ix = x | 0;
      const iy = y | 0;
      const fx = x - ix;
      const fy = y - iy;
      const k = iy * aw + ix;
      const top = ad[k] + (ad[k + 1] - ad[k]) * fx;
      const bot = ad[k + aw] + (ad[k + aw + 1] - ad[k + aw]) * fx;
      const a = top + (bot - top) * fy;
      const b = bd[row + i];
      n += 1;
      sa += a;
      sb += b;
      saa += a * a;
      sbb += b * b;
      sab += a * b;
    }
  }
  const overlap = total ? n / total : 0;
  if (n < 16) return { ncc: 0, overlap };
  const va = saa - (sa * sa) / n;
  const vb = sbb - (sb * sb) / n;
  const den = Math.sqrt(va * vb);
  if (!(den > 1e-9)) return { ncc: 0, overlap };
  return { ncc: Math.max(-1, Math.min(1, (sab - (sa * sb) / n) / den)), overlap };
}

/**
 * Local agreement after warping: the overlap is cut into a gx x gy grid and NCC is measured per tile. A real match
 * agrees almost everywhere (apart from the repaired spot); a coincidental best fit between unrelated photos only
 * agrees in a few tiles. Tiles that are flat in both photos (bare wall) carry no evidence and are skipped.
 * @returns {{inliers:number, textured:number, ratio:number}}
 */
function tileAgreement(p, B, A, { gx = 5, gy = 4, minNcc = 0.4 } = {}) {
  const [x0, xi, xj, y0, yi, yj] = pixelMap(p, B, A);
  const n = gx * gy;
  const S = new Float64Array(n * 6); // count, sa, sb, saa, sbb, sab
  const aw = A.w;
  const ad = A.data;
  const bd = B.data;
  let gvb = 0;
  for (let i = 0; i < bd.length; i += 1) gvb += bd[i] * bd[i];
  gvb /= bd.length;
  let gva = 0;
  for (let i = 0; i < ad.length; i += 1) gva += ad[i] * ad[i];
  gva /= ad.length;
  for (let j = 0; j < B.h; j += 1) {
    const ty = Math.min(gy - 1, ((j * gy) / B.h) | 0);
    let x = x0 + xj * j;
    let y = y0 + yj * j;
    for (let i = 0; i < B.w; i += 1, x += xi, y += yi) {
      if (x < 0 || y < 0 || x >= A.w - 1 || y >= A.h - 1) continue;
      const ix = x | 0;
      const iy = y | 0;
      const fx = x - ix;
      const fy = y - iy;
      const k = iy * aw + ix;
      const top = ad[k] + (ad[k + 1] - ad[k]) * fx;
      const bot = ad[k + aw] + (ad[k + aw + 1] - ad[k + aw]) * fx;
      const a = top + (bot - top) * fy;
      const b = bd[j * B.w + i];
      const t = (ty * gx + Math.min(gx - 1, ((i * gx) / B.w) | 0)) * 6;
      S[t] += 1;
      S[t + 1] += a;
      S[t + 2] += b;
      S[t + 3] += a * a;
      S[t + 4] += b * b;
      S[t + 5] += a * b;
    }
  }
  const cell = (B.w * B.h) / n;
  let textured = 0;
  let inliers = 0;
  for (let t = 0; t < n * 6; t += 6) {
    const c = S[t];
    if (c < cell * 0.5) continue; // mostly outside the after photo
    const va = (S[t + 3] - (S[t + 1] * S[t + 1]) / c) / c;
    const vb = (S[t + 4] - (S[t + 2] * S[t + 2]) / c) / c;
    // Flat in both photos: no evidence either way.
    if (va < gva * 0.08 && vb < gvb * 0.08) continue;
    textured += 1;
    const den = Math.sqrt(va * vb) * c;
    const r = den > 1e-9 ? (S[t + 5] - (S[t + 1] * S[t + 2]) / c) / den : 0;
    if (r >= minNcc) inliers += 1;
  }
  return { inliers, textured, ratio: textured ? inliers / textured : 0 };
}

/** Warp the after level onto the before level's grid (zero outside the after photo). */
function warpInto(p, B, A, out) {
  const [x0, xi, xj, y0, yi, yj] = pixelMap(p, B, A);
  const aw = A.w;
  const xmax = A.w - 1;
  const ymax = A.h - 1;
  const ad = A.data;
  for (let j = 0; j < B.h; j += 1) {
    let x = x0 + xj * j;
    let y = y0 + yj * j;
    for (let i = 0; i < B.w; i += 1, x += xi, y += yi) {
      let v = 0;
      if (x >= 0 && y >= 0 && x < xmax && y < ymax) {
        const ix = x | 0;
        const iy = y | 0;
        const fx = x - ix;
        const fy = y - iy;
        const k = iy * aw + ix;
        const top = ad[k] + (ad[k + 1] - ad[k]) * fx;
        const bot = ad[k + aw] + (ad[k + aw + 1] - ad[k + aw]) * fx;
        v = top + (bot - top) * fy;
      }
      out[j * B.w + i] = v;
    }
  }
  return out;
}

const inBounds = (p) =>
  Math.abs(p.ls) <= LIMITS.logScale && Math.abs(p.th) <= LIMITS.rotation && Math.abs(p.tx) <= LIMITS.shift && Math.abs(p.ty) <= LIMITS.shift;

/** Objective for the optimiser: NCC, refusing transforms that leave too little of the frame overlapping. */
function objective(p, B, A, stride) {
  if (!inBounds(p)) return -2;
  const r = nccAt(p, B, A, stride);
  return r.overlap < 0.45 ? -1 : r.ncc;
}

/** Pattern search (compass search) over tx, ty, log scale and rotation. */
function refine(p0, B, A, { stride = 1, shiftPx = 2, maxEvals = 140 } = {}) {
  const p = { ...p0 };
  let best = objective(p, B, A, stride);
  const steps = { tx: shiftPx / B.fx, ty: shiftPx / B.fx, ls: 0.02, th: 0.012 };
  const mins = { tx: 0.08 / B.fx, ty: 0.08 / B.fx, ls: 0.0006, th: 0.0004 };
  const keys = ['tx', 'ty', 'ls', 'th'];
  let evals = 1;
  while (evals < maxEvals) {
    let moved = false;
    for (const key of keys) {
      for (const dir of [1, -1]) {
        const q = { ...p, [key]: p[key] + dir * steps[key] };
        const v = objective(q, B, A, stride);
        evals += 1;
        if (v > best + 1e-6) {
          best = v;
          Object.assign(p, q);
          moved = true;
          // Keep going the same way while it pays (cheap line search).
          for (let k = 0; k < 4 && evals < maxEvals; k += 1) {
            const r = { ...p, [key]: p[key] + dir * steps[key] };
            const rv = objective(r, B, A, stride);
            evals += 1;
            if (rv > best + 1e-6) {
              best = rv;
              Object.assign(p, r);
            } else break;
          }
          break;
        }
      }
    }
    if (!moved) {
      let any = false;
      for (const key of keys) {
        steps[key] /= 2;
        if (steps[key] >= mins[key]) any = true;
      }
      if (!any) break;
    }
  }
  return { p, score: best, evals };
}

/* ------------------------------------------------------------------ FFT + phase correlation */

const twiddleCache = new Map();
function twiddles(n) {
  let t = twiddleCache.get(n);
  if (!t) {
    t = { cos: new Float64Array(n / 2), sin: new Float64Array(n / 2), rev: new Uint32Array(n) };
    for (let k = 0; k < n / 2; k += 1) {
      t.cos[k] = Math.cos((2 * Math.PI * k) / n);
      t.sin[k] = Math.sin((2 * Math.PI * k) / n);
    }
    const bits = Math.round(Math.log2(n));
    for (let i = 0; i < n; i += 1) {
      let r = 0;
      for (let b = 0; b < bits; b += 1) r |= ((i >> b) & 1) << (bits - 1 - b);
      t.rev[i] = r;
    }
    twiddleCache.set(n, t);
  }
  return t;
}

/** In-place radix-2 FFT of n complex values at re/im[off + k*stride]. inverse: conjugate twiddles, no scaling. */
function fft1(re, im, off, stride, n, inverse, bre, bim) {
  const t = twiddles(n);
  for (let i = 0; i < n; i += 1) {
    const r = t.rev[i];
    bre[r] = re[off + i * stride];
    bim[r] = im[off + i * stride];
  }
  const sign = inverse ? 1 : -1;
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const step = n / size;
    for (let start = 0; start < n; start += size) {
      for (let k = 0; k < half; k += 1) {
        const wr = t.cos[k * step];
        const wi = sign * t.sin[k * step];
        const a = start + k;
        const b = a + half;
        const xr = bre[b] * wr - bim[b] * wi;
        const xi = bre[b] * wi + bim[b] * wr;
        bre[b] = bre[a] - xr;
        bim[b] = bim[a] - xi;
        bre[a] += xr;
        bim[a] += xi;
      }
    }
  }
  for (let i = 0; i < n; i += 1) {
    re[off + i * stride] = bre[i];
    im[off + i * stride] = bim[i];
  }
}

function fft2(re, im, N, M, inverse) {
  const bre = new Float64Array(Math.max(N, M));
  const bim = new Float64Array(Math.max(N, M));
  for (let y = 0; y < M; y += 1) fft1(re, im, y * N, 1, N, inverse, bre, bim);
  for (let x = 0; x < N; x += 1) fft1(re, im, x, N, M, inverse, bre, bim);
}

const pow2 = (n) => 2 ** Math.ceil(Math.log2(n));

/** Hann-windowed, zero-padded spectrum of a w x h image on an N x M grid. */
function spectrum(data, w, h, win, N, M) {
  const re = new Float64Array(N * M);
  const im = new Float64Array(N * M);
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) re[y * N + x] = data[y * w + x] * win[y * w + x];
  fft2(re, im, N, M, false);
  return { re, im };
}

/**
 * Phase correlation of the before spectrum with `moving` (same grid). Returns the peak height (0..1) and the
 * shift t in pixels such that before(x) ~ moving(x - t).
 */
function lowPass(N, M) {
  const lp = new Float64Array(N * M);
  for (let k = 0; k < N * M; k += 1) {
    const fx = k % N;
    const fy = (k / N) | 0;
    const ux = (fx > N / 2 ? fx - N : fx) / N;
    const uy = (fy > M / 2 ? fy - M : fy) / M;
    lp[k] = Math.exp(-(ux * ux + uy * uy) / (2 * 0.18 * 0.18));
  }
  return lp;
}

function phaseCorrelate(FB, moving, w, h, win, N, M, lp) {
  const FA = spectrum(moving, w, h, win, N, M);
  const re = FA.re;
  const im = FA.im;
  const bre = FB.re;
  const bim = FB.im;
  for (let k = 0; k < N * M; k += 1) {
    // FB * conj(FA), normalized; a gentle low-pass keeps noisy high frequencies from splitting the peak.
    const r = bre[k] * re[k] + bim[k] * im[k];
    const i = bim[k] * re[k] - bre[k] * im[k];
    const mag = Math.sqrt(r * r + i * i);
    const f = mag > 1e-12 ? lp[k] / mag : 0;
    re[k] = r * f;
    im[k] = i * f;
  }
  fft2(re, im, N, M, true);
  let best = -Infinity;
  let bi = 0;
  for (let k = 0; k < N * M; k += 1) {
    if (re[k] > best) {
      best = re[k];
      bi = k;
    }
  }
  const px = bi % N;
  const py = (bi / N) | 0;
  const at = (x, y) => re[((y + M) % M) * N + ((x + N) % N)];
  const sub = (l, c, r) => {
    const d = l - 2 * c + r;
    return d < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (l - r)) / d)) : 0;
  };
  const ox = sub(at(px - 1, py), best, at(px + 1, py));
  const oy = sub(at(px, py - 1), best, at(px, py + 1));
  const tx = (px > N / 2 ? px - N : px) + ox;
  const ty = (py > M / 2 ? py - M : py) + oy;
  return { peak: best / (N * M), tx, ty };
}

function hann(w, h) {
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y += 1) {
    const wy = 0.5 - 0.5 * Math.cos((2 * Math.PI * (y + 0.5)) / h);
    for (let x = 0; x < w; x += 1) out[y * w + x] = wy * (0.5 - 0.5 * Math.cos((2 * Math.PI * (x + 0.5)) / w));
  }
  return out;
}

const linspace = (a, b, n) => (n <= 1 ? [(a + b) / 2] : Array.from({ length: n }, (_, i) => a + ((b - a) * i) / (n - 1)));

/* ------------------------------------------------------------------ public API */

/**
 * @typedef {{data: ArrayLike<number>, width: number, height: number}} GrayImage  luminance 0..255, row-major
 * @typedef {{scale:number, rotation:number, tx:number, ty:number}} Similarity  rotation in radians, tx/ty in
 *   before-photo widths (from centre to centre)
 */

export const IDENTITY = Object.freeze({ scale: 1, rotation: 0, tx: 0, ty: 0 });

/**
 * Register the after photo to the before photo.
 * Works on any size; it downsamples internally (fine level 256px), so feed it ~256-512px grayscale.
 * @param {GrayImage} before
 * @param {GrayImage} after
 * @returns {{transform: Similarity, confidence: number, ncc: number, identityNcc: number, overlap: number,
 *   ms: number}}
 */
export function register(before, after, options = {}) {
  const t0 = now();
  const o = { ...DEFAULTS, ...options };
  if (!valid(before) || !valid(after)) {
    return { transform: { ...IDENTITY }, confidence: 0, ncc: 0, identityNcc: 0, overlap: 0, ms: 0 };
  }

  const finest = Math.max(o.coarseEdge, ...o.levels);
  const b0 = workingCopy(before, finest);
  const a0 = workingCopy(after, finest);

  // 1. Coarse: scale x rotation grid, phase correlation for the shift, NCC to pick among the strongest peaks.
  const Bc = makeLevel(b0, o.coarseEdge);
  const Ac = makeLevel(a0, o.coarseEdge);
  const N = pow2(Bc.w);
  const M = pow2(Bc.h);
  const win = hann(Bc.w, Bc.h);
  const lp = lowPass(N, M);
  const FB = spectrum(Bc.data, Bc.w, Bc.h, win, N, M);
  const moving = new Float32Array(Bc.w * Bc.h);
  const found = [];
  const [s0, s1] = o.scaleRange;
  const [r0, r1] = o.rotationRange;
  for (const ls of linspace(Math.log(s0), Math.log(s1), o.scaleSteps)) {
    for (const deg of linspace(r0, r1, o.rotationSteps)) {
      const p = { tx: 0, ty: 0, ls, th: (deg * Math.PI) / 180 };
      warpInto(p, Bc, Ac, moving);
      const pc = phaseCorrelate(FB, moving, Bc.w, Bc.h, win, N, M, lp);
      const tx = pc.tx / Bc.fx;
      const ty = pc.ty / Bc.fy;
      if (Math.abs(tx) > o.maxShift || Math.abs(ty) > o.maxShift) continue;
      found.push({ p: { tx, ty, ls, th: p.th }, peak: pc.peak });
    }
  }
  found.sort((a, b) => b.peak - a.peak);
  // Always also try "no change": the technician may have lined up perfectly.
  const pool = found.slice(0, o.candidates).concat([{ p: { tx: 0, ty: 0, ls: 0, th: 0 }, peak: 0 }]);

  let best = null;
  for (const f of pool) {
    const r = refine(f.p, Bc, Ac, { stride: 1, shiftPx: 1, maxEvals: 60 });
    if (!best || r.score > best.score) best = r;
  }

  // 2. Refine on finer levels.
  let p = best.p;
  let fine = { B: Bc, A: Ac };
  let mid = null;
  for (const edge of o.levels) {
    const B = makeLevel(b0, edge);
    const A = makeLevel(a0, edge);
    if (B.w <= fine.B.w && B.h <= fine.B.h) continue; // the photo is smaller than this level
    const stride = B.w * B.h > 40000 ? 2 : 1;
    p = refine(p, B, A, { stride, shiftPx: 1.5, maxEvals: 110 }).p;
    fine = { B, A };
    if (!mid) mid = fine;
  }

  // 3. Confidence from the lined-up NCC on the first refinement level (stable across input sizes).
  if (!mid) mid = fine;
  const reg = nccAt(p, mid.B, mid.A, 1);
  const id = nccAt({ tx: 0, ty: 0, ls: 0, th: 0 }, mid.B, mid.A, 1);
  const tiles = tileAgreement(p, mid.B, mid.A);
  const confidence = confidenceFrom(reg.ncc, sharedCoverage(reg.overlap, p.ls, before, after), tiles);

  return {
    transform: { scale: Math.exp(p.ls), rotation: p.th, tx: p.tx, ty: p.ty },
    confidence,
    ncc: round(reg.ncc, 4),
    identityNcc: round(id.ncc, 4),
    overlap: round(reg.overlap, 4),
    inliers: round(tiles.ratio, 3),
    ms: Math.round(now() - t0),
  };
}

/**
 * Confidence 0..1 from three independent checks, all of which must hold:
 *  - global NCC of the lined-up band-passed photos (unrelated photos peak around 0.1 to 0.25 after the search),
 *  - the share of textured tiles that agree locally (a real match agrees nearly everywhere; a coincidental fit
 *    between unrelated photos in only a few tiles),
 *  - how much of the before frame the moved after photo still covers.
 * @param {number} ncc
 * @param {number} overlap
 * @param {{ratio:number, textured:number}} [tiles]
 */
export function confidenceFrom(ncc, overlap, tiles = { ratio: 1, textured: 20 }) {
  // Calibrated on synthetic scenes and the 24 photographic sample pairs in static/audit/public/sample (see
  // test/ui-shared.register-samples.test.js). Lined-up pass/fail/recurrence pairs score NCC 0.50 to 1.0 with 55% to
  // 100% of tiles agreeing. Unrelated photos and grid aliases (a ceiling or floor grid lined up one tile off, or a
  // different ceiling of the same tiles) reach NCC 0.39 to 0.47 with 38% to 41% of tiles agreeing, so both
  // ramps cross the 0.5 default at 0.45.
  const c = clamp01((ncc - 0.3) / (0.6 - 0.3));
  const ov = clamp01((overlap - 0.45) / (0.75 - 0.45));
  const agree = tiles.textured >= 4 ? clamp01((tiles.ratio - 0.3) / (0.6 - 0.3)) : 0;
  return round(Math.min(c, agree) * ov, 3);
}

/**
 * Share of the smaller of the two frames that both photos show. nccAt reports the share of the before frame the
 * moved after photo covers; when the after photo was taken a step closer it covers less of the before frame
 * (scale squared) even though every pixel of it is matched, so a close-up of the same patch must not be penalised.
 * @param {number} overlap share of the before frame covered
 * @param {number} ls log scale of the transform
 */
function sharedCoverage(overlap, ls, before, after) {
  const aspect = (img) => img.height / img.width;
  const footprint = Math.exp(2 * ls) * (aspect(after) / aspect(before)); // after frame, in before frames
  return clamp01(overlap / Math.min(1, footprint));
}

/** True when the transform moves nothing visibly (under ~half a pixel on a 1000px photo). */
export function isIdentity(t, tol = 0.0006) {
  return (
    !t ||
    (Math.abs(t.tx) < tol && Math.abs(t.ty) < tol && Math.abs(t.scale - 1) < tol * 2 && Math.abs(t.rotation) < tol * 2)
  );
}

/** Apply the transform to a normalized after-photo point. */
export function applyTransform(t, u, v) {
  const c = Math.cos(t.rotation) * t.scale;
  const s = Math.sin(t.rotation) * t.scale;
  return [t.tx + c * u - s * v, t.ty + s * u + c * v];
}

/** The inverse transform (before to after). */
export function invertTransform(t) {
  const scale = 1 / t.scale;
  const rotation = -t.rotation;
  const c = Math.cos(rotation) * scale;
  const s = Math.sin(rotation) * scale;
  return { scale, rotation, tx: -(c * t.tx - s * t.ty), ty: -(s * t.tx + c * t.ty) };
}

/**
 * CSS transform for the element that shows the after photo, so it lands on the before photo.
 * Both rects are where each photo's pixels are drawn in the same container ({left, top, width, height}, px); the
 * element's transform-origin must be the centre of afterRect (an element exactly covering the photo, or one
 * centred on it, such as a full-stage <img> with object-fit: contain).
 */
export function cssTransform(t, afterRect, beforeRect = afterRect) {
  if (!t || !afterRect?.width || !beforeRect?.width) return 'none';
  const k = t.scale * (beforeRect.width / afterRect.width);
  const dx = beforeRect.left + beforeRect.width / 2 - (afterRect.left + afterRect.width / 2) + t.tx * beforeRect.width;
  const dy = beforeRect.top + beforeRect.height / 2 - (afterRect.top + afterRect.height / 2) + t.ty * beforeRect.width;
  const f = (n, d = 3) => Number(n.toFixed(d));
  return `translate(${f(dx, 2)}px, ${f(dy, 2)}px) rotate(${f((t.rotation * 180) / Math.PI, 3)}deg) scale(${f(k, 4)})`;
}

/**
 * CSS transform in percentages for an element that fills a box (inset: 0) and shows the after photo with
 * object-fit: contain, when the before photo is drawn the same way in the same box. Needs no measuring: aspects
 * are width / height of the box, the after photo and the before photo.
 */
export function cssTransformContained(t, boxAspect, afterAspect, beforeAspect = boxAspect) {
  if (!t || !(boxAspect > 0) || !(afterAspect > 0) || !(beforeAspect > 0)) return 'none';
  const W = 1000;
  const H = W / boxAspect;
  const a = containRect(W, H, afterAspect, 1);
  const b = containRect(W, H, beforeAspect, 1);
  const m = /translate\(([-\d.e]+)px, ([-\d.e]+)px\)(.*)$/.exec(cssTransform(t, a, b));
  if (!m) return 'none';
  const f = (n) => Number(n.toFixed(3));
  return `translate(${f((Number(m[1]) / W) * 100)}%, ${f((Number(m[2]) / H) * 100)}%)${m[3]}`;
}

/** object-fit: contain as a rectangle inside a W x H box. */
export function containRect(W, H, w, h) {
  if (!W || !H || !w || !h) return null;
  const s = Math.min(W / w, H / h);
  return { left: (W - w * s) / 2, top: (H - h * s) / 2, width: w * s, height: h * s };
}

/**
 * The shared framing of a lined-up pair: the largest crop of the before photo, in the before photo's own shape, that
 * the moved after photo also covers. Showing both photos through this one crop (Wipe, Ghost and Side by side alike)
 * puts the same physical area at the same position and scale in both, with no empty edge where the after photo
 * ends. Both photos are zoomed by the same factor, so nothing is stretched and a real change in size stays visible.
 *
 * @param {{scale:number, rotation:number, tx:number, ty:number}} t after-to-before transform from register()
 * @param {number} beforeAspect width / height of the before photo
 * @param {number} afterAspect width / height of the after photo
 * @returns {{x:number, y:number, w:number, h:number, zoom:number} | null} the crop as fractions of the before
 *   frame (w === h, since the crop keeps the frame's shape), or null when no crop is needed (the after photo
 *   already covers almost all of the before frame) or the overlap is too small to be worth zooming into.
 */
export function commonView(t, beforeAspect, afterAspect, { minSize = 0.55, skipAbove = 0.985 } = {}) {
  if (!t || !(beforeAspect > 0) || !(afterAspect > 0)) return null;
  const hb = 1 / beforeAspect; // before frame height, in before widths
  const ha = 1 / afterAspect;
  // The after frame's corners, moved into before coordinates, clipped to the before frame (both convex).
  const quad = [
    [-0.5, -ha / 2],
    [0.5, -ha / 2],
    [0.5, ha / 2],
    [-0.5, ha / 2],
  ].map(([u, v]) => applyTransform(t, u, v));
  const poly = clipToRect(quad, -0.5, -hb / 2, 0.5, hb / 2);
  if (poly.length < 3) return null;
  const inside = (x, y) => {
    for (let i = 0; i < poly.length; i += 1) {
      const [x0, y0] = poly[i];
      const [x1, y1] = poly[(i + 1) % poly.length];
      if ((x1 - x0) * (y - y0) - (y1 - y0) * (x - x0) < -1e-9) return false;
    }
    return true;
  };
  // Clockwise on screen (y down) is the positive orientation inside() expects; flip if the polygon runs the other way.
  let area = 0;
  for (let i = 0; i < poly.length; i += 1) {
    const [x0, y0] = poly[i];
    const [x1, y1] = poly[(i + 1) % poly.length];
    area += x0 * y1 - x1 * y0;
  }
  if (area < 0) poly.reverse();
  const fits = (cx, cy, k) => {
    const dx = k / 2;
    const dy = (k * hb) / 2;
    return inside(cx - dx, cy - dy) && inside(cx + dx, cy - dy) && inside(cx + dx, cy + dy) && inside(cx - dx, cy + dy);
  };
  const largest = (cx, cy) => {
    if (!inside(cx, cy)) return 0;
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 18; i += 1) {
      const mid = (lo + hi) / 2;
      if (fits(cx, cy, mid)) lo = mid;
      else hi = mid;
    }
    return lo;
  };
  const xs = poly.map((p) => p[0]);
  const ys = poly.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  let best = { k: 0, cx: 0, cy: 0 };
  const G = 12;
  for (let i = 0; i <= G; i += 1) {
    for (let j = 0; j <= G; j += 1) {
      const cx = x0 + ((x1 - x0) * i) / G;
      const cy = y0 + ((y1 - y0) * j) / G;
      const k = largest(cx, cy);
      if (k > best.k) best = { k, cx, cy };
    }
  }
  // Polish the centre with a shrinking compass search.
  let step = Math.max(x1 - x0, y1 - y0) / G;
  while (step > 1e-4) {
    let moved = false;
    for (const [dx, dy] of [
      [step, 0],
      [-step, 0],
      [0, step],
      [0, -step],
    ]) {
      const k = largest(best.cx + dx, best.cy + dy);
      if (k > best.k + 1e-7) {
        best = { k, cx: best.cx + dx, cy: best.cy + dy };
        moved = true;
      }
    }
    if (!moved) step /= 2;
  }
  if (best.k >= skipAbove || best.k < minSize) return null;
  const k = best.k;
  const r = (n) => Number(n.toFixed(5));
  return {
    x: r(best.cx - k / 2 + 0.5),
    y: r((best.cy - (k * hb) / 2 + hb / 2) / hb),
    w: r(k),
    h: r(k),
    zoom: r(1 / k),
  };
}

/** Where a point given as fractions of the before frame lands once the frame shows `view` (fractions too). */
export function viewPoint(view, fx, fy) {
  if (!view) return [fx, fy];
  return [(fx - view.x) / view.w, (fy - view.y) / view.h];
}

/** CSS transform for a full-frame wrapper (transform-origin: 0 0) that shows only `view` of what it holds. */
export function cssView(view) {
  if (!view) return 'none';
  const f = (n) => Number(n.toFixed(4));
  return `scale(${f(1 / view.w)}) translate(${f(-view.x * 100)}%, ${f(-view.y * 100)}%)`;
}

/** Sutherland-Hodgman: a polygon clipped to an axis-aligned rectangle. */
function clipToRect(points, xmin, ymin, xmax, ymax) {
  const edges = [
    (p) => p[0] >= xmin,
    (p) => p[0] <= xmax,
    (p) => p[1] >= ymin,
    (p) => p[1] <= ymax,
  ];
  const cut = [
    (a, b) => [xmin, a[1] + ((b[1] - a[1]) * (xmin - a[0])) / (b[0] - a[0])],
    (a, b) => [xmax, a[1] + ((b[1] - a[1]) * (xmax - a[0])) / (b[0] - a[0])],
    (a, b) => [a[0] + ((b[0] - a[0]) * (ymin - a[1])) / (b[1] - a[1]), ymin],
    (a, b) => [a[0] + ((b[0] - a[0]) * (ymax - a[1])) / (b[1] - a[1]), ymax],
  ];
  let out = points;
  for (let e = 0; e < 4; e += 1) {
    const input = out;
    out = [];
    for (let i = 0; i < input.length; i += 1) {
      const a = input[(i + input.length - 1) % input.length];
      const b = input[i];
      const ina = edges[e](a);
      const inb = edges[e](b);
      if (inb) {
        if (!ina) out.push(cut[e](a, b));
        out.push(b);
      } else if (ina) out.push(cut[e](a, b));
    }
    if (!out.length) break;
  }
  return out;
}

/** Short human description, for a tooltip: "Shifted 3% left, 2% up, 4% closer, turned 1.5 degrees". */
export function describeTransform(t) {
  if (!t || isIdentity(t, 0.004)) return 'Already lined up';
  const parts = [];
  const pct = (n) => `${Math.round(Math.abs(n) * 100)}%`;
  if (Math.abs(t.tx) >= 0.005) parts.push(`${pct(t.tx)} ${t.tx > 0 ? 'right' : 'left'}`);
  if (Math.abs(t.ty) >= 0.005) parts.push(`${pct(t.ty)} ${t.ty > 0 ? 'down' : 'up'}`);
  const shift = parts.length ? [`moved ${parts.join(' and ')}`] : [];
  if (Math.abs(t.scale - 1) >= 0.005) shift.push(`${t.scale > 1 ? 'enlarged' : 'reduced'} ${pct(t.scale - 1)}`);
  const deg = (t.rotation * 180) / Math.PI;
  if (Math.abs(deg) >= 0.3) shift.push(`turned ${Math.abs(deg).toFixed(1)}°`);
  if (!shift.length) return 'Already lined up';
  const text = `After photo ${shift.join(', ')}`;
  return text;
}

function valid(img) {
  return img && img.width >= 16 && img.height >= 16 && img.data && img.data.length >= img.width * img.height;
}

function clamp01(v) {
  return Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));
}

function round(n, d) {
  const k = 10 ** d;
  return Math.round(n * k) / k;
}

function now() {
  return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
}

/** Internals, exported for tests and debugging only. */
export const _internals = { makeLevel, workingCopy, nccAt, tileAgreement, refine };
