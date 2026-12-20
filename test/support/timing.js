// Time limits for tests that still hold on a busy machine. How to use them, and why: test/README.md.
import os from 'node:os';
import { isMainThread } from 'node:worker_threads';

/** The limit for one test or one hook on an idle machine. vitest.config.js and setup.js both read it. */
export const BASE_TIMEOUT_MS = 30000;

/** No limit is stretched by more than this. */
export const MAX_TIME_SCALE = 8;

/** GHOSTLINE_TEST_TIME_SCALE as a number from 1 to MAX_TIME_SCALE, or null when it is unset or not a number. */
export function scaleFromEnv(raw) {
  const n = Number.parseFloat(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.min(MAX_TIME_SCALE, Math.max(1, n));
}

/**
 * How many times slower than idle this machine is likely to run a test right now: the one-minute load
 * average per CPU, plus half again because that average trails a rising load, rounded up. 1 when the
 * machine is idle or reports no load average (Windows).
 */
export function scaleFromLoad(load = os.loadavg()[0], cpus = os.availableParallelism()) {
  if (!(load > 0) || !(cpus > 0)) return 1;
  return Math.min(MAX_TIME_SCALE, Math.max(1, Math.ceil((1.5 * load) / cpus)));
}

/** The factor for this test file: 1 in CI whatever else is set, else the variable when it is set, else measured from the load. */
export function timeScale(env = process.env, load, cpus) {
  if (env.CI) return 1;
  return scaleFromEnv(env.GHOSTLINE_TEST_TIME_SCALE) ?? scaleFromLoad(load, cpus);
}

/** Worked out once per test file, when the file starts. */
export const TIME_SCALE = timeScale();

/** A limit in ms stretched by the factor. For timeouts, and for wall-clock limits that include waiting. */
export const scaled = (ms, scale = TIME_SCALE) => Math.round(ms * scale);

const cpuUsage = () => (!isMainThread && typeof process.threadCpuUsage === 'function' ? process.threadCpuUsage() : process.cpuUsage());

/**
 * Starts a CPU clock. The function it returns gives the CPU time in ms that this test file's process (or
 * worker thread) has used since. Wall-clock time grows while other programs hold the CPUs; CPU time does
 * not, so a speed limit on our own code stays as tight on a busy machine as on an idle one.
 */
export function cpuClock() {
  const start = cpuUsage();
  return () => {
    const now = cpuUsage();
    return (now.user - start.user + (now.system - start.system)) / 1000;
  };
}
