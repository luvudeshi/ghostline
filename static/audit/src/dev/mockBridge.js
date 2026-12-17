/**
 * Local preview stand-in for @forge/bridge (only bundled by `npm run dev:mock`, never in the Forge build).
 * Simulates the audit resolver contract from docs/INTERNAL_API.md (listProjects, startAudit, getAuditReport,
 * listReviewQueue, submitReview, getCalibration, getImage) with a facilities-maintenance demo dataset and
 * generated before/after photos:  http://localhost:5173/?scenario=done   (empty | running | done | review)
 *
 *   empty   no audit yet, empty review queue, no calibration decisions (Run audit still works)
 *   running an audit of FAC is in progress and finishes while you watch
 *   done    (default) a finished 180-day audit of FAC, 4 items waiting for review, 14 calibration decisions
 *   review  same data as done, opened on the Review queue tab
 *   fresh          a brand-new Jira site (one empty project, no audits, no sample data): the getting-started guide;
 *                  "Load sample data" really runs the installer against the mock (creates GHST)
 *   fresh-loaded   the sample data is in GHST, no audit yet (guide on step 2)
 *   fresh-audited  the sample data is in GHST and audited (guide as one line, pointing at the live work items)
 *
 * Route (the dashboard gadget's deep link, read through view.createHistory below; scenario/twg stay in the URL):
 *   ?scenario=done&project=FAC&assignee=Northside%20HVAC%20Ltd&status=broken   (status: broken | review | verified |
 *   flagged | reused | came-back | not-checked; tab: review | calibration)
 * Report items carry `evidence` (region boxes in the 960x720 analysed space) and `resolvedAt`, like the resolver.
 * ?confluence=on shows "Publish to Confluence" (off by default, like the real Jira-only install).
 */

const MOCK_TAG = 'ghostline-audit-mock';
const params = new URLSearchParams(window.location.search);
const scenario = ['empty', 'running', 'done', 'review', 'fresh', 'fresh-loaded', 'fresh-audited'].includes(params.get('scenario'))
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

/** Per scene: what the model "saw" for the default reasons, and the defect label for review cards. */
const SCENES = {
  tap: { asset: 'sink and mixer tap', defect: 'water leaking at the tap base', fixed: 'The spout and tap base are dry and there is no water on the worktop.', broken: 'Water is still beading at the base of the spout and pooling on the worktop.' },
  tile: { asset: 'floor tiles and grout pattern', defect: 'cracked floor tile', fixed: 'The cracked tile has been replaced; the grout lines are continuous and the surface is level.', broken: 'The same diagonal crack still runs across the tile.' },
  light: { asset: 'ceiling light fittings and concrete soffit', defect: 'light fitting not working', fixed: 'Every tube in the fitting is lit evenly.', broken: 'The fitting is still dark in the after photo.' },
  vent: { asset: 'ceiling AC cassette and grille', defect: 'water staining around the AC cassette', fixed: 'The grille is clean and the ceiling tile around it shows no new staining.', broken: 'Fresh water staining is still visible around the cassette and a drip line runs down the tile.' },
  damp: { asset: 'painted wall above the skirting', defect: 'damp patch on wall', fixed: 'The wall has been treated and repainted; no staining remains.', broken: 'The stain is painted over but its outline is still showing through.' },
  door: { asset: 'door leaf, frame and ironmongery', defect: 'damaged door handle', fixed: 'The handle is level and firmly fixed to the door.', broken: 'The handle is still drooping and the rose is loose.' },
  window: { asset: 'window frame and glazing', defect: 'cracked glass pane', fixed: 'The pane has been reglazed; no crack lines are visible.', broken: 'The crack is still visible running from the lower corner.' },
  pipe: { asset: 'exposed pipework and valve', defect: 'leak at pipe joint', fixed: 'The joint is dry and the floor below has been cleaned.', broken: 'There is still a drip at the joint and a wet patch below it.' },
  sign: { asset: 'emergency exit sign above the door', defect: 'exit sign not illuminated', fixed: 'The exit sign is lit and the pictogram is clearly visible.', broken: 'The exit sign is still unlit.' },
};

/** The generated photos' analysed size (W x H below; repeated here because the dataset is built first). */
const AW = 960;
const AH = 720;

/** Where each scene paints its defect, in the 960x720 analysed space (the before photo). */
const DEFECT_BOX = {
  tap: { x1: 410, y1: 280, x2: 690, y2: 455 },
  tile: { x1: 360, y1: 390, x2: 640, y2: 640 },
  light: { x1: 430, y1: 70, x2: 690, y2: 160 },
  vent: { x1: 550, y1: 280, x2: 860, y2: 590 },
  damp: { x1: 320, y1: 230, x2: 720, y2: 640 },
  door: { x1: 500, y1: 350, x2: 660, y2: 460 },
  window: { x1: 210, y1: 300, x2: 500, y2: 560 },
  pipe: { x1: 590, y1: 210, x2: 790, y2: 640 },
  sign: { x1: 310, y1: 110, x2: 650, y2: 260 },
};
const TINT_BOX = {
  mould: { x1: 380, y1: 90, x2: 740, y2: 320 },
  rust: { x1: 600, y1: 150, x2: 780, y2: 530 },
  graffiti: { x1: 300, y1: 150, x2: 820, y2: 430 },
  paint: { x1: 360, y1: 140, x2: 760, y2: 450 },
};

/** Wall-defect variants painted by the `damp` scene. */
const TINT = { mould: 'mould', rust: 'rust', graffiti: 'graffiti', paint: 'paint' };

/*
 * [number, summary, assignee, verdict, confidence, scene, extras]
 * Real fix rates by design: Northside 3/9, Rapid 5/8, Marcus 6/8 (one is a reviewer override), BrightSpark 6/8, Elena 6/7, Priya 7/8.
 */
