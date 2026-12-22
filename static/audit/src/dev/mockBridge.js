/**
 * Local preview stand-in for @forge/bridge (only bundled by `npm run dev:mock`, never in the Forge build).
 * Simulates the audit resolver contract from docs/INTERNAL_API.md (listProjects, startAudit, getAuditReport,
 * listReviewQueue, submitReview, getCalibration, getImage) with a facilities-maintenance demo dataset over the
 * photographic sample photos (public/sample, the ones "Load sample data" installs):
 * http://localhost:5173/?scenario=done   (empty | running | done | review | stalled)
 *
 *   empty   no audit yet, empty review queue, no calibration decisions (Run audit still works)
 *   running an audit of FAC is in progress and finishes while you watch
 *   done    (default) a finished 180-day audit of FAC, 4 items waiting for review, 14 calibration decisions
 *   review  same data as done, opened on the Review queue tab. Only FAC-187 was closed with a repair comment, so
 *           only its review has the "Matches the comment?" row; the queue opens on FAC-161, which has none
 *   stalled an audit of FAC whose queue consumer died 40% through: started 50 minutes ago, last recorded a work
 *           item 30 minutes ago, so the page says it stalled and "Run audit" starts a new run. &last=10 (minutes
 *           since the last work item): inside the 20 minutes the resolver still counts as active (activeRun), so
 *           the page shows it running and "Run audit" stays off; startAudit answers with the same run.
 *           &last=10&clock=ahead: the browser's clock runs 25 minutes ahead of the server's, so the page calls
 *           the run stalled while startAudit still answers with it: "Run audit" keeps the results and says so
 *   fresh          a brand-new Jira site (one empty project, no audits, no sample data): the getting-started guide;
 *                  "Load sample data" really runs the installer against the mock (creates GHST)
 *   fresh-loaded   the sample data is in GHST, no audit yet (guide on step 2)
 *   fresh-audited  the sample data is in GHST and audited (guide as one line, pointing at the live work items).
 *                  &project=KAN: another project after the sample audit shows its own dashboard with Run audit.
 *                  &project=KAN&guide=open: the guide opened there, its audit step offering "Open the audit of GHST"
 *
 * &truncated=812 (any scenario with a run): the run was capped at the admin's "most work items per audit" and
 *                left out the rest, like src/jobs/audit.js records it (run.truncatedFrom = eligible before the cap).
 *
 * &scan=1000 (any scenario with a run): the search stopped at its limit, so older work items were not looked at.
 * &more=1: more work items wait for review than the queue lists.
 * &queue=some | none: only the first of the audited Needs review items is in the queue, or none is (their work
 * items have a result of their own), so the headline can't say they all need a reviewer.
 *
 * Route (the dashboard gadget's deep link, read through view.createHistory below; scenario/twg stay in the URL):
 *   ?scenario=done&project=FAC&assignee=Northside%20HVAC%20Ltd&status=broken   (status: broken | review | verified |
 *   flagged | reused | came-back | not-checked; tab: review | calibration)
 * Report items carry `evidence` (region boxes in the 1024x768 analysed space of the sample photos) and `resolvedAt`,
 * like the resolver. The GHST sample project (fresh-*) audits the 16 closed sample work items themselves.
 * ?confluence=on shows "Publish to Confluence" (off by default, like the real Jira-only install).
 * &live=checked (fresh-loaded, fresh-audited): a live check already gave a verdict on an open sample (GHST-18, Still
 *   broken), so the guide's "Verify a fix live" is done (sampleStatus liveVerdict, src/store/guide.js). Without it
 *   no live check has finished, so the step is still to do.
 * ?gate=on|off|manual: the Done gate on the sample project (sampleGateStatus / sampleEnableGate / sampleTryDone).
 *   Default: off on a fresh site until "Load sample data" turns it on, on once the sample data is there.
 *   manual: Ghostline cannot add it (a shared workflow), so the guide shows the four clicks and Check again.
 */

const MOCK_TAG = 'ghostline-audit-mock';
const params = new URLSearchParams(window.location.search);
const scenario = ['empty', 'running', 'done', 'review', 'stalled', 'fresh', 'fresh-loaded', 'fresh-audited'].includes(params.get('scenario'))
  ? params.get('scenario')
  : 'done';
/** A brand-new site: only an empty project, until "Load sample data" adds GHST. */
const FRESH = scenario.startsWith('fresh');
const DAY = 86400000;
const NOW = Date.now();
const iso = (msAgo) => new Date(NOW - msAgo).toISOString();
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------------------------------------------ demo data ------------------------------------------------------------------ */

const PROJECTS = [
  { key: 'FAC', name: 'Facilities Maintenance' },
  { key: 'HSE', name: 'Health & Safety Inspections' },
  { key: 'FIT', name: 'Tenant Fit-out' },
];

const NORTHSIDE = 'Northside HVAC Ltd';
const RAPID = 'Rapid Plumbing Co';
const SPARK = 'BrightSpark Electrical';
const PRIYA = 'Priya Raman';
const MARCUS = 'Marcus Doyle';
const ELENA = 'Elena Kowalski';

/** Per kind of sample photo: what the model "saw" for the default reasons, and the defect label for review cards. */
const KINDS = {
  wall: { asset: 'wall, fittings and asset tag', defect: 'crack in wall', fixed: 'The crack has been filled and painted over; no crack line is visible.', broken: 'The crack is still visible along its full length.' },
  ceiling: { asset: 'ceiling tiles and asset tag', defect: 'water stain on ceiling tile', fixed: 'The stained tile has been replaced; no staining remains.', broken: 'The water stain is still on the tile and has spread.' },
  tile: { asset: 'floor tiles, grout lines and asset tag', defect: 'cracked floor tile', fixed: 'The cracked tile has been replaced; the grout lines are continuous and the surface is level.', broken: 'The same crack still runs across the tile.' },
  pipe: { asset: 'pipework, valve and asset tag', defect: 'leak at pipe joint', fixed: 'The joint is dry and the wall and floor below it are clean.', broken: 'Water is still running down the wall below the joint.' },
};

/** The sample photos' size (static/audit/public/sample/<case>/{before,after}.jpg): the analysed space of every box. */
const AW = 1024;
const AH = 768;

/**
 * The photographic sample cases (the ones "Load sample data" installs): what each shows, and where the defect is
 * in its before photo and where that spot is in its after photo (null: not visible, e.g. a dark or wrong-place
 * shot), in the 1024x768 photo space. Estimated by eye from the JPEGs.
 */
const B = (x1, y1, x2, y2) => ({ x1, y1, x2, y2 });
const CASES = {
  'history-01': { kind: 'wall', before: B(430, 290, 700, 620), after: B(445, 270, 715, 600) },
  'history-02': { kind: 'ceiling', before: B(350, 215, 640, 490), after: B(334, 183, 624, 458) },
  'history-03': { kind: 'tile', before: B(430, 130, 655, 350), after: B(190, 180, 420, 410) },
  'history-04': { kind: 'pipe', before: B(260, 270, 600, 725), after: B(250, 300, 590, 757) },
  'history-05': { kind: 'wall', before: B(340, 160, 560, 470), after: B(260, 145, 525, 445) },
  'history-06': { kind: 'ceiling', before: B(380, 115, 850, 590), after: B(370, 90, 950, 768) },
  'history-07': { kind: 'tile', before: B(420, 160, 690, 460), after: null },
  'history-08': { kind: 'wall', before: B(430, 300, 610, 600), after: null },
  'history-09': { kind: 'tile', before: B(370, 260, 700, 620), after: B(370, 260, 700, 620) },
  'history-10': { kind: 'ceiling', before: B(360, 160, 625, 430), after: null },
  'history-11': { kind: 'pipe', before: B(390, 210, 730, 715), after: B(336, 194, 676, 699) },
  'history-12': { kind: 'wall', before: B(410, 180, 550, 540), after: B(470, 170, 630, 550) },
  'history-13': { kind: 'tile', before: B(430, 160, 625, 350), after: B(450, 130, 670, 335) },
  'history-14': { kind: 'ceiling', before: B(355, 210, 610, 460), after: null },
  'history-15': { kind: 'pipe', before: B(360, 210, 670, 740), after: null },
  'history-16': { kind: 'tile', before: B(420, 160, 640, 380), after: B(465, 165, 690, 350) },
  'live-01': { kind: 'ceiling', before: B(430, 210, 655, 430), after: B(450, 215, 665, 515) },
  'live-02': { kind: 'wall', before: B(320, 270, 700, 480), after: B(260, 255, 700, 480) },
  'live-03': { kind: 'pipe', before: B(390, 240, 700, 725), after: B(380, 150, 540, 300) },
  'live-04': { kind: 'tile', before: B(355, 130, 700, 415), after: null },
  'live-05': { kind: 'wall', before: B(300, 200, 690, 450), after: null },
  'live-06': { kind: 'pipe', before: B(200, 290, 600, 730), after: B(360, 170, 560, 560) },
  'live-07': { kind: 'tile', before: B(355, 95, 700, 385), after: B(540, 140, 900, 440) },
  'live-08': { kind: 'ceiling', before: B(225, 210, 495, 460), after: B(225, 210, 495, 460) },
};

