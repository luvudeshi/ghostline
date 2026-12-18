import { describe, expect, it } from 'vitest';
import { captureHint } from '../static/panel/src/lib/captureHint.js';
import { applyTransform } from '../static/shared/register.js';

const fit = (t, confidence = 0.9) => ({ transform: { scale: 1, rotation: 0, tx: 0, ty: 0, ...t }, confidence });
const deg = (d) => (d * Math.PI) / 180;

describe('captureHint: registration transform to a retake instruction', () => {
  it('says nothing when the photos already match', () => {
    expect(captureHint(fit({}))).toBeNull();
    expect(captureHint(fit({ scale: 1.03, tx: 0.03, ty: -0.04, rotation: deg(2) }))).toBeNull();
  });

  it('says nothing when the registration is not trusted', () => {
    expect(captureHint(fit({ scale: 0.7 }, 0.2))).toBeNull();
    expect(captureHint(null)).toBeNull();
    expect(captureHint({ confidence: 0.9 })).toBeNull();
    expect(captureHint(fit({ scale: Number.NaN }))).toBeNull();
  });

  it('scene looks larger in the after photo (taken too close): step back a little', () => {
    // scale < 1: after content is drawn smaller to land on the before photo, so it looked bigger.
    expect(captureHint(fit({ scale: 0.88 })).text).toBe('Step back a little.');
  });

  it('scene looks smaller in the after photo (taken too far): move closer', () => {
    expect(captureHint(fit({ scale: 1.12 })).text).toBe('Move closer.');
  });

  it('uses the 6% tolerance on the apparent size', () => {
    expect(captureHint(fit({ scale: 1 / 1.05 }))).toBeNull();
    expect(captureHint(fit({ scale: 1 / 1.07 })).parts).toEqual(['step back a little']);
    expect(captureHint(fit({ scale: 1 / 0.93 })).parts).toEqual(['move closer']);
  });

  it('a large shift says which way to move', () => {
    // tx > 0: the after photo's centre shows what is right of the before centre, so move left.
    expect(captureHint(fit({ tx: 0.15 })).text).toBe('Move left.');
    expect(captureHint(fit({ tx: -0.15 })).text).toBe('Move right.');
    expect(captureHint(fit({ ty: 0.12 })).text).toBe('Move up.');
    expect(captureHint(fit({ ty: -0.12 })).text).toBe('Move down.');
    expect(captureHint(fit({ tx: 0.15, ty: -0.14 })).text).toBe('Move left and down.');
    expect(captureHint(fit({ tx: 0.15, ty: 0.09 })).text).toBe('Move left.');
  });

  it('the shift direction agrees with the transform maths', () => {
    // The after photo's centre lands right of the before photo's centre: the camera points too far right.
    const t = { scale: 1, rotation: 0, tx: 0.15, ty: 0 };
    const [u] = applyTransform(t, 0, 0);
    expect(u).toBeGreaterThan(0);
    expect(captureHint(fit(t)).parts).toEqual(['move left']);
  });

  it('a turn of more than 3 degrees: level the phone', () => {
    expect(captureHint(fit({ rotation: deg(4) })).text).toBe('Level the phone.');
    expect(captureHint(fit({ rotation: deg(-5) })).text).toBe('Level the phone.');
    expect(captureHint(fit({ rotation: deg(2.5) }))).toBeNull();
  });

  it('names the biggest problem first, at most two', () => {
    const h = captureHint(fit({ scale: 0.8, tx: -0.1, rotation: deg(4) }));
    expect(h.parts).toEqual(['step back a little', 'level the phone']);
    expect(h.text).toBe('Step back a little, then level the phone.');
  });
});
