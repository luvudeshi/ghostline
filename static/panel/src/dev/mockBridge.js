/**
 * Local preview stand-in for @forge/bridge (only bundled by `npm run dev:mock`, never in the Forge build).
 * Simulates the panel resolver contract from docs/INTERNAL_API.md with the photographic sample photos (the ones
 * "Load sample data" installs, static/audit/public/sample) so every screen can be
 * exercised outside Jira:  http://localhost:5173/?scenario=baselined   (empty | needs-baseline | baselined |
 * verifying | pass | fail | uncertain | override_pass | copied | cameback | nokey | context | sample | sample-review |
 * after-removed | already-queued)
 *
 *   copied  a hard photo-check fail (the after photo is a copy of the before photo): the real verify job
 *           stops before the visual check, so the answers are unasked and no box is located
 *   needs-baseline  a before photo nobody has read yet: the panel starts the read when it opens. &ctx=1 shows
 *           it in the issue-context view, which never starts a read: the status is "Before photo not read yet"
 *           and the next step names the panel by its Jira title (#475).
 *
 *   &gate=off      on any scenario: the Done gate is not on this project's workflow (getState `gate.on` false),
 *                  e.g. ?scenario=fail&gate=off. &gate=unknown answers null (the status could not be read).
 *   &gate=unenforced  the settings leave this project out ("Checked, never blocked": `gate.enforced` false).
 *   &unsure=allow  the settings let an unsure check through (`gate.uncertainPolicy` 'allow'), e.g. ?scenario=uncertain&unsure=allow.
 *   &closed=1      the work item is already Done (getState `issueStatusCategory` 'done'), like an audited
 *                  work item opened from the review queue, e.g. ?scenario=uncertain&closed=1.
 *
 *   cameback  waiting for its after photo, and the before photo matches a spot that was closed as fixed
 *             before (the pipe leaking again under the new clamp): the "Came back" two-print strip. The fail
 *             scenario shows the same strip on a verdict. &recur=hidden: the closest earlier work item is not
 *             visible to this user, so getState gives `{ issueKey: 'another work item', distance: null,
 *             hidden: true }` in its place, as src/resolvers/panel.js does (#448), and the repair history
 *             counts it without naming it. &recur=error keeps the plain sentence; &recur=slow holds the
 *             lookup for 20 s.
 *             Under the strip, the repair history of the spot (getRepairHistory): two earlier visits here, one
 *             on the fail scenario. &visits=4 walks a longer chain, &history=hidden hides one earlier visit,
 *             &history=error fails the lookup (the section is left out) and &history=slow holds it for 20 s
 *             (the section keeps its room meanwhile). Under the history, the root-cause work item
 *             (getRootCause, openRootCause): by default nothing is linked and this user may open one, after a
 *             confirmation step. &rootcause=open | closed | hidden shows one already linked, &rootcause=denied
 *             a user who may not create work items (no button), &rootcause=error a create that Jira refuses,
 *             &rootcause=warn one that Jira would not label, &rootcause=slow holds the lookup for 20 s.
 *
 *   after-removed  a verified fix whose after photo was later removed from the work item: getState no longer
 *           lists it (`photos.after` null, `afterMissing` true) and getImage can't find it, while the stored
 *           close-ups remain. The panel says so and offers a new capture instead of "Close as verified".
 *           &ctx=1 shows it in the issue-context view: the status reads "After photo removed", as Jira's
 *           collapsed lozenge does, over an empty after frame and none of the old verdict's answers.
 *   already-queued  "Verify fix again" on a verified fix while another request holds the check of that photo
 *           and is just finishing: requestVerify answers `alreadyQueued`, no check is in flight and the verdict
 *           is unchanged, so the panel shows "No new check was started" instead of waiting. The button is
 *           pressed once as soon as it is on screen (mock only), so the note has a URL of its own.
 *   &crops=badbox  on a verdict scenario: getCrops answers a `reportedBox` with two coordinates missing (a
 *           malformed box from the server), e.g. ?scenario=fail&crops=badbox. The before close-up then shows
 *           the whole stored crop with no mark.
 *
 *   &newer=1       on a verdict scenario: a newer after photo is attached but not checked (`newestAfter`), e.g.
 *                  ?scenario=fail&newer=1. &rerun=off: this user may not run the check again (`canRerun` false).
 *   &judged=no     on a verdict scenario: no model judged the photos, so the stored confidence is a placeholder 0.
 *   &before=removed    the before photo that was read is gone (`beforeMissing`), with none left on the work item;
 *                  &before=replaced: another before photo is attached in its place, not read yet.
 *
 *   empty   no photos yet: what to do next, and the link to the sample data on the Ghostline Audit page
 *   sample  an open sample work item from "Load sample data" (live-02, the real sample photos) waiting for its
 *           after photo; "Use the sample after photo" opens it on the line-up review step (the ghost of the
 *           before photo over it), and "Verify with this photo" there attaches it; the check ends Not fixed
 *   sample-review  the same work item with "Use the sample after photo" already pressed, so the review step
 *           can be opened by URL (and swept by the UI smoke at every width and theme)
 *   Both show the sample tour strip above the header ("Sample 1 of 8"). &case=live-05 moves it to another
 *   stop (live-01 to live-08; the photos stay live-02's), &siblings=error fails the lookup of the other
 *   samples (no links) and &siblings=few answers as a site that only has three of them.
 */
