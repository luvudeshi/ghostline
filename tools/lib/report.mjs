/**
 * Pure text formatting for the local tools. `color` toggles ANSI styling (node:util styleText).
 */
import { styleText } from 'node:util';

export function painter(enabled = true) {
  if (!enabled) return (_style, text) => String(text);
  return (style, text) => styleText(style, String(text), { validateStream: false });
}

const VERDICT_STYLE = { pass: ['bold', 'green'], fail: ['bold', 'red'], uncertain: ['bold', 'yellow'], error: ['bold', 'magenta'] };
const ANSWER_STYLE = { yes: 'green', no: 'red', uncertain: 'yellow' };

export function fmtMs(ms) {
  if (!Number.isFinite(ms)) return '-';
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`;
}

export function fmtUsd(usd) {
  if (!Number.isFinite(usd)) return '-';
  return usd < 0.01 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(3)}`;
}

export function fmtBox(b) {
  return b ? `[${b.x1},${b.y1} → ${b.x2},${b.y2}]` : '-';
}

export function verdictBadge(verdict, paint) {
  const v = String(verdict || 'error').toLowerCase();
  return paint(VERDICT_STYLE[v] || ['bold'], ` ${v.toUpperCase()} `);
}

function answerLine(paint, n, question, answer, confidence, reason) {
  const a = String(answer || 'uncertain').toLowerCase();
  const ans = paint(ANSWER_STYLE[a] || 'yellow', a.toUpperCase().padEnd(9));
  const conf = Number(confidence) > 0 ? `${Math.round(Number(confidence))}%` : '-';
  const r = reason ? paint('dim', ` ${reason}`) : '';
  return `  ${n}. ${question.padEnd(20)} ${ans} ${conf.padStart(4)}${r}`;
}

function photoLine(label, path, ref) {
  if (!ref) return `  ${label.padEnd(7)} ${path || '-'}`;
  const size = ref.analysedSize ? `${ref.analysedSize.width}x${ref.analysedSize.height}` : '?';
  const gps = ref.gps ? `${ref.gps.lat.toFixed(5)},${ref.gps.lon.toFixed(5)}` : 'no gps';
  return `  ${label.padEnd(7)} ${path}  (${size}, dhash ${ref.dhash || '-'}, captured ${ref.capturedAt || 'no exif'}, ${gps})`;
}

/**
 * Human report for one local verify run.
 * @param {object} r  result from runLocalVerify (+ files)
 */
