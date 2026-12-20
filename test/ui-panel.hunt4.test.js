// Panel fixes from regression hunt 4:
//  1. The footnote under the verdict names Claude vision only when the visual check ran. A hard photo-check
//     fail (model null) or the job's own failure verdict (model 'none') says only "photo checks", like the
//     Jira evidence comment (src/jobs/effects.js).
//  2. The Photo checks row never says "Passed" when the photo checks never ran: an unreadable photo
//     (analysis null) or a failed job (model 'none') reads "Not checked: the check didn't finish".
//  3. While a new after photo is being checked, the progress screen shows (and "Verify fix again" re-runs)
//     the photo getState says is under check, not the last verdict's after photo.
// JSX is checked as source here, like the other panel UI tests.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { NOT_ASKED_TEXT } from '../static/panel/src/lib/status.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (p) => readFileSync(path.join(ROOT, 'static/panel/src', p), 'utf8');
const noComments = (s) => s.replace(/\{?\/\*[\s\S]*?\*\/\}?/g, '').replace(/^\s*\/\/.*$/gm, '');

describe('VerdictCard: the footnote names Claude vision only when the visual check ran', () => {
  const card = noComments(src('components/VerdictCard.jsx'));

  it('uses the same rule as the Jira evidence comment', () => {
    expect(card).toMatch(/const visualCheckRan = !stoppedEarly && Boolean\(verdict\?\.model\) && verdict\.model !== 'none';/);
    expect(card).toMatch(/Checked by Ghostline with photo checks\{visualCheckRan \? ' and Claude vision' : ''\}\./);
    expect(card).not.toContain('Checked by Ghostline with photo checks and Claude vision.');
  });

  it('the backend rule it mirrors is unchanged', () => {
    const effects = readFileSync(path.join(ROOT, 'src/jobs/effects.js'), 'utf8');
    expect(effects).toMatch(/const visualCheckRan = !stoppedEarly && v\.model !== null && v\.model !== 'none';/);
  });
});

describe('VerdictCard: the Photo checks row says "Not checked" when the checks never ran', () => {
  const card = noComments(src('components/VerdictCard.jsx'));

  it('uses the same test as the questions (notAskedReason check-failed)', () => {
    expect(card).toMatch(/const checksRan = !\(verdict\?\.model === 'none' \|\| verdict\?\.analysis === null\);/);
    expect(card).toMatch(/const photoChecksState = hardFlags\.length \? 'fail' : flags\.length \? 'uncertain' : checksRan \? 'pass' : 'idle';/);
    expect(card).toMatch(
      /\) : checksRan \? \(\s*'Passed\. Taken after the report, not used on any other work item\.'\s*\) : \(\s*NOT_ASKED_TEXT\['check-failed'\]\s*\)/,
    );
    expect(NOT_ASKED_TEXT['check-failed']).toBe('Not checked: the check didn’t finish');
  });
});

describe('App: the progress screen shows the after photo under check', () => {
  const app = noComments(src('App.jsx'));

  it('prefers getState\'s after photo over the last verdict\'s, for the photo and for "Verify fix again"', () => {
    const order = /wait\.afterId \|\| data\.photos\?\.after\?\.id \|\| data\.state\?\.verdict\?\.after\?\.attachmentId/g;
    expect(app.match(order)).toHaveLength(2);
    expect(app).not.toMatch(/wait\.afterId \|\| data\.state\?\.verdict\?\.after\?\.attachmentId/);
  });
});