import sampleBeforeUrl from '../../../audit/public/sample/live-02/before.jpg?url';
// The photographic sample set (static/audit/public/sample, 1024x768): the chilled water pipe CHW-PR-112.
// history-04 is the leak and its repair; live-06/before is the same joint leaking again under the new clamp.
import pipeBeforeUrl from '../../../audit/public/sample/history-04/before.jpg?url';
import pipeFixedUrl from '../../../audit/public/sample/history-04/after.jpg?url';
import pipeStillLeakingUrl from '../../../audit/public/sample/live-06/before.jpg?url';

const params = new URLSearchParams(window.location.search);
const scenario = params.get('scenario') || 'baselined';
const W = 1024;
const H = 768;
/** The leaking joint, the water running down the wall and the puddle, in history-04/before.jpg. */
const DEFECT_BOX = { x1: 260, y1: 270, x2: 600, y2: 725 };

const photoCache = new Map();
/**
 * A sample photo as a JPEG data URL (like the resolver's getImage): drawn to a canvas, optionally underexposed
 * and soft like a phone shot in a dark plant room.
 */
function photo(url, { dark = false } = {}) {
  const key = `${url}|${dark}`;
  if (!photoCache.has(key)) {
    const p = new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => {
        const c = document.createElement('canvas');
        c.width = el.naturalWidth;
        c.height = el.naturalHeight;
        const g = c.getContext('2d');
        if (dark) g.filter = 'blur(2px) brightness(0.45) contrast(0.85)';
        g.drawImage(el, 0, 0);
        resolve(c.toDataURL('image/jpeg', 0.88));
      };
      el.onerror = () => reject(new Error(`Could not load ${url}`));
      el.src = url;
    });
    p.catch(() => photoCache.delete(key));
    photoCache.set(key, p);
  }
  return photoCache.get(key);
}

/** attachment id -> () => Promise<data URL> */
const images = {
  1001: () => photo(pipeBeforeUrl),
  1002: () => photo(pipeFixedUrl),
  1003: () => photo(pipeStillLeakingUrl),
  // copied: the "after" photo is the before photo again
  1004: () => photo(pipeBeforeUrl),
  // uncertain: the repaired joint, shot in the dark
  1005: () => photo(pipeFixedUrl, { dark: true }),
};

/** Attachments that were removed from the work item after Ghostline checked them (after-removed). */
const removedIds = new Set(scenario === 'after-removed' ? ['1002'] : []);
/** already-queued: another request holds the check, so requestVerify starts none. */
const verifyHeld = scenario === 'already-queued';

let uploadAttempts = 0;
// Like src/store/uploads.js: uploadId -> stored result, and the ids whose first send is still running.
const uploadsById = new Map();
const uploadsInFlight = new Set();
const isSample = scenario === 'sample' || scenario === 'sample-review';
// The sample set's open cases live in GHST-17 (live-01) to GHST-24 (live-08), after the 16 closed ones.
// &case=live-05 moves the sample tour to another stop (the photos stay live-02's).
const SAMPLE_CASES = ['live-01', 'live-02', 'live-03', 'live-04', 'live-05', 'live-06', 'live-07', 'live-08'];
const sampleKeyOf = (caseId) => `GHST-${16 + Number(caseId.slice(-2))}`;
const sampleCase = isSample ? (SAMPLE_CASES.includes(params.get('case')) ? params.get('case') : 'live-02') : null;
const issueKey = isSample ? sampleKeyOf(sampleCase) : 'FAC-12';
/** getState `gate.on`: true unless the URL says otherwise (see the header). */
const gateParam = params.get('gate');
const gateOn = gateParam === 'off' || gateParam === 'unenforced' ? false : gateParam === 'unknown' ? null : true;
const gateEnforced = gateParam !== 'unenforced';
const uncertainPolicy = params.get('unsure') === 'allow' ? 'allow' : 'block';
if (isSample) images[1001] = () => photo(sampleBeforeUrl);

const now = Date.now();
const iso = (ms) => new Date(now - ms).toISOString();
const before = {
  attachmentId: '1001',
  filename: 'before-chw-pr-112.jpg',
  mimeType: 'image/jpeg',
  created: iso(86400000),
  authorAccountId: 'u1',
  capturedAt: iso(86400000),
  gps: null,
  dhash: '0f0f0f0f0f0f0f0f',
  analysedSize: { width: W, height: H },
};
const baseline = {
  before,
  defectLabel: 'leaking joint on the chilled water pipe',
  defectDescription: 'Water drips from the flanged joint on the chilled water return, runs down the wall and pools on the floor.',
  defectBox: DEFECT_BOX,
  sceneDescription: 'Green chilled water return pipe with a CHW RETURN label, red valve wheel and asset tag CHW-PR-112 on a block wall.',
  model: 'claude-opus-5-5',
  createdAt: iso(86000000),
};

// Photo-check details as src/pipeline/forensics.js writes them (full sentences).
const NO_EXIF_DETAIL = "The after photo has no capture time or location, so Ghostline can't date it. Screenshots, edited photos and some uploads lose this.";
const GPS_DETAIL = 'The after photo was taken 140 m from the before photo. Ghostline allows up to 100 m.';
const ALIGNMENT_DETAIL = 'The camera photo lined up with the ghost of the before photo at 31%, below the 35% needed, so it may show a different view.';