/** What the technician wrote when closing each sample case (public/sample/manifest.json `resolutionComment`). */
const COMMENTS = {
  'history-01': 'Raked out the crack, filled with flexible filler, sanded and painted to match.',
  'history-02': 'Cleared the roof drain, replaced the stained ceiling tile.',
  'history-03': 'Removed the broken tile, laid a new one and re-grouted.',
  'history-04': 'Replaced the joint gasket and fitted a new clamp. No more dripping after 30 min.',
  'history-05': 'Crack repaired and painted.',
  'history-06': 'Fixed the condensate line. Ceiling sorted.',
  'history-07': 'Tile replaced.',
  'history-08': 'Filled and painted the crack.',
  'history-09': 'Replaced tile, all good.',
  'history-10': 'Tile swapped, no active leak found.',
  'history-11': 'Repacked the valve gland and cleaned the wall. Dry now.',
  'history-12': 'Re-taped the plasterboard joint, filled and painted.',
  'history-13': 'Tile fixed.',
  'history-14': 'Replaced the ceiling tile after fixing the leak above.',
  'history-15': 'Tightened the coupling and checked for leaks.',
  'history-16': 'Cut out and replaced the chipped tile, grouted and sealed.',
  'live-01': 'Sealed the roof flashing and replaced the stained tile.',
  'live-02': 'Crack filled and painted.',
  'live-03': 'Replaced the leaking joint.',
  'live-04': 'New tile laid.',
  'live-05': 'Repaired crack.',
  'live-06': 'Replaced the joint and gasket with a new coupling.',
  'live-07': 'Removed the cracked tile, laid a new one and grouted.',
  'live-08': 'Tile replaced.',
};

/**
 * Framings (zoom z, anchored at fx/fy of the spare room) so the work items that share a sample photo pair are
 * not pixel-identical: extras `v` picks one for both photos, `afterView` overrides the after photo's.
 */
const VIEWS = [
  null,
  { z: 1.08, fx: 0.15, fy: 0.35 },
  { z: 1.12, fx: 0.85, fy: 0.6 },
  { z: 1.06, fx: 0.5, fy: 0.95 },
  { z: 1.15, fx: 0.4, fy: 0.1 },
];
const REFRAMED = { z: 1.1, fx: 0.25, fy: 0.55 };

/*
 * [number, summary, assignee, verdict, confidence, sample case, extras]
 * extras: v (framing), after: 'before' (the after photo is the before photo, reframed: still broken),
 * afterView, dark / blur (after photo), sameAsBefore, reuseOf, recurrenceOf, partial, samePlace, flags, reasons, note,
 * claim (what the technician wrote; default: the sample case's comment, null: no comment), legacy (a row written
 * before claims were stored: its evidence has no `claim`).
 * Real fix rates by design: Northside 3/9, Rapid 5/8, Marcus 6/8 (one is a reviewer override), BrightSpark 6/8, Elena 6/7, Priya 7/8.
 */
const ROWS = [
  [101, 'Cracked floor tile — Lobby entrance', PRIYA, 'pass', 92, 'live-07', { legacy: true }],
  [104, 'Leaking pipe joint — Plant room, Level 3', RAPID, 'pass', 86, 'history-04'],
  [107, 'Crack in plaster wall — Main entrance', MARCUS, 'pass', 86, 'history-12'],
  [109, 'Water stain on ceiling tile — Meeting room 4.12', NORTHSIDE, 'pass', 77, 'live-01'],
  [111, 'Chipped floor tile — Ground floor café', ELENA, 'pass', 90, 'history-16'],
  [112, 'Crack by light switch — Car park B2', SPARK, 'pass', 90, 'history-12', { v: 1 }],
  [115, 'Crack in stairwell wall — Stairwell B, Level 3', PRIYA, 'pass', 89, 'history-01', { v: 1 }],
  [118, 'Water stain on ceiling tile — Plant room, Level 5', NORTHSIDE, 'pass', 89, 'history-02'],
  [120, 'Water stain on ceiling — Basement store', MARCUS, 'pass', 82, 'live-01', { v: 1 }],
  [122, 'Dripping heating valve — Car park B1', NORTHSIDE, 'pass', 83, 'history-11'],
  [124, 'Crack in wall by socket — Meeting room 2.01', ELENA, 'pass', 92, 'history-01', { v: 2 }],
  [126, 'Broken floor tile — Gym showers', RAPID, 'pass', 87, 'history-03'],
  [129, 'Crack in plaster — Meeting room 3.04', MARCUS, 'pass', 93, 'history-12', { v: 2 }],
  [131, 'Leaking pipe joint — Plant room, Level 3', RAPID, 'fail', 81, 'live-06', {
    after: 'before',
    claim: 'Clamp fitted on the joint. Leak stopped.',
    recurrenceOf: ['FAC-104'],
    reasons: ['Same chilled water pipe and asset tag CHW-PR-112 as FAC-104, photographed from the same spot.', 'Water is still running down the wall below the clamp and pooling on the floor.', 'The resolution comment says "clamp fitted", but the leak is clearly still there.'],
  }],
  [134, 'Cracked floor tile — Corridor, Level 4 west', PRIYA, 'pass', 87, 'live-07', { v: 1 }],
  [137, 'Leaking valve — Ladies riser, Level 2', RAPID, 'pass', 91, 'history-11', { v: 1 }],
  [140, 'Crack around double socket — Stairwell C, Level 4', SPARK, 'pass', 92, 'history-01'],
  [143, 'Stained ceiling tile — Server room, Level 1', NORTHSIDE, 'fail', 99, 'live-08', {
    sameAsBefore: true,
    flags: [{ code: 'after_identical_to_before', hard: true, detail: 'The after photo is the same picture as the before photo.' }],
    reasons: ['The "after" photo is the same file as the "before" photo.', 'Stopped before the visual check: a photo check failed.'],
  }],
  [145, 'Cracked floor tile — Lift lobby, Level 3', SPARK, 'pass', 94, 'live-07', { v: 2 }],
  [147, 'Crack in wall — Car park B2, pillar 14', ELENA, 'pass', 81, 'history-01', { v: 3 }],
  [149, 'Chipped floor tile — Gents, Level 4', MARCUS, 'pass', 96, 'history-16', { v: 1 }],
  [152, 'Water stain on ceiling — Open office, Level 2 east', NORTHSIDE, 'fail', 97, 'history-14', {
    reuseOf: 118,
    flags: [{ code: 'after_reused_from_other_issue', hard: true, detail: 'The after photo is already attached to FAC-118.' }],
    reasons: ['The "after" photo is the same image as the after photo on FAC-118 (Plant room, Level 5).', 'Stopped before the visual check: a photo check failed.'],
  }],
  [155, 'Crack in wall — Car park entrance ramp', PRIYA, 'pass', 95, 'history-12', { v: 3 }],
  [158, 'Dripping pipe joint — Café plant cupboard', RAPID, 'pass', 93, 'history-04', { v: 1 }],
  [161, 'Crack in plaster by electrical cupboard — Corridor, Level 6', NORTHSIDE, 'uncertain', 52, 'live-05', {
    flags: [{ code: 'low_alignment', hard: false, detail: 'The camera photo lined up with the ghost of the before photo at 28%, below the 35% needed, so it may show a different view.' }],
    reasons: ['The after photo is blurred, tilted and framed far to the left of the crack.', 'Only the cupboard sign and the door frame are visible, so the repair cannot be checked.'],
  }],
  [163, 'Water stain on ceiling — Shower room, Level 2', MARCUS, 'override_fail', 57, 'live-01', {
    v: 3,
    after: 'before',
    afterView: REFRAMED,
    blur: true,
    reasons: ['The stained tile looks cleaned, but a faint ring may still be visible at its edge.', 'The photo is too soft to rule out the stain coming back.'],
    note: 'Checked on site: the stain is coming back. The leak above was never fixed, only the tile cleaned.',
  }],
  [166, 'Crack around double socket — Kitchen 1, Level 1', SPARK, 'pass', 85, 'history-01', { v: 4, reasons: ['Same wall, double socket and asset tag as in the before photo.', 'The crack running down from the socket has been filled and painted over.'] }],
  [169, 'Stained ceiling tile — Boardroom, Level 6', ELENA, 'pass', 87, 'history-02', { v: 1 }],
  [171, 'Broken floor tile — Accessible WC, Level 1', RAPID, 'fail', 95, 'live-04', {
    reuseOf: 126,
    flags: [{ code: 'after_reused_from_other_issue', hard: true, detail: 'The after photo is already attached to FAC-126.' }],
    reasons: ['The "after" photo is the same image as the after photo on FAC-126 (Gym showers).', 'Stopped before the visual check: a photo check failed.'],
  }],
  [176, 'Water stain spreading on ceiling — Meeting room 4.12', NORTHSIDE, 'fail', 84, 'history-06', {
    recurrenceOf: ['FAC-109'],
    flags: [{ code: 'no_exif', hard: false, detail: "The after photo has no capture time or location, so Ghostline can't date it. Screenshots, edited photos and some uploads lose this." }],
    reasons: ['Same ceiling tiles in Meeting room 4.12; the asset tag and the smoke detector match.', 'The stain is larger than in the before photo and still spreading across the tiles.', 'This ceiling was reported and closed as fixed in FAC-109, so the leak came back.'],
  }],
  [181, 'Cracked floor tile — Stairwell A, ground floor', PRIYA, 'fail', 78, 'history-13', {
    claim:
      'Cleaned the tile and the grout around it, filled the hairline crack with clear epoxy and polished it back flush with the floor. Checked it again the next morning: no movement, no trip hazard. Closing this one, raise a new ticket if it opens up again.',
    reasons: ['Same floor tiles, drain grille and asset tag as in the before photo.', 'The crack is still visible in the same tile; it has been cleaned, not replaced.'],
  }],
  [184, 'Water stain on ceiling tile — Library, Level 2', MARCUS, 'uncertain', 49, 'history-10', {
    flags: [{ code: 'low_alignment', hard: false, detail: 'The camera photo lined up with the ghost of the before photo at 33%, below the 35% needed, so it may show a different view.' }],
    reasons: ['The after photo is underexposed and blurred; the ceiling tile cannot be inspected.', 'Can\'t tell if the tile was replaced or just cleaned.'],
  }],
  [187, 'Dripping pipe joint — Plant room, Level 3', RAPID, 'uncertain', 58, 'live-06', {
    v: 1,
    recurrenceOf: ['FAC-131'],
    partial: true,
    reasons: ['Same chilled water pipe as FAC-104 and FAC-131 (asset tag CHW-PR-112).', 'The joint has a new coupling, but the wall below it is still marked; it may be an old stain or a slow drip.'],
  }],
  [190, 'Leak at cold water pipe coupling — Bike store', SPARK, 'uncertain', 56, 'history-15', {
    claim: null,
    flags: [{ code: 'gps_mismatch', hard: false, detail: 'The after photo was taken 310 m from the before photo. Ghostline allows up to 75 m.' }],
    reasons: ['The after photo is dark and taken at a steep angle; the coupling is out of frame.', 'GPS puts the after photo 310 m from the before photo.'],
  }],
  [192, 'Cracked floor tile — Lift lobby, Level 1', ELENA, 'fail', 86, 'history-09', {
    after: 'before',
    afterView: REFRAMED,
    reasons: ['Same lobby floor; the tile joints and the asset tag line up.', 'The crack and the broken corner are still there in the same tile; it has not been replaced.'],
  }],
  [195, 'Stained ceiling tile — Mail room', PRIYA, 'pass', 90, 'live-01', { v: 2 }],
  [198, 'Water stain on ceiling tile — Reception', NORTHSIDE, 'fail', 96, 'history-10', {
    v: 1,
    reuseOf: 118,
    flags: [{ code: 'after_reused_from_other_issue', hard: true, detail: 'The after photo is already attached to FAC-118. It also looks like photos on FAC-152.' }],
    reasons: ['The "after" photo is the same image used to close FAC-118 and FAC-152.', 'Stopped before the visual check: a photo check failed.'],
  }],
  [202, 'Chipped floor tile — Open office kitchenette, Level 3', MARCUS, 'override_pass', 63, 'history-16', {
    v: 3,
    dark: true,
    reasons: ['Same floor area, but the after photo is dim.', 'The tile looks replaced, but it is hard to be sure.'],
    note: 'Walked the floor myself, the new tile is bedded and level.',
  }],
  [205, 'Crack by light switch — Car park B2, bay 40', SPARK, 'pass', 91, 'history-12', { v: 4 }],
  [207, 'Stained ceiling tile — Corridor, Level 5', SPARK, 'pass', 88, 'history-02', { v: 2 }],
  [211, 'Dripping heating valve — Plant room, Level 5', ELENA, 'pass', 80, 'history-11', { v: 2 }],
  [214, 'Crack by lift call button — Stairwell A, Level 2', SPARK, 'fail', 98, 'history-08', {
    reuseOf: 140,
    flags: [
      { code: 'after_reused_from_other_issue', hard: true, detail: 'The after photo is already attached to FAC-140.' },
      { code: 'after_captured_before_ticket', hard: true, detail: 'The after photo was taken 41 days before this work item was reported.' },
    ],
    reasons: ['The "after" photo was taken 41 days before this ticket existed and is the photo used to close FAC-140.', 'Stopped before the visual check: a photo check failed.'],
  }],
  [219, 'Stained ceiling tile — Reception', PRIYA, 'pass', 84, 'history-02', { v: 3 }],
  [223, 'Dripping pipe joint — Basement riser', RAPID, 'pass', 80, 'history-04', { v: 2 }],
  [229, 'Leak on condensate pipe above AHU-2 — Roof plant', NORTHSIDE, 'uncertain', 61, 'live-03', {
    flags: [
      { code: 'gps_mismatch', hard: false, detail: 'The after photo was taken 1.2 km from the before photo. Ghostline allows up to 75 m.' },
      { code: 'no_exif', hard: false, detail: "The after photo has no capture time or location, so Ghostline can't date it. Screenshots, edited photos and some uploads lose this." },
    ],
    reasons: ['The joint in the after photo looks dry, but the after photo has no capture time.', 'The asset tag in the after photo reads AHU-6-CND, not AHU-2-CND, and GPS puts it 1.2 km away. It may be another unit.'],
  }],
  [232, 'Cracked floor tile — Corridor, Level 1', MARCUS, 'pass', 85, 'history-03', { v: 1 }],
  [236, 'Chipped floor tile — Car park B2 lobby', SPARK, 'pass', 91, 'history-16', { v: 2 }],
  [241, 'Cracked floor tile — Café servery', PRIYA, 'pass', 91, 'history-03', { v: 2 }],
  [244, 'Leaking heating valve — Reception', ELENA, 'pass', 84, 'history-11', { v: 3 }],
];

