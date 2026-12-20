import { describe, expect, it } from 'vitest';
import {
  GOOD_REGISTRATION,
  applyTransform,
  containRect,
  cssTransform,
  cssTransformContained,
  describeTransform,
  invertTransform,
  isIdentity,
  register,
} from '../static/shared/register.js';
import { cpuClock } from './support/timing.js'; // CPU time for speed limits: test/README.md

/* Synthetic scenes: an analytic function of normalized coordinates (u, v in image widths, centred), so a moved
   camera can be rendered exactly, with no resampling artefacts baked into the "truth". */

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeScene(seed) {
  const r = rng(seed);
  const blobs = Array.from({ length: 50 }, () => ({
    x: (r() - 0.5) * 1.3,
    y: (r() - 0.5) * 1.0,
    s: 0.012 + r() * 0.06,
    a: (r() - 0.5) * 160,
  }));
  const rects = Array.from({ length: 14 }, () => {
    const x = (r() - 0.5) * 1.2;
    const y = (r() - 0.5) * 0.9;
    return { x0: x, y0: y, x1: x + 0.03 + r() * 0.2, y1: y + 0.03 + r() * 0.15, a: (r() - 0.5) * 120 };
  });
  return (u, v, { hide = null } = {}) => {
    let f = 120 + 40 * v; // lighting gradient, top bright
    for (const b of blobs) {
      if (hide && Math.abs(b.x - hide.x) < hide.r && Math.abs(b.y - hide.y) < hide.r) continue;
      const dx = u - b.x;
      const dy = v - b.y;
      f += b.a * Math.exp(-(dx * dx + dy * dy) / (2 * b.s * b.s));
    }
    for (const q of rects) if (u >= q.x0 && u < q.x1 && v >= q.y0 && v < q.y1) f += q.a;
    return f;
  };
}

/**
 * Render a w x h photo of `scene` as seen by a camera whose after->before transform is `t`
 * (identity for the before photo). 2x2 supersampling.
 */
function render(scene, w, h, t = null, { gain = 1, bias = 0, noise = 0, seed = 1, hide = null } = {}) {
  const out = new Float32Array(w * h);
  const r = rng(seed);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      let acc = 0;
      for (const oy of [0.25, 0.75]) {
        for (const ox of [0.25, 0.75]) {
          let u = (x + ox - w / 2) / w;
          let v = (y + oy - h / 2) / w;
          if (t) [u, v] = applyTransform(t, u, v);
          acc += scene(u, v, { hide });
        }
      }
      const n = noise ? (r() - 0.5) * 2 * noise : 0;
      out[y * w + x] = Math.max(0, Math.min(255, (acc / 4) * gain + bias + n));
    }
  }
  return { data: out, width: w, height: h };
}

const deg = (d) => (d * Math.PI) / 180;
const W = 320;
const H = 240;
const scene = makeScene(7);
const before = render(scene, W, H);

function expectClose(got, want, { shift = 0.004, scale = 0.006, rot = deg(0.35) } = {}) {
  expect(Math.abs(got.tx - want.tx)).toBeLessThan(shift);
  expect(Math.abs(got.ty - want.ty)).toBeLessThan(shift);
  expect(Math.abs(got.scale - want.scale)).toBeLessThan(scale);
  expect(Math.abs(got.rotation - want.rotation)).toBeLessThan(rot);
}

describe('register: recovers the camera move', () => {
  it('identical photos give the identity with high confidence', () => {
    const r = register(before, before);
    expectClose(r.transform, { tx: 0, ty: 0, scale: 1, rotation: 0 }, { shift: 0.001, scale: 0.002, rot: deg(0.1) });
    expect(r.confidence).toBeGreaterThan(0.9);
    expect(isIdentity(r.transform, 0.002)).toBe(true);
  });

  it('a pure shift', () => {
    const t = { tx: 0.05, ty: -0.03, scale: 1, rotation: 0 };
    const after = render(scene, W, H, t);
    const r = register(before, after);
    expectClose(r.transform, t);
    expect(r.confidence).toBeGreaterThanOrEqual(GOOD_REGISTRATION);
    expect(r.ncc).toBeGreaterThan(r.identityNcc);
  });

  it('a step closer plus a shift', () => {
    const t = { tx: -0.04, ty: 0.02, scale: 0.9, rotation: 0 };
    const r = register(before, render(scene, W, H, t));
    expectClose(r.transform, t);
    expect(r.confidence).toBeGreaterThanOrEqual(GOOD_REGISTRATION);
  });

  it('a step back, a turn of the wrist and a shift', () => {
    const t = { tx: 0.03, ty: 0.035, scale: 1.12, rotation: deg(3.2) };
    const r = register(before, render(scene, W, H, t));
    expectClose(r.transform, t);
    expect(r.confidence).toBeGreaterThanOrEqual(GOOD_REGISTRATION);
  });

  it('a counter-clockwise turn with zoom in', () => {
    const t = { tx: -0.02, ty: -0.04, scale: 0.94, rotation: deg(-4.5) };
    const r = register(before, render(scene, W, H, t));
    expectClose(r.transform, t);
  });

  it('copes with different exposure, sensor noise and the defect being gone', () => {
    const t = { tx: 0.045, ty: -0.015, scale: 1.06, rotation: deg(-1.5) };
    const after = render(scene, W, H, t, { gain: 0.7, bias: 30, noise: 12, seed: 3, hide: { x: 0.1, y: 0.05, r: 0.18 } });
    const r = register(before, after);
    expectClose(r.transform, t, { shift: 0.006, scale: 0.01, rot: deg(0.6) });
    expect(r.confidence).toBeGreaterThanOrEqual(GOOD_REGISTRATION);
  });

  it('works when the after photo has a different resolution', () => {
    const t = { tx: 0.02, ty: 0.01, scale: 1.05, rotation: deg(2) };
    const after = render(scene, 480, 360, t);
    const r = register(before, after);
    expectClose(r.transform, t);
  });

  it('unrelated photos get a low confidence: few tiles agree even at the best fit', () => {
    for (const seed of [11, 23, 99, 14, 19]) {
      const other = render(makeScene(seed), W, H);
      const r = register(before, other);
      expect(r.inliers).toBeLessThan(0.35);
      expect(r.confidence).toBeLessThan(0.1);
    }
    // ...while a real match agrees nearly everywhere
    const t = { tx: 0.02, ty: 0.01, scale: 1.04, rotation: deg(1) };
    const match = register(before, render(scene, W, H, t, { hide: { x: 0, y: 0, r: 0.15 } }));
    expect(match.inliers).toBeGreaterThan(0.8);
    expect(match.confidence).toBeGreaterThan(0.9);
  });

  it('flat or tiny images do not throw and are not trusted', () => {
    const flat = { data: new Float32Array(W * H).fill(128), width: W, height: H };
    expect(register(before, flat).confidence).toBe(0);
    expect(register(before, { data: new Float32Array(4), width: 2, height: 2 }).confidence).toBe(0);
  });

  it('runs fast enough on 512px images', () => {
    const big = render(scene, 512, 384);
    const t = { tx: 0.03, ty: -0.02, scale: 1.07, rotation: deg(2.5) };
    const bigAfter = render(scene, 512, 384, t);
    register(big, bigAfter); // warm up the JIT
    const cpu = cpuClock();
    const r = register(big, bigAfter);
    const cpuMs = cpu();
    expectClose(r.transform, t);
    // The target is under 300ms in a browser. The limit is on CPU time, not on r.ms (wall-clock), so it holds
    // however busy the machine is: time spent waiting for a CPU does not count against the code.
    expect(cpuMs).toBeLessThan(900);
    expect(r.ms).toBeGreaterThanOrEqual(0); // the time it reports itself is still a number
  });
});