const ROWS = [
  [101, 'Cracked floor tile — Lobby entrance', PRIYA, 'pass', 92, 'tile'],
  [104, 'Leaking tap — Kitchen 2, Level 3', RAPID, 'pass', 86, 'tap'],
  [107, 'Broken door closer — Main entrance', MARCUS, 'pass', 86, 'door'],
  [109, 'Condensate drip from AC cassette — Meeting room 4.12', NORTHSIDE, 'pass', 77, 'vent'],
  [111, 'Cracked window — Ground floor café', ELENA, 'pass', 90, 'window'],
  [112, 'Flickering light — Car park B2', SPARK, 'pass', 90, 'light'],
  [115, 'Loose handrail — Stairwell B, Level 3', PRIYA, 'pass', 89, 'door'],
  [118, 'Noisy extract fan — Plant room, Level 5', NORTHSIDE, 'pass', 89, 'vent'],
  [120, 'Damp patch on wall — Basement store', MARCUS, 'pass', 82, 'damp'],
  [122, 'Torn ductwork insulation — Car park B1', NORTHSIDE, 'pass', 83, 'pipe'],
  [124, 'Loose door handle — Meeting room 2.01', ELENA, 'pass', 92, 'door'],
  [126, 'Blocked floor drain — Gym showers', RAPID, 'pass', 87, 'tile'],
  [129, 'Cracked window pane — Meeting room 3.04', MARCUS, 'pass', 93, 'window'],
  [131, 'Leaking tap — Kitchen 2, Level 3', RAPID, 'fail', 81, 'tap', {
    recurrenceOf: ['FAC-104'],
    reasons: ['Same Kitchen 2 sink and mixer tap, photographed from the same corner.', 'Water is still beading at the base of the spout and there is a puddle on the worktop.', 'The resolution comment says "washer replaced", but the leak is clearly still there.'],
  }],
  [134, 'Sticking fire door — Corridor, Level 4 west', PRIYA, 'pass', 87, 'door'],
  [137, 'Leaking WC cistern — Ladies, Level 2', RAPID, 'pass', 91, 'pipe'],
  [140, 'Emergency exit sign out — Stairwell C, Level 4', SPARK, 'pass', 92, 'sign'],
  [143, 'AC not cooling — Server room, Level 1', NORTHSIDE, 'fail', 99, 'vent', {
    sameAsBefore: true,
    flags: [{ code: 'after_identical_to_before', hard: true, detail: 'Perceptual hash distance 0 (byte-identical image).' }],
    reasons: ['The "after" photo is the same file as the "before" photo.', 'Stopped before the visual check: a photo check failed.'],
  }],
  [145, 'Dead downlight — Lift lobby, Level 3', SPARK, 'pass', 94, 'light'],
  [147, 'Rust stains on wall — Car park B2, pillar 14', ELENA, 'pass', 81, 'damp', { tint: TINT.rust }],
  [149, 'Broken cubicle lock — Gents, Level 4', MARCUS, 'pass', 96, 'door'],
  [152, 'Blocked supply grille — Open office, Level 2 east', NORTHSIDE, 'fail', 97, 'vent', {
    reuseOf: 118,
    flags: [{ code: 'after_reused_from_other_issue', hard: true, detail: 'Matches the after photo on FAC-118 (hash distance 2).' }],
    reasons: ['The "after" photo is the same image as the after photo on FAC-118 (Plant room, Level 5).', 'Stopped before the visual check: a photo check failed.'],
  }],
  [155, 'Graffiti on wall — Car park entrance ramp', PRIYA, 'pass', 95, 'damp', { tint: TINT.graffiti }],
  [158, 'Burst flexi hose under sink — Café', RAPID, 'pass', 93, 'tap'],
  [161, 'Thermostat reading wrong — Boardroom, Level 6', NORTHSIDE, 'uncertain', 52, 'vent', {
    shift: 70,
    flags: [{ code: 'low_alignment', hard: false, detail: 'Alignment score 0.28.' }],
    reasons: ['The after photo is framed much further to the left, so only part of the unit is visible.', 'A thermostat fault cannot be confirmed from a photo of the unit alone.'],
  }],
  [163, 'Mould on ceiling — Shower room, Level 2', MARCUS, 'override_fail', 57, 'damp', {
    tint: TINT.mould,
    reasons: ['The ceiling has been repainted, but faint dark spotting is still visible near the extract vent.', 'The photo is too soft to rule out mould growing back.'],
    note: 'Checked on site: the mould is coming back through the paint. Needs a fungicidal wash, not a repaint.',
  }],
  [166, 'Scorched double socket — Kitchen 1, Level 1', SPARK, 'pass', 85, 'sign', { reasons: ['Same kitchen wall and socket position, matched by the splashback tiles.', 'The scorched faceplate has been replaced with a new white unit.'] }],
  [169, 'Broken blind — Boardroom, Level 6', ELENA, 'pass', 87, 'window'],
  [171, 'Slow-draining basin — Accessible WC, Level 1', RAPID, 'fail', 95, 'tile', {
    reuseOf: 126,
    flags: [{ code: 'after_reused_from_other_issue', hard: true, detail: 'Matches the after photo on FAC-126 (hash distance 3).' }],
    reasons: ['The "after" photo is the same image as the after photo on FAC-126 (Gym showers).', 'Stopped before the visual check: a photo check failed.'],
  }],
  [176, 'Water dripping from ceiling AC unit — Meeting room 4.12', NORTHSIDE, 'fail', 84, 'vent', {
    recurrenceOf: ['FAC-109'],
    flags: [{ code: 'no_exif', hard: false, detail: 'No capture time or GPS in the after photo.' }],
    reasons: ['Same cassette in Meeting room 4.12; the light fitting next to it matches.', 'Fresh water staining is still spreading across the ceiling tile beside the grille.', 'The before photo of this ticket matches the "fixed" photo of FAC-109, so the leak came back.'],
  }],
  [181, 'Chipped stair nosing — Stairwell A, ground floor', PRIYA, 'fail', 78, 'tile', {
    reasons: ['Same stair edge and anti-slip strip as in the before photo.', 'The chip at the nosing is still visible; the strip has been cleaned, not replaced.'],
  }],
  [184, 'Water stain on ceiling tile — Library, Level 2', MARCUS, 'uncertain', 49, 'vent', {
    dark: true,
    flags: [{ code: 'low_alignment', hard: false, detail: 'Alignment score 0.33.' }],
    reasons: ['The after photo is underexposed and blurred; the ceiling tile cannot be inspected.', 'Can\'t tell if the tile was replaced or just cleaned.'],
  }],
  [187, 'Dripping mixer tap — Kitchen 2, Level 3', RAPID, 'uncertain', 58, 'tap', {
    recurrenceOf: ['FAC-131'],
    partial: true,
    reasons: ['Same tap as FAC-104 and FAC-131.', 'The worktop is dry, but there is a small bead of water at the spout that may be a drip or a reflection.'],
  }],
  [190, 'Faulty PIR sensor light — Bike store', SPARK, 'uncertain', 56, 'light', {
    dark: true,
    flags: [{ code: 'gps_mismatch', hard: false, detail: 'Photos taken 310 m apart.' }],
    reasons: ['The after photo was taken in near darkness, which is consistent with the light still not switching on.', 'GPS puts the after photo 310 m from the before photo.'],
  }],
  [192, 'Cracked floor tile — Lift lobby, Level 1', ELENA, 'fail', 86, 'tile', {
    reasons: ['Same lobby floor; the brass threshold strip lines up.', 'The diagonal crack is still running across the same tile; it has been filled, not replaced.'],
  }],
  [195, 'Damaged ceiling tile — Mail room', PRIYA, 'pass', 90, 'vent'],
  [198, 'Rattling diffuser — Reception ceiling', NORTHSIDE, 'fail', 96, 'vent', {
    reuseOf: 118,
    flags: [{ code: 'after_reused_from_other_issue', hard: true, detail: 'Matches the after photo on FAC-118 and FAC-152 (hash distance 2).' }],
    reasons: ['The "after" photo is the same image used to close FAC-118 and FAC-152.', 'Stopped before the visual check: a photo check failed.'],
  }],
  [202, 'Loose carpet tile trip hazard — Open office, Level 3', MARCUS, 'override_pass', 63, 'tile', {
    dark: true,
    reasons: ['Same floor area, but the after photo is dim.', 'The carpet tile looks flat, but it is hard to be sure.'],
    note: 'Walked the floor myself, tile is glued down and flat.',
  }],
  [205, 'Flickering light — Car park B2, bay 40', SPARK, 'pass', 91, 'light'],
  [207, 'Broken light diffuser — Corridor, Level 5', SPARK, 'pass', 88, 'light'],
  [211, 'Damp patch — Plant room wall, Level 5', ELENA, 'pass', 80, 'damp'],
  [214, 'Exit sign not illuminated — Stairwell A, Level 2', SPARK, 'fail', 98, 'sign', {
    reuseOf: 140,
    flags: [
      { code: 'after_reused_from_other_issue', hard: true, detail: 'Matches the after photo on FAC-140 (hash distance 1).' },
      { code: 'after_captured_before_ticket', hard: true, detail: 'Captured 41 days before the ticket was opened.' },
    ],
    reasons: ['The "after" photo was taken 41 days before this ticket existed and is the photo used to close FAC-140.', 'Stopped before the visual check: a photo check failed.'],
  }],
  [219, 'Peeling paint — Reception feature wall', PRIYA, 'pass', 84, 'damp', { tint: TINT.paint }],
  [223, 'Dripping pipe joint — Basement riser', RAPID, 'pass', 80, 'pipe'],
  [229, 'Ice build-up on AHU coil — Roof plant', NORTHSIDE, 'uncertain', 61, 'pipe', {
    shift: -50,
    flags: [
      { code: 'gps_mismatch', hard: false, detail: 'Photos taken 1.2 km apart.' },
      { code: 'no_exif', hard: false, detail: 'No capture time in the after photo.' },
    ],
    reasons: ['The coil looks clear of ice, but the after photo has no capture time.', 'GPS puts the before photo 1.2 km from the site. It may be another building\'s unit.'],
  }],
  [232, 'Damaged skirting board — Corridor, Level 1', MARCUS, 'pass', 85, 'door'],
  [236, 'Flickering light — Car park B2, bay 17', SPARK, 'pass', 91, 'light'],
  [241, 'Cracked floor tile — Café servery', PRIYA, 'pass', 91, 'tile'],
  [244, 'Leaking radiator valve — Reception', ELENA, 'pass', 84, 'pipe'],
];

