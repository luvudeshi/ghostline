// The helpers that keep time limits honest on a busy machine (test/support/timing.js, test/README.md).
import { describe, it, expect } from 'vitest';
import { BASE_TIMEOUT_MS, MAX_TIME_SCALE, TIME_SCALE, cpuClock, scaleFromEnv, scaleFromLoad, scaled, timeScale } from './support/timing.js';

describe('time scale', () => {
  it('reads GHOSTLINE_TEST_TIME_SCALE as a number from 1 to the cap, and ignores anything else', () => {
    for (const raw of [undefined, null, '', 'fast', '0', '-2', 'NaN']) expect(scaleFromEnv(raw), String(raw)).toBeNull();
    expect(scaleFromEnv('1')).toBe(1);
    expect(scaleFromEnv('2.5')).toBe(2.5);
    expect(scaleFromEnv(4)).toBe(4);
    expect(scaleFromEnv('0.5')).toBe(1); // never tighter than the written limit
    expect(scaleFromEnv('100')).toBe(MAX_TIME_SCALE);
  });

  it('measures the load per CPU, plus half again, rounded up', () => {
    expect(scaleFromLoad(0, 4)).toBe(1);
    expect(scaleFromLoad(2, 4)).toBe(1); // half idle
    expect(scaleFromLoad(4, 4)).toBe(2); // one test run on its own
    expect(scaleFromLoad(8.5, 4)).toBe(4); // two test runs at once
    expect(scaleFromLoad(20, 4)).toBe(MAX_TIME_SCALE);
    expect(scaleFromLoad(80, 4)).toBe(MAX_TIME_SCALE);
    expect(scaleFromLoad(60, 12)).toBe(MAX_TIME_SCALE);
    expect(scaleFromLoad(40, 16)).toBe(4);
  });

  it('falls back to 1 when the machine reports no usable load', () => {
    expect(scaleFromLoad(Number.NaN, 4)).toBe(1);
    expect(scaleFromLoad(null, 4)).toBe(1);
    expect(scaleFromLoad(-1, 4)).toBe(1);
    expect(scaleFromLoad(5, 0)).toBe(1);
  });

  it('CI is always 1 whatever the variable says, then the variable wins, and otherwise the load decides', () => {
    expect(timeScale({ CI: 'true' }, 80, 4)).toBe(1);
    expect(timeScale({ GHOSTLINE_TEST_TIME_SCALE: '3', CI: 'true' }, 80, 4)).toBe(1);
    expect(timeScale({ GHOSTLINE_TEST_TIME_SCALE: '8', CI: '1' }, 0, 4)).toBe(1);
    expect(timeScale({ GHOSTLINE_TEST_TIME_SCALE: 'nonsense', CI: 'true' }, 80, 4)).toBe(1);
    expect(timeScale({ GHOSTLINE_TEST_TIME_SCALE: '3' }, 80, 4)).toBe(3);
    expect(timeScale({ GHOSTLINE_TEST_TIME_SCALE: '1' }, 80, 4)).toBe(1);
    expect(timeScale({}, 8.5, 4)).toBe(4);
    expect(timeScale({}, 0, 4)).toBe(1);
  });

  it('this file has a factor in range, and scaled() multiplies by it', () => {
    expect(TIME_SCALE).toBeGreaterThanOrEqual(1);
    expect(TIME_SCALE).toBeLessThanOrEqual(MAX_TIME_SCALE);
    expect(scaled(1000)).toBe(Math.round(1000 * TIME_SCALE));
    expect(scaled(1000, 2.5)).toBe(2500);
    expect(scaled(333, 1.5)).toBe(500);
    expect(scaled(60000, 1)).toBe(60000);
  });
});

describe('limits a test actually runs under (test/support/setup.js)', () => {
  it('a test that names no timeout gets the base limit times the factor', ({ task }) => {
    expect(BASE_TIMEOUT_MS).toBe(30000);
    expect(task.timeout).toBe(scaled(BASE_TIMEOUT_MS));
  });

  it(
    'a test that names one through scaled() gets that limit times the factor',
    ({ task }) => {
      expect(task.timeout).toBe(Math.round(45000 * TIME_SCALE));
    },
    scaled(45000),
  );
});

describe('cpuClock', () => {
  it('counts the work this process does', () => {
    const cpu = cpuClock();
    let x = 0;
    for (let i = 0; i < 3e7; i++) x += Math.sqrt(i + x); // a fixed amount of work, however busy the machine
    const ms = cpu();
    expect(x).toBeGreaterThan(0);
    expect(ms).toBeGreaterThan(1);
  });

  it('does not count time spent waiting', async () => {
    const cpu = cpuClock();
    const t0 = Date.now();
    await new Promise((r) => setTimeout(r, 400));
    const waited = Date.now() - t0;
    // Wall-clock time passed (at least ~400 ms, more on a busy machine); almost none of it was CPU time.
    expect(waited).toBeGreaterThanOrEqual(390);
    expect(cpu()).toBeLessThan(waited / 2);
  });

  it('starts from zero each time and never runs backwards', () => {
    const a = cpuClock();
    const first = a();
    const second = a();
    expect(first).toBeGreaterThanOrEqual(0);
    expect(second).toBeGreaterThanOrEqual(first);
    expect(cpuClock()()).toBeLessThan(50);
  });
});