/*
 * The 16 closed sample work items as "Load sample data" creates them (GHST-1..16, history-01..16; "closed by" is
 * the contractor label src/pipeline/contractor.js puts on them), with the verdicts the real check gives them.
 */
const BRIGHTLINE = 'Brightline Facilities';
const NORTHSIDE_SAMPLE = 'Northside HVAC Ltd';
const APEX = 'Apex Building Services';
const SAMPLE_ROWS = [
  [1, 'Crack in plaster wall behind reception desk', BRIGHTLINE, 'pass', 90, 'history-01'],
  [2, 'Water stain on ceiling tile in meeting room 2.14', BRIGHTLINE, 'pass', 91, 'history-02'],
  [3, 'Broken floor tile at loading dock entrance', BRIGHTLINE, 'pass', 89, 'history-03'],
  [4, 'Leaking joint on chilled water pipe, plant room', NORTHSIDE_SAMPLE, 'pass', 87, 'history-04'],
  [5, 'Crack above fire door in stairwell C', NORTHSIDE_SAMPLE, 'fail', 88, 'history-05', {
    reasons: ['Same fire door frame and asset tag WAL-3-077.', 'The crack above the door frame is still there at full length; it was painted over, not filled.'],
  }],
  [6, 'Damp patch on ceiling in corridor outside lab 4', NORTHSIDE_SAMPLE, 'fail', 90, 'history-06', {
    reasons: ['Same ceiling tiles, smoke detector and asset tag CLG-1-140.', 'The stain is larger than in the before photo; the leak has not been fixed.'],
  }],
  [7, 'Cracked tile in staff kitchen near sink', BRIGHTLINE, 'fail', 84, 'history-07', {
    samePlace: 'no',
    reasons: ['The after photo shows a different spot: the asset tag reads FLR-2-212, not FLR-2-208.', 'The cracked tile from the before photo is not in the after photo.'],
  }],
  [8, 'Wall crack next to lift lobby call button', APEX, 'fail', 97, 'history-08', {
    reuseOf: 1,
    flags: [{ code: 'after_reused_from_other_issue', hard: true, detail: 'The after photo is already attached to GHST-1.' }],
    reasons: ['The "after" photo is the same image as the after photo on GHST-1 (reception).', 'Stopped before the visual check: a photo check failed.'],
  }],
  [9, 'Broken tile at main entrance mat well', APEX, 'fail', 99, 'history-09', {
    sameAsBefore: true,
    flags: [{ code: 'after_identical_to_before', hard: true, detail: 'The after photo is the same picture as the before photo.' }],
    reasons: ['The "after" photo is the same file as the "before" photo.', 'Stopped before the visual check: a photo check failed.'],
  }],
  [10, 'Stained ceiling tile above server room door', BRIGHTLINE, 'uncertain', 52, 'history-10', {
    reasons: ['The after photo is underexposed and blurred; the ceiling tile cannot be inspected.', 'Can\'t tell if the stained tile was swapped.'],
  }],
  [11, 'Drip from heating flow pipe valve, basement', APEX, 'pass', 86, 'history-11'],
  [12, 'Crack in corridor wall by printer bay', APEX, 'pass', 90, 'history-12'],
  [13, 'Cracked tile in washroom W3', NORTHSIDE_SAMPLE, 'fail', 85, 'history-13', {
    reasons: ['Same washroom floor, drain grille and asset tag FLR-3-W03.', 'The crack is still visible in the same tile; it was not replaced.'],
  }],
  [14, 'Water stain on ceiling in open office zone D', NORTHSIDE_SAMPLE, 'fail', 96, 'history-14', {
    reuseOf: 2,
    flags: [{ code: 'after_reused_from_other_issue', hard: true, detail: 'The after photo is already attached to GHST-2.' }],
    reasons: ['The "after" photo is the same image as the after photo on GHST-2 (meeting room 2.14).', 'Stopped before the visual check: a photo check failed.'],
  }],
  [15, 'Leak at domestic cold water pipe coupling', NORTHSIDE_SAMPLE, 'uncertain', 55, 'history-15', {
    reasons: ['The after photo is dark and taken at a steep angle; only the pipe label is readable.', 'The coupling is out of frame, so the repair cannot be checked.'],
  }],
  [16, 'Chipped tile in canteen serving area', APEX, 'pass', 92, 'history-16'],
].map((r) => [...r.slice(0, 6), { daysAgo: 0, ...(r[6] || {}) }]);