const REVIEW_QUEUE_KEYS = ['FAC-161', 'FAC-187', 'FAC-190', 'FAC-229'];
const SKIPPED_IN_WINDOW = 9; // closed tickets without a usable before + after photo pair

const MINN = ROWS[0][0];
const MAXN = ROWS[ROWS.length - 1][0];
const closedDaysAgo = (n) => Math.round(178 - ((n - MINN) / (MAXN - MINN)) * 176);

/** Attachment registry: id -> how to paint it. Before = n*10+1, after = n*10+2 (reused afters point at the source). */
const ATTACHMENTS = new Map();
const beforeIdOf = (n) => String(10000 + n * 10 + 1);
const afterIdOf = (n) => String(10000 + n * 10 + 2);

function buildItems(projectKey) {
  const rowsByNum = new Map(ROWS.map((r) => [r[0], r]));
  return ROWS.map(([n, summary, assignee, verdict, confidence, scene, x = {}]) => {
    const seed = n;
    const beforeId = beforeIdOf(n);
    const afterId = afterIdOf(n);
    const beforeSpec = { scene, seed, state: 'defect', tint: x.tint, label: summary.split('—')[1]?.trim() };
    ATTACHMENTS.set(beforeId, beforeSpec);
    let afterSpec;
    if (x.sameAsBefore) afterSpec = beforeSpec;
    else if (x.reuseOf) {
      const src = rowsByNum.get(x.reuseOf);
      afterSpec = { scene: src[5], seed: src[0], state: 'fixed', tint: src[6]?.tint, label: src[1].split('—')[1]?.trim(), shift: 8 };
    } else {
      const v = verdict.replace('override_', '');
      afterSpec = {
        scene,
        seed,
        tint: x.tint,
        label: beforeSpec.label,
        state: x.partial ? 'partial' : v === 'fail' ? 'defect' : 'fixed',
        dark: !!x.dark,
        shift: x.shift ?? ((n * 7) % 23) - 11,
      };
    }
    ATTACHMENTS.set(afterId, afterSpec);
    const s = SCENES[scene];
    const v = verdict.replace('override_', '');
    const reasons =
      x.reasons ||
      (v === 'pass'
        ? [`Same ${s.asset} as in the before photo, from nearly the same angle.`, s.fixed]
        : [`Same ${s.asset} as in the before photo.`, s.broken]);
    return {
      issueKey: `${projectKey}-${n}`,
      n,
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
      closedAt: iso(closedDaysAgo(n) * DAY + ((n * 37) % 600) * 60000),
      evidence: mockEvidence({ n, verdict: v, scene, x, afterSpec, defect: s.defect, beforeId, afterId }),
    };
  });
}

