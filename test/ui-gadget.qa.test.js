// Regression guards for the gadget QA sweep (Dec 18). The UI has no DOM test harness in CI (static/* deps are not
// installed there), so these pin the source shapes that fixed each judge-visible defect. The visual checks were
// done in the mock gadget at 1280 and 375, light and dark.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SAMPLE_PROJECT } from '../src/resolvers/sampleData.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8');
const css = read('static/gadget/src/styles.css');
const app = read('static/gadget/src/App.jsx');
const view = read('static/gadget/src/components/FixRateView.jsx');

/** The declarations of the first top-level-looking rule with exactly this selector line. */
function ruleBody(selector, from = 0) {
  const at = css.indexOf(`\n${selector} {`, from);
  if (at < 0) return null;
  const open = css.indexOf('{', at);
  return css.slice(open + 1, css.indexOf('}', open));
}

describe('gadget: loading hands over without jumps', () => {
  it('"Not checked" keeps the draft pair\'s ruler room and row height', () => {
    expect(css).toMatch(/\.pair--unchecked \.ruler,\s*\.pair:has\(> \.dim\) \.ruler \{\s*margin-top: calc\(var\(--gl-dim-offset\) \+ 6px \+ var\(--gl-space-2\)\);/);
    expect(ruleBody('.pair__value--none')).toMatch(/line-height: var\(--gl-leading-20\)/);
  });

  it('the loading frame\'s empty side column draws no divider', () => {
    expect(css).toMatch(/\.fr__side:empty \{\s*border-left-color: transparent;/);
  });

  it('the header rule ends with the content, the refresh glyph keeps its optical offset', () => {
    expect(ruleBody('.fr__head')).not.toMatch(/margin-right/);
    expect(ruleBody('.fr__head > .icon-btn')).toMatch(/margin-right: calc\(var\(--gl-space-1\) \* -1\)/);
  });
});

describe('gadget: the error state keeps the frame', () => {
  it('renders the shared header, draft pair, side column and footer', () => {
    const start = view.indexOf('export function FixRateError');
    expect(start).toBeGreaterThan(0);
    const err = view.slice(start);
    expect(err).toMatch(/<FrHead /);
    expect(err).toMatch(/<DraftPair \/>/);
    expect(err).toMatch(/className="fr__side" aria-hidden="true"/);
    expect(err).toMatch(/<FrFoot \/>/);
    expect(err).toMatch(/is-refreshing/);
    expect(app).toMatch(/if \(error\) return <FixRateError [^>]*refreshing=\{loading\} onRetry=\{load\} \/>/);
  });

  it('a retry keeps the error on screen until data arrives (no flash back to the skeleton)', () => {
    const load = app.slice(app.indexOf('const load = useCallback'), app.indexOf('}, [projectKey, days]);'));
    expect(load.indexOf('setError(null)')).toBeGreaterThan(load.indexOf('await api.getFixRate'));
  });
});

describe('gadget: reading and focus order', () => {
  it('the Still broken plate comes right after the lead in the DOM, before months and people', () => {
    const lead = view.indexOf('</section>', view.indexOf('className="fr__lead"'));
    const worst = view.indexOf('{showWorst && <Worst');
    const side = view.indexOf('<div className="fr__side">');
    expect(lead).toBeGreaterThan(0);
    expect(worst).toBeGreaterThan(lead);
    expect(side).toBeGreaterThan(worst);
  });

  it('no CSS order moves blocks away from their focus order', () => {
    expect(css).not.toMatch(/^\s*order:/m);
  });
});

describe('gadget: Still broken prints', () => {
  it('tags hide on prints under 160px: the hide rule comes after the base .tag rule', () => {
    const base = css.indexOf('\n.tag {');
    const hide = css.search(/@container \(max-width: 159px\) \{\s*\.tag \{\s*display: none;/);
    expect(base).toBeGreaterThan(0);
    expect(hide).toBeGreaterThan(base);
  });

  it('a print waiting for its crop is marked pending and the crop switches on with the audit\'s timing', () => {
    expect(read('static/gadget/src/components/Worst.jsx')).toMatch(/!thumb \? 'is-pending' : ''/);
    expect(css).toMatch(/\.worst__photo\.is-pending::before \{\s*opacity: 0\.35;/);
    expect(css).toMatch(/animation: gl-worst-on var\(--gl-dur-light\) var\(--gl-ease-out\) both;/);
    const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'));
    expect(reduced.slice(0, reduced.indexOf('}'))).toMatch(/\.worst__photo img/);
  });
});

describe('gadget: copy', () => {
  it('"N more need review." wraps as one unit, and says "more" only after a Not fixed count', () => {
    expect(view).toMatch(/<span className="claim__more">\s*\{review\} \{broken > 0 \? 'more ' : ''\}\{plural\(review, 'needs', 'need'\)\} review\.\s*<\/span>/);
    expect(ruleBody('.claim__more')).toMatch(/white-space: nowrap/);
  });

  it('never says every checked item shows the fix while some still need review', () => {
    const claim = view.slice(view.indexOf('<p className="claim">'), view.indexOf('</p>', view.indexOf('<p className="claim">')));
    const review = claim.indexOf(') : review > 0 ? (');
    const every = claim.indexOf('Every checked work item closed as Done shows the fix.');
    expect(review).toBeGreaterThan(0);
    expect(claim.indexOf('No checked work item closed as Done still shows the problem.')).toBeGreaterThan(review);
    expect(every).toBeGreaterThan(claim.indexOf('No checked work item closed as Done still shows the problem.'));
  });

  it('the footer says "1 Done work item" for one item, not "items"', () => {
    expect(view).toMatch(/`\$\{reported\.done\} Done work \$\{plural\(reported\.done, 'item', 'items'\)\}, none checked yet`/);
    expect(view).not.toMatch(/Done work items, none checked yet/);
  });

  it('by month: no "0 Done" readouts', () => {
    const trend = read('static/gadget/src/components/Trend.jsx');
    expect(trend).toMatch(/t\.unverified > 0 \? `, \$\{t\.unverified\} of \$\{t\.done\} Done not checked` : ''/);
    expect(trend).toMatch(/!t\.done \? \(\s*<>no work items closed as Done\.<\/>/);
    expect(trend).toMatch(/!m\.done \? 'no work items closed as Done' : 'nothing checked'/);
  });

  it('the running-audit promise is kept: the view re-reads while the audit is queued or running', () => {
    expect(view).toMatch(/Results appear here as work items are/);
    expect(app).toMatch(/\['queued', 'running'\]\.includes\(data\?\.auditRun\?\.state\)/);
    expect(app).toMatch(/setTimeout\(async \(\) => \{[\s\S]*api\.getFixRate\(projectKey, days\)[\s\S]*\}, stalled \? AUDIT_STALLED_POLL_MS : AUDIT_POLL_MS\)/);
    expect(app).toMatch(/clearTimeout\(t\)/);
    // a run stuck in queued/running (consumer died) is still watched, but slowly, as the audit page does
    expect(app).toMatch(/const AUDIT_STALL_MS = 20 \* 60 \* 1000;/);
    // a successful quiet read clears an error left by a failed manual refresh
    expect(app).toMatch(/setData\(next\);\s*\/\/[^\n]*\n\s*setError\(null\);/);
  });
});

describe('gadget config', () => {
  it('pre-selects the sample project before FAC and the first project', () => {
    const form = read('static/gadget/src/components/ConfigForm.jsx');
    expect(form).toMatch(new RegExp(`const SAMPLE_KEY = '${DEFAULT_SAMPLE_PROJECT.key}';`));
    expect(form).toMatch(/cur \|\| valid\.find\(\(p\) => p\.key === SAMPLE_KEY\)\?\.key \|\| valid\.find\(\(p\) => p\.key === 'FAC'\)\?\.key \|\| valid\[0\]\?\.key/);
  });
});

describe('gadget: the top bar is named for what it measures', () => {
  const draft = read('static/gadget/src/components/DraftPair.jsx');

  it('calls the top bar "Closed as Done", never "Reported fixed" (the audit page uses a different "reported" formula)', () => {
    for (const src of [view, draft]) {
      expect(src).not.toMatch(/Reported fixed/);
      expect(src).toMatch(/<span className="pair__label">Closed as Done<\/span>/);
    }
    expect(view).toMatch(/aria-label="Closed as Done compared with verified fixed"/);
    expect(view).toMatch(/aria-label=\{`Closed as Done \$\{pct\(reported\.rate\)\}, \$\{reported\.done\} of \$\{reported\.active\} work items`\}/);
  });

  it('says how both rates are worked out in one muted line under the pair', () => {
    const lead = view.slice(view.indexOf('<PairedBars '), view.indexOf('{hasEvidence ? ('));
    expect(lead).toMatch(/<FormulaNote reported=\{reported\} days=\{days\} \/>/);
    const note = view.slice(view.indexOf('function FormulaNote'));
    expect(note).toMatch(/className="impact fr__formula"/);
    const text = note.slice(note.indexOf('>', note.indexOf('<p ')) + 1, note.indexOf('</p>')).replace(/\s+/g, ' ').trim();
    expect(text).toBe(
      "Closed as Done: {done} of {active} work {plural(active, 'item', 'items')} opened or resolved in the last {days} days, the share closed with a Done status. Verified fixed: that rate times the share of checked Done work items that passed.",
    );
  });
});

// Regression (#351 made the chip "N points not verified", about 121px): centred on the gap at a low reported rate, the
// chip ran past the left end of the track and .fr__lead (overflow: hidden) cut off its number; at 100% it ran under
// the big figure. The smoke (`gap chip fits at every rate`, scenario `lowrate`) measures it in a browser.
describe('gadget: the gap chip fits at every rate', () => {
  const dim = view.slice(view.indexOf('function Dimension'), view.indexOf('function Ruler'));

  it('the narrow chip stays centred on the gap but is clamped inside the track by its measured width', () => {
    const body = ruleBody('.fr__lead .dim--narrow .dim__label');
    expect(body).toMatch(/left: clamp\(calc\(var\(--lw, 0px\) \/ 2\), calc\(\(var\(--v\) \+ var\(--r\)\) \* 50%\), calc\(100% - var\(--lw, 0px\) \/ 2\)\);/);
    expect(body).toMatch(/transform: translateX\(-50%\);/);
  });

  it('Dimension measures the chip (re-measuring when its text or the track resizes) and hands the width to CSS as --lw', () => {
    expect(dim).toMatch(/setLw\(w\)/);
    expect(dim).toMatch(/ro\.observe\(labelRef\.current\)/);
    expect(dim).toMatch(/style=\{lw \? \{ '--lw': `\$\{lw\}px` \} : undefined\}/);
  });

  it('keeps the full words and the number first', () => {
    expect(dim).toMatch(/\{points\} \{plural\(points, 'point', 'points'\)\} not verified/);
  });
});

// Saatvik's regression hunt 3 (Dec 20): the draft chip, the edit form at 300px and the worst tiles' corner tags.
// The smoke harness checks the first two in the page (tools/ui-smoke/lib/apps.mjs: draftChipClear, periodsFit).
describe('gadget: hunt 3', () => {
  const at = (re) => css.search(re);

  it('the draft "? points not verified" chip hangs under the dimension line at every width', () => {
    expect(read('static/gadget/src/components/DraftPair.jsx')).toMatch(/<span className="dim__label">\? points not verified<\/span>/);
    const hang = at(/\n\.state--setup \.pair--draft \.dim__label,\n\.config__preview \.pair--draft \.dim__label \{\n\s*top: calc\(var\(--y\) \+ 6px\);\n\s*left: calc\(\(var\(--v\) \+ var\(--r\)\) \* 50%\);\n\s*transform: translateX\(-50%\);/);
    const room = at(/\n\.state--setup \.pair--draft:has\(> \.dim\) \.ruler,\n\.config__preview \.pair--draft:has\(> \.dim\) \.ruler \{\n\s*margin-top: calc\(var\(--gl-dim-offset\) \+ 30px \+ var\(--gl-space-2\)\);/);
    expect(hang).toBeGreaterThan(0);
    expect(room).toBeGreaterThan(hang);
    // top level, not inside a container query (it was @container draft (max-width: 419px), so wider cards set
    // the chip in the line over both ticks), and after the in-line chip rule it overrides
    const before = css.slice(0, hang);
    expect(before.split('{').length).toBe(before.split('}').length);
    expect(hang).toBeGreaterThan(css.indexOf('\n.state--setup .dim__label {'));
    expect(css).not.toMatch(/@container draft \(max-width: 419px\) \{\s*\.state--setup/);
  });

  it('the four periods fit the edit form at the gadget\'s narrowest without changing wider widths', () => {
    const narrow = at(/@container gadget \(max-width: 359px\) \{\s*\.seg-ctl__opt \{\s*padding: 0 var\(--gl-space-2\);\s*\}\s*\}/);
    expect(narrow).toBeGreaterThan(0);
    // after the blueprint .seg-ctl__opt rule (padding 0 var(--gl-space-4)) so it wins the cascade
    const wide = at(/\n\.seg-ctl__opt \{\n\s*z-index: 1;\n\s*justify-content: center;\n\s*padding: 0 var\(--gl-space-4\);/);
    expect(wide).toBeGreaterThan(0);
    expect(narrow).toBeGreaterThan(wide);
  });

  it('the period control is four short segments (30d 90d 180d 1y) with the full words as the accessible name, and the pill spans a quarter', () => {
    const form = read('static/gadget/src/components/ConfigForm.jsx');
    expect(form).toMatch(/aria-label=\{d === 365 \? '1 year' : `\$\{d\} days`\}/);
    expect(form).toMatch(/\{d === 365 \? '1y' : `\$\{d\}d`\}/);
    expect(css).toMatch(/\.seg-ctl::before \{[^}]*width: calc\(\(100% - 6px\) \/ 4\);/);
    expect(css).toMatch(/\.seg-ctl:has\(\.seg-ctl__opt:nth-child\(4\)\.is-on\)::before \{\s*transform: translateX\(300%\);/);
  });

  it('a "Same photo" tile gets a corner tag like a reused photo and one taken before the report', () => {
    const worst = read('static/gadget/src/components/Worst.jsx');
    const tags = worst.slice(worst.indexOf('const REASON_TAGS'), worst.indexOf('function ReasonTag'));
    expect(tags).toMatch(/\{ kind: 'reused', test: \/reused\/i, label: 'Reused photo' \}/);
    expect(tags).toMatch(/\{ kind: 'same', test: \/\^same photo\\b\/i, label: 'Same photo' \}/);
    expect(tags).toMatch(/\{ kind: 'time', test: \/before the report\|capture time\|clock\/i, label: 'Taken before the report' \}/);
    const tag = worst.slice(worst.indexOf('function ReasonTag'), worst.indexOf('function Brackets'));
    for (const kind of ['reused', 'same', 'time']) expect(tag).toMatch(new RegExp(`\\{tag\\.kind === '${kind}' && \\(`));
    expect(tag).toMatch(/<span className="tag">/);
  });
});

// Screenshot review (Dec 20), scenario lowrate: the narrow chip sat on the ruler because the +30px rule tied on
// specificity with the +12px one above it and lost on order; the Closed as Done extension line cut through "Verified fixed".
describe('gadget: a narrow gap at a low rate', () => {
  it('the narrow-chip ruler room comes after the general dimension rule it must override', () => {
    const general = css.indexOf('\n.fr__lead .pair:has(> .dim) .ruler,');
    const narrow = css.indexOf('\n.fr__lead .pair--checked:has(> .dim--narrow) .ruler {');
    expect(general).toBeGreaterThan(0);
    expect(narrow).toBeGreaterThan(general);
    expect(ruleBody('.fr__lead .pair--checked:has(> .dim--narrow) .ruler')).toMatch(/margin-top: calc\(var\(--gl-dim-offset\) \+ 30px \+ var\(--gl-space-2\)\);/);
  });

  it('the "Verified fixed" label paints over the extension line, with an ink halo between its words', () => {
    const body = ruleBody('.fr__lead .pair__row--verified > .pair__label');
    expect(body).toMatch(/position: relative;/);
    expect(body).toMatch(/z-index: 2;/);
    expect(body).toMatch(/text-shadow:[^;]*var\(--bp-ink\)/);
  });
});
