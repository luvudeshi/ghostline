/**
 * Records every Anthropic API call the pipeline makes while running under the local shims.
 * Calls are attributed to the current run via AsyncLocalStorage, so concurrent eval cases keep
 * separate logs. Pure helpers (stageOf, costOf, summarizeCalls) are exported for tests.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

const als = new AsyncLocalStorage();
/** Calls made outside any withCallLog() scope. */
export const unscopedCalls = [];

/** USD per million tokens (Anthropic first-party list prices, cached Nov 2026). Estimate only. */
export const PRICES = {
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01 },
  'claude-fable-5-2': { input: 8, output: 40, cacheRead: 0.2 },
  'claude-opus-5': { input: 5, output: 25, cacheRead: 0.5 },
  'claude-sonnet-5': { input: 2, output: 10, cacheRead: 0.2 },
};
const CACHE_WRITE_MULTIPLIER = 1.25;

/** Run `fn` with its own call log; returns { result, calls }. Errors propagate with `.calls` attached. */
export async function withCallLog(fn) {
  const calls = [];
  try {
    const result = await als.run(calls, fn);
    return { result, calls };
  } catch (err) {
    if (err && typeof err === 'object') err.calls = calls;
    throw err;
  }
}

/** Which pipeline step a request belongs to, from the structured-output schema it asks for. */
export function stageOf(body) {
  const props = body?.output_config?.format?.schema?.properties || {};
  if ('defectLabel' in props) return 'baseline';
  if ('samePlace' in props) return 'pair';
  if ('defectResolved' in props) return 'compare';
  if ('claimSupported' in props) return 'claim';
  return 'other';
}

/** Estimated USD for one usage object, or null when the model has no known price. */
export function costOf(model, usage) {
  if (!usage) return null;
  const key = Object.keys(PRICES)
    .sort((a, b) => b.length - a.length)
    .find((k) => String(model || '').startsWith(k));
  if (!key) return null;
  const p = PRICES[key];
  const inTok = Number(usage.input_tokens) || 0;
  const outTok = Number(usage.output_tokens) || 0;
  const cRead = Number(usage.cache_read_input_tokens) || 0;
  const cWrite = Number(usage.cache_creation_input_tokens) || 0;
  return (inTok * p.input + outTok * p.output + cRead * p.cacheRead + cWrite * p.input * CACHE_WRITE_MULTIPLIER) / 1e6;
}

/** Totals for a list of recorded calls. */
export function summarizeCalls(calls = []) {
  const out = { calls: calls.length, ok: 0, failed: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, ms: 0, costUsd: 0, costKnown: true, byStage: {} };
  for (const c of calls) {
    if (c.ok) out.ok += 1;
    else out.failed += 1;
    out.inputTokens += Number(c.usage?.input_tokens) || 0;
    out.outputTokens += Number(c.usage?.output_tokens) || 0;
    out.cacheReadTokens += Number(c.usage?.cache_read_input_tokens) || 0;
    out.ms += Number(c.ms) || 0;
    if (c.usage) {
      if (c.costUsd === null || c.costUsd === undefined) out.costKnown = false;
      else out.costUsd += c.costUsd;
    }
    const s = (out.byStage[c.stage] ||= { calls: 0, ms: 0, costUsd: 0 });
    s.calls += 1;
    s.ms += Number(c.ms) || 0;
    s.costUsd += Number(c.costUsd) || 0;
  }
  return out;
}

function isAnthropic(url) {
  try {
    return new URL(String(url?.url ?? url)).hostname === 'api.anthropic.com';
  } catch {
    return false;
  }
}

/** fetch wrapper used by the @forge/api shim. Never alters the request or the response. */
export async function recordFetch(realFetch, url, init) {
  if (!isAnthropic(url)) return realFetch(url, init);
  let body = null;
  try {
    body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
  } catch {
    body = null;
  }
  const entry = {
    stage: stageOf(body),
    requestedModel: body?.model || null,
    effort: body?.output_config?.effort || null,
    maxTokens: body?.max_tokens ?? null,
    images: Array.isArray(body?.messages?.[0]?.content) ? body.messages[0].content.filter((b) => b?.type === 'image').length : 0,
    startedAt: new Date().toISOString(),
    ms: 0,
    status: null,
    ok: false,
    model: null,
    stopReason: null,
    usage: null,
    costUsd: null,
    error: null,
  };
  (als.getStore() || unscopedCalls).push(entry);
  const t0 = performance.now();
  try {
    const res = await realFetch(url, init);
    entry.status = res.status;
    try {
      const json = await res.clone().json();
      entry.model = json?.model || entry.requestedModel;
      entry.stopReason = json?.stop_reason || null;
      entry.usage = json?.usage || null;
      entry.costUsd = costOf(entry.model, entry.usage);
      entry.ok = res.ok && json?.type !== 'error' && json?.stop_reason !== 'refusal';
      if (!entry.ok) entry.error = json?.error?.message || json?.stop_reason || `HTTP ${res.status}`;
    } catch {
      entry.ok = false;
      entry.error = `HTTP ${res.status} (unreadable body)`;
    }
    return res;
  } catch (err) {
    entry.error = err?.message || String(err);
    throw err;
  } finally {
    entry.ms = Math.round(performance.now() - t0);
  }
}