const REVIEW_QUEUE_KEYS = ['FAC-161', 'FAC-187', 'FAC-190', 'FAC-229'];
const SKIPPED_IN_WINDOW = 9; // closed tickets without a usable before + after photo pair

const MINN = ROWS[0][0];
const MAXN = ROWS[ROWS.length - 1][0];
const closedDaysAgo = (n) => Math.round(178 - ((n - MINN) / (MAXN - MINN)) * 176);

/** Attachment registry: id -> which sample photo, framed how. Before = n*10+1, after = n*10+2 (reused afters point at the source). */
const ATTACHMENTS = new Map();
const beforeIdOf = (n) => String(10000 + n * 10 + 1);
const afterIdOf = (n) => String(10000 + n * 10 + 2);

const beforeSpecOf = ([, , , , , caseId, x = {}]) => ({ case: caseId, side: 'before', view: VIEWS[x.v || 0] });
/** The row's own after photo: its case's after photo, or (after: 'before') its before photo reframed. */
const ownAfterSpecOf = ([, , , , , caseId, x = {}]) => ({
  case: caseId,
  side: x.after === 'before' ? 'before' : 'after',
  view: x.afterView || VIEWS[x.v || 0],
  dark: Boolean(x.dark),
  blur: Boolean(x.blur),
});

function buildItems(projectKey, rows = ROWS) {
  const rowsByNum = new Map(rows.map((r) => [r[0], r]));
  return rows.map((row) => {
    const [n, summary, assignee, verdict, confidence, caseId, x = {}] = row;
    const beforeId = beforeIdOf(n);
    const afterId = afterIdOf(n);
    const beforeSpec = beforeSpecOf(row);
    ATTACHMENTS.set(beforeId, beforeSpec);
    const afterSpec = x.sameAsBefore ? beforeSpec : x.reuseOf ? ownAfterSpecOf(rowsByNum.get(x.reuseOf)) : ownAfterSpecOf(row);
    ATTACHMENTS.set(afterId, afterSpec);
    const s = KINDS[CASES[caseId].kind];
    const v = verdict.replace('override_', '');
    const daysAgo = x.daysAgo ?? closedDaysAgo(n);
    const reasons =
      x.reasons ||
      (v === 'pass'
        ? [`Same ${s.asset} as in the before photo, from nearly the same angle.`, s.fixed]
        : [`Same ${s.asset} as in the before photo.`, s.broken]);
    return {
      issueKey: `${projectKey}-${n}`,
      n,
      daysAgo,
      summary,
      assignee: { displayName: assignee, accountId: `mock-${assignee.toLowerCase().replace(/\W+/g, '-')}` },
      verdict,
      confidence,
      flags: x.flags || [],
      reasons,
      beforeId,
      afterId,
      recurrenceOf: (x.recurrenceOf || []).map((k) => k.replace('FAC-', `${projectKey}-`)),
      reuseOf: x.reuseOf ? `${projectKey}-${x.reuseOf}` : null,
      defectLabel: s.defect,
      closedAt: iso(daysAgo * DAY + ((n * 37) % 600) * 60000),
      evidence: mockEvidence({ verdict: v, x, beforeSpec, afterSpec, defect: s.defect, beforeId, afterId, daysAgo, claim: 'claim' in x ? x.claim : COMMENTS[caseId] ?? null }),
    };
  });
}

/** The source rectangle a framing crops from the 1024x768 photo (drawn back at 1024x768). */
function viewRect(view) {
  if (!view) return { x: 0, y: 0, w: AW, h: AH };
  const w = AW / view.z;
  const h = AH / view.z;
  return { x: (AW - w) * view.fx, y: (AH - h) * view.fy, w, h };
}

/** A box in the photo's 1024x768 space as it lands in the framed image, clamped; null when it falls outside. */
function viewBox(b, view) {
  if (!b) return null;
  const r = viewRect(view);
  const k = AW / r.w;
  const fx = (v) => Math.round(Math.max(0, Math.min(AW, (v - r.x) * k)));
  const fy = (v) => Math.round(Math.max(0, Math.min(AH, (v - r.y) * k)));
  const out = { x1: fx(b.x1), y1: fy(b.y1), x2: fx(b.x2), y2: fy(b.y2) };
  return out.x2 - out.x1 > 8 && out.y2 - out.y1 > 8 ? out : null;
}

/** Where the reported defect is in a photo spec (null when the photo does not show that spot). */
const defectIn = (spec) => viewBox(CASES[spec.case]?.[spec.side] ?? null, spec.view);

/** Shrinks a box around its center (a partial fix leaves a smaller problem). */
function shrink(b, f) {
  const cx = (b.x1 + b.x2) / 2;
  const cy = (b.y1 + b.y2) / 2;
  const hw = ((b.x2 - b.x1) * f) / 2;
  const hh = ((b.y2 - b.y1) * f) / 2;
  return { x1: Math.round(cx - hw), y1: Math.round(cy - hh), x2: Math.round(cx + hw), y2: Math.round(cy + hh) };
}

/**
 * AuditItemEvidence like the resolver's (docs/INTERNAL_API.md). A hard photo check stops the run before the visual
 * check, so those items have the reported box but no after boxes (the wall then frames the whole photo).
 */
function mockEvidence({ verdict, x, beforeSpec, afterSpec, defect, beforeId, afterId, daysAgo, claim = null }) {
  const size = { width: AW, height: AH };
  const stopped = (x.flags || []).some((f) => f.hard);
  const inAfter = stopped ? null : defectIn(afterSpec);
  const answers = stopped
    ? { samePlace: null, defectResolved: null, claimSupported: null }
    : {
        samePlace: x.samePlace || ((x.flags || []).some((f) => ['gps_mismatch', 'low_alignment'].includes(f.code)) ? 'uncertain' : 'yes'),
        defectResolved: verdict === 'pass' ? 'yes' : verdict === 'fail' ? 'no' : 'uncertain',
        // Like analyze.js: the claim check only runs when there is a comment.
        claimSupported: claim ? (verdict === 'pass' ? 'yes' : verdict === 'fail' ? 'no' : 'uncertain') : null,
      };
  return {
    v: 1,
    answers,
    confidences: { samePlace: null, defectResolved: null, claimSupported: null },
    defectLabel: defect,
    ...(x.legacy ? {} : { claim }),
    before: { attachmentId: beforeId, analysedSize: size, defectBox: defectIn(beforeSpec) },
    after: {
      attachmentId: afterId,
      analysedSize: size,
      afterRegionBox: inAfter,
      remainingDefectBox: inAfter && verdict === 'fail' ? shrink(inAfter, 0.92) : inAfter && x.partial ? shrink(inAfter, 0.5) : null,
    },
    reasons: [],
    flags: x.flags || [],
    model: 'mock',
    verdictAt: iso(daysAgo * DAY - 3600000),
  };
}

/** Re-derive the summary block (stillBrokenRate, byAssignee, reusedClusters, recurrences) from a set of items. */
function summarize(items) {
  const keys = new Set(items.map((i) => i.issueKey));
  const norm = (v) => String(v).replace('override_', '');
  const audited = items.filter((i) => ['pass', 'fail', 'uncertain'].includes(norm(i.verdict)));
  const fails = audited.filter((i) => norm(i.verdict) === 'fail').length;
  const by = new Map();
  for (const i of audited) {
    const row = by.get(i.assignee.displayName) || { name: i.assignee.displayName, total: 0, fail: 0, uncertain: 0, pass: 0 };
    row.total += 1;
    row[norm(i.verdict)] += 1;
    by.set(row.name, row);
  }
  const clusters = new Map();
  for (const i of items) {
    if (!i.reuseOf || !keys.has(i.reuseOf)) continue;
    if (!clusters.has(i.reuseOf)) clusters.set(i.reuseOf, [i.reuseOf]);
    clusters.get(i.reuseOf).push(i.issueKey);
  }
  const recurrences = [];
  for (const i of items) for (const of of i.recurrenceOf) if (keys.has(of)) recurrences.push({ issueKey: i.issueKey, of });
  // Like the resolver: the recurrence sweep links an OPEN work item (not an audit item) to a closed one,
  // with an `issue` stub (summary, photo ids, status) so the page can still draw and open it.
  const failed = items.find((i) => norm(i.verdict) === 'fail' && i.afterId);
  if (failed) {
    const openKey = `${failed.issueKey.split('-')[0]}-${900 + (Number(failed.issueKey.split('-')[1]) || 0)}`;
    recurrences.push({
      issueKey: openKey,
      of: failed.issueKey,
      distance: 3,
      source: 'sweep',
      issue: { issueKey: openKey, summary: `Reported again: ${failed.summary}`, beforeId: failed.afterId, afterId: null, status: 'baselined', open: true },
    });
  }
  return {
    stillBrokenRate: audited.length ? fails / audited.length : null,
    byAssignee: [...by.values()],
    reusedClusters: [...clusters.values()],
    recurrences,
  };
}

