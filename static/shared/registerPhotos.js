/**
 * Browser glue for register.js: decodes two photo URLs into small grayscale arrays, lines them up in a Web Worker
 * (falling back to an idle main-thread task if workers are blocked), caches the answer per photo pair, and offers
 * a React hook. Source of truth is static/shared/registerPhotos.js; apps get a generated copy in src/lib/.
 */
import { useEffect, useState } from 'react';
import { GOOD_REGISTRATION, grayFromRGBA, register } from './register.js';

/** Edge of the grayscale copies sent to the worker. register.js refines up to 256px, so a little more is plenty. */
const WORK_EDGE = 320;
const CACHE_LIMIT = 8;
const cache = new Map(); // before url -> Map(after url -> Promise)

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('photo could not be decoded'));
    img.src = url;
  });
}

/** Decode a photo URL into a grayscale {data, width, height} no larger than `edge`. */
export async function grayFromUrl(url, edge = WORK_EDGE) {
  const img = await loadImage(url);
  const W = img.naturalWidth;
  const H = img.naturalHeight;
  if (!W || !H) throw new Error('empty photo');
  const k = Math.min(1, edge / Math.max(W, H));
  const w = Math.max(1, Math.round(W * k));
  const h = Math.max(1, Math.round(H * k));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, w, h);
  return { data: grayFromRGBA(ctx.getImageData(0, 0, w, h).data, w, h), width: w, height: h };
}

/* ------------------------------------------------------------------ worker */

let worker = null;
let workerBroken = false;
let nextId = 1;
const pending = new Map();

function getWorker() {
  if (workerBroken || typeof Worker === 'undefined') return null;
  if (worker) return worker;
  try {
    worker = new Worker(new URL('./register.worker.js', import.meta.url), { type: 'module' });
  } catch {
    workerBroken = true;
    return null;
  }
  worker.onmessage = (e) => {
    const { id, result, error } = e.data || {};
    const job = pending.get(id);
    if (!job) return;
    pending.delete(id);
    if (error) job.reject(new Error(error));
    else job.resolve(result);
  };
  worker.onerror = (e) => {
    // Blocked by CSP or failed to load: finish everything waiting on the main thread instead.
    e?.preventDefault?.();
    workerBroken = true;
    worker?.terminate();
    worker = null;
    const jobs = [...pending.values()];
    pending.clear();
    for (const job of jobs) onMainThread(job.before, job.after).then(job.resolve, job.reject);
  };
  return worker;
}

/** Run once the browser is idle (or soon), so a click or a scroll in progress is never delayed. */
function onMainThread(before, after) {
  return new Promise((resolve, reject) => {
    const run = () => {
      try {
        resolve(register(before, after));
      } catch (err) {
        reject(err);
      }
    };
    if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 800 });
    else setTimeout(run, 30);
  });
}

function inWorker(before, after) {
  const w = getWorker();
  if (!w) return onMainThread(before, after);
  return new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject, before, after });
    // No transfer list: the arrays stay usable for the main-thread fallback if the worker dies.
    w.postMessage({ id, before, after });
  });
}

/**
 * Line the after photo up with the before photo.
 * @param {string} beforeUrl data/object/https URL
 * @param {string} afterUrl
 * @returns {Promise<{transform:{scale:number, rotation:number, tx:number, ty:number}, confidence:number,
 *   good:boolean}>}
 */
export function registerPhotos(beforeUrl, afterUrl) {
  if (!beforeUrl || !afterUrl) return Promise.reject(new Error('two photos are needed'));
  let inner = cache.get(beforeUrl);
  if (!inner) {
    inner = new Map();
    cache.set(beforeUrl, inner);
    if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);
  }
  let job = inner.get(afterUrl);
  if (!job) {
    job = Promise.all([grayFromUrl(beforeUrl), grayFromUrl(afterUrl)])
      .then(([b, a]) => inWorker(b, a))
      .then((r) => ({ ...r, good: r.confidence >= GOOD_REGISTRATION }));
    job.catch(() => inner.delete(afterUrl));
    inner.set(afterUrl, job);
  }
  return job;
}

/**
 * React hook: {status: 'idle' | 'working' | 'done' | 'failed', result}. Starts when both URLs are present.
 */
export function useRegistration(beforeUrl, afterUrl) {
  const [state, setState] = useState({ status: 'idle', result: null, before: null, after: null });
  useEffect(() => {
    if (!beforeUrl || !afterUrl) return undefined;
    let alive = true;
    registerPhotos(beforeUrl, afterUrl).then(
      (result) => alive && setState({ status: 'done', result, before: beforeUrl, after: afterUrl }),
      () => alive && setState({ status: 'failed', result: null, before: beforeUrl, after: afterUrl }),
    );
    return () => {
      alive = false;
    };
  }, [beforeUrl, afterUrl]);
  if (!beforeUrl || !afterUrl) return { status: 'idle', result: null };
  if (state.before !== beforeUrl || state.after !== afterUrl) return { status: 'working', result: null };
  return state;
}
