import { invoke } from '@forge/bridge';

/** Error raised for resolver `{ error }` responses and bridge failures, with a user-presentable message. */
export class ApiError extends Error {
  constructor(message, { name, cause } = {}) {
    super(message);
    this.name = 'ApiError';
    this.resolver = name;
    if (cause) this.cause = cause;
  }
}

const TOO_LARGE = 'The photo is too large to send. Try again; it will be compressed further.';
const FRIENDLY = [
  [/payload.*(too large|exceed)/i, TOO_LARGE],
  [/timed? ?out|timeout/i, 'Jira took too long to respond. Try again.'],
  [/network|failed to fetch/i, 'Network problem talking to Jira. Check your connection and try again.'],
];

function friendly(message) {
  for (const [re, text] of FRIENDLY) if (re.test(message)) return text;
  return message;
}

/** A bare 413 is an HTTP status only in the bridge's own errors: a resolver's sentence can name FAC-413. */
const bridgeError = (message) => (/(^|[^-\w])413\b/.test(message) ? TOO_LARGE : friendly(message));

/**
 * Calls a panel resolver. Resolvers return `{ error }` instead of throwing; we turn that into an ApiError
 * so callers can use try/catch uniformly. Handles the bridge's `{ body }` metadata envelope too.
 */
export async function call(name, payload) {
  let res;
  try {
    res = await invoke(name, payload ?? {});
  } catch (err) {
    throw new ApiError(bridgeError(err?.message || 'Couldn’t reach Ghostline. Try again in a moment.'), { name, cause: err });
  }
  if (res && typeof res === 'object' && 'body' in res && Object.keys(res).every((k) => k === 'body' || k === 'metadata')) {
    res = res.body;
  }
  if (res && typeof res === 'object' && res.error) {
    throw new ApiError(friendly(String(res.error)), { name });
  }
  return res;
}

export const api = {
  getState: () => call('getState'),
  getImage: (attachmentId, maxEdge = 1024) => call('getImage', { attachmentId: String(attachmentId), maxEdge }),
  /** The two crops the model compared for an AFTER photo (default: the verdict's), or { crops: null }. */
  getCrops: (afterAttachmentId) => call('getCrops', afterAttachmentId != null ? { afterAttachmentId: String(afterAttachmentId) } : {}),
  /**
   * "Came back": the earlier work item behind one key of `state.recurrenceOf`, with the after photo that
   * closed it (`afterThumb`), or `{ hidden: true }` when this user can't browse it.
   */
  getRecurrence: (earlierKey) => call('getRecurrence', { earlierKey: String(earlierKey) }),
  /**
   * Repair history of a spot that came back: every earlier visit this user may see, oldest first, with the
   * technician's words and how long the repair held. Read-only.
   */
  getRepairHistory: () => call('getRepairHistory'),
  /** The root-cause work item linked to this one, if any, and whether this user may open one: `{ rootCause, canCreate }`. */
  getRootCause: () => call('getRootCause'),
  /**
   * Creates one root-cause work item linked to this one and to every earlier visit, or returns the one
   * that exists: `{ issueKey, created }`. Only call it after the user has confirmed: the resolver refuses
   * a call without the flag.
   */
  openRootCause: () => call('openRootCause', { confirmed: true }),
  /** Sample tour: where the project's other open sample work items live, `{ projectKey, samples: [{ caseId, issueKey }] }`. */
  sampleSiblings: () => call('sampleSiblings'),
  requestBaseline: () => call('requestBaseline'),
  /** `uploadId`: one per captured photo, reused on retry (idempotent; may answer `{ pending: true }`). */
  uploadAfterPhoto: ({ base64, mimeType, alignmentScore, source, uploadId }) =>
    call('uploadAfterPhoto', { base64, mimeType, alignmentScore, source, ...(uploadId ? { uploadId } : {}) }),
  requestVerify: (afterAttachmentId) =>
    call('requestVerify', afterAttachmentId != null ? { afterAttachmentId: String(afterAttachmentId) } : {}),
  /** Open sample work items only ("Load sample data"): attach the bundled after photo and start the verification. */
  useSampleAfterPhoto: ({ base64, mimeType, comment }) => call('sampleUseAfterPhoto', { base64, mimeType, comment }),
  closeAsVerified: async () => {
    const res = await call('closeAsVerified');
    if (!res?.ok) throw new ApiError(res?.error || 'Couldn’t close the work item.', { name: 'closeAsVerified' });
    return res;
  },
};
