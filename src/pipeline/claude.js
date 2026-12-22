/**
 * Minimal Anthropic Messages API client for Forge.
 *
 * Forge backends can only reach external hosts through `fetch` from `@forge/api`
 * (egress to api.anthropic.com is declared in manifest.yml), so this module talks raw HTTP.
 * Every call uses structured outputs (output_config.format = json_schema) so the first text
 * block is guaranteed to be JSON that matches the schema.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { fetch } from '@forge/api';
import { MODELS } from '../contracts.js';
import { incrementUsage } from '../settings.js';
import { withinBudget, estimateCallCostUsd, BUDGET_PAUSED_REASON } from './budget.js';

/**
 * Admin usage counters (tokens/cost per model). Awaited so the count is not lost when the Forge
 * invocation returns; inside a job's withUsageScope this is an in-memory fold (no I/O), outside it
 * one small KVS write. incrementUsage never throws, so this never fails a call.
 */
async function recordUsage(parsed) {
  try {
    const meta = parsed?._meta;
    if (meta) await incrementUsage({ model: meta.model, calls: 1, usage: meta.usage });
  } catch {
    /* ignore */
  }
  return parsed;
}

export const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
export const ANTHROPIC_VERSION = '2023-06-01';

/** Retries per model for transient failures (429 / 5xx / 529 overloaded / network). */
export const MAX_RETRIES = 2;
/** Upper bound for a single backoff wait, also caps a server-sent retry-after. */
const MAX_BACKOFF_MS = 20000;
/** Upper bound when we grow max_tokens after a `max_tokens` stop. */
const MAX_TOKENS_CEILING = 32000;

/** Tunables (tests set retryBaseMs to 0 so backoff does not slow them down). */
export const clientConfig = {
  retryBaseMs: 1500,
  /** Hard cap for one HTTP round trip (a hung connection must not eat the whole job budget). */
  requestTimeoutMs: 120_000,
  /** Do not start another attempt (retry / fallback) with less than this left before the deadline. */
  minAttemptMs: 20_000,
};

const deadlineStore = new AsyncLocalStorage();

/**
 * Wall-clock deadline for every Claude call made inside `fn` (epoch ms). Queue consumers are killed
 * by Forge at their timeout without running any catch block, so jobs give themselves a deadline
 * well before it: once it is near, retries and the fallback model are skipped and the call fails
 * fast with a ClaudeUnavailableError (reason 'deadline') that the job turns into a recorded result.
 * @template T
 * @param {number} deadline epoch ms
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
export function withDeadline(deadline, fn) {
  const outer = deadlineStore.getStore();
  const d = Number.isFinite(outer) ? Math.min(outer, deadline) : deadline;
  return deadlineStore.run(d, fn);
}

/** Milliseconds left before the current deadline (Infinity when none is set). */
export function timeLeftMs(now = Date.now()) {
  const d = deadlineStore.getStore();
  return Number.isFinite(d) ? d - now : Infinity;
}

export class ClaudeUnavailableError extends Error {
  /**
   * @param {string} message
   * @param {{reason?: 'no_key'|'refusal'|'exhausted'|'auth'|'bad_response'|'deadline'|'budget', status?: number, retryAfter?: number|null, cause?: unknown}} [info]
   *        `retryAfter`: the last response's retry-after header in seconds (null when it sent none).
   */
  constructor(message, info = {}) {
    super(message, info.cause ? { cause: info.cause } : undefined);
    this.name = 'ClaudeUnavailableError';
    this.reason = info.reason || 'exhausted';
    if (info.status) this.status = info.status;
    const ra = Number(info.retryAfter);
    this.retryAfter = info.retryAfter != null && Number.isFinite(ra) && ra > 0 ? ra : null;
  }
}

/** True when the Forge variable ANTHROPIC_API_KEY is set. */
export function hasApiKey() {
  const key = process.env.ANTHROPIC_API_KEY;
  return typeof key === 'string' && key.trim().length > 0;
}

