import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { FLAGS } from '../src/contracts.js';
import { flagWords } from '../static/audit/src/components/copy.js';
import { FLAG_TEXT as CARD_FLAG_TEXT } from '../src/pipeline/card.js';
import { FLAG_TEXT as PANEL_FLAG_TEXT } from '../static/panel/src/lib/status.js';
import { flagLabel as confluenceLabel } from '../src/confluence/report.js';
import { flagLabel as auditReportLabel } from '../static/audit/src/lib/report.js';
import { worstReason } from '../src/resolvers/gadget.js';

/**
 * One photo check, one short name, in every app. The audit page's words (static/audit/src/components/copy.js)
 * are the canonical labels; the card, the panel, the Confluence report and the gadget use the same ones.
 */
const CODES = Object.values(FLAGS).map((f) => f.code);
const canonical = (code) => flagWords({ code }).label;

describe('photo check labels match across apps', () => {
  it('has the expected canonical labels', () => {
    expect(Object.fromEntries(CODES.map((c) => [c, canonical(c)]))).toMatchObject({
      after_identical_to_before: 'Same photo',
      after_reused_from_other_issue: 'Reused photo',
      after_captured_before_ticket: 'Taken before the report',
      after_captured_before_before: 'Taken before the before photo',
      gps_mismatch: 'GPS far from the before photo',
      no_exif: 'No capture time',
      low_alignment: 'Different angle',
    });
  });

  for (const code of CODES) {
    it(`uses the audit page's label for ${code}`, () => {
      const want = canonical(code);
      expect(CARD_FLAG_TEXT[code], 'card').toBe(want);
      expect(PANEL_FLAG_TEXT[code]?.label, 'panel').toBe(want);
      expect(confluenceLabel(code), 'confluence').toBe(want);
      expect(auditReportLabel(code), 'audit report').toBe(want);
    });
  }

  it('uses the same label for the similar-photo check', () => {
    const want = canonical('after_similar_to_other_issue');
    expect(want).toBe('Similar photo');
    expect(CARD_FLAG_TEXT.after_similar_to_other_issue).toBe(want);
    expect(PANEL_FLAG_TEXT.after_similar_to_other_issue.label).toBe(want);
    expect(confluenceLabel('after_similar_to_other_issue')).toBe(want);
    expect(auditReportLabel('after_similar_to_other_issue')).toBe(want);
  });

  it("tags the gadget's worst tiles with the same labels, matching its reason words", () => {
    const src = readFileSync(new URL('../static/gadget/src/components/Worst.jsx', import.meta.url), 'utf8');
    const tags = [...src.matchAll(/\{ kind: '(\w+)', test: \/(.+?)\/(\w*), label: '([^']+)' \}/g)].map((m) => ({ kind: m[1], re: new RegExp(m[2], m[3]), label: m[4] }));
    expect(tags.map((t) => t.kind)).toEqual(['reused', 'same', 'time']);
    const want = { reused: 'after_reused_from_other_issue', same: 'after_identical_to_before', time: 'after_captured_before_ticket' };
    for (const t of tags) {
      const code = want[t.kind];
      expect(t.label, t.kind).toBe(canonical(code));
      // the tile's reason (worstReason) selects this tag and no earlier one
      const reason = worstReason({ flags: [{ code, hard: true }], evidence: { reused: { fromIssueKey: 'FAC-12' } } });
      expect(tags.find((x) => x.re.test(reason))?.kind, `${code}: "${reason}"`).toBe(t.kind);
    }
  });

  it("names a hard photo check on the gadget's worst list with the same label", () => {
    for (const code of ['after_identical_to_before', 'after_captured_before_ticket', 'after_captured_before_before']) {
      expect(worstReason({ flags: [{ code, hard: true }] }), code).toBe(canonical(code));
    }
  });
});