/** The model's own words from a verdict's reasons ("Same place? …", "Fixed? …"), as the job's progress carries them. */
function note(v, key) {
  const r = (v.reasons || []).find((x) => x.startsWith(`${key}? `));
  return r ? r.slice(key.length + 2) : undefined;
}

function verdictFor(kind, afterId = { fail: '1003', uncertain: '1005' }[kind] || '1002') {
  const after = { ...before, attachmentId: afterId, filename: `ghostline-after-${afterId}.jpg`, created: iso(60000) };
  const base = {
    after,
    // Where the reported joint is in each after photo: history-04/after (1002, 1005), live-06/before (1003).
    afterRegionBox: afterId === '1003' ? { x1: 200, y1: 290, x2: 600, y2: 730 } : { x1: 250, y1: 300, x2: 590, y2: 757 },
    remainingDefectBox: null,
    resolutionComment: 'Replaced the joint gasket and fitted a new clamp.',
    model: 'claude-opus-5-5',
    createdAt: new Date().toISOString(),
    evidenceAttachmentId: '1001',
    flags: [],
    // Real verdicts carry the analysis: the crop region exists only when close-ups were compared, and
    // `unanswered` names the questions the model was never asked (src/pipeline/analyze.js).
    analysis: { afterCropRegion: { x1: 150, y1: 200, x2: 700, y2: 768 }, models: ['claude-opus-5-5'], unanswered: {} },
  };
  if (kind === 'copied') {
    return {
      ...base,
      verdict: 'fail',
      confidence: 95,
      samePlace: 'uncertain',
      defectResolved: 'uncertain',
      claimSupported: 'uncertain',
      afterRegionBox: null,
      remainingDefectBox: null,
      // Shaped like the real job's output: combine() puts the hard flag's sentence (forensics.js) first.
      reasons: ['The after photo is the same picture as the before photo.'],
      flags: [{ code: 'after_identical_to_before', hard: true, detail: 'The after photo is the same picture as the before photo.' }],
      analysis: {
        afterCropRegion: null,
        models: [],
        unanswered: { samePlace: 'photo-check-failed', defectResolved: 'photo-check-failed', claimSupported: 'photo-check-failed' },
      },
    };
  }
  if (kind === 'pass') {
    return {
      ...base,
      verdict: 'pass',
      confidence: 91,
      samePlace: 'yes',
      defectResolved: 'yes',
      claimSupported: 'yes',
      // Shaped like the real job's output (src/pipeline/verdict.js combine() lines, then the analyze.js notes),
      // so the preview goes through the same display code as production.
      reasons: [
        'The after photo shows the same place (sure, 93%)',
        'The reported problem is gone (sure, 91%)',
        'The after photo matches the comment (sure, 95%)',
        'Same place? Same chilled water pipe, valve and asset tag CHW-PR-112 from nearly the same angle.',
        'Fixed? The joint has a new clamp and the wall and floor below it are dry.',
        'Matches the comment? A new clamp is fitted on the joint, as the comment says.',
      ],
    };
  }
  if (kind === 'fail') {
    return {
      ...base,
      // Flagged no_exif below: like a real one, the after photo carries no capture time.
      after: { ...after, capturedAt: null },
      verdict: 'fail',
      confidence: 88,
      samePlace: 'yes',
      defectResolved: 'no',
      claimSupported: 'no',
      remainingDefectBox: { x1: 215, y1: 300, x2: 590, y2: 725 },
      reasons: [
        'The reported problem is still visible in the after photo (sure, 88%)',
        NO_EXIF_DETAIL,
        'Same place? Same chilled water pipe and asset tag CHW-PR-112, from a little further along the wall.',
        'Fixed? Water is still running down the wall below the new clamp and pooling on the floor.',
        'Matches the comment? The clamp is new, but the joint still leaks.',
      ],
      flags: [{ code: 'no_exif', hard: false, detail: NO_EXIF_DETAIL }],
    };
  }
  return {
    ...base,
    verdict: 'uncertain',
    confidence: 54,
    samePlace: 'yes',
    defectResolved: 'uncertain',
    claimSupported: 'uncertain',
    reasons: [
      "Ghostline can't tell if the reported problem is fixed",
      "Ghostline can't tell if the after photo matches the comment",
      '2 photo checks found something a reviewer should look at',
      GPS_DETAIL,
      ALIGNMENT_DETAIL,
      'Same place? Same chilled water pipe and red valve wheel, though the photo is too dark to read the asset tag.',
      'Fixed? The after photo is too dark to see the wall below the joint; the leak cannot be confirmed gone.',
      'Matches the comment? Too dark to tell whether a new clamp is fitted.',
    ],
    flags: [
      { code: 'gps_mismatch', hard: false, detail: GPS_DETAIL },
      { code: 'low_alignment', hard: false, detail: ALIGNMENT_DETAIL },
    ],
  };
}

/* The sample case's crack (live-02 in static/audit/public/sample), in its 1024x768 photo space. */
const SAMPLE_CRACK = { x1: 320, y1: 270, x2: 700, y2: 480 };
if (isSample) {
  Object.assign(before, { filename: 'before-live-02.jpg' });
  Object.assign(baseline, {
    defectLabel: 'crack in the wall by the meeting room 3.02 door',
    defectDescription: 'A branching crack runs left from the door frame, below the asset tag WAL-3-302, about 45 cm long.',
    defectBox: SAMPLE_CRACK,
    sceneDescription: 'Pale green wall with asset tag WAL-3-302, a white door frame and a MEETING ROOM 3.02 sign on the right.',
  });
}

