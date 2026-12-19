import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@forge/api', () => ({ fetch: vi.fn() }));

const { fetch } = await import('@forge/api');
const { callClaude, hasApiKey, resolveModel, ClaudeUnavailableError, clientConfig, ANTHROPIC_URL, withDeadline, timeLeftMs } = await import(
  '../src/pipeline/claude.js'
);
const { MODELS } = await import('../src/contracts.js');

const schema = {
  type: 'object',
  properties: { ok: { type: 'string' } },
  required: ['ok'],
  additionalProperties: false,
};
const content = [{ type: 'text', text: 'hi' }];

function okResponse(obj, { model = 'm', stop = 'end_turn', blocks } = {}) {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      model,
      stop_reason: stop,
      usage: { input_tokens: 1, output_tokens: 2 },
      content: blocks || [{ type: 'thinking', thinking: '' }, { type: 'text', text: JSON.stringify(obj) }],
    }),
  };
}
function errResponse(status, type = 'api_error', headers = {}) {
  return {
    ok: false,
    status,
    headers: { get: (k) => headers[k.toLowerCase()] },
    text: async () => JSON.stringify({ type: 'error', error: { type, message: 'boom' } }),
  };
}

beforeEach(() => {
  clientConfig.retryBaseMs = 0;
  process.env.ANTHROPIC_API_KEY = 'test-key';
  delete process.env.GHOSTLINE_MODEL_LIVE;
  delete process.env.GHOSTLINE_MODEL_AUDIT;
  fetch.mockReset();
});
afterEach(() => {
  delete process.env.ANTHROPIC_API_KEY;
});

describe('hasApiKey / resolveModel', () => {
  it('reads the env', () => {
    expect(hasApiKey()).toBe(true);
    process.env.ANTHROPIC_API_KEY = '  ';
    expect(hasApiKey()).toBe(false);
  });
  it('uses contract defaults and env overrides', () => {
    expect(resolveModel('live')).toBe(MODELS.LIVE);
    expect(resolveModel('audit')).toBe(MODELS.AUDIT);
    process.env.GHOSTLINE_MODEL_LIVE = 'custom-live';
    process.env.GHOSTLINE_MODEL_AUDIT = 'custom-audit';
    expect(resolveModel('live')).toBe('custom-live');
    expect(resolveModel('audit')).toBe('custom-audit');
  });
});

