/**
 * Local preview stand-in for @forge/bridge (only bundled by `npm run dev:mock`, never in the Forge build).
 * Simulates the panel resolver contract from docs/INTERNAL_API.md with synthetic photos so every screen can be
 * exercised outside Jira:  http://localhost:5173/?scenario=baselined   (empty | needs-baseline | baselined |
 * verifying | pass | fail | uncertain | override_pass | copied | nokey | context | sample)
 *
 *   copied  a hard photo-check fail (the after photo is a copy of the before photo): the real verify job
 *           stops before the visual check, so the answers are unasked and no box is located
 *
 *   empty   no photos yet: what to do next, and the link to the sample data on the Ghostline Audit page
 *   sample  an open sample work item from "Load sample data" (live-02, the real sample photos) waiting for its
 *           after photo; "Use the sample after photo" attaches it and the verification ends Not fixed
 */
import sampleBeforeUrl from '../../../audit/public/sample/live-02/before.jpg?url';

const params = new URLSearchParams(window.location.search);
const scenario = params.get('scenario') || 'baselined';
const W = 1024;
const H = 768;
const DEFECT_BOX = { x1: 560, y1: 380, x2: 760, y2: 560 };

/**
 * `camera` moves the whole view like a technician standing slightly elsewhere: {dx, dy} px, zoom, rotate (deg),
 * so the panel's automatic registration (Wipe / Ghost "Line up photos") has something real to correct.
 */
export function drawScene({ leak, shift = 0, camera = null }) {
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d');
  g.fillStyle = '#55514b';
  g.fillRect(0, 0, W, H);
  if (camera) {
    g.translate(W / 2 + (camera.dx || 0), H / 2 + (camera.dy || 0));
    g.rotate(((camera.rotate || 0) * Math.PI) / 180);
    g.scale(camera.zoom || 1, camera.zoom || 1);
    g.translate(-W / 2, -H / 2);
  }
  // wall + floor
  const wall = g.createLinearGradient(0, 0, 0, H);
  wall.addColorStop(0, '#c9c3b6');
  wall.addColorStop(0.62, '#b4ad9f');
  wall.addColorStop(0.62, '#6f6a62');
  wall.addColorStop(1, '#55514b');
  g.fillStyle = wall;
  g.fillRect(-W * 0.25, -H * 0.25, W * 1.5, H * 1.5);
  g.save();
  g.translate(shift, 0);
  // tiles
  g.strokeStyle = '#a39c8e';
  g.lineWidth = 2;
  for (let x = 0; x < W; x += 128) {
    g.beginPath();
    g.moveTo(x, 0);
    g.lineTo(x, H * 0.62);
    g.stroke();
  }
  for (let y = 0; y < H * 0.62; y += 96) {
    g.beginPath();
    g.moveTo(0, y);
    g.lineTo(W, y);
    g.stroke();
  }
  // pump body
  g.fillStyle = '#2f6f9f';
  g.fillRect(380, 210, 260, 200);
  g.fillStyle = '#245677';
  g.fillRect(400, 230, 220, 40);
  g.fillStyle = '#1b3f57';
  g.fillRect(360, 400, 300, 26);
  // pipes
  g.fillStyle = '#8c8f93';
  g.fillRect(100, 290, 280, 46);
  g.fillRect(640, 290, 280, 46);
  g.fillRect(860, 120, 46, 216);
  g.fillStyle = '#6d7075';
  [180, 300, 700, 820].forEach((x) => g.fillRect(x, 282, 14, 62));
  // valve wheel
  g.strokeStyle = '#b8322a';
  g.lineWidth = 10;
  g.beginPath();
  g.arc(883, 110, 40, 0, Math.PI * 2);
  g.stroke();
  // label plate
  g.fillStyle = '#e9e4d8';
  g.fillRect(450, 300, 120, 50);
  g.fillStyle = '#333';
  g.font = 'bold 26px sans-serif';
  g.fillText('P-3', 482, 335);
  if (leak) {
    const pool = g.createRadialGradient(660, 480, 10, 660, 480, 110);
    pool.addColorStop(0, 'rgba(20,16,10,0.95)');
    pool.addColorStop(0.7, 'rgba(30,25,15,0.75)');
    pool.addColorStop(1, 'rgba(30,25,15,0)');
    g.fillStyle = pool;
    g.beginPath();
    g.ellipse(660, 480, 120, 60, 0, 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = 'rgba(25,20,12,0.9)';
    g.lineWidth = 8;
    g.beginPath();
    g.moveTo(640, 336);
    g.bezierCurveTo(650, 380, 640, 410, 655, 450);
    g.stroke();
  }
  g.restore();
  return c.toDataURL('image/jpeg', 0.9);
}

/** The pass photo was taken a step closer, a little to the right and with the phone turned slightly. */
const AFTER_CAMERA = { dx: 30, dy: -14, zoom: 1.06, rotate: 1.6 };

const images = {
  1001: () => drawScene({ leak: true }),
  1002: () => drawScene({ leak: false, shift: 6, camera: AFTER_CAMERA }),
  1003: () => drawScene({ leak: true, shift: 10 }),
};

let uploadAttempts = 0;
// Like src/store/uploads.js: uploadId -> stored result, and the ids whose first send is still running.
const uploadsById = new Map();
const uploadsInFlight = new Set();
const isSample = scenario === 'sample';
if (isSample) images[1001] = () => sampleBeforeUrl;

const now = Date.now();
const iso = (ms) => new Date(now - ms).toISOString();
const before = {
  attachmentId: '1001',
  filename: 'before-pump3.jpg',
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
  defectLabel: 'oil leak under pump 3',
  defectDescription: 'Dark oil pooling on the floor below the pump outlet flange.',
  defectBox: DEFECT_BOX,
  sceneDescription: 'Blue centrifugal pump P-3 on a tiled plant-room wall, red valve wheel top right.',
  model: 'claude-opus-5-5',
  createdAt: iso(86000000),
};

function verdictFor(kind, afterId = kind === 'fail' ? '1003' : '1002') {
  const after = { ...before, attachmentId: afterId, filename: `ghostline-after-${afterId}.jpg`, created: iso(60000) };
  const base = {
    after,
    // DEFECT_BOX as seen through AFTER_CAMERA for the pass photo (1002).
    afterRegionBox: afterId === '1002' ? { x1: 594, y1: 370, x2: 811, y2: 566 } : { x1: 566, y1: 384, x2: 770, y2: 566 },
    remainingDefectBox: null,
    resolutionComment: 'Replaced the outlet flange gasket and cleaned up the oil.',
    model: 'claude-opus-5-5',
    createdAt: new Date().toISOString(),
    evidenceAttachmentId: '1001',
    flags: [],
    // Real verdicts carry the analysis: the crop region exists only when close-ups were compared, and
    // `unanswered` names the questions the model was never asked (src/pipeline/analyze.js).
    analysis: { afterCropRegion: { x1: 520, y1: 330, x2: 860, y2: 620 }, models: ['claude-opus-5-5'], unanswered: {} },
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
      reasons: ['The after photo is the same image as the before photo.'],
      flags: [{ code: 'after_identical_to_before', hard: true, detail: 'dHash distance 0' }],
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
      reasons: ['Same pump P-3 and valve from nearly the same angle.', 'No oil visible under the outlet flange.'],
    };
  }
  if (kind === 'fail') {
    return {
      ...base,
      verdict: 'fail',
      confidence: 88,
      samePlace: 'yes',
      defectResolved: 'no',
      claimSupported: 'no',
      remainingDefectBox: { x1: 580, y1: 420, x2: 790, y2: 545 },
      reasons: ['Oil is still pooling below the outlet flange.', 'The photo contradicts "cleaned up the oil".'],
      flags: [{ code: 'no_exif', hard: false, detail: 'No capture time in the photo' }],
    };
  }
  return {
    ...base,
    verdict: 'uncertain',
    confidence: 54,
    samePlace: 'yes',
    defectResolved: 'uncertain',
    claimSupported: 'uncertain',
    reasons: ['The floor under the flange is in shadow; the leak cannot be confirmed gone.'],
    flags: [
      { code: 'gps_mismatch', hard: false, detail: '140 m apart' },
      { code: 'low_alignment', hard: false, detail: 'alignment 0.31' },
    ],
  };
}

