// Regression guards for the review queue's claim row and the calibration curve's project mark.
// The UI has no DOM test harness in CI, so the component checks pin the source shape, like ui-audit.hunt4.test.js.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { curveMarkThreshold, thresholdFor } from '../static/audit/src/lib/report.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8');

describe('review queue: no "Matches the comment?" row without a resolution comment', () => {
  const review = read('static/audit/src/components/ReviewTab.jsx');

  it('hides the row whenever there is no comment, even when the stored answer is the "uncertain" placeholder', () => {
    expect(review).toContain("if (field === 'claimSupported' && !item.resolutionComment) return null;");
    expect(review).not.toContain("!item.resolutionComment && !ANSWER_WORDS[item[field]]");
  });
});

describe('calibration curve: the project mark sits at the real threshold', () => {
  const calib = read('static/audit/src/components/CalibrationTab.jsx');

  it('passes the server threshold and the admin minimum into the curve', () => {
    expect(calib).toContain('<ThresholdCurve agreement={agreement} active={!learning} threshold={T} base={D} />');
    expect(calib).toContain('t: curveMarkThreshold(threshold, base)');
    expect(calib).not.toContain('t: thresholdFor(agreement / 100, 99)');
  });

  it('names the same threshold as the lede in its label', () => {
    expect(calib).toContain('threshold ${threshold}%');
    expect(calib).not.toContain('threshold ${Math.round(cur.t)}%');
  });

  it('1 agreed pass and 2 approved unsure reviews: the mark is at 70, not the 60 a fake total gave', () => {
    // Neither term applies yet, so the server threshold is the default.
    expect(thresholdFor(1, 1, { reviewed: 2, approved: 2 })).toBe(70);
    expect(curveMarkThreshold(70, 70)).toBe(70);
  });

  it('takes out the admin shift, since the curve is drawn around the built-in 70', () => {
    expect(curveMarkThreshold(90, 80)).toBe(80);
    expect(curveMarkThreshold(60, 70)).toBe(60);
  });

  it('stays on the drawn scale and falls back to the default for missing numbers', () => {
    expect(curveMarkThreshold(99, 70)).toBe(90);
    expect(curveMarkThreshold(50, 70)).toBe(55);
    expect(curveMarkThreshold(75, null)).toBe(75);
    expect(curveMarkThreshold(undefined, 70)).toBe(70);
  });
});