/** The verdict the real check gives the sample after photo: the crack was painted over but is still there. */
function sampleFailVerdict(afterId, size) {
  return {
    after: { ...before, attachmentId: afterId, filename: 'after-live-02.jpg', created: new Date().toISOString(), analysedSize: size },
    afterRegionBox: { x1: 260, y1: 255, x2: 700, y2: 480 },
    remainingDefectBox: { x1: 265, y1: 260, x2: 695, y2: 475 },
    resolutionComment: 'Crack filled and painted.',
    model: 'claude-opus-5-5',
    createdAt: new Date().toISOString(),
    evidenceAttachmentId: null,
    verdict: 'fail',
    confidence: 90,
    samePlace: 'yes',
    defectResolved: 'no',
    claimSupported: 'no',
    reasons: [
      'The reported problem is still visible in the after photo (sure, 90%)',
      'Same place? Same wall, asset tag WAL-3-302 and meeting room sign, from a slightly different angle.',
      'Fixed? The crack running from the door frame is still there at full length; only the end at the frame was filled.',
      'Matches the comment? The comment says the crack was filled and painted, but most of it is still visible.',
    ],
    flags: [],
    analysis: { afterCropRegion: { x1: 150, y1: 150, x2: 810, y2: 590 }, models: ['claude-opus-5-5'], unanswered: {} },
  };
}

const sim = {
  status: 'baselined',
  baseline,
  verdict: null,
  review: null,
  job: null,
  photosAfter: null,
  hasApiKey: scenario !== 'nokey',
  recurrenceOf: [],
};
if (scenario === 'empty') Object.assign(sim, { status: 'none', baseline: null });
if (scenario === 'needs-baseline') Object.assign(sim, { status: 'none', baseline: null });
if (['pass', 'fail', 'uncertain'].includes(scenario)) {
  Object.assign(sim, { status: scenario, verdict: verdictFor(scenario) });
}
if (scenario === 'copied') Object.assign(sim, { status: 'fail', verdict: verdictFor('copied', '1004') });
// Both start from a verified fix: the first lost its after photo (removedIds), the second can't be re-checked (verifyHeld).
if (scenario === 'after-removed' || scenario === 'already-queued') Object.assign(sim, { status: 'pass', verdict: verdictFor('pass') });
if (scenario === 'fail') sim.recurrenceOf = [{ issueKey: 'FAC-7', distance: 9 }];
if (scenario === 'cameback') {
  // The pipe is leaking again under the clamp fitted on FAC-7 (live-06 repeats history-04 in the sample set).
  images[1001] = () => photo(pipeStillLeakingUrl);
  Object.assign(sim, {
    baseline: {
      ...baseline,
      defectLabel: 'chilled water pipe leaking again at the clamped joint',
      defectDescription: 'Water runs down the wall from under the new clamp on the chilled water return and pools on the floor.',
      defectBox: { x1: 200, y1: 290, x2: 600, y2: 730 },
    },
    // Closest match first in the strip, whatever the stored order.
    recurrenceOf: [{ issueKey: 'FAC-3', distance: 14 }, { issueKey: 'FAC-7', distance: 6 }],
  });
}
/** What src/resolvers/panel.js answers in place of the key of a work item this user can't see (#448). */
const HIDDEN_WORK_ITEM = 'another work item';
/** &recur=hidden: the closest earlier work item is the one this user can't see. */
function hiddenEarlierKey() {
  if (params.get('recur') !== 'hidden') return null;
  const closest = [...(sim.recurrenceOf || [])].sort((a, b) => (a.distance ?? Infinity) - (b.distance ?? Infinity))[0];
  return closest?.issueKey ?? null;
}
/** `state.recurrenceOf` as getState answers it: the entries this user can see, then one for the hidden ones. */
function viewerRecurrence() {
  const hiddenKey = hiddenEarlierKey();
  if (!hiddenKey) return sim.recurrenceOf;
  return [...sim.recurrenceOf.filter((r) => r.issueKey !== hiddenKey), { issueKey: HIDDEN_WORK_ITEM, distance: null, hidden: true }];
}
if (scenario === 'override_pass') {
  Object.assign(sim, {
    status: 'override_pass',
    // Checked first, then reviewed: the stamp's Checked and Reviewed times read in a real order.
    verdict: { ...verdictFor('uncertain'), createdAt: iso(900000) },
    review: { reviewerAccountId: 'u2', decision: 'approve', note: 'Checked on site, the joint and the wall below are dry.', at: iso(300000) },
  });
}
/**
 * Live progress like the real verify job: stage + answers so far on the job record, step by step
 * (same place, then the close-up comparison and the claim check concurrently), then the verdict.
 */