/* The sample case's crack (live-02 in static/audit/public/sample), in its 1024x768 photo space. */
const SAMPLE_CRACK = { x1: 590, y1: 465, x2: 830, y2: 650 };
if (isSample) {
  Object.assign(before, { filename: 'before-live-02.jpg' });
  Object.assign(baseline, {
    defectLabel: 'crack in the wall by the meeting room 3.02 door',
    defectDescription: 'A diagonal crack runs down and right from the asset tag WAL-3-302, about 45 cm long.',
    defectBox: SAMPLE_CRACK,
    sceneDescription: 'Pale green wall with a double socket, asset tag WAL-3-302 and a steel door frame on the right.',
  });
}

/** The verdict the real check gives the sample after photo: the crack was painted over but is still there. */
function sampleFailVerdict(afterId, size) {
  return {
    after: { ...before, attachmentId: afterId, filename: 'after-live-02.jpg', created: new Date().toISOString(), analysedSize: size },
    afterRegionBox: { x1: 625, y1: 490, x2: 910, y2: 715 },
    remainingDefectBox: { x1: 630, y1: 495, x2: 905, y2: 712 },
    resolutionComment: 'Crack filled and painted.',
    model: 'claude-opus-5-5',
    createdAt: new Date().toISOString(),
    evidenceAttachmentId: null,
    verdict: 'fail',
    confidence: 90,
    samePlace: 'yes',
    defectResolved: 'no',
    claimSupported: 'no',
    reasons: ['Same wall, socket and asset tag WAL-3-302, from a slightly different angle.', 'The diagonal crack below the asset tag is still there, at full length.'],
    flags: [],
    analysis: { afterCropRegion: { x1: 560, y1: 440, x2: 975, y2: 765 }, models: ['claude-opus-5-5'], unanswered: {} },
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
if (scenario === 'copied') Object.assign(sim, { status: 'fail', verdict: verdictFor('copied', '1003') });
if (scenario === 'fail') sim.recurrenceOf = [{ issueKey: 'FAC-7', distance: 9 }];
if (scenario === 'override_pass') {
  Object.assign(sim, {
    status: 'override_pass',
    verdict: verdictFor('uncertain'),
    review: { reviewerAccountId: 'u2', decision: 'approve', note: 'Checked on site, floor is dry.', at: iso(300000) },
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
    [0.45, () => job('fixed', { forensics: f, samePlace: v.samePlace, samePlaceReason: v.reasons?.[0] })],
    [0.7, () => job('fixed', { forensics: f, samePlace: v.samePlace, samePlaceReason: v.reasons?.[0], claimSupported: v.claimSupported })],
    [0.88, () => job('deciding', { forensics: f, samePlace: v.samePlace, samePlaceReason: v.reasons?.[0], claimSupported: v.claimSupported, defectResolved: v.defectResolved, observation: v.reasons?.[1] })],
  ];
  for (const [at, fn] of steps) setTimeout(fn, totalMs * at);
  setTimeout(onDone, totalMs);
}

if (scenario === 'verifying') {
  Object.assign(sim, { status: 'verifying', photosAfter: '1002', job: { kind: 'verify', state: 'queued', at: new Date().toISOString() } });
  const v = verdictFor('pass');
  simulateStages(v, 12000, () => Object.assign(sim, { status: 'pass', verdict: v, job: { kind: 'verify', state: 'done', at: new Date().toISOString() } }));
}

/** "What Ghostline compared": crops of the synthetic photos around the defect area, like the stored ones. */
async function mockCrop(make, box, edge = 384) {
  const img = await new Promise((resolve) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.src = make();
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

const uploads = new Map();
let nextId = 2000;
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

function photos() {
  if (scenario === 'empty') return { before: null, after: null };
  const b = { id: '1001', filename: before.filename, mimeType: 'image/jpeg', size: 1, created: before.created };
  const afterId = sim.verdict?.after?.attachmentId || sim.photosAfter;
  return { before: b, after: afterId ? { id: afterId, filename: `ghostline-after-${afterId}.jpg` } : null };
}

const handlers = {
  async getState() {
    return {
      issueKey: isSample ? 'GHST-18' : 'FAC-12',
      state: {
        status: sim.status,
        confidence: sim.verdict?.confidence ?? null,
        baseline: sim.baseline,
        verdict: sim.verdict,
        review: sim.review,
        recurrenceOf: sim.recurrenceOf,
        capture: sim.capture ?? null,
        updatedAt: new Date().toISOString(),
      },
      photos: photos(),
      job: sim.job,
      hasApiKey: sim.hasApiKey,
      sampleCase: isSample ? 'live-02' : null,
    };
  },
  async getImage({ attachmentId }) {
    await delay(250);
    if (uploads.has(attachmentId)) return uploads.get(attachmentId);
    const make = images[attachmentId];
    if (!make) return { error: 'Attachment not found or you do not have access to it.' };
    return { dataUrl: make(), width: W, height: H };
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
        reportedBox: b.frac(reported),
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
    if (!base64 || base64.length > 500 * 1024) return { error: 'Photo is too large (max 500 KB). Please retake it.' };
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
  async sampleUseAfterPhoto({ base64, mimeType = 'image/jpeg', comment }) {
    if (!isSample) return { error: 'Only the open work items from "Load sample data" have a sample after photo.' };
    if (!base64) return { error: 'No photo data received.' };
    await delay(900);
    const id = String(nextId++);
    const img = await new Promise((resolve) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.src = `data:${mimeType};base64,${base64}`;
    });
    uploads.set(id, { dataUrl: img.src, width: img.naturalWidth, height: img.naturalHeight });
    images[id] = () => img.src;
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
    Object.assign(sim, { status: 'verifying', job: { kind: 'verify', state: 'queued', at: new Date().toISOString() } });
    const kind = sim.verdict?.verdict || 'pass';
    const v = { ...verdictFor(kind), createdAt: new Date().toISOString() };
    simulateStages(v, 9000, () => Object.assign(sim, { status: kind, verdict: v, review: null, job: { kind: 'verify', state: 'done', at: new Date().toISOString() } }));
    return { queued: true };
  },
  async closeAsVerified() {
    await delay(500);
    return ['pass', 'override_pass'].includes(sim.status)
      ? { ok: true }
      : { ok: false, error: 'This fix has not been verified yet, so it cannot be closed as verified.' };
  },
};

export async function invoke(name, payload) {
  await delay(150);
  const fn = handlers[name];
  if (!fn) return { error: `Unknown resolver ${name}` };
  return fn(payload || {});
}

export const view = {
  getContext: async () => ({
    moduleKey: scenario === 'context' ? 'ghostline-status' : 'ghostline-panel',
    extension: { issue: { key: 'FAC-12' } },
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