function toWire(i, keys) {
  return {
    issueKey: i.issueKey,
    summary: i.summary,
    assignee: i.assignee,
    verdict: i.verdict,
    confidence: i.confidence,
    flags: i.flags,
    reasons: i.reasons,
    beforeId: i.beforeId,
    afterId: i.afterId,
    recurrenceOf: i.recurrenceOf.filter((k) => keys.has(k)),
    evidence: i.evidence,
    claim: i.evidence?.claim ?? null,
    resolvedAt: i.closedAt,
  };
}

/* ------------------------------------------------------------------ simulated server state ------------------------------------------------------------------ */

const datasets = new Map(PROJECTS.map((p) => [p.key, buildItems(p.key)]));
/** projectKey -> { run, items (snapshot at start), durationMs, queuedMs, startMs } */
const runs = new Map();
let runSeq = 40;

function newRun(projectKey, days, { startMs = Date.now(), durationMs = 8000, queuedMs = 1200 } = {}) {
  const items = datasets.get(projectKey).filter((i) => i.daysAgo <= days);
  const windowShare = Math.min(1, days / 180);
  const sim = {
    id: `audit-${projectKey.toLowerCase()}-${++runSeq}`,
    projectKey,
    days,
    // batches finish out of order in the real queue; a fixed interleave keeps partial results representative
    items: [...items].sort((a, b) => ((a.n * 37) % 101) - ((b.n * 37) % 101)),
    total: items.length + Math.round(SKIPPED_IN_WINDOW * windowShare),
    startMs,
    durationMs,
    queuedMs,
  };
  runs.set(projectKey, sim);
  return sim;
}

/** Where a simulated run is now: its state and how many items it has checked. */
function progress(sim) {
  const elapsed = Date.now() - sim.startMs;
  const eligible = sim.items.length;
  if (sim.stalledAt != null) return { state: 'running', processed: sim.stalledAt }; // its consumer died: it never finishes
  if (elapsed < sim.queuedMs) return { state: 'queued', processed: 0 };
  if (elapsed < sim.queuedMs + sim.durationMs) return { state: 'running', processed: Math.floor(((elapsed - sim.queuedMs) / sim.durationMs) * eligible) };
  return { state: 'done', processed: eligible };
}

function snapshot(sim) {
  const eligible = sim.items.length;
  const skipped = sim.total - eligible;
  const { state, processed } = progress(sim);
  const done = sim.items.slice(0, processed);
  const keys = new Set(done.map((i) => i.issueKey));
  const counts = { pass: 0, fail: 0, uncertain: 0, skipped: state === 'done' ? skipped : Math.round((skipped * processed) / Math.max(1, eligible)) };
  for (const i of done) counts[String(i.verdict).replace('override_', '')] += 1;
  const summary = summarize(done);
  const run = {
    id: sim.id,
    projectKey: sim.projectKey,
    days: sim.days,
    state,
    total: state === 'queued' ? 0 : sim.total,
    eligible: state === 'queued' ? 0 : eligible,
    processed,
    counts,
    reusedPhotos: done.filter((i) => i.reuseOf || i.flags.some((f) => f.code === 'after_identical_to_before')).length,
    recurrences: summary.recurrences.length,
    startedAt: new Date(sim.startMs).toISOString(),
    finishedAt: state === 'done' ? new Date(sim.startMs + sim.queuedMs + sim.durationMs).toISOString() : null,
    // Like the resolver: a long running run says when it last recorded a work item (&clock=ahead: as a browser
    // whose clock runs 25 minutes ahead reads it).
    ...(sim.lastItemMs ? { lastItemAt: new Date(sim.lastItemMs - (params.get('clock') === 'ahead' ? 25 * 60000 : 0)).toISOString() } : {}),
    ...(state !== 'queued' && Number(params.get('truncated')) > eligible ? { truncatedFrom: Number(params.get('truncated')) } : {}),
    ...(state !== 'queued' && Number(params.get('scan')) > 0 ? { scanLimit: Number(params.get('scan')) } : {}),
  };
  return { run, items: done.map((i) => toWire(i, keys)), summary };
}

const reviewQueue = new Map(); // issueKey -> item
const decisions = [];

if (scenario === 'done' || scenario === 'review') {
  newRun('FAC', 180, { startMs: NOW - 2 * 3600000 - 9 * 60000, durationMs: 9 * 60000 });
}
if (scenario === 'running') {
  // ~25% through a 20 s run so the progress state is visible for a while
  newRun('FAC', 180, { startMs: NOW - 6000, durationMs: 20000, queuedMs: 1000 });
}
if (scenario === 'stalled') {
  const sim = newRun('FAC', 180, { startMs: NOW - 50 * 60000 });
  sim.stalledAt = Math.floor(sim.items.length * 0.4);
  sim.lastItemMs = NOW - (Number(params.get('last')) || 30) * 60000;
}
if (scenario !== 'empty' && !FRESH) {
  for (const k of REVIEW_QUEUE_KEYS) reviewQueue.set(k, datasets.get('FAC').find((i) => i.issueKey === k));
  seedDecisions();
}

function seedDecisions() {
  // 14 decisions: 10 agree with the model (approve a pass / reject a fail), 4 were on uncertain verdicts.
  const D = [
    ['FAC-202', 'uncertain', 63, 'approve', 'Walked the floor myself, the new tile is bedded and level.', 'cracked floor tile', 2],
    ['FAC-163', 'uncertain', 57, 'reject', 'Checked on site: the stain is coming back. The leak above was never fixed, only the tile cleaned.', 'water stain on ceiling tile', 5],
    ['FAC-198', 'fail', 96, 'reject', 'Same photo as FAC-118. Raised with Northside account manager.', 'water stain on ceiling tile', 8],
    ['FAC-192', 'fail', 86, 'reject', 'Crack still there. Tile to be replaced.', 'cracked floor tile', 11],
    ['FAC-176', 'fail', 84, 'reject', 'Still dripping onto the meeting table. Third visit for this ceiling.', 'water stain on ceiling tile', 15],
    ['FAC-166', 'pass', 85, 'approve', '', 'crack in wall', 19],
    ['FAC-158', 'pass', 93, 'approve', 'Joint remade, dry on the Monday walk-round.', 'leak at pipe joint', 26],
    ['FAC-155', 'uncertain', 61, 'approve', 'Crack filled and painted. Photo just had glare.', 'crack in wall', 33],
    ['FAC-152', 'fail', 97, 'reject', 'Reused photo, the stain was still there when I checked.', 'water stain on ceiling tile', 40],
    ['FAC-149', 'pass', 96, 'approve', '', 'chipped floor tile', 47],
    ['FAC-143', 'fail', 99, 'reject', 'After photo is literally the before photo.', 'stained ceiling tile', 52],
    ['FAC-137', 'uncertain', 59, 'approve', 'Valve repacked, confirmed dry on the Monday walk-round.', 'leak at pipe joint', 61],
    ['FAC-131', 'fail', 81, 'reject', 'Joint still leaking, re-raised as a new ticket.', 'leak at pipe joint', 70],
    ['FAC-129', 'pass', 93, 'approve', '', 'crack in wall', 84],
  ];
  for (const [issueKey, modelVerdict, modelConfidence, decision, note, defectLabel, daysAgo] of D) {
    decisions.push({ issueKey, projectKey: 'FAC', modelVerdict, modelConfidence, decision, note, defectLabel, reviewerAccountId: 'mock-facilities-manager', at: iso(daysAgo * DAY + 3 * 3600000) });
  }
}

function calibration(projectKey) {
  const list = decisions.filter((d) => d.projectKey === projectKey).sort((a, b) => (a.at < b.at ? 1 : -1));
  const total = list.length;
  const agree = list.filter((d) => (d.decision === 'approve' && d.modelVerdict === 'pass') || (d.decision === 'reject' && d.modelVerdict === 'fail')).length;
  const agreementRate = total ? agree / total : null;
  const threshold = total < 3 ? 70 : Math.round(Math.max(55, Math.min(90, 70 + (0.8 - agreementRate) * 50)) * 10) / 10;
  // Like the resolver: the admin PASS minimum the threshold starts from, whether decisions move it yet,
  // and the last admin reset (decisions before it no longer count and are not listed).
  return { threshold, agreementRate, total, passMinConfidence: 70, calibrated: total >= 3, resetAt: null, recent: list };
}