function simulateStages(v, totalMs, onDone) {
  const startedAt = new Date().toISOString();
  const job = (stage, partial) => {
    sim.job = { kind: 'verify', state: 'running', stage, partial, startedAt, at: new Date().toISOString() };
  };
  const f = { flags: v.flags?.length || 0, hard: Boolean(v.flags?.some((x) => x.hard)), codes: (v.flags || []).map((x) => x.code) };
  const steps = [
    [0.08, () => job('forensics', {})],
    [0.18, () => job('same-place', { forensics: f })],
    [0.45, () => job('fixed', { forensics: f, samePlace: v.samePlace, samePlaceReason: note(v, 'Same place') })],
    // The close-up lands before the claim check, as analyze.js reports it: stage `claim` with defectResolved, so
    // the after brackets ink to the answer colour on screen.
    [0.7, () => job('claim', { forensics: f, samePlace: v.samePlace, samePlaceReason: note(v, 'Same place'), defectResolved: v.defectResolved, observation: note(v, 'Fixed') })],
    [0.88, () => job('deciding', { forensics: f, samePlace: v.samePlace, samePlaceReason: note(v, 'Same place'), claimSupported: v.claimSupported, defectResolved: v.defectResolved, observation: note(v, 'Fixed') })],
  ];
  for (const [at, fn] of steps) setTimeout(fn, totalMs * at);
  setTimeout(onDone, totalMs);
}

if (scenario === 'verifying') {
  Object.assign(sim, { status: 'verifying', photosAfter: '1002', job: { kind: 'verify', state: 'queued', at: new Date().toISOString() } });
  const v = verdictFor('pass');
  simulateStages(v, 12000, () => Object.assign(sim, { status: 'pass', verdict: v, job: { kind: 'verify', state: 'done', at: new Date().toISOString() } }));
}

/** "What Ghostline compared": crops of the sample photos around the defect area, like the stored ones. */
async function mockCrop(make, box, edge = 384) {
  const src = await make();
  const img = await new Promise((resolve) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.src = src;
  });
  const pad = 0.25;
  const bw = box.x2 - box.x1;
  const bh = box.y2 - box.y1;
  const x = Math.max(0, box.x1 - bw * pad);
  const y = Math.max(0, box.y1 - bh * pad);
  const w = Math.min(img.naturalWidth - x, bw * (1 + 2 * pad));
  const h = Math.min(img.naturalHeight - y, bh * (1 + 2 * pad));
  const k = edge / Math.max(w, h);
  const c = document.createElement('canvas');
  c.width = Math.round(w * k);
  c.height = Math.round(h * k);
  c.getContext('2d').drawImage(img, x, y, w, h, 0, 0, c.width, c.height);
  const frac = (b) => ({ x1: (b.x1 - x) / w, y1: (b.y1 - y) / h, x2: (b.x2 - x) / w, y2: (b.y2 - y) / h });
  return { image: { dataUrl: c.toDataURL('image/jpeg', 0.7), width: c.width, height: c.height }, frac };
}

// The root-cause work item linked to the pipe joint's work items, if the scenario starts with one.
const ROOT_CAUSE_SUMMARY = 'Repeat failure: Chilled water return leaking at the flanged joint (CHW-PR-112)';
const ROOT_CAUSE_MODES = {
  open: { issueKey: 'FAC-13', summary: ROOT_CAUSE_SUMMARY, statusName: 'In Progress', done: false },
  closed: { issueKey: 'FAC-13', summary: ROOT_CAUSE_SUMMARY, statusName: 'Done', done: true },
  hidden: { hidden: true },
};
sim.rootCause = ROOT_CAUSE_MODES[params.get('rootcause')] || null;

// Repair history of the pipe joint (getRepairHistory): each earlier visit in the technician's own words,
// quoted the way the resolver returns them (quoteUserText).
const MOCK_VISITS = [
  {
    issueKey: 'FAC-1',
    summary: 'Drip from the chilled water return, plant room B (CHW-PR-112)',
    reportedAt: iso(121 * 86400000),
    resolvedAt: iso(119 * 86400000),
    assignee: 'Priya Nair',
    verdictStatus: 'pass',
    claim: '"Replaced the flange gasket and re-torqued the bolts."',
  },
  {
    issueKey: 'FAC-3',
    summary: 'Chilled water return dripping again at the flange (CHW-PR-112)',
    reportedAt: iso(47 * 86400000),
    resolvedAt: iso(46 * 86400000),
    assignee: 'Dana Lee',
    verdictStatus: 'pass',
    claim: '"Tightened the flange bolts and dried the joint. No drip after 10 minutes."',
  },
  {
    issueKey: 'FAC-7',
    summary: 'Chilled water return leaking at the flanged joint (CHW-PR-112)',
    reportedAt: iso(9 * 86400000),
    // Closed as fixed 6 days before this one was reported (the strip's "came back after 6 days").
    resolvedAt: iso(7 * 86400000),
    assignee: 'Marco Ruiz',
    verdictStatus: 'pass',
    claim: '"Fitted a repair clamp over the joint."',
  },
];
const uploads = new Map();
let nextId = 2000;
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

function photos() {
  if (scenario === 'empty') return { before: null, after: null };
  const b = { id: '1001', filename: before.filename, mimeType: 'image/jpeg', size: 1, created: before.created };
  // Like classifyPhotos over the work item's attachments: a removed photo is not among them.
  const afterId = [sim.verdict?.after?.attachmentId, sim.photosAfter].find((id) => id && !removedIds.has(String(id)));
  return { before: b, after: afterId ? { id: afterId, filename: `ghostline-after-${afterId}.jpg` } : null };
}

const beforeGone = ['removed', 'replaced'].includes(params.get('before'));
const viewedVerdict = () =>
  params.get('judged') === 'no' && sim.verdict ? { ...sim.verdict, model: 'none', confidence: 0, analysis: null, flags: [] } : sim.verdict;

