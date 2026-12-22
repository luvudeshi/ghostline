/**
 * Thin wrapper over @forge/bridge invoke for the audit resolver (see docs/INTERNAL_API.md).
 * Resolvers return `{ error }` instead of throwing; we turn that into a rejected promise so
 * components can handle every failure in one place.
 */
import { invoke, router } from '@forge/bridge';

export class ApiError extends Error {}

async function call(name, payload = {}) {
  let res;
  try {
    res = await invoke(name, payload);
  } catch (e) {
    throw new ApiError(e?.message || "Couldn't reach Ghostline. Try again in a moment.");
  }
  if (res && typeof res === 'object' && !Array.isArray(res) && typeof res.error === 'string' && res.error) {
    throw new ApiError(res.error);
  }
  return res;
}

export const api = {
  listProjects: async () => {
    const r = await call('listProjects');
    return Array.isArray(r) ? r : r?.projects || [];
  },
  startAudit: (projectKey, days) => call('startAudit', { projectKey, days }),
  getAuditReport: (projectKey) => call('getAuditReport', { projectKey }),
  /** `more`: the queue was cut at the backend's limit, so older work items wait too. */
  listReviewQueue: async (projectKey) => {
    const r = await call('listReviewQueue', projectKey ? { projectKey } : {});
    return Array.isArray(r) ? { items: r, more: false } : { items: r?.items || [], more: r?.more === true };
  },
  submitReview: (issueKey, decision, note) => call('submitReview', { issueKey, decision, note }),
  getCalibration: (projectKey) => call('getCalibration', { projectKey }),
  getImage: (attachmentId, maxEdge) => call('getImage', { attachmentId, maxEdge }),
  /** Sample work items in a project ("Load sample data"); indexOnly: only what Jira search sees yet. */
  sampleStatus: (projectKey, { indexOnly = false } = {}) => call('sampleStatus', indexOnly ? { projectKey, indexOnly: true } : { projectKey }),
  /** The Done gate on the sample project's workflow (src/resolvers/sampleGate.js). */
  sampleGateStatus: (projectKey) => call('sampleGateStatus', { projectKey }),
  sampleEnableGate: (projectKey) => call('sampleEnableGate', { projectKey }),
  /** Moves an open sample to Done as the user; `{blocked, message}` is Jira's answer. */
  sampleTryDone: (issueKey) => call('sampleTryDone', { issueKey }),
};

/* ---------- image cache: data URLs are large, keep a small LRU and dedupe in-flight requests ---------- */
const IMAGE_CACHE_MAX = 48;
const imageCache = new Map();

/**
 * Each getImage is a resolver invocation that downloads and decodes a photo: a page of thumbnails would
 * otherwise start dozens at once (slow, and the platform rate-limits invocations). At most
 * IMAGE_CONCURRENCY run together; the rest wait in order.
 */
const IMAGE_CONCURRENCY = 4;
let imageActive = 0;
const imageWaiting = [];
function withImageSlot(fn) {
  return new Promise((resolve, reject) => {
    const start = () => {
      imageActive += 1;
      Promise.resolve()
        .then(fn)
        .then(resolve, reject)
        .finally(() => {
          imageActive -= 1;
          const next = imageWaiting.shift();
          if (next) next();
        });
    };
    if (imageActive < IMAGE_CONCURRENCY) start();
    else imageWaiting.push(start);
  });
}

export function loadImage(attachmentId, maxEdge = 1024) {
  const key = `${attachmentId}:${maxEdge}`;
  if (imageCache.has(key)) {
    const hit = imageCache.get(key);
    imageCache.delete(key);
    imageCache.set(key, hit);
    return hit;
  }
  const p = withImageSlot(() => api.getImage(attachmentId, maxEdge)).then((r) => {
    if (!r?.dataUrl) throw new ApiError('Image unavailable');
    return r;
  });
  p.catch(() => imageCache.delete(key));
  imageCache.set(key, p);
  while (imageCache.size > IMAGE_CACHE_MAX) imageCache.delete(imageCache.keys().next().value);
  return p;
}

/** Open a Jira work item in a new tab (the iframe can't use relative /browse links). */
export function openIssue(issueKey, e) {
  if (e) {
    e.preventDefault();
    e.stopPropagation();
  }
  router.open({ target: 'issue', issueKey }).catch(() => {
    router.open(`/browse/${encodeURIComponent(issueKey)}`).catch(() => {});
  });
}