/* ------------------------------------------------------------- teamwork graph -------------------------------------------------------------- */

// Teamwork Graph strip (src/graph/backfill.js): ?twg=connected (default) | off | error
const confluenceScenario = params.get('confluence') === 'on' ? 'on' : 'off';
const twgScenario = ['connected', 'off', 'error'].includes(params.get('twg')) ? params.get('twg') : 'connected';
const TWG_BACKLOG = { FAC: 236, HSE: 41, FIT: 0 };
const twgPublished = { FAC: 100 };
const twg = {
  connected: twgScenario !== 'off',
  connectionName: 'Ghostline proof-of-fix evidence',
  connectedAt: iso(3 * DAY),
  lastPublishedAt: iso(2 * 3600000),
  lastIssueKey: 'FAC-131',
  lastError: twgScenario === 'error' ? 'FAC-140: atlassian:document rejected: url must be a valid https URL' : null,
  lastErrorAt: twgScenario === 'error' ? iso(20 * 60000) : null,
  lastBackfill: { at: iso(2 * 3600000), projectKey: 'FAC', total: 100, published: 100, failed: 0, restricted: 2, truncated: true },
};

/* ------------------------------------------------------------------ resolvers ------------------------------------------------------------------ */

/* ---------------------------------------------- "Load sample data" (src/resolvers/sampleData.js) ---------------------------------------------- */

/** projectKey -> Map(caseId -> {issueKey, caseId, summary, kind, attachments[], comments, done}) */
const sampleProjects = new Map();
let sampleSeq = 0;
/** projectKey -> the newest verdict a live check gave there {issueKey, verdict, at} (src/store/guide.js). */
const liveVerdicts = new Map();

function sampleSummary(it) {
  const lower = it.attachments.map((n) => n.toLowerCase());
  return {
    issueKey: it.issueKey,
    caseId: it.caseId,
    summary: it.summary,
    status: it.done ? 'Done' : 'To Do',
    done: it.done,
    exempt: false,
    attachments: [...it.attachments],
    hasBefore: lower.some((n) => n.startsWith('before')),
    hasAfter: lower.some((n) => n.startsWith('after')),
    commentCount: it.comments,
  };
}
const sampleIssue = (issueKey) => {
  for (const m of sampleProjects.values()) for (const it of m.values()) if (it.issueKey === issueKey) return it;
  return null;
};
function addSampleProject(key, name) {
  if (!PROJECTS.some((p) => p.key === key)) PROJECTS.push({ key, name });
  if (!datasets.has(key)) datasets.set(key, buildItems(key, SAMPLE_ROWS));
  if (!sampleProjects.has(key)) sampleProjects.set(key, new Map());
  return sampleProjects.get(key);
}
/** The whole sample set, as the installer leaves it (16 closed with both photos, 8 open with a before photo). */
function seedSample(key) {
  const m = addSampleProject(key, 'Ghostline Sample — Facilities');
  const live = [
    ['live-01', 'Water stain on ceiling above reception sofa'],
    ['live-02', 'Crack in wall next to meeting room 3.02 door'],
    ['live-03', 'Leak on condensate pipe above AHU-2'],
    ['live-04', 'Broken tile at goods-in doorway'],
    ['live-05', 'Crack in plaster by electrical cupboard E2'],
    ['live-06', 'Chilled water pipe leaking again, plant room'],
    ['live-07', 'Cracked tile outside lift 2, ground floor'],
    ['live-08', 'Stained ceiling tile in print room'],
  ];
  for (let i = 1; i <= 16; i++) {
    const caseId = `history-${String(i).padStart(2, '0')}`;
    m.set(caseId, { issueKey: `${key}-${i}`, caseId, summary: `Sample repair ${i}`, kind: 'history', attachments: [`before-${caseId}.jpg`, `after-${caseId}.jpg`], comments: 1, done: true });
  }
  live.forEach(([caseId, summary], i) => {
    m.set(caseId, { issueKey: `${key}-${17 + i}`, caseId, summary, kind: 'live', attachments: [`before-${caseId}.jpg`], comments: 0, done: false });
  });
  sampleSeq = 24;
}
if (FRESH) {
  PROJECTS.splice(0, PROJECTS.length, { key: 'KAN', name: 'My Kanban Project' });
  datasets.set('KAN', []);
  if (scenario !== 'fresh') seedSample('GHST');
  if (scenario === 'fresh-audited') newRun('GHST', 30, { startMs: NOW - 4 * 60000, durationMs: 60000 });
  try {
    // A fresh visit starts on the sample project once it exists, like after a real install.
    if (scenario !== 'fresh') window.localStorage.setItem('ghostline.audit.project', 'GHST');
    else window.localStorage.removeItem('ghostline.audit.project');
    window.localStorage.removeItem('ghostline.audit.guide.hidden');
  } catch {
    /* preview only */
  }
}

/* The Done gate on a sample project (src/resolvers/sampleGate.js). */
const gateParam = ['on', 'off', 'manual'].includes(params.get('gate')) ? params.get('gate') : null;
const sampleGates = new Map(); // projectKey -> true (on) | false
const MANUAL_STEPS = (key) => [
  `Open the workflows of ${key} and select Edit on the workflow.`,
  'Select the transition into Done (for example the arrow named Done).',
  'Under Rules, in Validate details, select Add validate details rule, choose Ghostline proof-of-fix, select Select, then select Add.',
  'Select Update workflow so the change is published.',
];
function gateView(key) {
  const on = sampleGates.get(key) === true;
  const wf = { id: '10120', name: `Software Simplified Workflow for Project ${key}`, on, transitions: [{ id: '31', name: 'Done', gated: on }] };
  const view = { projectKey: key, on, enforced: true, workflows: [wf], path: `/plugins/servlet/project-config/${key}/workflows` };
  if (!on && gateParam === 'manual') {
    view.manual = {
      kind: 'workflow',
      reason: `The workflow ${wf.name} is also used by other projects, so Ghostline won't change it.`,
      steps: MANUAL_STEPS(key),
      path: view.path,
      linkText: `Open the workflows of ${key}`,
    };
  }
  return view;
}
if (FRESH && scenario !== 'fresh' && gateParam !== 'off' && gateParam !== 'manual') sampleGates.set('GHST', true);

const sampleHandlers = {
  async sampleGateStatus({ projectKey }) {
    await delay(500);
    return gateView(String(projectKey || '').toUpperCase());
  },
  async sampleEnableGate({ projectKey }) {
    await delay(1400);
    const key = String(projectKey || '').toUpperCase();
    if (gateParam === 'manual') return { ...gateView(key), added: 0 };
    const added = sampleGates.get(key) ? 0 : 1;
    sampleGates.set(key, true);
    return { ...gateView(key), added };
  },
  async sampleTryDone({ issueKey }) {
    await delay(1800);
    const it = sampleIssue(issueKey);
    if (!it) return { error: `${issueKey} is not a Ghostline sample work item.` };
    const key = issueKey.split('-')[0];
    if (!sampleGates.get(key)) return { attempted: false, blocked: false, gate: false, message: `The Done gate isn't on for ${key} yet, so Jira would not stop this.` };
    const hasAfter = it.attachments.some((n) => /^after/i.test(n));
    const message = hasAfter
      ? "Ghostline: Done is blocked because the after photo doesn't show the fix yet. A crack is still visible across the wall next to the door frame. Open the Ghostline panel to capture a new after photo."
      : 'Ghostline: Done is blocked because no after photo has been verified yet. Open the Ghostline panel to capture an after photo of the repair, or to verify one that is already attached.';
    return { attempted: true, blocked: true, message, status: 'To Do', ms: 1700 };
  },
  async sampleStatus({ projectKey, indexOnly }) {
    const key = String(projectKey || '').toUpperCase();
    if (!PROJECTS.some((p) => p.key === key)) return { projectKey: key, exists: false, project: null, issues: [] };
    const m = sampleProjects.get(key);
    const out = { projectKey: key, exists: true, project: { key }, issues: m ? [...m.values()].map(sampleSummary) : [] };
    return indexOnly ? out : { ...out, liveVerdict: liveVerdicts.get(key) || null };
  },
  async sampleCreateProject({ projectKey = 'GHST', name = 'Ghostline Sample — Facilities' }) {
    await delay(900);
    const key = String(projectKey).toUpperCase();
    const created = !PROJECTS.some((p) => p.key === key);
    addSampleProject(key, name);
    return { project: { key, name, id: '10042', style: 'company-managed' }, created };
  },
  async sampleCreateIssue({ projectKey, caseId, kind, meta }) {
    await delay(120);
    const m = addSampleProject(projectKey, projectKey);
    const hit = m.get(caseId);
    if (hit) return { issueKey: hit.issueKey, created: false, status: sampleSummary(hit) };
    const issueKey = `${projectKey}-${++sampleSeq}`;
    m.set(caseId, { issueKey, caseId, summary: meta?.summary || caseId, kind, attachments: [], comments: 0, done: false });
    return { issueKey, created: true, issueType: 'Task' };
  },
  async sampleAttach({ issueKey, filename }) {
    await delay(150);
    const it = sampleIssue(issueKey);
    if (!it) return { error: `${issueKey} is not a Ghostline sample work item.` };
    if (!it.attachments.includes(filename)) it.attachments.push(filename);
    return { attachment: { id: String(50000 + it.attachments.length), filename }, uploaded: true };
  },
  async sampleComment({ issueKey }) {
    const it = sampleIssue(issueKey);
    if (!it) return { error: `${issueKey} is not a Ghostline sample work item.` };
    it.comments += 1;
    return { commentId: 'c1', added: true, as: 'user' };
  },
  async sampleClose({ issueKey }) {
    await delay(120);
    const it = sampleIssue(issueKey);
    if (!it) return { error: `${issueKey} is not a Ghostline sample work item.` };
    it.done = true;
    return { ok: true };
  },
};