/**
 * Model for a pipeline mode, honouring the Forge variable overrides.
 * @param {'live'|'audit'} mode
 */
export function resolveModel(mode = 'live') {
  const env = mode === 'audit' ? process.env.GHOSTLINE_MODEL_AUDIT : process.env.GHOSTLINE_MODEL_LIVE;
  if (typeof env === 'string' && env.trim()) return env.trim();
  return mode === 'audit' ? MODELS.AUDIT : MODELS.LIVE;
}

const sleep = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

function backoffMs(attempt, retryAfterHeader) {
  const ra = Number(retryAfterHeader);
  if (Number.isFinite(ra) && ra > 0) return Math.min(ra * 1000, MAX_BACKOFF_MS);
  if (!clientConfig.retryBaseMs) return 0;
  const exp = clientConfig.retryBaseMs * 2 ** attempt;
  const jitter = Math.random() * clientConfig.retryBaseMs;
  return Math.min(exp + jitter, MAX_BACKOFF_MS);
}

/** Internal error classification for one HTTP attempt. */
class AttemptError extends Error {
  constructor(message, { retryable, fallbackable = true, status, retryAfter, reason } = {}) {
    super(message);
    this.retryable = Boolean(retryable);
    this.fallbackable = fallbackable;
    this.status = status;
    this.retryAfter = retryAfter;
    this.reason = reason;
  }
}

function headerValue(res, name) {
  try {
    if (res.headers && typeof res.headers.get === 'function') return res.headers.get(name);
  } catch {
    /* ignore */
  }
  return undefined;
}

async function readErrorBody(res) {
  try {
    const text = await res.text();
    try {
      const j = JSON.parse(text);
      return j?.error?.message ? `${j.error.type || 'error'}: ${j.error.message}` : text.slice(0, 300);
    } catch {
      return String(text || '').slice(0, 300);
    }
  } catch {
    return '';
  }
}

/**
 * One `[ghostline] claude` timing line per HTTP attempt, for `forge logs`. Only ids, counts and
 * timings: never the key, prompt text or image bytes.
 * @param {object} f
 */
function logAttempt({ model, n, status, ms, usage, retryAfter, reason, stage }) {
  console.info(
    `[ghostline] claude model=${model} attempt=${n} status=${status} ms=${ms}` +
      ` in=${usage?.input_tokens ?? '-'} out=${usage?.output_tokens ?? '-'}` +
      ` retryAfter=${retryAfter ?? '-'} reason=${reason || '-'} stage=${stage || '-'}`
  );
}

/** HTTP status for the log line, or what went wrong before a status arrived. */
function attemptStatus(err, probe) {
  if (probe.status) return probe.status;
  if (err?.reason === 'timeout') return 'timeout';
  return 'network';
}

/**
 * attempt() plus its timing line. A deadline stop sends no request, so it logs nothing.
 * @param {object} args attempt() arguments plus `n` (1-based attempt number) and `stage`
 */
async function timedAttempt({ n, stage, ...args }) {
  const probe = {};
  const started = Date.now();
  try {
    const parsed = await attempt(args, probe);
    logAttempt({ model: args.model, n, status: probe.status, ms: Date.now() - started, usage: parsed._meta?.usage, stage });
    return parsed;
  } catch (err) {
    if (err?.reason !== 'deadline' || probe.sent) {
      logAttempt({
        model: args.model,
        n,
        status: attemptStatus(err, probe),
        ms: Date.now() - started,
        retryAfter: err?.retryAfter,
        reason: err?.reason,
        stage,
      });
    }
    throw err;
  }
}

/**
 * One HTTP round trip. Resolves to the parsed JSON object or throws AttemptError.
 * `probe` receives `sent` once the request goes out and the HTTP `status` once it answers.
 */