const handlers = {
  async getState() {
    return {
      issueKey,
      state: {
        status: sim.status,
        confidence: viewedVerdict()?.confidence ?? null,
        baseline: sim.baseline,
        verdict: viewedVerdict(),
        review: sim.review,
        recurrenceOf: viewerRecurrence(),
        capture: sim.capture ?? null,
        updatedAt: new Date().toISOString(),
      },
      photos: params.get('before') === 'removed' ? { ...photos(), before: null } : photos(),
      beforeMissing: beforeGone,
      newestAfter:
        params.get('newer') === '1' ? { id: '2999', filename: 'after-second-try.jpg', created: new Date().toISOString() } : photos().after,
      canRerun: params.get('rerun') !== 'off',
      // A pass whose verified after photo is no longer attached (src/resolvers/panel.js verifiedAfterMissing).
      afterMissing: ['pass', 'override_pass'].includes(sim.status) && removedIds.has(String(sim.verdict?.after?.attachmentId)),
      job: sim.job,
      hasApiKey: sim.hasApiKey,
      sampleCase,
      issueStatusCategory: params.get('closed') ? 'done' : 'indeterminate',
      gate: { on: gateOn, projectKey: isSample ? 'GHST' : 'FAC', enforced: gateEnforced, uncertainPolicy },
    };
  },
  async getImage({ attachmentId }) {
    await delay(250);
    if (uploads.has(attachmentId)) return uploads.get(attachmentId);
    const make = images[attachmentId];
    if (!make || removedIds.has(String(attachmentId))) return { error: "The photo wasn't found, or you don't have access to it." };
    try {
      return { dataUrl: await make(), width: W, height: H };
    } catch (err) {
      return { error: `Could not download the photo: ${err.message}` };
    }
  },
  async getRecurrence({ earlierKey } = {}) {
    await delay(350);
    const key = String(earlierKey || '').toUpperCase();
    // &recur=hidden: the entry getState gave in place of the hidden work item, or a stale lookup of its key.
    if (key === HIDDEN_WORK_ITEM.toUpperCase() || key === hiddenEarlierKey()) return { hidden: true };
    if (!(sim.recurrenceOf || []).some((r) => r.issueKey === key)) return { error: `${key} isn't recorded as an earlier fix of this work item.` };
    const recur = params.get('recur');
    // &recur=slow: the lookup takes 20 s, to see the strip keep its room while it loads.
    if (recur === 'slow') await delay(20000);
    if (recur === 'error') return { error: 'Jira took too long to respond.' };
    return {
      issueKey: key,
      summary: 'Chilled water return leaking at the flanged joint (CHW-PR-112)',
      // Closed as fixed 6 days before this one was reported.
      resolvedAt: iso(7 * 86400000),
      assignee: 'Marco Ruiz',
      verdictStatus: 'pass',
      reportedAt: before.created,
      afterAttachmentId: '1002',
      afterThumb: { dataUrl: await photo(pipeFixedUrl), width: W, height: H },
    };
  },
  // The chain behind state.recurrenceOf, oldest first, as src/resolvers/panelHistory.js answers it.
  async getRepairHistory() {
    await delay(300);
    const mode = params.get('history');
    if (mode === 'slow') await delay(20000);
    if (mode === 'error') return { error: 'Jira took too long to respond.' };
    const direct = new Set((sim.recurrenceOf || []).map((r) => r.issueKey));
    if (!direct.size) return { visits: [], hiddenCount: 0, truncated: false, current: { issueKey, reportedAt: before.created }, spanDays: null };
    // &visits=4: FAC-1 is reached through FAC-3's own record, not through this work item's.
    const known = MOCK_VISITS.filter((v) => direct.has(v.issueKey) || (params.get('visits') === '4' && v.issueKey === 'FAC-1'));
    // &history=hidden hides FAC-3; &recur=hidden hides the closest match here too, as the real chain walk does.
    const unseen = new Set([mode === 'hidden' ? 'FAC-3' : null, hiddenEarlierKey()]);
    const shown = known.filter((v) => !unseen.has(v.issueKey));
    const hiddenCount = known.length - shown.length;
    // With a hidden visit the days are not given, as in src/resolvers/panelHistory.js: it can't be placed.
    const visits = shown.map((v, i) => {
      const next = shown[i + 1]?.reportedAt ?? before.created;
      return { ...v, heldDays: hiddenCount ? null : Math.max(0, Math.floor((Date.parse(next) - Date.parse(v.resolvedAt)) / 86400000)) };
    });
    const first = visits.length ? Math.min(...visits.map((v) => Date.parse(v.reportedAt))) : null;
    return {
      visits,
      hiddenCount,
      truncated: false,
      current: { issueKey, reportedAt: before.created },
      spanDays: first == null || hiddenCount ? null : Math.floor((Date.parse(before.created) - first) / 86400000),
    };
  },
  // The root-cause work item behind a repeat failure, as src/resolvers/panelRootCause.js answers it.
  async getRootCause() {
    await delay(350);
    const mode = params.get('rootcause');
    if (mode === 'slow') await delay(20000);
    const repeat = Boolean((sim.recurrenceOf || []).length);
    return { rootCause: repeat ? sim.rootCause : null, canCreate: repeat && !sim.rootCause && mode !== 'denied' };
  },
  async openRootCause(payload = {}) {
    await delay(900);
    const mode = params.get('rootcause');
    // The resolver's own rule: nothing is created on a call the user has not confirmed.
    if (payload.confirmed !== true) return { error: 'Confirm before a root-cause work item is created.' };
    if (!(sim.recurrenceOf || []).length) return { error: 'No earlier repair of this spot is recorded on this work item.' };
    if (mode === 'error') return { error: 'Jira did not create the work item: Team is required.' };
    if (sim.rootCause) return sim.rootCause.hidden ? { hidden: true, created: false } : { issueKey: sim.rootCause.issueKey, created: false };
    sim.rootCause = { issueKey: 'FAC-13', summary: ROOT_CAUSE_SUMMARY, statusName: 'To Do', done: false };
    console.info('[mock] openRootCause', sim.rootCause.issueKey);
    return { issueKey: 'FAC-13', created: true, issueType: 'Task', linked: (sim.recurrenceOf || []).length + 1, ...(mode === 'warn' ? { warnings: ['labels'] } : {}) };
  },
  async getCrops() {
    const v = sim.verdict;
    const afterId = v?.after?.attachmentId;
    // Like the resolver: crops only for a verdict whose analysis compared close-ups.
    if (!v || !afterId || !images[afterId] || !images['1001'] || !v.analysis?.afterCropRegion) return { crops: null };
    await delay(300);
    const reported = isSample ? SAMPLE_CRACK : DEFECT_BOX;
    const b = await mockCrop(images['1001'], reported);
    const a = await mockCrop(images[afterId], v.afterRegionBox || DEFECT_BOX);
    return {
      crops: {
        afterAttachmentId: afterId,
        before: b.image,
        after: a.image,
        // &crops=badbox: a box that lost two coordinates on the way (the panel falls back to the whole crop).
        reportedBox: params.get('crops') === 'badbox' ? { x1: 0.3, y1: 0.25 } : b.frac(reported),
        remainingDefectBox: v.verdict === 'fail' && v.remainingDefectBox ? a.frac(v.remainingDefectBox) : null,
        createdAt: v.createdAt,
      },
    };
  },
  async requestBaseline() {
    sim.job = { kind: 'baseline', state: 'running', at: new Date().toISOString() };
    setTimeout(() => Object.assign(sim, { status: 'baselined', baseline, job: { kind: 'baseline', state: 'done', at: new Date().toISOString() } }), 5000);
    return { queued: true };
  },
  async uploadAfterPhoto({ base64, mimeType, alignmentScore, source, uploadId }) {
    if (!base64 || base64.length > 500 * 1024) return { error: 'The photo is too large (max 500 KB). Retake it.' };
    // ?upload=slow (a 3G-like 12 s upload) | fail-once (the first attempt loses the network)
    //   | lost-reply (the first attempt attaches the photo but its reply is lost: "Try again" must not
    //     attach it twice, the resolver answers from its uploadId record)
    const uploadMode = params.get('upload');
    uploadAttempts += 1;
    console.info('[mock] uploadAfterPhoto attempt', uploadAttempts, { chars: base64.length, uploadId });
    if (uploadId && uploadsById.has(uploadId)) {
      await delay(400);
      console.info('[mock] uploadAfterPhoto duplicate', uploadId);
      return { ...uploadsById.get(uploadId), uploadId, duplicate: true };
    }
    if (uploadId && uploadsInFlight.has(uploadId)) return { pending: true, uploadId, retryAfterMs: 25000 };
    if (uploadMode === 'fail-once' && uploadAttempts === 1) {
      await delay(1500);
      throw new Error('Network request failed');
    }
    if (uploadId) uploadsInFlight.add(uploadId);
    try {
      await delay(uploadMode === 'slow' ? 12000 : 600);
    } finally {
      if (uploadId) uploadsInFlight.delete(uploadId);
    }
    const id = String(nextId++);
    const img = await new Promise((resolve) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.src = `data:${mimeType};base64,${base64}`;
    });
    uploads.set(id, { dataUrl: img.src, width: img.naturalWidth, height: img.naturalHeight });
    console.info('[mock] uploadAfterPhoto', { id, kb: Math.round((base64.length * 3) / 4 / 1024), alignmentScore });
    Object.assign(sim, {
      status: 'verifying',
      photosAfter: id,
      capture: { attachmentId: id, alignmentScore: alignmentScore ?? null, source: source ?? null, at: new Date().toISOString() },
      job: { kind: 'verify', state: 'queued', at: new Date().toISOString() },
    });
    if (uploadId) uploadsById.set(uploadId, { attachmentId: id, queued: true });
    const kind = alignmentScore != null && alignmentScore < 0.35 ? 'uncertain' : 'pass';
    const v = verdictFor(kind, id);
    v.after.analysedSize = { width: img.naturalWidth, height: img.naturalHeight };
    v.afterRegionBox = null;
    // A new verdict clears the reviewer decision on the previous one (src/jobs/verify.js: review: null).
    simulateStages(v, 10000, () => Object.assign(sim, { status: kind, verdict: v, review: null, job: { kind: 'verify', state: 'done', at: new Date().toISOString() } }));
    if (uploadMode === 'lost-reply' && uploadAttempts === 1) throw new Error('Network request failed');
    return { attachmentId: id, queued: true, ...(uploadId ? { uploadId } : {}) };
  },
  // The sample tour's other stops. &siblings=error fails the lookup (the strip shows without links);
  // &siblings=few answers as a site where only three of the samples exist.
  async sampleSiblings() {
    await delay(250);
    const mode = params.get('siblings');
    if (mode === 'error') return { error: 'Jira took too long to respond.' };
    if (!isSample) return { projectKey: 'FAC', samples: [] };
    const cases = mode === 'few' ? ['live-02', 'live-04', 'live-06'] : SAMPLE_CASES;
    return { projectKey: 'GHST', samples: cases.map((caseId) => ({ caseId, issueKey: sampleKeyOf(caseId) })) };
  },
  async sampleUseAfterPhoto({ base64, mimeType = 'image/jpeg', comment }) {
    if (!isSample) return { error: 'Only the open work items from "Load sample data" have a sample after photo.' };
    if (!base64) return { error: "The photo didn't arrive. Try again." };
    await delay(900);
    const id = String(nextId++);
    const img = await new Promise((resolve) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.src = `data:${mimeType};base64,${base64}`;
    });
    uploads.set(id, { dataUrl: img.src, width: img.naturalWidth, height: img.naturalHeight });
    images[id] = async () => img.src;
    console.info('[mock] sampleUseAfterPhoto', { id, comment });
    Object.assign(sim, { status: 'verifying', photosAfter: id, job: { kind: 'verify', state: 'queued', at: new Date().toISOString() } });
    const v = sampleFailVerdict(id, { width: img.naturalWidth, height: img.naturalHeight });
    simulateStages(v, 10000, () => Object.assign(sim, { status: 'fail', verdict: v, review: null, job: { kind: 'verify', state: 'done', at: new Date().toISOString() } }));
    return { attachmentId: id, uploaded: true, queued: true };
  },
  async requestVerify({ afterAttachmentId } = {}) {
    // Like the resolver: a reviewer's decision on this after photo stands.
    const decidedOn = sim.verdict?.after?.attachmentId;
    if (['override_pass', 'override_fail'].includes(sim.status) && (afterAttachmentId == null || String(afterAttachmentId) === String(decidedOn))) {
      return { error: 'A reviewer already decided on this after photo. Capture a new after photo to verify the fix again.' };
    }
    // already-queued: the other request's check is just finishing, so nothing new starts and nothing changes.
    if (verifyHeld) return { queued: true, alreadyQueued: true };
    Object.assign(sim, { status: 'verifying', job: { kind: 'verify', state: 'queued', at: new Date().toISOString() } });
    const kind = sim.verdict?.verdict || 'pass';
    const v = { ...verdictFor(kind), createdAt: new Date().toISOString() };
    simulateStages(v, 9000, () => Object.assign(sim, { status: kind, verdict: v, review: null, job: { kind: 'verify', state: 'done', at: new Date().toISOString() } }));
    return { queued: true };
  },
  async closeAsVerified() {
    await delay(500);
    // Like the resolver: never close on a pass whose evidence was removed (the Done gate's own sentence).
    if (removedIds.has(String(sim.verdict?.after?.attachmentId))) {
      return {
        ok: false,
        error: 'Ghostline: Done is blocked because the verified after photo was removed from this work item. Open the Ghostline panel to capture a new after photo.',
      };
    }
    return ['pass', 'override_pass'].includes(sim.status)
      ? { ok: true }
      : { ok: false, error: "This fix hasn't been verified yet, so it can't be closed as verified." };
  },
};

