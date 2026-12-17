import { useEffect, useState } from 'react';
import { api } from '../api.js';

// Attachments are immutable, so data URLs can be cached for the life of the panel.
const cache = new Map();

export function loadImage(attachmentId, maxEdge = 1024) {
  const key = `${attachmentId}@${maxEdge}`;
  if (!cache.has(key)) {
    const p = api.getImage(attachmentId, maxEdge).then((res) => {
      if (!res?.dataUrl) throw new Error('The image could not be loaded.');
      return res;
    });
    // Do not cache failures: allow a retry.
    p.catch(() => cache.delete(key));
    cache.set(key, p);
  }
  return cache.get(key);
}

/**
 * Loads an attachment as a data URL via the `getImage` resolver.
 * @returns {{image: {dataUrl:string, width:number, height:number}|null, error: string|null, loading: boolean, retry: () => void}}
 */
export function useImage(attachmentId, maxEdge = 1024) {
  const [state, setState] = useState({ image: null, error: null, loading: Boolean(attachmentId) });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!attachmentId) {
      setState({ image: null, error: null, loading: false });
      return undefined;
    }
    let alive = true;
    setState((s) => ({ image: s.image && s.image.id === attachmentId ? s.image : null, error: null, loading: true }));
    loadImage(attachmentId, maxEdge).then(
      (image) => alive && setState({ image: { ...image, id: attachmentId }, error: null, loading: false }),
      (err) => alive && setState({ image: null, error: err?.message || 'The image could not be loaded.', loading: false }),
    );
    return () => {
      alive = false;
    };
  }, [attachmentId, maxEdge, attempt]);

  return { ...state, retry: () => setAttempt((n) => n + 1) };
}