/*
 * "Reset live samples" (src/resolvers/sampleReset.js). A live sample counts as used once it has an after
 * photo; fresh-audited also starts with a demo already run on three of them (one still being checked).
 */
const sampleUsed = new Map(); // issueKey -> {verdict, done, busy}
if (scenario === 'fresh-audited') {
  const m = sampleProjects.get('GHST');
  const mark = (caseId, used) => {
    const it = m?.get(caseId);
    if (it) sampleUsed.set(it.issueKey, used);
  };
  mark('live-01', { verdict: 'pass', done: true });
  mark('live-02', { verdict: 'fail', done: false });
  mark('live-04', { verdict: null, done: false, busy: true });
}
if (FRESH && scenario !== 'fresh' && params.get('live') === 'checked') {
  // The sample after photo was used on live-02 and the live check finished: Still broken.
  const it = sampleProjects.get('GHST')?.get('live-02');
  if (it) {
    if (!it.attachments.includes('after-live-02.jpg')) it.attachments.push('after-live-02.jpg');
    sampleUsed.set(it.issueKey, { verdict: 'fail', done: false });
    liveVerdicts.set('GHST', { issueKey: it.issueKey, verdict: 'fail', at: iso(3 * 60000) });
  }
}
function resetView(it) {
  const u = sampleUsed.get(it.issueKey);
  const afters = it.attachments.filter((n) => !/^before/i.test(n));
  const removes = u ? (afters.length ? afters : [`after-${it.caseId}.jpg`]).concat(u.verdict && u.verdict !== 'uncertain' ? ['ghostline-evidence-1766050000000.png'] : []) : afters;
  return {
    issueKey: it.issueKey,
    caseId: it.caseId,
    summary: it.summary,
    status: u?.done ? 'Done' : 'To Do',
    done: Boolean(u?.done),
    verdict: u?.verdict ?? null,
    used: Boolean(u) || afters.length > 0,
    busy: Boolean(u?.busy),
    removes,
  };
}
Object.assign(sampleHandlers, {
  async sampleResetAllLive({ projectKey, dryRun }) {
    await delay(700);
    const m = sampleProjects.get(String(projectKey || '').toUpperCase());
    const items = m ? [...m.values()].filter((it) => it.kind === 'live').map(resetView) : [];
    if (dryRun) return { projectKey, items };
    const results = [];
    for (const it of items.filter((x) => x.used && !x.busy)) results.push(await sampleHandlers.sampleResetLive({ issueKey: it.issueKey }));
    return { projectKey, items, results };
  },
  async sampleResetLive({ issueKey }) {
    await delay(900);
    const it = sampleIssue(issueKey);
    if (!it) return { error: `${issueKey} is not a Ghostline sample work item, so Ghostline will not reset it.` };
    if (it.kind !== 'live') return { error: `${issueKey} is a closed history sample. Only the open live samples can be reset, so nothing was changed.` };
    const view = resetView(it);
    if (view.busy) return { error: `Ghostline is still checking ${issueKey}. Wait for the check to finish, then reset it.` };
    if (!view.used) return { issueKey, caseId: it.caseId, reset: false, alreadyReady: true, removed: [] };
    sampleUsed.delete(issueKey);
    const key = issueKey.split('-')[0];
    if (liveVerdicts.get(key)?.issueKey === issueKey) liveVerdicts.delete(key);
    it.attachments = it.attachments.filter((n) => /^before/i.test(n));
    it.comments += 1;
    return { issueKey, caseId: it.caseId, reset: true, removed: view.removes, ...(view.done ? { reopenedTo: 'To Do' } : {}) };
  },
});
const handlers = {
  ...sampleHandlers,
  async getGraphStatus() {
    return { ...twg };
  },
  async publishEvidenceToGraph({ projectKey }) {
    await delay(1400);
    if (!twg.connected) return { ok: false, connected: false, total: 0, published: 0, skipped: 0, restricted: 0, failed: 0, truncated: false, errors: [], error: 'Teamwork Graph is not connected yet.' };
    if (twgScenario === 'error') return { error: 'Teamwork Graph did not answer in time (setObjects timed out after 15000ms).' };
    const backlog = TWG_BACKLOG[projectKey] ?? 0;
    const done = twgPublished[projectKey] ?? 0;
    const batch = Math.min(100, Math.max(0, backlog - done));
    twgPublished[projectKey] = done + batch;
    const truncated = done + batch < backlog;
    const restricted = projectKey === 'FAC' && !truncated ? 2 : 0;
    const at = new Date().toISOString();
    twg.lastBackfill = { at, projectKey, total: batch, published: batch, failed: 0, restricted, truncated, ...(truncated ? { resumeOffset: done + batch } : {}) };
    if (batch) Object.assign(twg, { lastPublishedAt: at, lastIssueKey: null });
    return { ok: true, connected: true, total: batch, published: batch, skipped: 0, restricted, failed: 0, truncated, resumedFrom: done, errors: [] };
  },
  async listProjects() {
    return PROJECTS;
  },
  async startAudit({ projectKey, days = 180 }) {
    if (!projectKey) return { error: 'Pick a project first.' };
    const cur = runs.get(projectKey);
    // Like the resolver (activeRun): a run that is still active is the answer, not a second run. A stalled
    // run stops counting 20 minutes after its last work item.
    const active = cur && ['queued', 'running'].includes(snapshot(cur).run.state) && (cur.stalledAt == null || Date.now() - cur.lastItemMs < 20 * 60000);
    if (active) return { run: snapshot(cur).run };
    const sim = newRun(projectKey, Number(days) || 180);
    console.info(`[${MOCK_TAG}] startAudit`, projectKey, days);
    return { run: snapshot(sim).run };
  },
  async getAuditReport({ projectKey }) {
    const sim = runs.get(projectKey);
    if (!sim) return { run: null, items: [], summary: {} };
    return snapshot(sim);
  },
  async listReviewQueue({ projectKey } = {}) {
    // Like the real audit job: a sample audit marks the items it was unsure about Needs review as it checks them.
    for (const sim of runs.values()) {
      if (sim.projectKey === 'FAC') continue;
      for (const i of sim.items.slice(0, progress(sim).processed)) if (i.verdict === 'uncertain' && !reviewQueue.has(i.issueKey)) reviewQueue.set(i.issueKey, i);
    }
    const cut = { some: 1, none: 0 }[params.get('queue')];
    const items = [...reviewQueue.values()]
      .slice(0, cut)
      .filter((i) => !projectKey || i.issueKey.startsWith(`${projectKey}-`))
      .map((i) => ({
        ...toWire(i, new Set()),
        projectKey: i.issueKey.split('-')[0],
        // The sample queue is audit items, already closed as Done (real Jira: fetchReviewQueue `open`).
        open: false,
        defectLabel: i.defectLabel,
        // The three answers, like a real uncertain verdict: the place is in doubt when a photo check says so.
        samePlace: (i.flags || []).some((f) => ['gps_mismatch', 'low_alignment'].includes(f.code)) ? 'uncertain' : 'yes',
        defectResolved: 'uncertain',
        // Only FAC-187 was closed with a repair comment. The others carry what a real verdict stores when there was
        // none: the 'uncertain' placeholder of a question that was never asked (src/pipeline/analyze.js), so the
        // review has no "Matches the comment?" row for them.
        claimSupported: i.n === 187 ? 'yes' : 'uncertain',
        resolutionComment: i.n === 187 ? 'Replaced the joint and gasket with a new coupling.' : null,
        // Region boxes in the analysed image space (the 1024x768 sample photos), so the review compare can draw marks.
        defectBox: i.evidence.before.defectBox,
        beforeSize: i.evidence.before.analysedSize,
        afterRegionBox: i.evidence.after.afterRegionBox,
        remainingDefectBox: i.evidence.after.remainingDefectBox,
        afterSize: i.evidence.after.analysedSize,
      }));
    return params.get('more') === '1' ? { items, more: true } : items;
  },
  async submitReview({ issueKey, decision, note }) {
    await delay(500);
    const item = reviewQueue.get(issueKey);
    if (!item) return { error: `${issueKey} is no longer waiting for review.` };
    if (!['approve', 'reject'].includes(decision)) return { error: 'Decision must be approve or reject.' };
    reviewQueue.delete(issueKey);
    decisions.push({
      issueKey,
      projectKey: issueKey.split('-')[0],
      modelVerdict: String(item.verdict).replace('override_', ''),
      modelConfidence: item.confidence,
      decision,
      note: note || '',
      defectLabel: item.defectLabel,
      reviewerAccountId: 'mock-you',
      at: new Date().toISOString(),
    });
    item.verdict = decision === 'approve' ? 'override_pass' : 'override_fail';
    // Same shape as src/resolvers/audit.js applyReview: doneBlocked on a rejection (the demo gate is on).
    return decision === 'reject' ? { ok: true, doneBlocked: true } : { ok: true };
  },
  async getCalibration({ projectKey }) {
    return calibration(projectKey);
  },
  async getImage({ attachmentId, maxEdge = 1024 }) {
    await delay(120 + (Number(attachmentId) % 5) * 60);
    const spec = ATTACHMENTS.get(String(attachmentId));
    if (!spec) return { error: "The photo wasn't found, or you don't have access to it." };
    try {
      return await photo(spec, maxEdge);
    } catch (err) {
      return { error: `Could not download the photo: ${err.message}` };
    }
  },
  // Confluence "Fix quality report" (src/resolvers/confluence.js). The real manifest ships Jira-only, so
  // the real getConfluenceStatus answers enabled:false and the button is hidden; ?confluence=on shows it.
  async getConfluenceStatus() {
    await delay(200);
    return confluenceScenario === 'on'
      ? { enabled: true }
      : { enabled: false, reason: "Ghostline couldn't reach Confluence. Make sure Confluence is on this site and Ghostline is connected to it (Atlassian Administration → Apps → Ghostline), then try again." };
  },
  async listConfluenceSpaces() {
    await delay(400);
    return {
      spaces: [
        { id: '1001', key: 'OPS', name: 'Facilities Operations', type: 'global', canCreatePage: true },
        { id: '1002', key: 'VEND', name: 'Vendor Management', type: 'global', canCreatePage: true },
        { id: '1003', key: '~me', name: 'Personal space', type: 'personal', canCreatePage: true },
      ],
      defaultSpaceKey: 'OPS',
      site: 'https://example.atlassian.net/wiki',
    };
  },
  async publishReport({ projectKey, spaceKey = 'OPS' }) {
    await delay(900);
    const title = `Ghostline fix quality report: ${projectKey}, ${new Date().toISOString().slice(0, 10)}`;
    return { url: `https://example.atlassian.net/wiki/spaces/${spaceKey}/pages/424242`, pageId: '424242', title, spaceKey, spaceName: spaceKey, created: true, version: 1 };
  },
};