// sample-review: press "Use the sample after photo" as soon as the offer is on screen (mock only), so the
// line-up review step has a URL of its own.
if (scenario === 'sample-review' && typeof document !== 'undefined') {
  const started = Date.now();
  const id = setInterval(() => {
    const btn = [...document.querySelectorAll('button')].find((b) => /Use the sample after photo/.test(b.textContent || ''));
    if (btn && !btn.disabled) btn.click();
    if (btn || Date.now() - started > 10000) clearInterval(id);
  }, 100);
}

// already-queued: press "Verify fix again" once, as soon as it is on screen (mock only), so the note the panel
// shows for an `alreadyQueued` answer has a URL of its own.
if (verifyHeld && typeof document !== 'undefined') {
  const started = Date.now();
  const id = setInterval(() => {
    const btn = [...document.querySelectorAll('button')].find((b) => /Verify fix again/.test(b.textContent || ''));
    if (btn && !btn.disabled) btn.click();
    if (btn || Date.now() - started > 10000) clearInterval(id);
  }, 100);
}

export async function invoke(name, payload) {
  await delay(150);
  const fn = handlers[name];
  if (!fn) return { error: `Unknown resolver ${name}` };
  return fn(payload || {});
}

export const view = {
  getContext: async () => ({
    // ?scenario=context, or &ctx=1 with any scenario: the issue-context module (ghostline-status).
    moduleKey: scenario === 'context' || params.get('ctx') ? 'ghostline-status' : 'ghostline-panel',
    // The same work item getState answers for: the sample scenarios are GHST-17 to GHST-24 (&case), not FAC-12.
    extension: { issue: { key: issueKey }, project: { key: isSample ? 'GHST' : 'FAC' } },
  }),
  theme: { enable: async () => {} },
};

export const events = {
  on: async () => ({ unsubscribe() {} }),
};

export const router = {
  open: async (loc) => console.info('[mock] router.open', loc),
  navigate: async (loc) => console.info('[mock] router.navigate', loc),
};

export function showFlag(opts) {
  console.info('[mock] flag', opts);
  return { close: async () => true };
}
