/**
 * Deterministic fake of the Anthropic Messages API (POST https://api.anthropic.com/v1/messages),
 * reached through @forge/api `fetch` exactly like src/pipeline/claude.js calls it.
 *
 * The prompt type is recognised from the structured-output schema (src/pipeline/prompts.js):
 *   baseline  -> schema has defectVisible       pair  -> samePlaceConfidence
 *   compare   -> resolvedConfidence             claim -> claimSupported
 *
 * Default answers come from REAL pixels (see fakes/images.js): the crack is the dark region, so
 *   baseline: defectBox = dark bounding box of Image 1 (in the image-as-sent pixel space)
 *   pair:     samePlace from a lighting-invariant chromaticity comparison of Image 1 vs Image 2;
 *             afterRegionBox = the Image 1 defect box mapped to Image 2's size
 *   compare:  defectResolved = 'no' if the AFTER crop still contains crack pixels (box in crop coords)
 *   claim:    'yes' when a comment was supplied
 * which means the localize -> crop -> compare -> map-back geometry in src/ is exercised for real.
 *
 * Tests steer outcomes with rules keyed on a marker string found anywhere in the prompt text
 * (put it in the issue summary; the fake baseline echoes it into defectLabel so every later prompt
 * carries it):  claude.when('mk5uncertain', { compare: { defectResolved: 'yes', resolvedConfidence: 55 } }).
 * A rule may also force `{ httpStatus: 529 }` or `{ refusal: true }` per prompt kind.
 */
import { decodeBitmap, darkRegion, chromaGrid, chromaDistance } from './images.js';

export const SAME_PLACE_MAX_CHROMA = 4.8;
const MIN_CRACK_RATIO = 0.002;

function kindOf(schema) {
  const p = schema?.properties || {};
  if ('defectVisible' in p) return 'baseline';
  if ('samePlaceConfidence' in p) return 'pair';
  if ('resolvedConfidence' in p) return 'compare';
  if ('claimSupported' in p) return 'claim';
  return null;
}

/** Minimal JSON-schema check of our own fake output (catches schema drift in prompts.js). */
export function validateAgainstSchema(value, schema, path = '$') {
  const errors = [];
  if (!schema) return errors;
  if (schema.anyOf) {
    const ok = schema.anyOf.some((s) => validateAgainstSchema(value, s, path).length === 0);
    if (!ok) errors.push(`${path}: matches none of anyOf`);
    return errors;
  }
  const t = schema.type;
  if (t === 'null' && value !== null) errors.push(`${path}: expected null`);
  if (t === 'string' && typeof value !== 'string') errors.push(`${path}: expected string`);
  if (t === 'integer' && !Number.isInteger(value)) errors.push(`${path}: expected integer`);
  if (t === 'array') {
    if (!Array.isArray(value)) errors.push(`${path}: expected array`);
    else value.forEach((v, i) => errors.push(...validateAgainstSchema(v, schema.items, `${path}[${i}]`)));
  }
  if (schema.enum && !schema.enum.includes(value)) errors.push(`${path}: ${JSON.stringify(value)} not in enum`);
  if (t === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) errors.push(`${path}: expected object`);
    else {
      for (const r of schema.required || []) if (!(r in value)) errors.push(`${path}.${r}: required`);
      if (schema.additionalProperties === false) {
        for (const k of Object.keys(value)) if (!(k in (schema.properties || {}))) errors.push(`${path}.${k}: not allowed`);
      }
      for (const [k, s] of Object.entries(schema.properties || {})) if (k in value) errors.push(...validateAgainstSchema(value[k], s, `${path}.${k}`));
    }
  }
  return errors;
}

const scaleBox = (b, from, to) =>
  b && {
    x1: Math.round((b.x1 * to.width) / from.width),
    y1: Math.round((b.y1 * to.height) / from.height),
    x2: Math.round((b.x2 * to.width) / from.width),
    y2: Math.round((b.y2 * to.height) / from.height),
  };

export class FakeClaude {
  constructor() {
    this.reset();
  }

  reset() {
    this.calls = [];
    this.rules = [];
    this.anomalies = [];
    this.byKind = { baseline: 0, pair: 0, compare: 0, claim: 0 };
    this.modelLookups = [];
    this.unavailableModels = new Set();
    this.rejectedKeys = new Set();
  }

  /** Steer outcomes for prompts containing `marker`. Later rules win. */
  when(marker, overrides) {
    this.rules.unshift({ marker, ...overrides });
    return this;
  }

  get count() {
    return this.calls.length;
  }

  ruleFor(text) {
    return this.rules.find((r) => text.includes(r.marker)) || null;
  }