describe('register: helpers', () => {
  it('invertTransform undoes applyTransform', () => {
    const t = { tx: 0.03, ty: -0.02, scale: 1.1, rotation: deg(4) };
    const inv = invertTransform(t);
    const [u, v] = applyTransform(t, 0.2, -0.1);
    const [u2, v2] = applyTransform(inv, u, v);
    expect(u2).toBeCloseTo(0.2, 9);
    expect(v2).toBeCloseTo(-0.1, 9);
  });

  it('cssTransform lands an after-photo point on the matching before-photo point', () => {
    const t = { tx: 0.04, ty: -0.03, scale: 1.08, rotation: deg(3) };
    // after drawn in a different rect than before (different aspect), same stage
    const before = containRect(800, 600, 1024, 768);
    const after = containRect(800, 600, 1000, 800);
    const css = cssTransform(t, after, before);
    const m = /translate\(([-\d.]+)px, ([-\d.]+)px\) rotate\(([-\d.]+)deg\) scale\(([-\d.]+)\)/.exec(css);
    expect(m).toBeTruthy();
    const [dx, dy, rotDeg, k] = m.slice(1).map(Number);
    // a point of the after photo, normalized by its width
    const pu = 0.3;
    const pv = -0.2;
    // where CSS draws it: centre + translate + R(rot) * k * (offset from the element centre)
    const ox = pu * after.width;
    const oy = pv * after.width;
    const a = (rotDeg * Math.PI) / 180;
    const sx = after.left + after.width / 2 + dx + k * (Math.cos(a) * ox - Math.sin(a) * oy);
    const sy = after.top + after.height / 2 + dy + k * (Math.sin(a) * ox + Math.cos(a) * oy);
    // where the same scene point is on the before photo
    const [bu, bv] = applyTransform(t, pu, pv);
    expect(sx).toBeCloseTo(before.left + before.width / 2 + bu * before.width, 1);
    expect(sy).toBeCloseTo(before.top + before.height / 2 + bv * before.width, 1);
  });

  it('cssTransformContained matches cssTransform in percentages of the box', () => {
    const t = { tx: 0.04, ty: -0.03, scale: 1.08, rotation: deg(3) };
    // 800 x 600 box, after photo 5:4, before photo 4:3 (fills the box)
    const css = cssTransformContained(t, 4 / 3, 5 / 4);
    const px = cssTransform(t, containRect(800, 600, 5, 4), containRect(800, 600, 4, 3));
    const pct = /translate\(([-\d.]+)%, ([-\d.]+)%\)(.*)$/.exec(css);
    const abs = /translate\(([-\d.]+)px, ([-\d.]+)px\)(.*)$/.exec(px);
    expect((Number(pct[1]) / 100) * 800).toBeCloseTo(Number(abs[1]), 1);
    expect((Number(pct[2]) / 100) * 600).toBeCloseTo(Number(abs[2]), 1);
    expect(pct[3]).toBe(abs[3]);
    expect(cssTransformContained(null, 1, 1)).toBe('none');
  });

  it('describeTransform reads plainly', () => {
    expect(describeTransform({ tx: 0, ty: 0, scale: 1, rotation: 0 })).toBe('Already lined up');
    expect(describeTransform({ tx: 0.03, ty: -0.02, scale: 1.05, rotation: deg(1.5) })).toBe(
      'After photo moved 3% right and 2% up, enlarged 5%, turned 1.5°',
    );
  });
});
