// What the smoke harness loads: each Custom UI app, its mock-bridge scenarios (src/dev/mockBridge.js),
// and the key interactions to exercise. Keep the scenario lists in step with the mock bridges.

export const APPS = {
  panel: {
    port: 6173,
    scenarios: ['empty', 'needs-baseline', 'needs-baseline&ctx=1', 'baselined', 'verifying', 'pass', 'fail', 'fail&gate=off', 'fail&gate=unenforced', 'uncertain', 'uncertain&unsure=allow', 'uncertain&closed=1', 'override_pass', 'cameback', 'cameback&visits=4', 'cameback&rootcause=open', 'cameback&recur=hidden', 'copied', 'nokey', 'context', 'sample', 'sample-review', 'after-removed', 'after-removed&ctx=1', 'already-queued', 'fail&crops=badbox'],
  },
  audit: {
    port: 6174,
    // `&gate=manual`: Ghostline cannot add the Done gate (shared workflow), so the guide shows the four clicks.
    // `&live=checked`: a live check already gave a verdict, so the guide's "Verify a fix live" step is done.
    // `stalled`: a run whose queue consumer died; `&last=10` recorded a work item 10 minutes ago, so it still counts as running.
    scenarios: ['empty', 'running', 'done', 'review', 'stalled', 'stalled&last=10', 'fresh', 'fresh-loaded', 'fresh-audited', 'fresh-loaded&gate=manual', 'fresh-loaded&live=checked', 'fresh-audited&project=KAN', 'fresh-audited&project=KAN&guide=open', 'done&truncated=812'],
  },
  gadget: {
    port: 6175,
    // `edit` is the ?mode=edit entry point (config form), not a mock scenario. `lowrate`: Jira's reported rate at 10%,
    // so the gap chip sits at the left end of the track.
    scenarios: ['demo', 'lowrate', 'empty', 'auditing', 'audit-error', 'noconfig', 'error', 'slow', 'edit'],
    query: (s) => (s === 'edit' ? 'mode=edit' : `scenario=${s}`),
  },
  admin: {
    port: 6176,
    scenarios: ['default', 'getstarted', 'fresh&module=getstarted', 'fresh', 'nokey', 'forbidden', 'slow', 'broken', 'budget', 'sqldown'],
  },
};

/** Extra settle time (ms) for scenarios whose mock deliberately answers slowly. */
export const SETTLE = { 'gadget:slow': 3200, 'admin:slow': 2400, 'panel:sample-review': 3000, 'panel:already-queued': 2500, default: 900 };

/**
 * Text a scenario's page must show (matched against #root's visible text, waited for up to 5 s since some of it
 * arrives in a later resolver call), for states whose point is one sentence.
 */