  async fetch(url, init = {}) {
    const headers = new Headers(init.headers || {});
    const models = String(url).match(/^https:\/\/api\.anthropic\.com\/v1\/models\/([^/?#]+)$/);
    if (models && String(init.method || 'GET').toUpperCase() === 'GET') return this.getModel(decodeURIComponent(models[1]), headers);
    const body = JSON.parse(init.body);
    const schema = body?.output_config?.format?.schema;
    const kind = kindOf(schema);
    const content = body?.messages?.[0]?.content || [];
    const text = [body.system || '', ...content.filter((b) => b.type === 'text').map((b) => b.text)].join('\n');
    this.calls.push({ kind, model: body.model, text });

    // Request contract checks (docs/INTERNAL_API.md, src/pipeline/claude.js).
    const problems = [];
    if (String(url) !== 'https://api.anthropic.com/v1/messages') problems.push(`url ${url}`);
    if (!headers.get('x-api-key')) problems.push('missing x-api-key');
    if (headers.get('anthropic-version') !== '2023-06-01') problems.push('anthropic-version');
    if (!body.model || typeof body.model !== 'string') problems.push('model');
    if (!Number.isInteger(body.max_tokens) || body.max_tokens <= 0) problems.push('max_tokens');
    if (body?.output_config?.format?.type !== 'json_schema') problems.push('output_config.format.type');
    if (!kind) problems.push(`unknown prompt schema ${Object.keys(schema?.properties || {}).join(',')}`);
    content.forEach((b, i) => {
      if (b.type !== 'image') return;
      if (b.source?.type !== 'base64' || !/^image\/(jpeg|png)$/.test(b.source?.media_type || '') || !b.source?.data) problems.push(`image block ${i}`);
      if (content[i - 1]?.type !== 'text') problems.push(`image block ${i} has no preceding text label`);
    });
    if (problems.length) {
      this.anomalies.push(`request contract: ${problems.join('; ')}`);
      return new Response(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: problems.join('; ') } }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      });
    }
    this.byKind[kind]++;

    const rule = this.ruleFor(text);
    const forced = rule?.[kind];
    if (forced?.httpStatus) {
      return new Response(JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'fake overload' } }), { status: forced.httpStatus });
    }
    if (forced?.refusal) {
      return this.respond(body.model, {}, 'refusal');
    }

    const images = [];
    for (const b of content) if (b.type === 'image') images.push(await decodeBitmap(Buffer.from(b.source.data, 'base64')));
    const sizeOf = (bm) => ({ width: bm.width, height: bm.height });

    let out;
    if (kind === 'baseline') {
      const dark = darkRegion(images[0]);
      out = {
        sceneDescription: 'Coloured wall panels with a grey conduit run; fixed fixtures.',
        defectLabel: rule ? `crack near ${rule.marker}` : 'cracked panel',
        defectDescription: 'A dark jagged crack runs diagonally across the panel.',
        defectVisible: dark.ratio > MIN_CRACK_RATIO ? 'yes' : 'no',
        defectBox: dark.ratio > MIN_CRACK_RATIO ? dark.box : null,
      };
    } else if (kind === 'pair') {
      const [b, a] = images;
      const dist = chromaDistance(chromaGrid(b), chromaGrid(a));
      const same = dist <= SAME_PLACE_MAX_CHROMA;
      const dark = darkRegion(b);
      out = {
        samePlaceReason: same ? `Panel layout and colours match (chroma distance ${dist.toFixed(2)}).` : `Different panels and colours (chroma distance ${dist.toFixed(2)}).`,
        samePlace: same ? 'yes' : 'no',
        samePlaceConfidence: same ? 92 : 90,
        viewpointChange: 'small',
        afterRegionBox: same && dark.box ? scaleBox(dark.box, sizeOf(b), sizeOf(a)) : null,
      };
    } else if (kind === 'compare') {
      const [bc, ac] = images;
      const before = darkRegion(bc);
      const after = darkRegion(ac);
      if (before.ratio <= MIN_CRACK_RATIO) {
        this.anomalies.push(`compare: the BEFORE crop (${bc.width}x${bc.height}) does not contain the defect`);
      }
      const still = after.ratio > MIN_CRACK_RATIO;
      out = {
        observation: still ? 'The dark crack is still visible across the panel in the AFTER crop.' : 'The panel is intact; the crack is gone and the surface is uniform.',
        defectResolved: still ? 'no' : 'yes',
        resolvedConfidence: 90,
        remainingDefectBox: still ? after.box : null,
      };
    } else {
      const m = text.match(/<resolution_comment>([\s\S]*?)<\/resolution_comment>/);
      out = {
        claims: m ? [{ claim: m[1].trim().slice(0, 80), assessment: 'supported', evidence: 'The panel looks repaired.' }] : [],
        claimReason: 'The photos back up the resolution comment.',
        claimSupported: 'yes',
        claimConfidence: 88,
      };
    }
    if (forced) {
      for (const [k, v] of Object.entries(forced)) out[k] = v;
    }
    const errs = validateAgainstSchema(out, schema);
    if (errs.length) this.anomalies.push(`fake ${kind} output violates schema: ${errs.join('; ')}`);
    return this.respond(body.model, out, 'end_turn');
  }

  /**
   * GET /v1/models/{id} (admin "Test connection"). Models in `unavailableModels` answer 404; a key
   * listed in `rejectedKeys` answers 401. Not counted as a messages call.
   */
  getModel(id, headers) {
    this.modelLookups.push(id);
    const err = (status, type, message) =>
      new Response(JSON.stringify({ type: 'error', error: { type, message } }), { status, headers: { 'content-type': 'application/json' } });
    if (headers.get('anthropic-version') !== '2023-06-01') this.anomalies.push('models: anthropic-version');
    const key = headers.get('x-api-key');
    if (!key || this.rejectedKeys.has(key)) return err(401, 'authentication_error', 'invalid x-api-key');
    if (this.unavailableModels.has(id) || !/^claude-/.test(id)) return err(404, 'not_found_error', `model: ${id}`);
    return new Response(JSON.stringify({ type: 'model', id, display_name: id.replace(/^claude-/, 'Claude ').replace(/-/g, ' '), created_at: '2026-01-01T00:00:00Z' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }

  respond(model, out, stopReason) {
    const msg = {
      id: `msg_fake_${this.calls.length}`,
      type: 'message',
      role: 'assistant',
      model,
      content: stopReason === 'refusal' ? [] : [{ type: 'text', text: JSON.stringify(out) }],
      stop_reason: stopReason,
      usage: { input_tokens: 1000, output_tokens: 200 },
    };
    return new Response(JSON.stringify(msg), { status: 200, headers: { 'content-type': 'application/json' } });
  }
}