async function attempt({ model, system, content, schema, effort, maxTokens }, probe = {}) {
  const left = timeLeftMs();
  if (left < clientConfig.minAttemptMs) {
    throw new AttemptError('time budget for this job is used up', { retryable: false, fallbackable: false, reason: 'deadline' });
  }
  const timeoutMs = Math.max(1000, Math.min(clientConfig.requestTimeoutMs, left - 5000));
  const body = {
    model,
    max_tokens: maxTokens,
    system,
    messages: [{ role: 'user', content }],
    output_config: { effort, format: { type: 'json_schema', schema } },
  };

  let res;
  probe.sent = true;
  try {
    res = await fetch(ANTHROPIC_URL, {
      method: 'POST',
      headers: {
        'x-api-key': process.env.ANTHROPIC_API_KEY,
        'anthropic-version': ANTHROPIC_VERSION,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      throw new AttemptError(`no response within ${Math.round(timeoutMs / 1000)}s`, { retryable: true, reason: 'timeout' });
    }
    throw new AttemptError(`network error: ${err?.message || err}`, { retryable: true });
  }

  probe.status = res.status;
  if (!res.ok) {
    const status = res.status;
    const detail = await readErrorBody(res);
    const msg = `HTTP ${status}${detail ? ` ${detail}` : ''}`;
    if (status === 401 || status === 403) {
      // Bad or unauthorised key: another model will not help.
      throw new AttemptError(msg, { retryable: false, fallbackable: false, status, reason: 'auth' });
    }
    if (status === 408 || status === 409 || status === 429 || status >= 500) {
      throw new AttemptError(msg, { retryable: true, status, retryAfter: headerValue(res, 'retry-after') });
    }
    // 400 / 404 / 413 / 422: the request (or this model) is not acceptable; the fallback model may be.
    throw new AttemptError(msg, { retryable: false, status });
  }

  let json;
  try {
    json = await res.json();
  } catch (err) {
    throw new AttemptError(`unreadable response: ${err?.message || err}`, { retryable: true });
  }

  if (json?.type === 'error') {
    const overloaded = json?.error?.type === 'overloaded_error' || json?.error?.type === 'rate_limit_error';
    // The status the API documents for these error types, so callers can tell a rate limit apart.
    const status = json?.error?.type === 'rate_limit_error' ? 429 : json?.error?.type === 'overloaded_error' ? 529 : undefined;
    throw new AttemptError(`${json?.error?.type}: ${json?.error?.message}`, { retryable: overloaded, status });
  }

  if (json?.stop_reason === 'refusal') {
    const cat = json?.stop_details?.category ? ` (${json.stop_details.category})` : '';
    throw new AttemptError(`model declined the request${cat}`, { retryable: false, reason: 'refusal' });
  }

  if (json?.stop_reason === 'max_tokens') {
    throw new AttemptError('response truncated at max_tokens', { retryable: false, reason: 'max_tokens' });
  }

  const blocks = Array.isArray(json?.content) ? json.content : [];
  const textBlock = blocks.find((b) => b && b.type === 'text' && typeof b.text === 'string');
  if (!textBlock) {
    throw new AttemptError('response had no text block', { retryable: true, reason: 'bad_response' });
  }
  let parsed;
  try {
    parsed = JSON.parse(textBlock.text);
  } catch {
    throw new AttemptError('response text was not valid JSON', { retryable: true, reason: 'bad_response' });
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new AttemptError('response JSON was not an object', { retryable: true, reason: 'bad_response' });
  }
  Object.defineProperty(parsed, '_meta', {
    value: { model: json.model || model, usage: json.usage || null, stopReason: json.stop_reason || null },
    enumerable: false,
  });
  return parsed;
}

/**
 * Run one model with retries for transient failures. A `max_tokens` stop is retried once with
 * a doubled budget (high effort thinking can eat into max_tokens on hard images).
 */
async function runModel(args) {
  let maxTokens = args.maxTokens;
  let grew = false;
  let lastErr;
  let n = 0;
  for (let i = 0; i <= MAX_RETRIES; i += 1) {
    n += 1;
    try {
      return await timedAttempt({ ...args, maxTokens, n });
    } catch (err) {
      lastErr = err;
      if (err.reason === 'max_tokens' && !grew && maxTokens < MAX_TOKENS_CEILING) {
        grew = true;
        maxTokens = Math.min(maxTokens * 2, MAX_TOKENS_CEILING);
        i -= 1; // growing the budget does not consume a transient-retry slot
        continue;
      }
      if (!err.retryable || i === MAX_RETRIES) throw err;
      const wait = backoffMs(i, err.retryAfter);
      // Not enough time left to wait and try again: give up now so the job can record a result.
      if (timeLeftMs() - wait < clientConfig.minAttemptMs) throw err;
      await sleep(wait);
    }
  }
  throw lastErr;
}

/**
 * Call Claude with a structured-output schema and return the parsed JSON object.
 * The returned object carries a non-enumerable `_meta` = { model, usage, stopReason }.
 *
 * @param {object} args
 * @param {string} [args.model]     defaults to the live model
 * @param {string} args.system
 * @param {object[]} args.content   Anthropic content blocks (text / base64 image)
 * @param {object} args.schema      JSON schema for output_config.format
 * @param {'low'|'medium'|'high'|'xhigh'|'max'} [args.effort]
 * @param {number} [args.maxTokens]
 * @param {string} [args.label]     pipeline stage for the timing logs (baseline, pair, compare, claim, recurrence)
 * @returns {Promise<object>}
 * @throws {ClaudeUnavailableError}
 */
export async function callClaude({ model, system, content, schema, effort = 'high', maxTokens = 4000, label } = {}) {
  if (!hasApiKey()) {
    throw new ClaudeUnavailableError('ANTHROPIC_API_KEY is not configured', { reason: 'no_key' });
  }
  if (!Array.isArray(content) || !content.length) throw new TypeError('callClaude: content must be a non-empty array');
  if (!schema || typeof schema !== 'object') throw new TypeError('callClaude: schema is required');
  // Per-site monthly spend guard (pipeline/budget.js). It fails open: only a readable total at or over
  // the budget stops the call, and nothing is retried or sent to the fallback model.
  const primary = model || resolveModel('live');
  // Reserve the estimated cost first so parallel jobs see it, and settle the actual afterwards.
  const budget = await withinBudget({ estimateUsd: estimateCallCostUsd(primary, { system, content, maxTokens }) }).catch(() => ({ ok: true }));
  if (budget && budget.ok === false) throw new ClaudeUnavailableError(BUDGET_PAUSED_REASON, { reason: 'budget' });
  try {
    return await callWithFallback({ primary, system, content, schema, effort, maxTokens, label });
  } finally {
    await budget?.settle?.();
  }
}

async function callWithFallback({ primary, system, content, schema, effort, maxTokens, label }) {
  const base = { system: system || '', content, schema, effort, maxTokens, stage: label };

  let primaryErr;
  try {
    return recordUsage(await runModel({ ...base, model: primary }));
  } catch (err) {
    primaryErr = err;
  }

  const canFallback =
    primaryErr.fallbackable !== false && MODELS.FALLBACK && MODELS.FALLBACK !== primary && timeLeftMs() >= clientConfig.minAttemptMs;
  if (canFallback) {
    console.info(
      `[ghostline] claude fallback from=${primary} to=${MODELS.FALLBACK} reason=${primaryErr.reason || primaryErr.status || '-'} stage=${label || '-'}`
    );
    try {
      return recordUsage(await runModel({ ...base, model: MODELS.FALLBACK }));
    } catch (fallbackErr) {
      throw toUnavailable(fallbackErr, `${primary}: ${primaryErr.message}; ${MODELS.FALLBACK}: ${fallbackErr.message}`);
    }
  }
  throw toUnavailable(primaryErr, `${primary}: ${primaryErr.message}`);
}

function toUnavailable(err, message) {
  const reason = ['refusal', 'auth', 'bad_response', 'deadline'].includes(err.reason) ? err.reason : 'exhausted';
  return new ClaudeUnavailableError(`Claude unavailable (${message})`, { reason, status: err.status, retryAfter: err.retryAfter, cause: err });
}