export async function invoke(name, payload) {
  await delay(180);
  const fn = handlers[name];
  if (!fn) return { error: `Unknown resolver ${name}` };
  return fn(payload || {});
}

/** Mock-only URL parameters: kept in the address bar, hidden from the app's route. */
const MOCK_PARAMS = ['scenario', 'twg', 'confluence', 'gate'];
const appSearch = () => {
  const p = new URLSearchParams(window.location.search);
  for (const k of MOCK_PARAMS) p.delete(k);
  const qs = p.toString();
  return qs ? `?${qs}` : '';
};
const withMockParams = (search) => {
  const p = new URLSearchParams(search || '');
  const cur = new URLSearchParams(window.location.search);
  for (const k of MOCK_PARAMS) if (cur.has(k)) p.set(k, cur.get(k));
  const qs = p.toString();
  return `${window.location.pathname}${qs ? `?${qs}` : ''}`;
};

/** Forge's view.createHistory() (a history scoped to the page's route), backed by window.history. */
function createMockHistory() {
  const listeners = new Set();
  const location = () => ({ pathname: '/', search: appSearch(), hash: '' });
  const notify = (action) => listeners.forEach((fn) => fn(location(), action));
  window.addEventListener('popstate', () => notify('POP'));
  const target = (to) => (typeof to === 'string' ? to.replace(/^[^?]*/, '') : to?.search || '');
  return {
    get location() {
      return location();
    },
    get action() {
      return 'POP';
    },
    push(to) {
      window.history.pushState(null, '', withMockParams(target(to)));
      console.info(`[${MOCK_TAG}] history.push`, target(to));
      notify('PUSH');
    },
    replace(to) {
      window.history.replaceState(null, '', withMockParams(target(to)));
      notify('REPLACE');
    },
    go: (n) => window.history.go(n),
    back: () => window.history.back(),
    forward: () => window.history.forward(),
    listen(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

export const view = {
  getContext: async () => ({
    moduleKey: 'ghostline-audit',
    extension: { type: 'jira:globalPage', location: `https://example.atlassian.net/jira/apps/mock-app/mock-env/${appSearch()}` },
  }),
  createHistory: async () => createMockHistory(),
  theme: { enable: async () => {} },
};

export const events = {
  on: async () => ({ unsubscribe() {} }),
};

export const router = {
  open: async (loc) => console.info(`[${MOCK_TAG}] router.open`, loc),
  navigate: async (loc) => console.info(`[${MOCK_TAG}] router.navigate`, loc),
  reload: async () => window.location.reload(),
};

/** Jira flags appear in Jira's chrome; outside Jira draw a small stack bottom-left so they are still visible. */
export function showFlag({ id, title, description, type = 'info', isAutoDismiss = true } = {}) {
  console.info(`[${MOCK_TAG}] flag`, type, title);
  let host = document.getElementById('mock-flags');
  if (!host) {
    host = document.createElement('div');
    host.id = 'mock-flags';
    host.style.cssText = 'position:fixed;left:16px;bottom:16px;display:flex;flex-direction:column;gap:8px;z-index:9999;max-width:360px;font:14px/1.4 system-ui,sans-serif';
    document.body.appendChild(host);
  }
  const color = { error: '#C9372C', success: '#22A06B', warning: '#E2B203', info: '#1D7AFC' }[type] || '#1D7AFC';
  const el = document.createElement('div');
  el.dataset.flag = id || '';
  el.style.cssText = `background:#fff;color:#172B4D;border-left:4px solid ${color};border-radius:4px;padding:10px 14px;box-shadow:0 4px 12px rgba(9,30,66,.25);cursor:pointer`;
  el.textContent = title + (description ? ` — ${description}` : '');
  el.title = 'Click to dismiss';
  const close = () => el.remove();
  el.onclick = close;
  host.appendChild(el);
  if (isAutoDismiss) setTimeout(close, 5000);
  return { close: async () => (close(), true) };
}

/* "review" scenario: open the Review queue tab once the app has rendered (mock only; the app itself has no deep link). */
if (scenario === 'review') {
  const t0 = Date.now();
  const tryOpen = () => {
    const tab = document.getElementById('tab-review');
    if (tab) tab.click();
    else if (Date.now() - t0 < 5000) setTimeout(tryOpen, 100);
  };
  setTimeout(tryOpen, 300);
}

/* ------------------------------------------------------------------ sample photos ------------------------------------------------------------------ */

/*
 * The photographic sample set the audit bundle ships for "Load sample data" (public/sample, served next to the
 * page; vite base './'), so the mock shows the same photos as the real site. Drawn to a canvas at most maxEdge
 * wide, with the row's framing and (for dark / soft phone shots) a filter, and returned as a JPEG data URL like
 * the resolver's getImage.
 */
const sourceCache = new Map();
const photoCache = new Map();

function loadSource(caseId, side) {
  const url = `sample/${caseId}/${side}.jpg`;
  if (!sourceCache.has(url)) {
    const p = new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error(`could not load ${url}`));
      el.src = url;
    });
    p.catch(() => sourceCache.delete(url));
    sourceCache.set(url, p);
  }
  return sourceCache.get(url);
}

async function renderPhoto(spec, w, h) {
  const img = await loadSource(spec.case, spec.side);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d');
  const r = viewRect(spec.view);
  const k = img.naturalWidth / AW;
  const filters = [spec.blur ? 'blur(2.5px)' : '', spec.dark ? 'blur(2px) brightness(0.42) contrast(0.85)' : ''].filter(Boolean);
  if (filters.length) g.filter = filters.join(' ');
  g.drawImage(img, r.x * k, r.y * k, r.w * k, r.h * k, 0, 0, w, h);
  return { dataUrl: c.toDataURL('image/jpeg', 0.86), width: w, height: h };
}

function photo(spec, maxEdge) {
  const scale = Math.min(1, (Number(maxEdge) || 1024) / AW);
  const w = Math.round(AW * scale);
  const h = Math.round(AH * scale);
  const key = `${spec.case}/${spec.side}|${JSON.stringify(spec.view || null)}|${spec.dark ? 1 : 0}${spec.blur ? 1 : 0}|${w}`;
  if (!photoCache.has(key)) {
    const p = renderPhoto(spec, w, h);
    p.catch(() => photoCache.delete(key));
    photoCache.set(key, p);
  }
  return photoCache.get(key);
}
