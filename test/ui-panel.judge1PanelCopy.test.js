// Judge pass 1 on the panel's smoke screenshots:
//  J0. A pass whose verified after photo was removed (getState's afterMissing, the Done gate's rule) no longer
//      reads "Verified" in the header and on the stamp while Done is blocked: both say "After photo removed", as
//      the issue-context view does, and the stamp inks no outcome.
//  J4. On a reviewer-approved item the tag on the after photo's region says what the model saw ("Unsure"), not
//      the reviewer's decision ("Fixed").
//  J1/J6. The came-back headline says where its day count starts, so it does not clash with the strip's "came back N days after the earlier work item was closed".
//  J2. The "No new check was started" banner says "again" once.
// VerdictCard, Header and App are JSX, so they are checked as source, like the other UI tests.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STATUS_META, statusMeta } from '../static/panel/src/lib/status.js';
import { toneState } from '../static/panel/src/components/ui.jsx';
import { headline } from '../static/panel/src/lib/repairHistory.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8');
const app = read('static/panel/src/App.jsx');
const header = read('static/panel/src/components/Header.jsx');
const card = read('static/panel/src/components/VerdictCard.jsx');
const ctx = read('static/panel/src/components/ContextView.jsx');

describe('J0: a removed verified after photo is not shown as Verified', () => {
  it('has a header status worded and toned as the issue-context view words it', () => {
    expect(STATUS_META.after_removed).toEqual({ tone: 'danger', label: 'After photo removed', title: 'After photo removed' });
    expect(toneState(statusMeta('after_removed').tone)).toBe('fail');
    expect(ctx).toContain("{ tone: 'danger', label: 'After photo removed' }");
  });

  it('the header says what to do next instead of "Checked just now"', () => {
    expect(header).toContain("after_removed: 'Capture a new after photo to close it as verified.',");
  });

  it('App shows it on the verdict screen when getState says the after photo is missing, unless the item is closed', () => {
    expect(app).toMatch(
      /const afterRemoved =\s*Boolean\(data\?\.afterMissing\) && screen === 'verdict' && !\(closedLocally \|\| data\?\.issueStatusCategory === 'done'\);/,
    );
    expect(app).toMatch(/: afterRemoved\s*\? 'after_removed'\s*: status;/);
  });

  it('the stamp inks no outcome and says the after photo was removed', () => {
    expect(card).toMatch(/<ReviewStamp[\s\S]*?state=\{afterGone \? 'waiting' : vstate\}\s*word=\{afterGone \? 'After photo removed' : meta\.label\}/);
  });
});

describe('J4: the after photo tag follows the model, not the reviewer', () => {
  it('takes the mark kind from the model verdict when it has one', () => {
    expect(card).toMatch(
      /const markKindForAfter = \['pass', 'fail', 'uncertain'\]\.includes\(verdict\?\.verdict\)\s*\? verdict\.verdict\s*: isPass\s*\? 'pass'\s*: isFail\s*\? 'fail'\s*: 'uncertain';/,
    );
    expect(card).toContain('label: TAG_TEXT[markKindForAfter]');
    expect(card).toContain('mark={{ kind: markKindForAfter }}');
  });

  it('a reviewer-approved model fail gets no red tag on the reported box the model never located', () => {
    expect(card).toContain("const modelFail = isFail || markKindForAfter === 'fail';");
    expect(card).toMatch(/const fallbackBox =\s*!modelFail && /);
    expect(card).toMatch(/const afterBox =\s*\(modelFail && verdict\?\.remainingDefectBox\) \|\|/);
  });
});

describe('J1/J6: the came-back headline names where its days start', () => {
  it('counts from the first report, in words', () => {
    const h = headline({ visits: [{ issueKey: 'FAC-7' }], spanDays: 8 });
    expect(h).toBe('Visit 2 to this spot, 8 days after the first report.');
    expect(`Came back. ${h}`).not.toMatch(/ in 8 days/);
  });
});

describe('#489: superseded and evidence-image wording', () => {
  it('a removed after photo drops the old reasoning and says what to do', () => {
    expect(card).toContain("reason={afterGone ? 'The after photo was removed; capture a new one.' : sentence || null}");
    expect(card).toContain('{shownRows.length && !afterGone ? (');
    expect(card).toContain('{why.length && !afterGone ? (');
    expect(card).toContain('{verdict?.evidenceAttachmentId && !afterGone ? (');
  });

  it('explains the result card as the evidence image', () => {
    expect(card).toContain('The result card is the evidence image Ghostline attached to the work item.');
  });
});

describe('J2: the already-queued banner', () => {
  it('says "again" once', () => {
    expect(app).toContain("text: 'A check of this photo was just finishing. Select Verify fix again in a moment.',");
    expect(app).not.toContain('to check it again');
  });
});