export const EXPECT_TEXT = {
  // The after photo is the before photo again: a hard photo-check fail, so the questions are never asked.
  'panel:copied': [/Same photo\./, /Stopped before the visual check: a photo check failed\./],
  // The verified after photo is gone from the work item: the panel says so and offers a new capture.
  'panel:after-removed': [/The after photo Ghostline checked was removed from this work item\./, /Capture after photo again/, /Before photo\. The after photo was removed from this work item\./],
  // requestVerify answered alreadyQueued with nothing in flight: a note, not the checking screen.
  'panel:already-queued': [/No new check was started/, /A check of this photo was just finishing\./],
  // The same removed photo in the issue-context view (`&ctx=1`): the status reads as Jira's collapsed lozenge does (#423).
  'panel:after-removed&ctx=1': [/After photo removed/, /After photo goes here/, /Open the Ghostline panel to capture a new after photo\./],
  // A before photo nobody has read, in the issue-context view: that view never starts a read, so it is not
  // "Reading before photo", and the next step names the panel by its Jira title (#475).
  'panel:needs-baseline&ctx=1': [/Before photo not read yet/, /Open the Ghostline proof of fix panel on this work item to read the before photo\. This summary doesn't start the check\./],
  // The top bar is "Closed as Done" (not "Reported fixed"), and one line under the pair says how both rates are worked out.
  'gadget:demo': [/Closed as Done/, /Closed as Done: \d+ of \d+ work items? opened or resolved in the last \d+ days, the share closed with a Done status\. Verified fixed: that rate times the share of checked Done work items that passed\./],
  'gadget:auditing': [/An audit of FAC is running\./],
  // Nothing recorded for 30 minutes: the page says so and offers Run again. Ten minutes: it is still running.
  'audit:stalled': [/This audit appears stalled: nothing has moved for over 20 minutes\./, /Run audit/],
  'audit:stalled&last=10': [/Running audit/, /Checked \d+ of \d+ work items/],
  // Another project once the sample was audited: its own dashboard, not the sample's guide (#409).
  'audit:fresh-audited&project=KAN': [/No audit for My Kanban Project yet\./, /Run audit/, /Getting started/],
  // The guide opened there: its audit step names the sample project and leads to it (#413).
  'audit:fresh-audited&project=KAN&guide=open': [/Open the audit of GHST to see the closed work items whose after photo still shows the problem/],
  'gadget:audit-error': [/The audit of FAC stopped early\./],
  // Forge SQL unreadable: each calibration row shows the resolver's error instead of a bar.
  'admin:sqldown': [/Reviewer history is unavailable right now/],
};

/**
 * Where the gadget's gap chip ("N points not verified") sits against the measuring track it labels, in px, or null
 * when there is no chip. The lead clips (overflow: hidden), so a chip past the track's left end loses its number.
 */
export function gapChipFit(page) {
  return page.evaluate(() => {
    const chip = document.querySelector('.fr__lead .dim__label');
    const track = document.querySelector('.fr__lead .pair--checked .pair__track');
    if (!chip || !track) return null;
    const c = chip.getBoundingClientRect();
    const t = track.getBoundingClientRect();
    return { text: chip.textContent, left: Math.round(c.left - t.left), right: Math.round(t.right - c.right), trackWidth: Math.round(t.width) };
  });
}
const chipFits = (fit) => !fit || (fit.left >= 0 && fit.right >= 0);

/**
 * The draft pair's "? points not verified" chip (setup and edit-mode preview) against its dimension line and ticks,
 * and the edit form's period segments against the form's clipping edge, in px; null parts when absent. The chip is
 * wider than the illustrative gap, so set in the line it covers both ticks (Saatvik's hunt 3); "180 days" was cut
 * at the card's edge at 300px.
 */
export function draftFit(page) {
  return page.evaluate(() => {
    const ov = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    const out = { chip: null, seg: null };
    const dim = document.querySelector('.pair--draft .dim');
    if (dim) {
      const l = dim.querySelector('.dim__label').getBoundingClientRect();
      const hits = ['dim__line', 'dim__tick--from', 'dim__tick--to'].filter((c) => ov(l, dim.querySelector(`.${c}`).getBoundingClientRect()));
      out.chip = { hits };
    }
    const seg = document.querySelector('form.config .seg-ctl');
    if (seg) {
      // The form clips (overflow: hidden): past its edge a segment is cut. (In the two-column layout from 568px the
      // segments may run into the form's padding; that is not a cut.)
      const right = document.querySelector('form.config').getBoundingClientRect().right;
      const opts = [...seg.querySelectorAll('.seg-ctl__opt')];
      out.seg = {
        over: Math.round(seg.getBoundingClientRect().right - right),
        cut: opts.filter((o) => o.scrollWidth > o.clientWidth + 1).map((o) => o.textContent.trim()),
      };
    }
    return out;
  });
}
async function draftChipClear(page) {
  const { chip } = await draftFit(page);
  return !chip || !chip.hits.length ? [] : [`draft chip "? points not verified" covers ${chip.hits.join(', ')}`];
}
async function periodsFit(page) {
  const { seg } = await draftFit(page);
  if (!seg) return [];
  const bad = [];
  if (seg.over > 0) bad.push(`period segments run ${seg.over}px past the form's edge (cut)`);
  if (seg.cut.length) bad.push(`period labels cut: ${seg.cut.join(', ')}`);
  return bad;
}

/** Layout checks run on a scenario's settled page (every width and theme); each returns problem details. */
export const PAGE_CHECKS = {
  'panel:after-removed': [afterRemovedOffersCapture],
  'panel:after-removed&ctx=1': [contextSaysAfterRemoved],
  'panel:needs-baseline&ctx=1': [contextNotReading],
  'panel:fail&crops=badbox': [badBoxShowsWholeCrop],
  'gadget:demo': [gapChipInTrack],
  'gadget:lowrate': [gapChipInTrack],
  'gadget:noconfig': [draftChipClear],
  'gadget:edit': [draftChipClear, periodsFit],
  'audit:done': [auditGapLabelFits, auditGapBarsReadable],
  'audit:running': [auditZeroNotFixedNeutral],
  'audit:review': [noCommentNoClaimRow],
  'audit:fresh-audited&project=KAN': [otherProjectHasOwnDashboard],
  'audit:fresh-audited&project=KAN&guide=open': [guideElsewhereLeadsToSample],
};
/** The issue-context view of a before photo nobody has read: a neutral "not read yet" lozenge, never "Reading" (#475). */
async function contextNotReading(page) {
  const seen = await page.evaluate(() => {
    const root = document.querySelector('.gl-context');
    const lozenge = root?.querySelector('.gl-context-head .gl-lozenge');
    return root ? { lozenge: (lozenge?.textContent || '').trim(), state: lozenge?.className || '', text: root.innerText } : null;
  });
  if (!seen) return ['the issue-context view is not on the page'];
  const bad = [];
  if (seen.lozenge !== 'Before photo not read yet') bad.push(`context lozenge reads "${seen.lozenge}", not "Before photo not read yet"`);
  if (!/gl-state-idle/.test(seen.state)) bad.push(`context lozenge is not in the neutral state (${seen.state})`);
  if (/Reading before photo/.test(seen.text)) bad.push('the context view says "Reading before photo" with no read running');
  return bad;
}
/** A pass whose after photo was removed must not offer "Close as verified" or a re-check of the missing photo. */
async function afterRemovedOffersCapture(page) {
  const names = await page.evaluate(() => [...document.querySelectorAll('#root button')].map((b) => (b.textContent || '').trim()));
  const bad = [];
  for (const gone of ['Close as verified', 'Verify fix again']) if (names.includes(gone)) bad.push(`"${gone}" is offered although the verified after photo was removed`);
  if (names.filter((n) => n === 'Capture after photo again').length !== 1) bad.push('expected exactly one "Capture after photo again" button');
  // The stage shows the before photo, so it must not offer After photo / Wipe / Ghost for a pair it can't compare.
  for (const mode of ['After photo', 'Wipe', 'Ghost']) if (names.includes(mode)) bad.push(`the "${mode}" view is offered although the after photo is gone`);
  return bad;
}

/**
 * The issue-context view of that pass (#423): the lozenge is "After photo removed" in the fail colour, the after
 * frame is empty, and nothing of the old verdict (its answers, its certainty) still stands beside it.
 */
async function contextSaysAfterRemoved(page) {
  const seen = await page.evaluate(() => {
    const root = document.querySelector('.gl-context');
    const lozenge = root?.querySelector('.gl-context-head .gl-lozenge');
    return root
      ? {
          lozenge: (lozenge?.textContent || '').trim(),
          state: lozenge?.className || '',
          photos: root.querySelectorAll('.gl-context-thumbs img').length,
          slot: (root.querySelector('.gl-after-slot')?.textContent || '').trim(),
          answers: root.querySelectorAll('.gl-punch').length,
          text: root.innerText,
        }
      : null;
  });
  if (!seen) return ['the issue-context view did not render'];
  const bad = [];
  if (seen.lozenge !== 'After photo removed') bad.push(`the status reads "${seen.lozenge}", not "After photo removed"`);
  if (!/\bgl-state-fail\b/.test(seen.state)) bad.push(`the status is not in the fail colour (${seen.state})`);
  if (seen.slot !== 'After photo goes here') bad.push('the after frame is not the empty "After photo goes here" slot');
  if (seen.photos !== 1) bad.push(`expected the before photo alone, found ${seen.photos} photos`);
  if (seen.answers) bad.push("the removed photo's answers are still listed");
  for (const stale of [/\bVerified\b/, /Same place\?/, /sure, \d+%/]) if (stale.test(seen.text)) bad.push(`the view still shows ${stale} from the verdict on the removed photo`);
  return bad;
}

/**
 * A malformed `reportedBox` (&crops=badbox): the before close-up is the whole stored crop with no mark and no NaN
 * in its geometry, and the after close-up keeps its "still wrong" mark. The before crop is trimmed to the pair's
 * shape, so the two tiles are the same height (#417).
 */
async function badBoxShowsWholeCrop(page) {
  await page.locator('.gl-compared .gl-closeup-frame img').nth(1).waitFor({ timeout: 5000 }).catch(() => {});
  const tiles = await page.evaluate(() =>
    [...document.querySelectorAll('.gl-compared .gl-closeup-frame')].map((f) => {
      const img = f.querySelector('img');
      const r = f.getBoundingClientRect();
      const i = img?.getBoundingClientRect();
      return {
        marks: f.querySelectorAll('.gl-mark').length,
        style: `${f.getAttribute('style') || ''} ${img?.getAttribute('style') || ''}`,
        w: Math.round(r.width),
        h: Math.round(r.height),
        // How far the photo falls short of covering its frame, in px (0 = the frame is filled).
        gap: i ? Math.round(Math.max(i.left - r.left, i.top - r.top, r.right - i.right, r.bottom - i.bottom, 0)) : null,
      };
    }),
  );
  if (tiles.length !== 2) return [`expected the stored close-up pair, found ${tiles.length} tile(s)`];
  const [before, after] = tiles;
  const bad = [];
  if (before.marks) bad.push('the before close-up shows a mark although its box is malformed');
  if (!after.marks) bad.push('the after close-up lost its "still wrong" mark');
  for (const [name, t] of [['before', before], ['after', after]]) {
    if (/NaN|Infinity/.test(t.style)) bad.push(`the ${name} close-up has broken geometry: ${t.style.trim()}`);
    if (!(t.w > 40 && t.h > 40)) bad.push(`the ${name} close-up is ${t.w}x${t.h}px`);
    if (t.gap == null || t.gap > 1) bad.push(`the ${name} photo leaves ${t.gap}px of its frame empty`);
  }
  if (Math.abs(before.h - after.h) > 1) bad.push(`the close-ups are uneven: before ${before.h}px, after ${after.h}px tall`);
  return bad;
}

async function gapChipInTrack(page) {
  const fit = await gapChipFit(page);
  return chipFits(fit) ? [] : [`gap chip "${fit.text}" sticks out of the ${fit.trackWidth}px track (left ${fit.left}, right ${fit.right})`];
}

/**
 * The Audit headline's dimension line label ("N points not verified") against the track it measures, in px, or null
 * when there is no gap. `overTick`: a label set in the line that covers a tick at either end (#344 made it ~125px).
 */
export function auditGapLabelFit(page) {
  return page.evaluate(() => {
    const dim = document.querySelector('.pair-bars .dim');
    const label = dim?.querySelector('.dim__label');
    if (!label) return null;
    const l = label.getBoundingClientRect();
    const d = dim.getBoundingClientRect();
    const fromX = d.left + (d.width * parseFloat(dim.style.getPropertyValue('--from'))) / 100;
    const inLine = !dim.classList.contains('dim--narrow');
    const overTick = inLine && (l.left < fromX + 4 || l.right > d.right - 4);
    return { text: label.textContent, place: dim.className, left: Math.round(l.left - d.left), right: Math.round(d.right - l.right), trackWidth: Math.round(d.width), overTick };
  });
}
async function auditGapLabelFits(page) {
  const fit = await auditGapLabelFit(page);
  if (!fit || (fit.left >= 0 && fit.right >= 0 && !fit.overTick)) return [];
  return [`headline label "${fit.text}" (${fit.place}) does not fit the ${fit.trackWidth}px track (left ${fit.left}, right ${fit.right}${fit.overTick ? ', covers a tick' : ''})`];
}

/** The shortest "Where the gap is" bar beside its name (the side-by-side layout), or null when stacked or absent. */
export function auditGapBarMin(page) {
  return page.evaluate(() => {
    const rows = [...document.querySelectorAll('.gap__row')];
    if (!rows.length) return null;
    const bar = rows[0].querySelector('.gap__bar').getBoundingClientRect();
    const name = rows[0].querySelector('.gap__name').getBoundingClientRect();
    if (bar.top >= name.bottom) return null; // stacked: the bar has its own full-width row
    return Math.round(Math.min(...rows.map((r) => r.querySelector('.gap__bar').getBoundingClientRect().width)));
  });
}
async function auditGapBarsReadable(page) {
  const min = await auditGapBarMin(page);
  return min === null || min >= 80 ? [] : [`"Where the gap is" bars are ${min}px wide`];
}

/** "0 not fixed" (a clean record) in the fail colour reads as an alarm on every row of a running audit (#349). */
async function auditZeroNotFixedNeutral(page) {
  const red = await page.evaluate(() => {
    const zero = [...document.querySelectorAll('.gap__sub')].filter((s) => s.textContent.trim() === '0 not fixed');
    if (!zero.length) return 0;
    const probe = document.createElement('span');
    probe.style.color = 'var(--gl-fail)';
    zero[0].parentElement.append(probe);
    const fail = getComputedStyle(probe).color;
    probe.remove();
    return zero.filter((s) => getComputedStyle(s).color === fail).length;
  });
  return red ? [`${red} "0 not fixed" rows are in the fail colour`] : [];
}

/**
 * The review of a work item closed with no repair comment has no "Matches the comment?" row: the question was
 * never asked, and its stored 'uncertain' is a placeholder (#418). The two questions that were asked stay.
 */
async function noCommentNoClaimRow(page) {
  await page.locator('#panel-review dl.punch').waitFor({ timeout: 5000 }).catch(() => {});
  const seen = await page.evaluate(() => ({
    key: (document.querySelector('#panel-review .queue-row[aria-current="true"] .queue-row__key')?.textContent || '').trim(),
    rows: [...document.querySelectorAll('#panel-review dl.punch dt')].map((d) => d.textContent.trim()),
  }));
  // The queue opens on its least certain item, FAC-161, which the mock closes without a comment.
  if (seen.key !== 'FAC-161') return [`the review opened on "${seen.key}", not FAC-161 (the item with no repair comment)`];
  const bad = [];
  if (seen.rows.includes('Matches the comment?')) bad.push('"Matches the comment?" is shown for a work item closed with no repair comment');
  for (const asked of ['Same place?', 'Fixed?']) if (!seen.rows.includes(asked)) bad.push(`the "${asked}" row is missing`);
  return bad;
}

const auditButtons = (page) =>
  page.evaluate(() => [...document.querySelectorAll('#root button')].map((b) => ({ name: (b.textContent || '').trim(), off: b.disabled })));

/**
 * A project other than the sample, after the sample audit, is real use and not a first run: it shows its own
 * dashboard with Run audit, not the sample's guide (#409). "Getting started" still brings the guide back.
 */
async function otherProjectHasOwnDashboard(page) {
  const buttons = await auditButtons(page);
  const seen = await page.evaluate(() => ({ project: document.querySelector('#project')?.value, steps: document.querySelectorAll('.guide-step').length }));
  const bad = [];
  if (seen.project !== 'KAN') bad.push(`the Project picker is on "${seen.project}", not KAN`);
  if (seen.steps) bad.push(`the guide (${seen.steps} steps) is shown in place of KAN's own audit dashboard`);
  const run = buttons.filter((b) => b.name === 'Run audit');
  if (run.length !== 1 || run[0].off) bad.push(`expected one enabled "Run audit" button for KAN, found ${run.length}${run[0]?.off ? ' (disabled)' : ''}`);
  if (!buttons.some((b) => b.name === 'Getting started')) bad.push('"Getting started" is not offered');
  return bad;
}

/**
 * The guide opened on that project: its audit step is done, does not claim "The audit of GHST is below", and has
 * the one button that leads to the sample project's audit (#413).
 */
async function guideElsewhereLeadsToSample(page) {
  const seen = await page.evaluate(() => {
    const step = [...document.querySelectorAll('.guide-step')].find((s) => s.querySelector('.guide-step__title')?.textContent.trim() === 'Run the audit');
    return step
      ? {
          project: document.querySelector('#project')?.value,
          done: step.classList.contains('guide-step--done'),
          text: step.querySelector('.guide-step__text')?.textContent || '',
          buttons: [...step.querySelectorAll('button')].map((b) => b.textContent.trim()),
        }
      : null;
  });
  if (!seen) return ['the guide\'s "Run the audit" step is not shown'];
  const bad = [];
  if (seen.project !== 'KAN') bad.push(`the Project picker is on "${seen.project}", not KAN`);
  if (!seen.done) bad.push('the "Run the audit" step is not done although the sample project was audited');
  if (/is below/.test(seen.text)) bad.push(`the step says the sample audit is below while KAN is shown: "${seen.text}"`);
  if (seen.buttons.join('|') !== 'Open the audit of GHST') bad.push(`the step's buttons are [${seen.buttons.join(', ')}], not the one "Open the audit of GHST"`);
  return bad;
}

/**
 * Console errors a scenario is expected to produce (the mock simulates a failure on purpose).
 * Anything else logged at error level fails the run.
 */
export const EXPECTED_CONSOLE = {
  'admin:broken': [/Mock failure/i],
  'admin:forbidden': [/administrators/i, /forbidden/i],
  'gadget:error': [/wasn't found, or you don't have access/i],
};

/** A tiny synthetic "after" photo (PNG) drawn in the page, so no binary fixture is committed. */
export async function fixturePng(page) {
  const b64 = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 1024;
    c.height = 768;
    const g = c.getContext('2d');
    const wall = g.createLinearGradient(0, 0, 0, 768);
    wall.addColorStop(0, '#c9c3b6');
    wall.addColorStop(0.62, '#b4ad9f');
    wall.addColorStop(0.62, '#6f6a62');
    wall.addColorStop(1, '#55514b');
    g.fillStyle = wall;
    g.fillRect(0, 0, 1024, 768);
    g.fillStyle = '#2f4a5c';
    g.fillRect(520, 300, 260, 200);
    g.fillStyle = '#8a8f93';
    g.fillRect(600, 500, 40, 120);
    return c.toDataURL('image/png').split(',')[1];
  });
  return { name: 'after-fixture.png', mimeType: 'image/png', buffer: Buffer.from(b64, 'base64') };
}