/** The after photo's pan + zoom (see paint()) applied to a before-photo box, clamped to the frame. */
function shiftBox(b, shift) {
  if (!shift) return { ...b };
  const k = 1 + Math.abs(shift) / 900;
  const fx = (x) => Math.round(Math.max(0, Math.min(AW, (x - AW / 2 + shift) * k + AW / 2)));
  const fy = (y) => Math.round(Math.max(0, Math.min(AH, (y - AH / 2 + shift * 0.25) * k + AH / 2)));
  return { x1: fx(b.x1), y1: fy(b.y1), x2: fx(b.x2), y2: fy(b.y2) };
}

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
function mockEvidence({ n, verdict, scene, x, afterSpec, defect, beforeId, afterId }) {
  const size = { width: AW, height: AH };
  const defectBox = (x.tint && TINT_BOX[x.tint]) || DEFECT_BOX[scene] || DEFECT_BOX.damp;
  const stopped = (x.flags || []).some((f) => f.hard);
  const inAfter = stopped ? null : shiftBox(defectBox, afterSpec.shift || 0);
  const answers = stopped
    ? { samePlace: null, defectResolved: null, claimSupported: null }
    : {
        samePlace: (x.flags || []).some((f) => ['gps_mismatch', 'low_alignment'].includes(f.code)) ? 'uncertain' : 'yes',
        defectResolved: verdict === 'pass' ? 'yes' : verdict === 'fail' ? 'no' : 'uncertain',
        claimSupported: null,
      };
  return {
    v: 1,
    answers,
    confidences: { samePlace: null, defectResolved: null, claimSupported: null },
    defectLabel: defect,
    before: { attachmentId: beforeId, analysedSize: size, defectBox },
    after: {
      attachmentId: afterId,
      analysedSize: size,
      afterRegionBox: inAfter,
      remainingDefectBox: inAfter && verdict === 'fail' ? shrink(inAfter, 0.8) : inAfter && x.partial ? shrink(inAfter, 0.5) : null,
    },
    reasons: [],
    flags: x.flags || [],
    model: 'mock',
    verdictAt: iso(closedDaysAgo(n) * DAY - 3600000),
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
    resolvedAt: i.closedAt,
  };
}

/* ------------------------------------------------------------------ simulated server state ------------------------------------------------------------------ */

const datasets = new Map(PROJECTS.map((p) => [p.key, buildItems(p.key)]));
/** projectKey -> { run, items (snapshot at start), durationMs, queuedMs, startMs } */
const runs = new Map();
let runSeq = 40;

