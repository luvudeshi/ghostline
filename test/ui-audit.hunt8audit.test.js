// Regression guards for the audit page's evidence view and headline (hunt 8).
// The UI has no DOM test harness in CI, so the component checks pin the source shape, like ui-audit.hunt4.test.js.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { claimNotAskedReason } from '../static/audit/src/components/copy.js';
import { normalizeEvidence } from '../static/audit/src/lib/regions.js';
import { NOT_ASKED_TEXT } from '../static/panel/src/lib/status.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8');

describe('evidence view: "Matches the comment?" never asked reads as not needed, not Unsure', () => {
  const reused = { code: 'after_reused_from_other_issue', hard: true, detail: 'The after photo is already attached to GHST-2.' };

  it('uses the stored reason (photo check, different place)', () => {
    const item = (claimSupported) => ({ flags: [], evidence: { answers: { claimSupported: 'uncertain' }, unanswered: { claimSupported } } });
    expect(claimNotAskedReason(item('photo-check-failed'))).toBe('photo-check-failed');
    expect(claimNotAskedReason(item('different-place'))).toBe('different-place');
    expect(NOT_ASKED_TEXT['photo-check-failed']).toBe('Not needed: a photo check failed');
    expect(NOT_ASKED_TEXT['different-place']).toBe('Not needed: a different place');
  });

  it('a question the model answered (even Unsure) keeps its answer', () => {
    expect(claimNotAskedReason({ flags: [], evidence: { answers: { claimSupported: 'uncertain' }, unanswered: { claimSupported: null } } })).toBe(null);
    expect(claimNotAskedReason({ flags: [], evidence: { answers: { claimSupported: 'uncertain' }, unanswered: {} } })).toBe(null);
  });

  it('older rows without the reason: a hard flag means the check never ran', () => {
    expect(claimNotAskedReason({ flags: [reused], evidence: { answers: { claimSupported: 'uncertain' } } })).toBe('photo-check-failed');
    expect(claimNotAskedReason({ flags: [reused], evidence: null })).toBe('photo-check-failed');
    expect(claimNotAskedReason({ flags: [reused], evidence: { answers: { claimSupported: 'yes' } } })).toBe(null);
    // A "no" to Same place? alone is not enough: an unsure "no" still runs the claim check.
    expect(claimNotAskedReason({ flags: [], evidence: { answers: { samePlace: 'no', claimSupported: 'uncertain' } } })).toBe(null);
  });

  it('normalizeEvidence keeps the stored reason', () => {
    expect(normalizeEvidence({ answers: {}, unanswered: { claimSupported: 'different-place' } }).unanswered).toEqual({ claimSupported: 'different-place' });
    expect(normalizeEvidence({ answers: {} }).unanswered).toBe(null);
  });

  it('the claim row shows the not-needed words with no glyph instead of the answer', () => {
    const detail = read('static/audit/src/components/ItemDetail.jsx');
    expect(detail).toContain('const notAsked = item.claim ? claimNotAskedReason(item) : null;');
    expect(detail).toContain('const answer = item.claim && !notAsked ? CLAIM_ANSWERS[');
    expect(detail).toContain("NOT_ASKED_TEXT[notAsked] || 'Not checked'");
  });
});

describe('audit headline: one checked work item', () => {
  it('reads "The checked work item shows the fix." instead of "All 1 checked work items"', () => {
    const tab = read('static/audit/src/components/AuditTab.jsx');
    expect(tab).toContain("audited === 1 ? 'The checked work item shows the fix.' : `All ${audited} checked work items show the fix.`");
  });
});
