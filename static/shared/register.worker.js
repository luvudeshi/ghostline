/**
 * Web Worker wrapper for register.js, so lining up the photos never blocks the UI thread.
 * Message in: {id, before: {data: Float32Array, width, height}, after: {...}}. Message out: {id, result} or
 * {id, error}. Started by registerPhotos.js with new Worker(new URL('./register.worker.js', import.meta.url)).
 */
import { register } from './register.js';

self.onmessage = (e) => {
  const { id, before, after } = e.data || {};
  try {
    self.postMessage({ id, result: register(before, after) });
  } catch (err) {
    self.postMessage({ id, error: String(err?.message || err) });
  }
};