describe('callClaude', () => {
  it('sends a well-formed structured-output request and parses the first text block', async () => {
    fetch.mockResolvedValueOnce(okResponse({ ok: 'yes' }, { model: MODELS.LIVE }));
    const out = await callClaude({ model: MODELS.LIVE, system: 'sys', content, schema, maxTokens: 1234 });
    expect(out).toEqual({ ok: 'yes' });
    expect(out._meta.model).toBe(MODELS.LIVE);
    expect(Object.keys(out)).toEqual(['ok']);

    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe(ANTHROPIC_URL);
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({
      'x-api-key': 'test-key',
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    });
    const body = JSON.parse(init.body);
    expect(body).toMatchObject({
      model: MODELS.LIVE,
      max_tokens: 1234,
      system: 'sys',
      messages: [{ role: 'user', content }],
      output_config: { effort: 'high', format: { type: 'json_schema', schema } },
    });
  });

  it('throws ClaudeUnavailableError without a key and never calls fetch', async () => {
    delete process.env.ANTHROPIC_API_KEY;
    await expect(callClaude({ content, schema })).rejects.toMatchObject({ name: 'ClaudeUnavailableError', reason: 'no_key' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('retries 429/5xx twice then succeeds', async () => {
    fetch
      .mockResolvedValueOnce(errResponse(429, 'rate_limit_error'))
      .mockResolvedValueOnce(errResponse(529, 'overloaded_error'))
      .mockResolvedValueOnce(okResponse({ ok: 'third' }));
    const out = await callClaude({ model: 'claude-opus-5-5', content, schema });
    expect(out.ok).toBe('third');
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('falls back once to MODELS.FALLBACK after retries are exhausted', async () => {
    fetch
      .mockResolvedValueOnce(errResponse(500))
      .mockResolvedValueOnce(errResponse(503))
      .mockResolvedValueOnce(errResponse(529))
      .mockResolvedValueOnce(okResponse({ ok: 'fallback' }, { model: MODELS.FALLBACK }));
    const out = await callClaude({ model: 'claude-opus-5-5', content, schema });
    expect(out.ok).toBe('fallback');
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(JSON.parse(fetch.mock.calls[3][1].body).model).toBe(MODELS.FALLBACK);
  });

  it('throws ClaudeUnavailableError when the fallback also fails', async () => {
    fetch.mockResolvedValue(errResponse(500));
    await expect(callClaude({ model: 'claude-opus-5-5', content, schema })).rejects.toBeInstanceOf(ClaudeUnavailableError);
    expect(fetch).toHaveBeenCalledTimes(6);
  });

  it('retries network errors', async () => {
    fetch.mockRejectedValueOnce(new Error('ECONNRESET')).mockResolvedValueOnce(okResponse({ ok: 'net' }));
    expect((await callClaude({ model: 'x', content, schema })).ok).toBe('net');
  });

  it('a refusal is not retried; it tries the fallback model once then throws', async () => {
    const refusal = {
      ok: true,
      status: 200,
      json: async () => ({ stop_reason: 'refusal', stop_details: { category: 'cyber' }, content: [] }),
    };
    fetch.mockResolvedValue(refusal);
    await expect(callClaude({ model: 'claude-opus-5-5', content, schema })).rejects.toMatchObject({
      name: 'ClaudeUnavailableError',
      reason: 'refusal',
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('a refusal on the fallback model itself throws immediately', async () => {
    fetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ stop_reason: 'refusal', content: [] }) });
    await expect(callClaude({ model: MODELS.FALLBACK, content, schema })).rejects.toMatchObject({ reason: 'refusal' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('401 does not retry or fall back', async () => {
    fetch.mockResolvedValue(errResponse(401, 'authentication_error'));
    await expect(callClaude({ model: 'claude-opus-5-5', content, schema })).rejects.toMatchObject({ reason: 'auth' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('400 on the primary goes straight to the fallback model', async () => {
    fetch.mockResolvedValueOnce(errResponse(400, 'invalid_request_error')).mockResolvedValueOnce(okResponse({ ok: 'fb' }));
    expect((await callClaude({ model: 'claude-opus-5-5', content, schema })).ok).toBe('fb');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('a max_tokens stop is retried once with a doubled budget', async () => {
    fetch
      .mockResolvedValueOnce(okResponse({}, { stop: 'max_tokens', blocks: [{ type: 'text', text: '{"ok":' }] }))
      .mockResolvedValueOnce(okResponse({ ok: 'long' }));
    const out = await callClaude({ model: 'm', content, schema, maxTokens: 3000 });
    expect(out.ok).toBe('long');
    expect(JSON.parse(fetch.mock.calls[1][1].body).max_tokens).toBe(6000);
  });

  it('invalid JSON text is retried', async () => {
    fetch
      .mockResolvedValueOnce(okResponse({}, { blocks: [{ type: 'text', text: 'not json' }] }))
      .mockResolvedValueOnce(okResponse({ ok: 'json' }));
    expect((await callClaude({ model: 'm', content, schema })).ok).toBe('json');
  });

  it('validates its arguments', async () => {
    await expect(callClaude({ content: [], schema })).rejects.toBeInstanceOf(TypeError);
    await expect(callClaude({ content })).rejects.toBeInstanceOf(TypeError);
  });
});

describe('timeouts and job deadlines', () => {
  it('passes an abort signal to every request and retries a timed-out request', async () => {
    const timeout = Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
    fetch.mockRejectedValueOnce(timeout).mockResolvedValueOnce(okResponse({ ok: 'second' }));
    const out = await callClaude({ model: 'm', content, schema });
    expect(out.ok).toBe('second');
    expect(fetch.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
    expect(fetch.mock.calls[1][1].signal).toBeInstanceOf(AbortSignal);
  });

  it('timeLeftMs is Infinity outside a deadline scope and nested scopes keep the earlier deadline', async () => {
    expect(timeLeftMs()).toBe(Infinity);
    const now = Date.now();
    await withDeadline(now + 60_000, () =>
      withDeadline(now + 600_000, async () => {
        expect(timeLeftMs()).toBeLessThanOrEqual(60_000);
      }),
    );
  });

  it('fails fast without calling the API once the deadline is too close', async () => {
    const err = await withDeadline(Date.now() + 1000, () => callClaude({ model: 'm', content, schema })).catch((e) => e);
    expect(err).toBeInstanceOf(ClaudeUnavailableError);
    expect(err.reason).toBe('deadline');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('skips retries and the fallback model when the remaining budget is too small', async () => {
    fetch.mockResolvedValue(errResponse(529, 'overloaded_error', { 'retry-after': '10' }));
    const saved = clientConfig.minAttemptMs;
    clientConfig.minAttemptMs = 20_000;
    try {
      // 25s left: each model gets one attempt; waiting 10s for a retry would leave < 20s, so no retries.
      const err = await withDeadline(Date.now() + 25_000, () => callClaude({ model: 'claude-opus-5-5', content, schema })).catch((e) => e);
      expect(err).toBeInstanceOf(ClaudeUnavailableError);
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(JSON.parse(fetch.mock.calls[1][1].body).model).toBe(MODELS.FALLBACK);
    } finally {
      clientConfig.minAttemptMs = saved;
    }
  });
});

describe('timing logs (#78)', () => {
  let info;
  beforeEach(() => {
    info = vi.spyOn(console, 'info').mockImplementation(() => {});
  });
  afterEach(() => info.mockRestore());
  const claudeLines = () => info.mock.calls.map((c) => String(c[0])).filter((l) => l.startsWith('[ghostline] claude'));

  it('logs one line per HTTP attempt: a 429 then a 200 gives two lines', async () => {
    fetch.mockResolvedValueOnce(errResponse(429, 'rate_limit_error')).mockResolvedValueOnce(okResponse({ ok: 'yes' }));
    await callClaude({ model: 'm', content, schema, label: 'compare' });
    const lines = claudeLines();
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/model=m attempt=1 status=429 ms=\d+ in=- out=- retryAfter=- reason=- stage=compare$/);
    expect(lines[1]).toMatch(/model=m attempt=2 status=200 ms=\d+ in=1 out=2 retryAfter=- reason=- stage=compare$/);
  });

  it('logs timeouts and network errors without an HTTP status', async () => {
    const timeout = Object.assign(new Error('t'), { name: 'TimeoutError' });
    fetch.mockRejectedValueOnce(timeout).mockRejectedValueOnce(new Error('socket hang up')).mockResolvedValueOnce(okResponse({ ok: 'yes' }));
    await callClaude({ model: 'm', content, schema });
    const lines = claudeLines();
    expect(lines[0]).toMatch(/status=timeout .* reason=timeout stage=-$/);
    expect(lines[1]).toMatch(/status=network /);
    expect(lines[2]).toMatch(/status=200 /);
  });

  it('makes the model fallback visible', async () => {
    fetch.mockResolvedValueOnce(errResponse(404, 'not_found_error')).mockResolvedValueOnce(okResponse({ ok: 'yes' }));
    await callClaude({ model: 'primary-model', content, schema, label: 'baseline' });
    const lines = claudeLines();
    expect(lines).toHaveLength(3);
    expect(lines[1]).toBe(`[ghostline] claude fallback from=primary-model to=${MODELS.FALLBACK} reason=404 stage=baseline`);
    expect(lines[2]).toContain(`model=${MODELS.FALLBACK} attempt=1 status=200`);
  });

  it('never logs the API key or the prompt', async () => {
    fetch.mockResolvedValueOnce(okResponse({ ok: 'yes' }));
    await callClaude({ model: 'm', content: [{ type: 'text', text: 'secret prompt words' }], schema });
    const all = info.mock.calls.flat().join('\n');
    expect(all).not.toContain('test-key');
    expect(all).not.toContain('secret prompt words');
  });
});