function newRun(projectKey, days, { startMs = Date.now(), durationMs = 8000, queuedMs = 1200 } = {}) {
  const items = datasets.get(projectKey).filter((i) => closedDaysAgo(i.n) <= days);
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

function snapshot(sim) {
  const elapsed = Date.now() - sim.startMs;
  const eligible = sim.items.length;
  const skipped = sim.total - eligible;
  let state = 'done';
  let processed = eligible;
  if (elapsed < sim.queuedMs) {
    state = 'queued';
    processed = 0;
  } else if (elapsed < sim.queuedMs + sim.durationMs) {
    state = 'running';
    processed = Math.floor(((elapsed - sim.queuedMs) / sim.durationMs) * eligible);
  }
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
if (scenario !== 'empty' && !FRESH) {
  for (const k of REVIEW_QUEUE_KEYS) reviewQueue.set(k, datasets.get('FAC').find((i) => i.issueKey === k));
  seedDecisions();
}

function seedDecisions() {
  // 14 decisions: 10 agree with the model (approve a pass / reject a fail), 4 were on uncertain verdicts.
  const D = [
    ['FAC-202', 'uncertain', 63, 'approve', 'Walked the floor myself, tile is glued down and flat.', 'loose carpet tile', 2],
    ['FAC-163', 'uncertain', 57, 'reject', 'Checked on site: the mould is coming back through the paint. Needs a fungicidal wash, not a repaint.', 'mould on ceiling', 5],
    ['FAC-198', 'fail', 96, 'reject', 'Same photo as FAC-118. Raised with Northside account manager.', 'rattling diffuser', 8],
    ['FAC-192', 'fail', 86, 'reject', 'Crack was filled with grout. Tile to be replaced.', 'cracked floor tile', 11],
    ['FAC-176', 'fail', 84, 'reject', 'Still dripping onto the meeting table. Third visit for this unit.', 'water stain around AC cassette', 15],
    ['FAC-166', 'pass', 85, 'approve', '', 'scorched socket', 19],
    ['FAC-158', 'pass', 93, 'approve', 'Hose replaced with braided flexi.', 'burst flexi hose', 26],
    ['FAC-155', 'uncertain', 61, 'approve', 'Graffiti removed, wall repainted. Photo just had glare.', 'graffiti on wall', 33],
    ['FAC-152', 'fail', 97, 'reject', 'Reused photo, grille still blocked when I checked.', 'blocked supply grille', 40],
    ['FAC-149', 'pass', 96, 'approve', '', 'broken cubicle lock', 47],
    ['FAC-143', 'fail', 99, 'reject', 'After photo is literally the before photo.', 'AC not cooling', 52],
    ['FAC-137', 'uncertain', 59, 'approve', 'Cistern refitted, confirmed dry on Monday walk-round.', 'leaking cistern', 61],
    ['FAC-131', 'fail', 81, 'reject', 'Tap still leaking, re-raised as a new ticket.', 'water leaking at the tap base', 70],
    ['FAC-129', 'pass', 93, 'approve', '', 'cracked glass pane', 84],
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
  if (!datasets.has(key)) datasets.set(key, buildItems(key));
  if (!sampleProjects.has(key)) sampleProjects.set(key, new Map());
  return sampleProjects.get(key);
}
/** The whole sample set, as the installer leaves it (16 closed with both photos, 8 open with a before photo). */
function seedSample(key) {
  const m = addSampleProject(key, 'Ghostline Demo — Facilities');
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

const sampleHandlers = {
  async sampleStatus({ projectKey, indexOnly }) {
    const key = String(projectKey || '').toUpperCase();
    if (!PROJECTS.some((p) => p.key === key)) return { projectKey: key, exists: false, project: null, issues: [] };
    const m = sampleProjects.get(key);
    void indexOnly;
    return { projectKey: key, exists: true, project: { key }, issues: m ? [...m.values()].map(sampleSummary) : [] };
  },
  async sampleCreateProject({ projectKey = 'GHST', name = 'Ghostline Demo — Facilities' }) {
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
    if (cur && ['queued', 'running'].includes(snapshot(cur).run.state)) return { error: `An audit of ${projectKey} is already running.` };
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
    return [...reviewQueue.values()]
      .filter((i) => !projectKey || i.issueKey.startsWith(`${projectKey}-`))
      .map((i) => ({
        ...toWire(i, new Set()),
        projectKey: i.issueKey.split('-')[0],
        defectLabel: i.defectLabel,
        // The three answers, like a real uncertain verdict: the place is in doubt when a photo check says so.
        samePlace: (i.flags || []).some((f) => ['gps_mismatch', 'low_alignment'].includes(f.code)) ? 'uncertain' : 'yes',
        defectResolved: 'uncertain',
        claimSupported: i.n === 187 ? 'yes' : null,
        resolutionComment: i.n === 187 ? 'Replaced the tap cartridge and dried the worktop.' : null,
        // Region boxes in the analysed image space (generated photos are 960x720), so the review compare can draw marks.
        defectBox: { x1: 300, y1: 190, x2: 660, y2: 520 },
        beforeSize: { width: 960, height: 720 },
        afterRegionBox: { x1: 300 + (i.n % 3) * 20, y1: 200, x2: 640 + (i.n % 3) * 20, y2: 510 },
        remainingDefectBox: i.n % 2 ? { x1: 380, y1: 260, x2: 560, y2: 440 } : null,
        afterSize: { width: 960, height: 720 },
      }));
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
    return { ok: true };
  },
  async getCalibration({ projectKey }) {
    return calibration(projectKey);
  },
  async getImage({ attachmentId, maxEdge = 1024 }) {
    await delay(120 + (Number(attachmentId) % 5) * 60);
    const spec = ATTACHMENTS.get(String(attachmentId));
    if (!spec) return { error: 'Attachment not found or you do not have access to it.' };
    return paint(spec, maxEdge);
  },
  // Confluence "Fix Quality Report" (src/resolvers/confluence.js). The real manifest ships Jira-only, so
  // the real getConfluenceStatus answers enabled:false and the button is hidden; ?confluence=on shows it.
  async getConfluenceStatus() {
    await delay(200);
    return confluenceScenario === 'on'
      ? { enabled: true }
      : { enabled: false, reason: 'Ghostline could not reach Confluence. Make sure Confluence is on this site and Ghostline is connected to it.' };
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
    const title = `Ghostline Fix Quality Report — ${projectKey} — ${new Date().toISOString().slice(0, 10)}`;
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
const MOCK_PARAMS = ['scenario', 'twg', 'confluence'];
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

/* ------------------------------------------------------------------ generated photos ------------------------------------------------------------------ */

const W = 960;
const H = 720;
const imageCache = new Map();

/** Deterministic PRNG (mulberry32) so every attachment always paints the same pixels. */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function paint(spec, maxEdge) {
  const scale = Math.min(1, (Number(maxEdge) || 1024) / W);
  const w = Math.round(W * scale);
  const h = Math.round(H * scale);
  const key = `${spec.scene}|${spec.seed}|${spec.state}|${spec.tint}|${spec.dark}|${spec.shift}|${w}`;
  if (imageCache.has(key)) return imageCache.get(key);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d');
  g.scale(scale, scale);
  const r = rng(spec.seed * 7919 + 13);
  g.save();
  // framing differences between before and after: small pan + slight zoom
  const shift = spec.shift || 0;
  if (shift) {
    g.translate(W / 2, H / 2);
    g.scale(1 + Math.abs(shift) / 900, 1 + Math.abs(shift) / 900);
    g.translate(-W / 2 + shift, -H / 2 + shift * 0.25);
  }
  (PAINTERS[spec.scene] || PAINTERS.damp)(g, r, spec.state, spec);
  g.restore();
  grain(g, rng(spec.seed * 31 + (spec.state === 'defect' ? 1 : 2)));
  if (spec.dark) {
    // underexposed, slightly out-of-focus phone shot
    const copy = document.createElement('canvas');
    copy.width = w;
    copy.height = h;
    copy.getContext('2d').drawImage(c, 0, 0);
    g.filter = 'blur(3px) brightness(0.42) contrast(0.85)';
    g.drawImage(copy, 0, 0, W, H);
    g.filter = 'none';
  }
  stamp(g, spec);
  const out = { dataUrl: c.toDataURL('image/jpeg', 0.86), width: w, height: h };
  imageCache.set(key, out);
  return out;
}

function grain(g, r) {
  g.globalAlpha = 0.06;
  for (let i = 0; i < 900; i++) {
    g.fillStyle = r() > 0.5 ? '#000' : '#fff';
    g.fillRect(r() * W, r() * H, 2, 2);
  }
  g.globalAlpha = 1;
}

/** Phone-camera style timestamp in the corner (makes reused photos obvious when you compare dates). */
function stamp(g, spec) {
  const d = new Date(NOW - closedDaysAgo(spec.seed) * DAY - (spec.state === 'defect' ? 3 : 0) * DAY);
  const txt = `${d.toISOString().slice(0, 10)}  ${spec.label || ''}`;
  g.font = '600 20px ui-monospace, Menlo, monospace';
  g.fillStyle = 'rgba(0,0,0,0.45)';
  g.fillRect(W - 24 - g.measureText(txt).width - 16, H - 52, g.measureText(txt).width + 16, 32);
  g.fillStyle = '#ffcf5a';
  g.fillText(txt, W - 32 - g.measureText(txt).width, H - 29);
}

function vgrad(g, stops) {
  const gr = g.createLinearGradient(0, 0, 0, H);
  for (const [o, c] of stops) gr.addColorStop(o, c);
  return gr;
}

function crack(g, r, x, y, len, width = 4) {
  g.strokeStyle = 'rgba(30,24,20,0.9)';
  g.lineWidth = width;
  g.lineCap = 'round';
  g.beginPath();
  g.moveTo(x, y);
  let cx = x;
  let cy = y;
  for (let i = 0; i < 9; i++) {
    cx += len / 9 + (r() - 0.5) * 18;
    cy += len / 14 + (r() - 0.5) * 26;
    g.lineTo(cx, cy);
    if (r() > 0.65) {
      g.moveTo(cx, cy);
      g.lineTo(cx + (r() - 0.3) * 40, cy + (r() - 0.5) * 40);
      g.moveTo(cx, cy);
    }
  }
  g.stroke();
}

function puddle(g, x, y, rx, ry, a = 0.55) {
  const p = g.createRadialGradient(x, y, 4, x, y, rx);
  p.addColorStop(0, `rgba(150,190,220,${a})`);
  p.addColorStop(0.7, `rgba(120,160,200,${a * 0.6})`);
  p.addColorStop(1, 'rgba(120,160,200,0)');
  g.fillStyle = p;
  g.beginPath();
  g.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
  g.fill();
  g.strokeStyle = `rgba(255,255,255,${a * 0.6})`;
  g.lineWidth = 2;
  g.beginPath();
  g.ellipse(x - rx * 0.2, y - ry * 0.2, rx * 0.4, ry * 0.25, 0, Math.PI, Math.PI * 1.6);
  g.stroke();
}

function stain(g, r, x, y, rad, rgb, a = 0.5) {
  for (let i = 0; i < 7; i++) {
    const sx = x + (r() - 0.5) * rad;
    const sy = y + (r() - 0.5) * rad * 0.8;
    const sr = rad * (0.35 + r() * 0.5);
    const gr = g.createRadialGradient(sx, sy, 2, sx, sy, sr);
    gr.addColorStop(0, `rgba(${rgb},${a})`);
    gr.addColorStop(1, `rgba(${rgb},0)`);
    g.fillStyle = gr;
    g.beginPath();
    g.arc(sx, sy, sr, 0, Math.PI * 2);
    g.fill();
  }
}

const PAINTERS = {
  tap(g, r, state) {
    g.fillStyle = vgrad(g, [[0, '#e8e6e1'], [0.55, '#dcd9d2'], [0.55, '#8a8f96'], [1, '#6f747b']]);
    g.fillRect(0, 0, W, H);
    g.strokeStyle = '#c9c5bd';
    g.lineWidth = 2;
    for (let x = 0; x < W; x += 80) g.strokeRect(x, 0, 80, H * 0.55);
    for (let y = 0; y < H * 0.55; y += 80) g.strokeRect(0, y, W, 80);
    // worktop + basin
    g.fillStyle = '#3d4248';
    g.fillRect(0, H * 0.55, W, 40);
    g.fillStyle = '#c7ccd1';
    g.beginPath();
    g.ellipse(480, 500, 230, 80, 0, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#9aa1a8';
    g.beginPath();
    g.ellipse(480, 505, 190, 60, 0, 0, Math.PI * 2);
    g.fill();
    // mixer tap
    g.fillStyle = '#b9bec4';
    g.fillRect(465, 300, 30, 110);
    g.beginPath();
    g.arc(480, 300, 60, Math.PI, Math.PI * 1.95);
    g.lineWidth = 22;
    g.strokeStyle = '#b9bec4';
    g.stroke();
    g.fillStyle = '#d7dbe0';
    g.fillRect(470, 290, 70, 16);
    if (state !== 'fixed') {
      const a = state === 'partial' ? 0.35 : 0.8;
      g.fillStyle = `rgba(170,210,240,${a})`;
      for (let i = 0; i < (state === 'partial' ? 1 : 4); i++) {
        g.beginPath();
        g.ellipse(424 + i * 3, 345 + i * 26, 6, 9, 0, 0, Math.PI * 2);
        g.fill();
      }
      puddle(g, 560, 418, state === 'partial' ? 30 : 110, state === 'partial' ? 8 : 22, a);
      if (state === 'defect') stain(g, r, 480, 400, 40, '120,100,70', 0.25);
    }
  },
  tile(g, r, state) {
    g.fillStyle = vgrad(g, [[0, '#d9d4c9'], [0.25, '#cfc8bb'], [0.25, '#bdb6a8'], [1, '#a59e90']]);
    g.fillRect(0, 0, W, H);
    // perspective floor grid
    g.strokeStyle = '#8a8376';
    g.lineWidth = 3;
    const horizon = H * 0.25;
    for (let i = -8; i <= 8; i++) {
      g.beginPath();
      g.moveTo(W / 2 + i * 40, horizon);
      g.lineTo(W / 2 + i * 260, H);
      g.stroke();
    }
    for (let k = 0; k < 7; k++) {
      const y = horizon + (H - horizon) * Math.pow(k / 6, 1.7);
      g.beginPath();
      g.moveTo(0, y);
      g.lineTo(W, y);
      g.stroke();
    }
    // threshold strip
    g.fillStyle = '#b08d3c';
    g.fillRect(0, horizon - 8, W, 10);
    if (state !== 'fixed') {
      crack(g, r, 360, 430, state === 'partial' ? 90 : 260, state === 'partial' ? 2 : 4);
      g.fillStyle = 'rgba(60,50,40,0.25)';
      g.beginPath();
      g.ellipse(470, 520, 30, 10, 0.3, 0, Math.PI * 2);
      g.fill();
    } else {
      g.fillStyle = 'rgba(255,255,255,0.18)';
      g.beginPath();
      g.moveTo(330, 420);
      g.lineTo(600, 420);
      g.lineTo(640, 560);
      g.lineTo(300, 560);
      g.fill();
    }
  },
  light(g, r, state, spec) {
    g.fillStyle = vgrad(g, [[0, '#55585c'], [0.45, '#6b6e72'], [0.45, '#4a4c50'], [1, '#3a3b3e']]);
    g.fillRect(0, 0, W, H);
    // pillar + bay lines
    g.fillStyle = '#8c8e91';
    g.fillRect(120, 120, 90, 520);
    g.fillStyle = '#e1c542';
    g.fillRect(120, 300, 90, 30);
    g.strokeStyle = '#d9d9d9';
    g.lineWidth = 6;
    for (let i = 0; i < 4; i++) {
      g.beginPath();
      g.moveTo(330 + i * 170, 380);
      g.lineTo(220 + i * 240, H);
      g.stroke();
    }
    g.fillStyle = '#f1f1f1';
    g.font = 'bold 54px sans-serif';
    g.fillText(spec.label?.match(/B\d/)?.[0] || 'B2', 140, 230);
    // fittings
    const fits = [[300, 90], [560, 110], [800, 130]];
    fits.forEach(([x, y], idx) => {
      const broken = state !== 'fixed' && idx === 1;
      if (!broken || state === 'partial') {
        const glow = g.createRadialGradient(x, y + 20, 10, x, y + 20, 230);
        glow.addColorStop(0, 'rgba(255,250,225,0.55)');
        glow.addColorStop(1, 'rgba(255,250,225,0)');
        g.fillStyle = glow;
        g.fillRect(x - 240, y - 200, 480, 460);
      }
      g.fillStyle = '#2b2c2e';
      g.fillRect(x - 110, y - 12, 220, 34);
      g.fillStyle = broken ? (state === 'partial' ? '#9a9785' : '#5a5b58') : '#fffbe6';
      g.fillRect(x - 100, y - 4, 200, 18);
      if (broken && state === 'defect') {
        g.fillStyle = '#3c3a33';
        g.fillRect(x - 100, y - 4, 26, 18);
        g.fillRect(x + 74, y - 4, 26, 18);
      }
    });
  },
  vent(g, r, state) {
    g.fillStyle = vgrad(g, [[0, '#f2f1ee'], [1, '#d5d3ce']]);
    g.fillRect(0, 0, W, H);
    // ceiling tile grid
    g.strokeStyle = '#b9b6af';
    g.lineWidth = 6;
    for (let x = 0; x <= W; x += 240) {
      g.beginPath();
      g.moveTo(x, 0);
      g.lineTo(x, H);
      g.stroke();
    }
    for (let y = 0; y <= H; y += 240) {
      g.beginPath();
      g.moveTo(0, y);
      g.lineTo(W, y);
      g.stroke();
    }
    g.fillStyle = 'rgba(0,0,0,0.04)';
    for (let i = 0; i < 400; i++) g.fillRect(r() * W, r() * H, 3, 3);
    // cassette
    g.fillStyle = '#fafafa';
    g.fillRect(300, 200, 360, 360);
    g.strokeStyle = '#c3c3c3';
    g.lineWidth = 4;
    g.strokeRect(300, 200, 360, 360);
    g.fillStyle = '#e6e6e6';
    g.fillRect(380, 280, 200, 200);
    g.strokeStyle = '#b5b5b5';
    g.lineWidth = 3;
    for (let y = 290; y < 480; y += 14) {
      g.beginPath();
      g.moveTo(385, y);
      g.lineTo(575, y);
      g.stroke();
    }
    [[300, 200, 360, 40], [300, 520, 360, 40], [300, 200, 40, 360], [620, 200, 40, 360]].forEach(([x, y, w, h]) => {
      g.fillStyle = '#dcdcdc';
      g.fillRect(x + 6, y + 6, w - 12, h - 12);
    });
    // light fitting nearby
    g.fillStyle = '#fffdf2';
    g.fillRect(740, 40, 200, 160);
    if (state !== 'fixed') {
      stain(g, r, 700, 430, state === 'partial' ? 50 : 140, '150,115,60', state === 'partial' ? 0.2 : 0.45);
      g.fillStyle = 'rgba(60,60,60,0.55)';
      for (let i = 0; i < 26; i++) g.fillRect(390 + r() * 180, 290 + r() * 180, 10, 3);
      if (state === 'defect') {
        g.strokeStyle = 'rgba(120,90,40,0.55)';
        g.lineWidth = 5;
        g.beginPath();
        g.moveTo(660, 520);
        g.bezierCurveTo(680, 580, 670, 640, 690, H);
        g.stroke();
      }
    }
  },
  damp(g, r, state, spec) {
    const wall = spec.tint === 'graffiti' ? '#c8c4bb' : spec.tint === 'rust' ? '#a7a7a3' : '#ece6d8';
    g.fillStyle = vgrad(g, [[0, wall], [0.82, wall], [0.82, '#5a4a3a'], [0.86, '#5a4a3a'], [0.86, '#8f8578'], [1, '#7d7468']]);
    g.fillRect(0, 0, W, H);
    // skirting + socket
    g.fillStyle = '#fbfaf7';
    g.fillRect(0, H * 0.78, W, 22);
    g.fillStyle = '#f6f6f2';
    g.fillRect(140, 470, 90, 60);
    g.strokeStyle = '#bbb';
    g.strokeRect(140, 470, 90, 60);
    if (spec.tint === 'rust') {
      g.fillStyle = '#9b9a95';
      g.fillRect(600, 0, 160, H * 0.82);
      g.fillStyle = '#f0f0f0';
      g.font = 'bold 60px sans-serif';
      g.fillText('14', 640, 140);
    }
    if (state === 'fixed') return;
    const a = state === 'partial' ? 0.18 : 0.5;
    if (spec.tint === 'graffiti') {
      g.lineWidth = 18;
      g.lineCap = 'round';
      ['#d1345b', '#2f5fd0', '#1b1b1b'].forEach((col, i) => {
        g.strokeStyle = col;
        g.beginPath();
        g.moveTo(320 + i * 30, 260 + i * 40);
        for (let k = 0; k < 6; k++) g.quadraticCurveTo(360 + k * 70 + r() * 30, 180 + r() * 200, 400 + k * 70, 260 + i * 40 + (r() - 0.5) * 60);
        g.stroke();
      });
    } else if (spec.tint === 'rust') {
      for (let i = 0; i < 6; i++) {
        const x = 620 + r() * 120;
        const grd = g.createLinearGradient(x, 160, x, 520);
        grd.addColorStop(0, `rgba(140,70,20,${a + 0.1})`);
        grd.addColorStop(1, 'rgba(140,70,20,0)');
        g.fillStyle = grd;
        g.fillRect(x, 160, 10 + r() * 12, 360);
      }
    } else if (spec.tint === 'mould') {
      g.fillStyle = `rgba(30,35,25,${a + 0.2})`;
      for (let i = 0; i < 260; i++) {
        const ang = r() * Math.PI * 2;
        const d = Math.pow(r(), 0.6) * 170;
        g.beginPath();
        g.arc(560 + Math.cos(ang) * d, 200 + Math.sin(ang) * d * 0.6, 1 + r() * 4, 0, Math.PI * 2);
        g.fill();
      }
    } else if (spec.tint === 'paint') {
      for (let i = 0; i < 5; i++) {
        const x = 380 + r() * 260;
        const y = 160 + r() * 220;
        g.fillStyle = '#b8ab92';
        g.beginPath();
        g.moveTo(x, y);
        for (let k = 0; k < 7; k++) g.lineTo(x + (r() - 0.3) * 120, y + (r() - 0.3) * 90);
        g.fill();
        g.strokeStyle = '#fffdf6';
        g.lineWidth = 3;
        g.stroke();
      }
    } else {
      stain(g, r, 520, 430, 200, '110,85,45', a);
      stain(g, r, 520, 520, 120, '90,70,40', a * 0.8);
    }
  },
  door(g, r, state) {
    g.fillStyle = vgrad(g, [[0, '#e4e0d6'], [0.9, '#d6d1c5'], [0.9, '#7b6e5e'], [1, '#6c604f']]);
    g.fillRect(0, 0, W, H);
    // frame + leaf
    g.fillStyle = '#efefef';
    g.fillRect(270, 40, 420, 620);
    g.fillStyle = '#a7743f';
    g.fillRect(300, 70, 360, 590);
    g.fillStyle = 'rgba(0,0,0,0.08)';
    for (let i = 0; i < 18; i++) g.fillRect(300, 70 + i * 33 + r() * 10, 360, 2);
    // vision panel
    g.fillStyle = '#c7dbe6';
    g.fillRect(420, 130, 120, 200);
    g.strokeStyle = '#555';
    g.lineWidth = 4;
    g.strokeRect(420, 130, 120, 200);
    // closer arm
    g.fillStyle = '#9ea2a6';
    g.fillRect(320, 82, 120, 26);
    g.fillRect(430, 92, 130, 10);
    // handle
    g.fillStyle = '#c9ccd0';
    g.beginPath();
    g.arc(612, 400, 22, 0, Math.PI * 2);
    g.fill();
    g.save();
    g.translate(612, 400);
    g.rotate(state === 'defect' ? 1.0 : state === 'partial' ? 0.3 : 0);
    g.fillRect(-100, -9, 100, 18);
    g.restore();
    if (state === 'defect') {
      g.strokeStyle = 'rgba(60,40,20,0.6)';
      g.lineWidth = 3;
      for (let i = 0; i < 5; i++) {
        g.beginPath();
        g.moveTo(560 + r() * 60, 430 + r() * 60);
        g.lineTo(520 + r() * 80, 460 + r() * 80);
        g.stroke();
      }
      g.fillStyle = '#7d5a2e';
      g.beginPath();
      g.arc(600, 372, 5, 0, Math.PI * 2);
      g.fill();
    }
  },
  window(g, r, state) {
    g.fillStyle = '#e3ded3';
    g.fillRect(0, 0, W, H);
    const sky = g.createLinearGradient(0, 100, 0, 560);
    sky.addColorStop(0, '#8fb7d8');
    sky.addColorStop(1, '#d8e6ef');
    g.fillStyle = sky;
    g.fillRect(200, 100, 560, 460);
    // buildings outside
    g.fillStyle = '#9aa3ab';
    for (let i = 0; i < 6; i++) g.fillRect(210 + i * 92, 330 - r() * 150, 70, 240);
    g.fillStyle = '#f7f7f7';
    g.fillRect(180, 80, 600, 24);
    g.fillRect(180, 556, 600, 24);
    g.fillRect(180, 80, 24, 500);
    g.fillRect(756, 80, 24, 500);
    g.fillRect(468, 80, 24, 500);
    g.fillStyle = '#cfc9bc';
    g.fillRect(150, 580, 660, 30);
    if (state !== 'fixed') {
      g.strokeStyle = 'rgba(255,255,255,0.95)';
      g.lineWidth = state === 'partial' ? 1.5 : 3;
      const cx = 600;
      const cy = 470;
      for (let i = 0; i < (state === 'partial' ? 3 : 8); i++) {
        const ang = -Math.PI / 2 - r() * Math.PI * 0.9;
        g.beginPath();
        g.moveTo(cx, cy);
        let x = cx;
        let y = cy;
        for (let k = 0; k < 4; k++) {
          x += Math.cos(ang + (r() - 0.5) * 0.5) * 45;
          y += Math.sin(ang + (r() - 0.5) * 0.5) * 45;
          g.lineTo(x, y);
        }
        g.stroke();
      }
    } else {
      g.fillStyle = 'rgba(255,255,255,0.22)';
      g.beginPath();
      g.moveTo(520, 120);
      g.lineTo(600, 120);
      g.lineTo(520, 260);
      g.fill();
    }
  },
  pipe(g, r, state) {
    g.fillStyle = vgrad(g, [[0, '#a9aaa6'], [0.7, '#9c9d99'], [0.7, '#6e6f6b'], [1, '#5c5d59']]);
    g.fillRect(0, 0, W, H);
    g.strokeStyle = 'rgba(0,0,0,0.1)';
    for (let y = 0; y < H * 0.7; y += 60) {
      for (let x = (y / 60) % 2 ? 0 : 60; x < W; x += 120) g.strokeRect(x, y, 120, 60);
    }
    // pipes
    const pipe = (x, y, w, h, col) => {
      const gr = w > h ? g.createLinearGradient(0, y, 0, y + h) : g.createLinearGradient(x, 0, x + w, 0);
      gr.addColorStop(0, col);
      gr.addColorStop(0.45, '#eeeeee');
      gr.addColorStop(1, col);
      g.fillStyle = gr;
      g.fillRect(x, y, w, h);
    };
    pipe(0, 200, W, 44, '#b87333');
    pipe(0, 300, W, 36, '#8f969c');
    pipe(640, 0, 40, 520, '#b87333');
    g.fillStyle = '#7a4a20';
    g.fillRect(620, 190, 80, 64);
    // valve
    g.fillStyle = '#2b62a8';
    g.fillRect(300, 180, 70, 84);
    g.strokeStyle = '#c33';
    g.lineWidth = 10;
    g.beginPath();
    g.arc(335, 150, 34, 0, Math.PI * 2);
    g.stroke();
    if (state !== 'fixed') {
      stain(g, r, 660, 270, state === 'partial' ? 20 : 50, '70,120,90', 0.45);
      g.fillStyle = 'rgba(170,210,235,0.9)';
      for (let i = 0; i < (state === 'partial' ? 1 : 4); i++) {
        g.beginPath();
        g.ellipse(668, 270 + i * 60, 6, 10, 0, 0, Math.PI * 2);
        g.fill();
      }
      puddle(g, 670, 600, state === 'partial' ? 40 : 150, state === 'partial' ? 10 : 34, 0.6);
    }
  },
  sign(g, r, state) {
    g.fillStyle = vgrad(g, [[0, '#e9e6df'], [0.88, '#ddd9cf'], [0.88, '#4f5f6b'], [1, '#44525c']]);
    g.fillRect(0, 0, W, H);
    // door below
    g.fillStyle = '#c23b2a';
    g.fillRect(330, 300, 300, 330);
    g.fillStyle = '#9fa5aa';
    g.fillRect(350, 450, 260, 16);
    // sign box
    g.fillStyle = '#f4f4f4';
    g.fillRect(320, 120, 320, 130);
    const lit = state === 'fixed';
    if (lit) {
      const glow = g.createRadialGradient(480, 185, 20, 480, 185, 260);
      glow.addColorStop(0, 'rgba(120,255,160,0.35)');
      glow.addColorStop(1, 'rgba(120,255,160,0)');
      g.fillStyle = glow;
      g.fillRect(200, 0, 560, 400);
    }
    g.fillStyle = lit ? '#14b35a' : state === 'partial' ? '#3f7a55' : '#3d5446';
    g.fillRect(335, 135, 290, 100);
    g.fillStyle = lit ? '#ffffff' : '#b6c2ba';
    g.beginPath();
    g.arc(410, 160, 12, 0, Math.PI * 2);
    g.fill();
    g.fillRect(400, 175, 16, 40);
    g.fillRect(450, 150, 110, 70);
    g.fillStyle = lit ? '#14b35a' : '#3d5446';
    g.fillRect(470, 160, 70, 50);
    if (state === 'defect') {
      g.fillStyle = 'rgba(40,30,20,0.3)';
      g.fillRect(335, 135, 290, 10);
    }
  },
};