export function formatVerifyReport(r, { color = true } = {}) {
  const paint = painter(color);
  const v = r.verdict || {};
  const b = r.baseline || {};
  const a = v.analysis || {};
  const L = [];
  L.push(paint('bold', `GHOSTLINE local verify`) + paint('dim', `  ·  model ${r.input?.model || '-'}  ·  AI ${r.aiAvailable ? 'on' : 'off'}`));
  L.push(`  Summary ${JSON.stringify(r.input?.summary || '')}${r.input?.comment ? `  ·  comment ${JSON.stringify(r.input.comment)}` : ''}`);
  L.push(photoLine('Before', r.input?.before, b.before));
  L.push(photoLine('After', r.input?.after, v.after));
  if (!r.aiAvailable) {
    L.push(paint(['bold', 'yellow'], '  AI unavailable: ANTHROPIC_API_KEY is not set. Forensics only, so the verdict is uncertain.'));
  }
  L.push('');
  L.push(paint('bold', 'Baseline'));
  L.push(`  defect   ${b.defectLabel || '-'}  (visible: ${b.defectVisible || '-'}, box ${fmtBox(b.defectBox)})`);
  if (b.defectDescription) L.push(paint('dim', `           ${b.defectDescription}`));
  if (b.sceneDescription) L.push(paint('dim', `  scene    ${b.sceneDescription}`));
  if (b.analysisError) L.push(paint('yellow', `  note     ${b.analysisError}`));
  L.push('');
  L.push(paint('bold', 'Three answers'));
  L.push(answerLine(paint, 1, 'Same place?', v.samePlace, a.samePlaceConfidence, a.samePlaceReason));
  L.push(answerLine(paint, 2, 'Defect fixed?', v.defectResolved, a.resolvedConfidence, a.observation));
  L.push(answerLine(paint, 3, 'Matches the claim?', v.claimSupported, a.claimConfidence, a.claimReason));
  if (a.viewpointChange) L.push(paint('dim', `     viewpoint change: ${a.viewpointChange}`));
  L.push(
    paint('dim', `     boxes: before ${fmtBox(a.beforeBox)} · after region ${fmtBox(v.afterRegionBox)} · remaining ${fmtBox(v.remainingDefectBox)}`),
  );
  L.push('');
  const conf = Number.isFinite(v.confidence) ? `${v.confidence}%` : '-';
  const thr = Number.isFinite(a.threshold) ? paint('dim', `  (pass threshold ${a.threshold})`) : '';
  L.push(`${paint('bold', 'Verdict')}  ${verdictBadge(v.verdict, paint)}  confidence ${paint('bold', conf)}${thr}`);
  for (const reason of v.reasons || []) L.push(`  - ${reason}`);
  if ((v.flags || []).length) {
    L.push(paint('bold', 'Flags'));
    for (const f of v.flags) L.push(`  ${f.hard ? paint(['bold', 'red'], '[HARD]') : paint('yellow', '[soft]')} ${f.code}${f.detail ? paint('dim', ` ${f.detail}`) : ''}`);
  } else {
    L.push(paint('dim', 'Flags    none'));
  }
  L.push('');
  const t = r.timings || {};
  L.push(`${paint('bold', 'Timings')}  load ${fmtMs(t.load)} · baseline ${fmtMs(t.baseline)} · verify ${fmtMs(t.verify)} · render ${fmtMs(t.render)} · total ${fmtMs(t.total)}`);
  const u = r.usage;
  if (u && u.calls) {
    const stages = Object.entries(u.byStage)
      .map(([s, x]) => `${s} ${x.calls}× ${fmtMs(x.ms)}`)
      .join(' · ');
    const cost = u.costKnown ? `≈ ${fmtUsd(u.costUsd)}` : `≈ ${fmtUsd(u.costUsd)}+ (unpriced model)`;
    L.push(
      `${paint('bold', 'Claude')}   ${u.calls} call${u.calls === 1 ? '' : 's'}${u.failed ? paint('red', ` (${u.failed} failed)`) : ''} · ${u.inputTokens.toLocaleString('en-US')} in / ${u.outputTokens.toLocaleString('en-US')} out tokens · ${cost}`,
    );
    L.push(paint('dim', `         ${stages}`));
    const models = [...new Set((r.calls || []).map((c) => c.model || c.requestedModel).filter(Boolean))];
    if (models.length) L.push(paint('dim', `         models: ${models.join(', ')}`));
  } else {
    L.push(paint('dim', 'Claude   no calls'));
  }
  if (r.files) {
    L.push(paint('bold', 'Files'));
    for (const [k, p] of Object.entries(r.files)) if (p) L.push(`  ${k.padEnd(9)} ${p}`);
  }
  return L.join('\n');
}

/** One scorecard line per eval case. */
export function formatCaseLine(c, { color = true, nameWidth = 22 } = {}) {
  const paint = painter(color);
  const actual = c.error ? 'error' : c.actual;
  const expected = c.expected || '-';
  const mark = !c.expected ? paint('dim', '·') : actual === expected ? paint('green', '✓') : paint('red', '✗');
  const conf = Number.isFinite(c.confidence) ? `${c.confidence}%` : '';
  const flags = (c.flags || []).map((f) => f.code).join(',');
  const detail = c.error ? paint('red', c.error) : paint('dim', [flags && `flags:${flags}`, c.firstReason].filter(Boolean).join(' | '));
  return `${mark} ${c.name.padEnd(nameWidth)} expected ${expected.padEnd(9)} got ${verdictBadge(actual, paint)}${' '.repeat(Math.max(0, 9 - String(actual || '').length))} ${conf.padStart(4)} ${fmtMs(c.ms).padStart(6)} ${fmtUsd(c.costUsd).padStart(8)}  ${detail}`;
}