/**
 * Key interactions. Each gets a fresh page at 1280px light (same console/network/a11y checks as the
 * scenario sweep) and throws on failure. `t.step(label)` records progress; `t.shot(name)` saves a screenshot.
 */
export const INTERACTIONS = [
  {
    app: 'panel',
    name: 'wipe slider keyboard',
    url: 'scenario=pass',
    async run(page, t) {
      // The compare stage opens on the after photo; switch to the wipe (a visually hidden radio in a label).
      await page.locator('label', { has: page.locator('input[name="gl-compare-mode"]') }).filter({ hasText: /^\s*Wipe\s*$/ }).click();
      const slider = page.locator('[role=slider][aria-valuenow]').first();
      await slider.waitFor({ state: 'visible', timeout: 8000 });
      const v0 = Number(await slider.getAttribute('aria-valuenow'));
      await slider.focus();
      await page.keyboard.press('ArrowRight');
      const v1 = Number(await slider.getAttribute('aria-valuenow'));
      if (!(v1 > v0)) throw new Error(`ArrowRight did not move the wipe (${v0} -> ${v1})`);
      await page.keyboard.press('Home');
      if (Number(await slider.getAttribute('aria-valuenow')) !== 0) throw new Error('Home did not move the wipe to 0');
      await page.keyboard.press('End');
      if (Number(await slider.getAttribute('aria-valuenow')) !== 100) throw new Error('End did not move the wipe to 100');
      t.step(`wipe ${v0} -> ${v1}, Home 0, End 100`);
      await t.shot('wipe-end');
    },
  },
  {
    app: 'panel',
    name: 'result card opens under its button',
    // Saatvik538's hunt, part 2: after #341 the card opened about 1,600px below the button on a phone.
    url: 'scenario=fail',
    async run(page, t) {
      await page.setViewportSize({ width: 375, height: 812 });
      await page.reload({ waitUntil: 'load' });
      const show = page.getByRole('button', { name: 'Show result card' });
      await show.waitFor({ state: 'visible', timeout: 8000 });
      await show.scrollIntoViewIfNeeded();
      await show.click();
      const hide = page.getByRole('button', { name: 'Hide result card' });
      await hide.waitFor({ timeout: 2000 });
      if ((await hide.getAttribute('aria-expanded')) !== 'true') throw new Error('the button is not aria-expanded once the card is open');
      const controls = await hide.getAttribute('aria-controls');
      if (!controls) throw new Error('the open button has no aria-controls');
      const card = page.locator(`[id="${controls}"]`);
      await card.getByText('Result card, as attached to the work item').waitFor({ timeout: 4000 });
      await page.waitForTimeout(400);
      const b = await hide.boundingBox();
      const c = await card.boundingBox();
      const vh = page.viewportSize().height;
      // The card starts right under the button: within one screen of it, and in view.
      if (!(c.y >= b.y + b.height - 1)) throw new Error(`the card (top ${Math.round(c.y)}) is above the button (bottom ${Math.round(b.y + b.height)})`);
      if (c.y - b.y > vh) throw new Error(`the card's top is ${Math.round(c.y - b.y)}px below the button, more than a screen (${vh}px)`);
      if (c.y >= vh) throw new Error(`the card's top (${Math.round(c.y)}) is below the fold (${vh})`);
      t.step(`375x812: button at ${Math.round(b.y)}, card at ${Math.round(c.y)} (${Math.round(c.y - b.y)}px below)`);
      await t.a11y('result card open');
      await hide.click();
      await page.getByRole('button', { name: 'Show result card' }).waitFor({ timeout: 2000 });
      if ((await card.count()) !== 0) throw new Error('the card stays after "Hide result card"');
      if ((await page.getByRole('button', { name: 'Show result card' }).getAttribute('aria-controls')) != null) throw new Error('the closed button still points aria-controls at a card that is gone');
      t.step('Hide result card removes it');
    },
  },
  {
    app: 'panel',
    name: 'capture with fake camera',
    url: 'scenario=baselined',
    async run(page, t) {
      await page.getByRole('button', { name: 'Capture after photo' }).click();
      const take = page.getByRole('button', { name: /take photo/i });
      await take.waitFor({ state: 'visible', timeout: 8000 });
      await page.waitForFunction(() => document.querySelector('video')?.readyState >= 2, null, { timeout: 8000 });
      await t.shot('camera-live');
      await take.click();
      const verify = page.getByRole('button', { name: /verify fix/i });
      await verify.waitFor({ state: 'visible', timeout: 8000 });
      t.step('camera frame captured');
      await verify.click();
      await page.getByText(/verifying fix|checking|comparing/i).first().waitFor({ timeout: 8000 });
      t.step('verification started');
      await t.shot('camera-verifying');
    },
  },
  {
    app: 'panel',
    name: 'upload after photo',
    url: 'scenario=baselined',
    async run(page, t) {
      await page.getByRole('button', { name: 'Upload a photo instead' }).click();
      const input = page.locator('input[type=file]');
      await input.waitFor({ state: 'attached', timeout: 8000 });
      await input.setInputFiles(await fixturePng(page));
      const verify = page.getByRole('button', { name: /verify fix/i });
      await verify.waitFor({ state: 'visible', timeout: 8000 });
      t.step('fixture photo accepted');
      await t.shot('upload-check');
      await verify.click();
      await page.getByText(/verifying fix|checking|comparing/i).first().waitFor({ timeout: 8000 });
      t.step('verification started');
    },
  },
  {
    app: 'panel',
    name: 'sample after photo through the line-up review',
    url: 'scenario=sample',
    async run(page, t) {
      const offer = page.getByRole('button', { name: 'Use the sample after photo' });
      await offer.click();
      const verify = page.getByRole('button', { name: 'Verify with this photo' });
      await verify.waitFor({ state: 'visible', timeout: 8000 });
      // The before photo sits over the sample after photo as a ghost, with a score and the caption.
      await page.locator('img.gl-ghost').waitFor({ state: 'visible', timeout: 4000 });
      const score = Number(await page.getByRole('meter', { name: 'Alignment' }).getAttribute('aria-valuenow'));
      if (!(score > 0)) throw new Error(`no alignment score on the review step (${score})`);
      await page.getByText('Sample after photo (taken by the technician). Ghost = the before photo.').waitFor({ timeout: 2000 });
      t.step(`review step open, ghost on, alignment ${score}%`);
      await t.a11y('sample review');
      await t.shot('review');
      // Back returns to the baseline view with the offer still there.
      await page.getByRole('button', { name: 'Back', exact: true }).click();
      await offer.waitFor({ state: 'visible', timeout: 4000 });
      t.step('Back returns to the baseline view');
      await offer.click();
      await verify.waitFor({ state: 'visible', timeout: 8000 });
      // Verify must go through the sample resolver (it posts the repair note), never the plain upload.
      const calls = [];
      page.on('console', (m) => /\[mock\] (sampleUseAfterPhoto|uploadAfterPhoto)/.test(m.text()) && calls.push(m.text()));
      await verify.click();
      await page.getByText(/verifying fix|checking|comparing/i).first().waitFor({ timeout: 8000 });
      if (!calls.some((c) => c.includes('sampleUseAfterPhoto')) || calls.some((c) => c.includes('uploadAfterPhoto'))) {
        throw new Error(`Verify did not use the sample resolver (${calls.join(' | ') || 'no call seen'})`);
      }
      t.step('verification started through sampleUseAfterPhoto');
      // Once Ghostline has its own verdict, the tour names the scenario and says whether the verdict matches.
      const tour = page.getByRole('complementary', { name: 'Sample tour' });
      await tour.getByText('Not fixed.').waitFor({ timeout: 20000 });
      await tour.getByText(/live verdict: Not fixed, which matches what this sample was built to test/).waitFor({ timeout: 2000 });
      t.step('the tour shows the live verdict next to the scenario');
      await t.shot('tour-verdict');
    },
  },
  {
    app: 'panel',
    name: 'repair history ledger',
    // Two earlier visits to the pipe joint (FAC-3, FAC-7).
    url: 'scenario=cameback',
    async run(page, t) {
      const history = page.getByRole('region', { name: 'Repair history of this spot' });
      await history.getByText('Repairs held 37 and 6 days.').waitFor({ timeout: 8000 });
      // The visit count leads the "Came back" note, the first thing in it.
      await page.locator('.gl-note-recur strong').getByText('Came back. Visit 3 to this spot, 46 days after the first report.').waitFor({ timeout: 2000 });
      const rows = await history.getByRole('listitem').allInnerTexts();
      if (rows.length !== 3) throw new Error(`the ledger has ${rows.length} rows, expected 3 (two earlier visits and this work item)`);
      if (!/FAC-3/.test(rows[0]) || !/Held 37 days/.test(rows[0])) throw new Error(`first row is not the oldest visit: ${rows[0]}`);
      if (!/FAC-7/.test(rows[1]) || !/Held 6 days/.test(rows[1]) || !/\u201cFitted a repair clamp over the joint\.\u201d/.test(rows[1])) throw new Error(`second row is not FAC-7 in the technician's words: ${rows[1]}`);
      if (/"/.test(rows.join(' '))) throw new Error(`a straight quote from the resolver reached the page: ${rows.join(' | ')}`);
      if (!/This work item/.test(rows[2])) throw new Error(`last row is not this work item: ${rows[2]}`);
      t.step('ledger: FAC-3 held 37 days, FAC-7 held 6 days, then this work item');
      // A key in the ledger opens that work item.
      const opened = [];
      page.on('console', async (m) => {
        if (!/\[mock\] router\.(navigate|open)/.test(m.text())) return;
        opened.push(await m.args()[1]?.jsonValue().catch(() => null));
      });
      await history.getByRole('button', { name: 'FAC-3' }).click();
      await page.waitForTimeout(150);
      if (opened.at(-1)?.issueKey !== 'FAC-3') throw new Error(`the FAC-3 link opened ${opened.at(-1)?.issueKey}`);
      t.step('FAC-3 opens from its row');
      await t.a11y('repair history');
      await t.shot('repair-history');
    },
  },
  {
    app: 'panel',
    name: 'came back: an earlier work item this user cannot see is not named',
    // &recur=hidden: the closest match (FAC-7) is behind issue security, so getState gives one hidden entry (#448).
    url: 'scenario=cameback&recur=hidden',
    async run(page, t) {
      const block = page.locator('.gl-cameback');
      const history = page.getByRole('region', { name: 'Repair history of this spot' });
      await history.getByText("1 earlier repair is on a work item you can't see.").waitFor({ timeout: 8000 });
      const note = (await page.locator('.gl-note-recur p').innerText()).replace(/\s+/g, ' ');
      if (!/matches the spot on FAC-3 and another work item, which were closed as fixed\./.test(note)) throw new Error(`the came-back sentence reads: ${note}`);
      // No day count: the first report may be on the work item this user can't see.
      if (!/^Came back\. Visit 3 to this spot\. /.test(note)) throw new Error(`the headline gives a day count with a hidden visit: ${note}`);
      t.step('sentence: "FAC-3 and another work item", visit 3, no day count');
      // The hidden entry is words only: no link that opens nothing.
      if (await page.locator('.gl-note-recur').getByRole('button', { name: 'another work item' }).count()) throw new Error('"another work item" is a link');
      t.step('"another work item" is plain text, not a link');
      // The strip leads with the closest match the user can see.
      await block.locator('.gl-cameback-strip').getByRole('button', { name: 'FAC-3' }).waitFor({ timeout: 8000 });
      const all = (await block.innerText()).replace(/\s+/g, ' ');
      if (/FAC-7/.test(all)) throw new Error(`the hidden work item is named: ${all}`);
      if (/Held \d+ days/.test(all)) throw new Error(`a repair's held days are given next to a hidden visit: ${all}`);
      t.step('strip shows FAC-3; FAC-7 appears nowhere; no held days');
      await t.shot('cameback-hidden-earlier');
    },
  },
  {
    app: 'panel',
    name: 'repair history keeps its room while it loads',
    // &history=slow holds the lookup: the placeholder must already be as tall as the ledger will be.
    url: 'scenario=cameback&history=slow',
    async run(page, t) {
      const history = page.getByRole('region', { name: 'Repair history of this spot' });
      const slow = page.url();
      // At the desktop width, and on a phone in portrait, where "Held 6 days" moves under the words.
      for (const width of [1280, 375]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(slow, { waitUntil: 'load' });
        await history.waitFor({ state: 'visible', timeout: 8000 });
        if ((await history.getAttribute('aria-busy')) !== 'true') throw new Error('the section is not marked busy while it loads');
        const loading = await history.boundingBox();
        await page.goto(slow.replace('&history=slow', ''), { waitUntil: 'load' });
        await history.getByText('Repairs held 37 and 6 days.').waitFor({ timeout: 8000 });
        const loaded = await history.boundingBox();
        // The same rows, each with room for two lines of the technician's words: the same height.
        if (Math.abs(loaded.height - loading.height) > 2) throw new Error(`at ${width}px the section jumps by ${Math.round(loaded.height - loading.height)}px when the history arrives (${Math.round(loading.height)} -> ${Math.round(loaded.height)})`);
        t.step(`${width}px: placeholder ${Math.round(loading.height)}px, ledger ${Math.round(loaded.height)}px`);
      }
    },
  },
  {
    app: 'panel',
    name: 'root-cause work item asks before it creates',
    // No root-cause work item is linked yet, and this user may create one.
    url: 'scenario=cameback',
    async run(page, t) {
      const row = page.getByRole('region', { name: 'Root cause of this repeat failure' });
      const offer = row.getByRole('button', { name: 'Open a root-cause work item' });
      await offer.waitFor({ timeout: 8000 });
      const created = [];
      page.on('console', (m) => {
        if (/\[mock\] openRootCause/.test(m.text())) created.push(m.text());
      });
      // Step 1: the button only asks. It says where the work item goes and what it is linked to.
      await offer.click();
      const confirm = row.getByRole('group', { name: 'Create a root-cause work item in FAC?' });
      await confirm.waitFor({ timeout: 2000 });
      const asked = await confirm.innerText();
      if (!/linked to this work item and FAC-3 and FAC-7/.test(asked)) throw new Error(`the question does not name the linked work items: ${asked}`);
      const create = confirm.getByRole('button', { name: 'Create work item' });
      if (!(await create.evaluate((e) => e === document.activeElement))) throw new Error('the keyboard is not on "Create work item" when the question opens');
      await t.a11y('root-cause question');
      await t.shot('question');
      // Cancel: back to the button, nothing created.
      await confirm.getByRole('button', { name: 'Cancel' }).click();
      await offer.waitFor({ timeout: 2000 });
      if (!(await offer.evaluate((e) => e === document.activeElement))) throw new Error('the keyboard is not back on the button after Cancel');
      await page.waitForTimeout(1200);
      if (created.length) throw new Error('Cancel created a work item');
      t.step('asks first, Cancel creates nothing');
      // Step 2: confirmed, it creates one and gives way to its link.
      await offer.click();
      await create.click();
      const link = row.getByRole('button', { name: 'FAC-13' });
      await link.waitFor({ timeout: 8000 });
      if (created.length !== 1) throw new Error(`${created.length} work items were created, expected 1`);
      if (await offer.count()) throw new Error('the button is still offered after the root-cause work item was opened');
      if (!/Root cause is tracked on FAC-13/.test(await row.innerText())) throw new Error(`the row does not say where the cause is tracked: ${await row.innerText()}`);
      if (!(await link.evaluate((e) => e === document.activeElement))) throw new Error('the keyboard is not on the new work item link after the create');
      t.step('created FAC-13 once, the button gave way to its link');
      await t.a11y('root cause tracked');
      await t.shot('tracked');
    },
  },
  {
    app: 'panel',
    name: 'root-cause create that Jira refuses',
    // &rootcause=error: Jira answers the create with a required field.
    url: 'scenario=cameback&rootcause=error',
    async run(page, t) {
      const row = page.getByRole('region', { name: 'Root cause of this repeat failure' });
      const offer = row.getByRole('button', { name: 'Open a root-cause work item' });
      await offer.waitFor({ timeout: 8000 });
      const before = await row.boundingBox();
      await offer.click();
      await row.getByRole('button', { name: 'Create work item' }).click();
      const alert = row.getByRole('alert');
      await alert.waitFor({ timeout: 8000 });
      if (!/Jira did not create the work item: Team is required\./.test(await alert.innerText())) throw new Error(`the refusal is not in Jira's words: ${await alert.innerText()}`);
      // The button is back, to try again once the field is sorted out, and the row is as tall as before.
      await offer.waitFor({ timeout: 2000 });
      const after = await row.boundingBox();
      if (Math.abs(after.height - before.height) > 2) throw new Error(`the row changes height by ${Math.round(after.height - before.height)}px when the refusal is shown`);
      t.step('the refusal is shown under the button, which stays');
      await t.a11y('root-cause refusal');
      await t.shot('refused');
    },
  },
  {
    app: 'panel',
    name: 'root-cause row keeps its room while it loads',
    // &rootcause=slow holds the lookup: the placeholder must already be as tall as the row will be.
    url: 'scenario=cameback&rootcause=slow',
    async run(page, t) {
      const slow = page.url();
      const height = () => page.locator('.gl-rootcause').evaluate((e) => Math.round(e.getBoundingClientRect().height));
      for (const [width, mode] of [
        [1280, ''],
        [1280, '&rootcause=open'],
        [1280, '&rootcause=denied'],
        [375, ''],
      ]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(slow, { waitUntil: 'load' });
        await page.getByText('Repairs held 37 and 6 days.').waitFor({ timeout: 8000 });
        await page.locator('.gl-rootcause.is-loading').waitFor({ state: 'attached', timeout: 2000 });
        const loading = await height();
        await page.goto(slow.replace('&rootcause=slow', mode), { waitUntil: 'load' });
        await page.getByRole('region', { name: 'Root cause of this repeat failure' }).waitFor({ timeout: 8000 });
        const loaded = await height();
        if (Math.abs(loaded - loading) > 2) throw new Error(`at ${width}px${mode ? ` (${mode.slice(1)})` : ''} the row jumps by ${loaded - loading}px when the answer arrives (${loading} -> ${loaded})`);
        t.step(`${width}px${mode ? ` ${mode.slice(11)}` : ''}: ${loading}px, then ${loaded}px`);
      }
    },
  },
  {
    app: 'panel',
    name: 'sample tour links and dismiss',
    // live-04 is the second stop (Reused photo): live-02 (GHST-18) before it, live-03 (GHST-19) after it.
    url: 'scenario=sample&case=live-04',
    async run(page, t) {
      const tour = page.getByRole('complementary', { name: 'Sample tour' });
      await tour.waitFor({ state: 'visible', timeout: 8000 });
      await tour.getByText('Sample 2 of 8').waitFor({ timeout: 2000 });
      // Before the check, the strip gives the setup, not the scenario's name (which says how it should end).
      await tour.getByText('Test setup.').waitFor({ timeout: 2000 });
      if (await tour.getByText('Reused photo.').count()) throw new Error('the tour names the scenario before the check has run');
      const opened = [];
      page.on('console', async (m) => {
        if (!/\[mock\] router\.(navigate|open)/.test(m.text())) return;
        opened.push(await m.args()[1]?.jsonValue().catch(() => null));
      });
      const lastKey = async () => {
        await page.waitForTimeout(150);
        return opened.at(-1)?.issueKey ?? null;
      };
      const next = tour.getByRole('button', { name: 'Next sample' });
      await next.waitFor({ state: 'visible', timeout: 4000 });
      await next.click();
      const nextKey = await lastKey();
      if (nextKey !== 'GHST-19') throw new Error(`Next sample opened ${nextKey}, expected GHST-19`);
      await tour.getByRole('button', { name: 'Previous' }).click();
      const prevKey = await lastKey();
      if (prevKey !== 'GHST-18') throw new Error(`Previous opened ${prevKey}, expected GHST-18`);
      t.step('Next sample opens GHST-19, Previous opens GHST-18');
      await t.a11y('sample tour');
      await t.shot('tour');
      // Dismissed: gone now, and still gone after a reload (remembered in this browser).
      await tour.getByRole('button', { name: 'Hide the sample tour' }).click();
      await tour.waitFor({ state: 'detached', timeout: 2000 });
      await page.reload({ waitUntil: 'networkidle' });
      await page.getByRole('button', { name: 'Use the sample after photo' }).waitFor({ state: 'visible', timeout: 8000 });
      if (await tour.count()) throw new Error('the sample tour came back after it was dismissed');
      t.step('dismissed, and stays hidden after a reload');
    },
  },
  {
    app: 'audit',
    name: 'tabs + sample data card',
    url: 'scenario=done',
    async run(page, t) {
      for (const [tab, panel] of [
        ['Review queue', '#panel-review'],
        ['Calibration', '#panel-calibration'],
        ['Audit', '#panel-audit'],
      ]) {
        const btn = page.getByRole('tab', { name: new RegExp(`^${tab}`) });
        await btn.click();
        if ((await btn.getAttribute('aria-selected')) !== 'true') throw new Error(`${tab} tab not selected after click`);
        const p = page.locator(panel);
        await p.waitFor({ state: 'visible', timeout: 5000 });
        const txt = (await p.innerText()).trim();
        if (!txt) throw new Error(`${tab} panel is empty`);
        await t.a11y(`tab-${tab}`);
        await t.shot(`tab-${tab.replace(/\s+/g, '-').toLowerCase()}`);
      }
      t.step('3 tabs switch and render');
      // Keyboard: ArrowRight from the Audit tab moves to Review queue.
      await page.getByRole('tab', { name: /^Audit/ }).focus();
      await page.keyboard.press('ArrowRight');
      const sel = await page.getByRole('tab', { selected: true }).innerText();
      if (!/Review queue/.test(sel)) throw new Error(`ArrowRight on tablist selected "${sel}"`);
      t.step('tablist arrow keys');
      await page.getByRole('button', { name: 'Load sample data' }).first().click();
      const card = page.locator('section[aria-label="Sample data installer"]');
      await card.waitFor({ state: 'visible', timeout: 5000 });
      await t.a11y('sample-data');
      await t.shot('sample-data');
      await card.getByRole('button', { name: 'Close' }).click();
      await card.waitFor({ state: 'detached', timeout: 5000 });
      t.step('sample data card opens and closes');
    },
  },
  {
    app: 'audit',
    name: 'stalled audit: Run audit starts a new run, a run still recording keeps it off',
    url: 'scenario=stalled',
    async run(page, t) {
      // The page rewrites its URL to its route (project, scenario), so each mock option is set from scratch.
      const at = (query) => Object.assign(new URL(page.url()), { search: `?${query}` }).toString();
      const banner = page.getByText(/This audit appears stalled: nothing has moved for over 20 minutes\./);
      await banner.waitFor({ timeout: 8000 });
      const start = page.getByRole('button', { name: 'Run audit', exact: true });
      if (await start.isDisabled()) throw new Error('Run audit is off on a stalled run');
      await start.click();
      await page.getByText(/Running audit of FAC for the last 180 days\./).first().waitFor({ timeout: 5000 });
      await banner.waitFor({ state: 'detached', timeout: 5000 });
      await page.getByRole('button', { name: 'Running audit' }).waitFor({ timeout: 5000 });
      t.step('nothing recorded for 30 minutes: stalled banner, Run audit starts a new run');
      // Ten minutes since the last work item: the resolver would answer with the same run, so Run stays off.
      await page.goto(at('scenario=stalled&last=10'), { waitUntil: 'load', timeout: 15000 });
      const running = page.getByRole('button', { name: 'Running audit' });
      await running.waitFor({ timeout: 8000 });
      await page.getByText(/So far, \d+ of \d+ checked work items still show the problem\./).first().waitFor({ timeout: 5000 });
      if (!(await running.isDisabled())) throw new Error('Run audit is on while the run still counts as running');
      if (await page.getByText(/appears stalled/).count()) throw new Error('stalled banner on a run that recorded a work item 10 minutes ago');
      t.step('recorded 10 minutes ago: shown as running, no banner, Run audit off, partial results stay');
      await t.a11y('still-recording');
      await t.shot('still-recording');
      // The page and the resolver disagree (a browser clock that runs ahead): the page offers Run, the
      // resolver answers with the run on screen. Its results stay and the toast does not claim a new run.
      await page.goto(at('scenario=stalled&last=10&clock=ahead'), { waitUntil: 'load', timeout: 15000 });
      await banner.waitFor({ timeout: 8000 });
      const rows = page.locator('#panel-audit tbody tr');
      await rows.first().waitFor({ timeout: 8000 });
      const shown = await rows.count();
      await start.click();
      await page.getByText("The audit of FAC is still running, so a new one wasn't started.").first().waitFor({ timeout: 5000 });
      await page.waitForTimeout(300);
      if (await page.getByText(/Running audit of FAC for/).count()) throw new Error('the toast claims a new run although the same run was answered');
      const kept = await rows.count();
      if (kept !== shown) throw new Error(`the partial results changed after Run audit answered with the same run (${shown} -> ${kept} rows)`);
      t.step(`same run answered: ${kept} rows stay, the toast says it is still running`);
    },
  },
  {
    app: 'audit',
    name: 'review approve',
    url: 'scenario=review',
    async run(page, t) {
      const tab = page.getByRole('tab', { name: /^Review queue/ });
      await tab.waitFor({ timeout: 8000 });
      const before = await tab.innerText();
      const approve = page.getByRole('button', { name: 'Approve fix' });
      await approve.waitFor({ state: 'visible', timeout: 8000 });
      await approve.click();
      await page.getByText(/Fix approved\./).first().waitFor({ timeout: 8000 });
      await page.waitForTimeout(400);
      const after = await tab.innerText();
      const n = (s) => Number((s.match(/(\d+)/) || [])[1] || 0);
      if (!(n(after) < n(before))) throw new Error(`queue count did not drop (${before.trim()} -> ${after.trim()})`);
      t.step(`approved; queue ${n(before)} -> ${n(after)}`);
      await t.shot('review-approved');
    },
  },
  {
    app: 'audit',
    name: 'review: "Matches the comment?" only where a repair comment was left',
    url: 'scenario=review',
    async run(page, t) {
      const rows = () => page.locator('#panel-review dl.punch dt').allInnerTexts();
      const current = page.locator('#panel-review .queue-row[aria-current="true"] .queue-row__key');
      await page.locator('#panel-review dl.punch').waitFor({ timeout: 8000 });
      // The queue opens on FAC-161, closed with no repair comment: the claim was never checked, so no row.
      if ((await current.innerText()).trim() !== 'FAC-161') throw new Error(`the review opened on ${await current.innerText()}, not FAC-161`);
      if ((await rows()).includes('Matches the comment?')) throw new Error('"Matches the comment?" is shown for FAC-161, which has no repair comment');
      t.step('FAC-161 (no repair comment): Same place? and Fixed? only');
      // FAC-187 was closed with one: the row is back, with the technician's words under the answer.
      await page.locator('#panel-review .queue-row').filter({ hasText: 'FAC-187' }).click();
      const row = page.locator('#panel-review dl.punch .punch__row').filter({ has: page.locator('dt', { hasText: 'Matches the comment?' }) });
      await row.waitFor({ timeout: 5000 });
      const said = (await row.locator('dd').innerText()).replace(/\s+/g, ' ').trim();
      if (!/Replaced the joint and gasket with a new coupling\./.test(said)) throw new Error(`the row does not quote the repair comment: "${said}"`);
      t.step(`FAC-187 (with a comment): ${said}`);
      // Both photos in before the screenshot: the stage is two placeholders until they load.
      await page.locator('#panel-review .review-plate img.compare__img').nth(1).waitFor({ timeout: 8000 });
      await t.a11y('review-with-comment');
      await t.shot('review-with-comment');
    },
  },
  {
    app: 'audit',
    name: 'guide on another project: Getting started opens it, its audit step leads to the sample audit',
    url: 'scenario=fresh-audited&project=KAN',
    async run(page, t) {
      const picker = page.locator('#project');
      const step = page.locator('.guide-step').filter({ has: page.getByRole('heading', { name: 'Run the audit' }) });
      // KAN's own dashboard first: the guide is not in its place (#409).
      await page.getByRole('button', { name: 'Run audit', exact: true }).waitFor({ state: 'visible', timeout: 8000 });
      if (await step.count()) throw new Error("the guide is shown in place of KAN's dashboard");
      await page.getByRole('button', { name: 'Getting started' }).click();
      await step.waitFor({ state: 'visible', timeout: 5000 });
      const open = step.getByRole('button', { name: 'Open the audit of GHST' });
      await open.waitFor({ state: 'visible', timeout: 5000 });
      if ((await picker.inputValue()) !== 'KAN') throw new Error(`opening the guide moved the Project picker to ${await picker.inputValue()}`);
      t.step('on KAN: Run audit, then Getting started opens the guide with "Open the audit of GHST"');
      await open.click();
      // The picker moves to the sample project, and the step now speaks of the audit under it (#413).
      await step.getByText(/The audit of GHST is below/).waitFor({ timeout: 8000 });
      if ((await picker.inputValue()) !== 'GHST') throw new Error(`the Project picker is on ${await picker.inputValue()}, not GHST`);
      if ((await page.getByRole('tab', { selected: true }).innerText()).trim() !== 'Audit') throw new Error('the Audit tab is not the one shown');
      await page.locator('#panel-audit tbody tr').first().waitFor({ timeout: 8000 });
      if (await open.count()) throw new Error('"Open the audit of GHST" is still offered on GHST itself');
      t.step(`Open the audit of GHST: picker on GHST, ${await page.locator('#panel-audit tbody tr').count()} audited work items listed under the guide`);
      await t.a11y('guide-sample-audit');
      await t.shot('guide-sample-audit');
    },
  },
  {
    app: 'audit',
    name: 'guide: the Done gate blocks a fake fix',
    url: 'scenario=fresh-loaded&gate=off',
    async run(page, t) {
      const add = page.getByRole('button', { name: 'Add Done gate' });
      await add.waitFor({ state: 'visible', timeout: 8000 });
      await add.click();
      await page.getByText(/Jira asks Ghostline before any work item in GHST moves to Done/).waitFor({ timeout: 8000 });
      t.step('Add Done gate turns the gate on');
      const move = page.getByRole('button', { name: 'Move to Done' });
      await move.waitFor({ state: 'visible', timeout: 8000 });
      await move.click();
      await page.getByText(/^Ghostline: Done is blocked/).waitFor({ timeout: 10000 });
      await page.getByText(/Jira refused to move/).first().waitFor({ timeout: 2000 });
      t.step("Move to Done shows Jira's refusal");
      await t.a11y('gate-blocked');
      await t.shot('gate-blocked');
    },
  },
  {
    app: 'audit',
    name: 'guide: Verify a fix live is done only after a live verdict',
    url: 'scenario=fresh-loaded',
    async run(page, t) {
      const step = () => page.locator('.guide-step').filter({ has: page.getByRole('heading', { name: 'Verify a fix live' }) });
      await step().waitFor({ state: 'visible', timeout: 8000 });
      await step().getByText(/select Use the sample after photo/).waitFor({ timeout: 5000 });
      if ((await step().getAttribute('class')).includes('guide-step--done')) throw new Error('the verify step is done with no live verdict');
      t.step('no live verdict: the step is still to do');
      await page.goto(page.url().replace('scenario=fresh-loaded', 'scenario=fresh-loaded&live=checked'), { waitUntil: 'load', timeout: 15000 });
      await step().getByText(/live\. Verdict: Not fixed\./).waitFor({ timeout: 8000 });
      if (!(await step().getAttribute('class')).includes('guide-step--done')) throw new Error('the verify step is not done after a live verdict');
      await step().locator('.guide-step__text').getByRole('link', { name: 'GHST-18' }).waitFor({ timeout: 2000 });
      t.step('a live verdict on GHST-18: the step is done and names it');
      await t.a11y('verify-done');
      await t.shot('verify-done');
    },
  },
  {
    app: 'admin',
    name: 'save with invalid value',
    url: 'scenario=default',
    async run(page, t) {
      const input = page.locator('#passMinNum');
      await input.waitFor({ state: 'visible', timeout: 8000 });
      await input.fill('150');
      const save = page.getByRole('button', { name: /^Save/ }).first();
      await save.waitFor({ state: 'visible', timeout: 5000 });
      await save.click();
      await page.waitForSelector('#passMinNum[aria-invalid="true"]', { timeout: 5000 });
      await page.getByText(/Enter a whole number from/).first().waitFor({ timeout: 5000 });
      if (await page.getByText('Changes saved').count()) throw new Error('invalid value was saved');
      const focused = await page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName);
      t.step(`inline error shown, not saved, focus on ${focused}`);
      await t.a11y('invalid-save');
      await t.shot('invalid-save');
    },
  },
  {
    app: 'admin',
    name: 'fresh install never says Done is blocked',
    url: 'scenario=fresh',
    async run(page, t) {
      // Setup has answered (no workflow has the rule) once the checklist marks its next step.
      await page.locator('.punch__row.is-next').waitFor({ timeout: 8000 });
      await page.locator('.scope__list').waitFor({ timeout: 8000 });
      await page.getByText('No workflow has the Done gate rule yet, so nothing is blocked.').waitFor({ timeout: 3000 });
      const claims = await page.getByText(/Blocked if its workflow has the rule|Blocks Done where the workflow has the rule/).count();
      if (claims) throw new Error(`${claims} "Done blocked" claim(s) with no rule on any workflow`);
      t.step('no blocking claims; the gate says nothing is blocked yet');
    },
  },
  {
    app: 'admin',
    name: 'calibration follows the Done gate projects',
    url: 'scenario=default',
    async run(page, t) {
      const rows = page.locator('.calib__row');
      await rows.first().waitFor({ timeout: 8000 });
      await page.locator('label.seg__opt', { hasText: 'Every project with the rule' }).click();
      await page.waitForFunction(() => document.querySelectorAll('.calib__row').length === 5, null, { timeout: 5000 });
      t.step('every project: 5 calibration rows');
      await page.locator('label.seg__opt', { hasText: 'Selected projects' }).click();
      for (let n = await page.locator('.scope__row input:checked').count(); n > 0; n--) await page.locator('.scope__row input:checked').first().uncheck();
      await page.getByText('Select at least one project for the Done gate to see its calibration.').waitFor({ timeout: 5000 });
      if (await rows.count()) throw new Error('calibration rows still shown with no project chosen');
      t.step('no project: hint, no stale rows');
      await page.locator('.savebar').getByRole('button', { name: 'Save changes' }).click();
      await page.waitForFunction(() => document.activeElement?.matches('.scope__row input[aria-invalid="true"]'), null, { timeout: 5000 });
      t.step('save with no project focuses the project list');
    },
  },
  {
    app: 'admin',
    name: 'reset confirm keeps the row layout',
    url: 'scenario=default',
    async run(page, t) {
      const row = page.locator('.calib__row').first();
      await row.waitFor({ timeout: 8000 });
      const before = await row.locator('.calib__story').evaluate((e) => e.getBoundingClientRect().width);
      await row.getByRole('button', { name: /Reset calibration for/ }).click();
      await row.locator('.confirm-inline').waitFor({ timeout: 3000 });
      const after = await row.locator('.calib__story').evaluate((e) => e.getBoundingClientRect().width);
      // The confirmation takes its own line: the story keeps (or gains) its width instead of being squeezed.
      if (after < before - 1) throw new Error(`story column shrank from ${before}px to ${after}px`);
      t.step('confirm sits under the row');
      await row.getByRole('button', { name: 'Cancel' }).click();
    },
  },
  {
    app: 'admin',
    name: 'usage refresh shows progress',
    url: 'scenario=default',
    async run(page, t) {
      const usage = page.locator('#usage');
      await usage.locator('table').first().waitFor({ timeout: 8000 });
      await usage.getByRole('button', { name: 'Refresh', exact: true }).click();
      await usage.getByRole('button', { name: /Refreshing/ }).waitFor({ timeout: 1000 });
      await usage.getByRole('button', { name: 'Refresh', exact: true }).waitFor({ timeout: 5000 });
      t.step('Refreshing, then Refresh');
    },
  },
  {
    app: 'gadget',
    name: 'edit mode save',
    url: 'mode=edit',
    async run(page, t) {
      const form = page.locator('form.config');
      await form.waitFor({ state: 'visible', timeout: 8000 });
      const select = form.locator('select').first();
      const opts = await select.locator('option').evaluateAll((os) => os.map((o) => o.value).filter(Boolean));
      const pick = opts.find((v) => v !== 'FAC') || opts[0];
      await select.selectOption(pick);
      const periods = form.locator('label:has(input[type=radio])');
      if (await periods.count()) await periods.last().click();
      await form.getByRole('button', { name: 'Save' }).click();
      await page.waitForURL((u) => !u.searchParams.has('mode') && u.searchParams.get('project') === pick, { timeout: 8000 });
      await page.locator('form.config').waitFor({ state: 'detached', timeout: 8000 });
      await page.getByRole('button', { name: 'Refresh' }).waitFor({ timeout: 8000 });
      t.step(`saved project ${pick}; back in view mode`);
      await t.shot('edit-saved');
    },
  },
  {
    app: 'audit',
    name: 'gap label and gap bars fit at every width',
    url: 'scenario=done',
    async run(page, t) {
      // The headline's "31 points not verified" label (#344) and the "Where the gap is" bars (#349), 320px to desktop,
      // including the 824-880px band where the insights go two-column and the bars shrank to 40px.
      const bad = [];
      let labels = 0;
      let bars = 0;
      for (const width of [320, 375, 600, 760, 824, 830, 880, 1024, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        await page.waitForTimeout(150); // DimensionLine re-measures in a ResizeObserver
        const fit = await auditGapLabelFit(page);
        if (fit) labels++;
        if (fit && (fit.left < 0 || fit.right < 0 || fit.overTick)) bad.push(`${width}px: "${fit.text}" (${fit.place}) left ${fit.left} right ${fit.right}${fit.overTick ? ' covers a tick' : ''}`);
        const min = await auditGapBarMin(page);
        if (min !== null) bars++;
        if (min !== null && min < 80) bad.push(`${width}px: gap bars ${min}px`);
        if (width === 830 || width === 375) await t.shot(`gap-${width}`);
      }
      if (labels < 9) throw new Error(`the headline gap label drew at only ${labels} of 9 widths`);
      if (bars < 5) throw new Error(`the gap bars sat beside the names at only ${bars} widths`);
      if (bad.length) throw new Error(bad.join('; '));
      t.step(`gap label fits at 9 widths (320-1280px); bars at least 80px at ${bars} side-by-side widths`);
    },
  },
  {
    app: 'gadget',
    name: 'gap chip fits at every rate',
    url: 'scenario=demo',
    async run(page, t) {
      // Jira's reported rate from 3% to 100% (the mock's ?rate=), at the gadget's narrowest (300px) to desktop widths.
      const rates = [0.03, 0.05, 0.08, 0.1, 0.12, 0.15, 0.2, 0.3, 0.5, 0.8, 0.95, 1];
      const bad = [];
      let n = 0;
      for (const width of [300, 375, 760, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        for (const rate of rates) {
          const url = new URL(page.url());
          url.searchParams.set('rate', String(rate));
          await page.goto(url.toString(), { waitUntil: 'load' });
          await page.locator('.fr__lead .pair--checked').waitFor({ timeout: 8000 });
          await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
          const fit = await gapChipFit(page);
          if (fit) n++;
          if (!chipFits(fit)) bad.push(`${width}px rate ${rate}: "${fit.text}" left ${fit.left} right ${fit.right} of ${fit.trackWidth}px`);
        }
      }
      if (n < 30) throw new Error(`only ${n} of ${4 * rates.length} loads drew the gap chip`);
      if (bad.length) throw new Error(`gap chip leaves the track: ${bad.join('; ')}`);
      t.step(`${n} chips inside the track at 300-1280px, rates 3-100%`);
    },
  },
  {
    app: 'gadget',
    name: 'draft chip and periods fit at every width',
    url: 'mode=edit',
    async run(page, t) {
      // Setup (noconfig) and the edit-mode preview from the gadget's narrowest (300px) to desktop: the draft's
      // "? points not verified" chip hangs under the dimension line, clear of it and both ticks, and the three
      // period segments stay inside the form.
      const bad = [];
      let chips = 0;
      for (const query of ['mode=edit', 'scenario=noconfig']) {
        for (const width of [300, 420, 480, 640, 1280]) {
          await page.setViewportSize({ width, height: 900 });
          const url = new URL(page.url());
          url.search = query;
          await page.goto(url.toString(), { waitUntil: 'load' });
          await page.locator('.pair--draft .dim').waitFor({ timeout: 8000 });
          if (query === 'mode=edit') await page.locator('form.config .seg-ctl').waitFor({ timeout: 8000 });
          await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
          const { chip, seg } = await draftFit(page);
          if (chip) chips++;
          if (chip?.hits.length) bad.push(`${query} ${width}px: chip covers ${chip.hits.join(', ')}`);
          if (seg && seg.over > 0) bad.push(`${query} ${width}px: periods cut ${seg.over}px at the form's edge`);
          if (seg?.cut.length) bad.push(`${query} ${width}px: period labels cut (${seg.cut.join(', ')})`);
          if (width === 300 && query === 'mode=edit') await t.shot('edit-300');
        }
      }
      if (chips < 10) throw new Error(`the draft chip drew at only ${chips} of 10 loads`);
      if (bad.length) throw new Error(bad.join('; '));
      t.step('draft chip clear of the line and ticks, periods inside the form, at 300-1280px');
    },
  },
];
