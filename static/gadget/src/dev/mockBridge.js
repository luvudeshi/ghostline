/**
 * Local preview stand-in for @forge/bridge (only bundled by `npm run dev:mock`, never in the Forge build).
 * Simulates the gadget resolver contract (src/resolvers/gadget.js) so every state can be exercised outside Jira:
 *   http://localhost:5173/?scenario=demo           (demo | empty | auditing | audit-error | noconfig | error | slow)
 *   auditing / audit-error: an audit exists but nothing in the window is checked yet (running / stopped early),
 *   as the resolver reports it: auditRun in that state, lastCompletedAudit null.
 *   http://localhost:5173/?mode=edit               config form (view.submit switches back to view mode)
 *   http://localhost:5173/?theme=dark              approximate Atlassian dark tokens
 *   http://localhost:5173/?scenario=demo&rate=0.1  Jira's reported (Marked Done) rate, 0.01 to 1 (default 0.95);
 *   scenario=lowrate is demo at 0.1, where the gap chip sits near the left end of the track
 */

const params = new URLSearchParams(window.location.search);
const scenario = params.get('scenario') || 'demo';
const rateParam = Number(params.get('rate'));
const REPORTED_RATE = rateParam > 0 ? Math.min(1, Math.max(0.01, rateParam)) : scenario === 'lowrate' ? 0.1 : 0.95;
let entryPoint = params.get('mode') === 'edit' ? 'edit' : undefined;
let gadgetConfiguration = scenario === 'noconfig' ? {} : { projectKey: params.get('project') || 'FAC', days: Number(params.get('days')) || 90 };

import thumbFireDoor from './thumbs/history-05.jpg';
import thumbCeiling from './thumbs/history-06.jpg';
import thumbTile from './thumbs/history-13.jpg';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.info('[mockBridge]', ...a);

const PROJECTS = [
  { key: 'FAC', name: 'Facilities Maintenance' },
  { key: 'FLT', name: 'Fleet Service' },
  { key: 'HVAC', name: 'HVAC Contractors' },
];

function monthsBack(n) {
  const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const now = new Date();
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    out.push({ month: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`, label: names[d.getUTCMonth()] });
  }
  return out;
}

function demoFixRate(projectKey, days) {
  const months = monthsBack(days <= 30 ? 2 : days <= 90 ? 4 : 7);
  // verified, broken, review, unverified per month (oldest first), cycled for longer windows
  const shape = [
    [17, 4, 2, 9],
    [18, 4, 1, 10],
    [20, 3, 2, 8],
    [19, 5, 2, 11],
    [21, 4, 2, 10],
    [23, 2, 1, 12],
    [24, 2, 1, 9],
  ].slice(-months.length);
  const reportedRate = REPORTED_RATE;
  const trend = months.map((m, i) => {
    const [verified, broken, review, unverified] = shape[i];
    const judged = verified + broken + review;
    return {
      ...m,
      done: judged + unverified,
      verified,
      broken,
      review,
      unverified,
      judged,
      passShare: verified / judged,
      verifiedRate: Math.round(reportedRate * (verified / judged) * 1e4) / 1e4,
    };
  });
  const sum = (k) => trend.reduce((s, t) => s + t[k], 0);
  const breakdown = { verified: sum('verified'), broken: sum('broken'), review: sum('review'), unverified: sum('unverified') };
  const done = sum('done');
  const judged = breakdown.verified + breakdown.broken + breakdown.review;
  const active = Math.round(done / reportedRate);
  const verifiedRate = (done / active) * (breakdown.verified / judged);
  return {
    projectKey,
    days,
    reported: { done, active, rate: done / active },
    verified: { rate: verifiedRate, passShare: breakdown.verified / judged, judged, coverage: judged / done, fromLive: 40, fromAudit: judged - 40 },
    gapPts: Math.round((done / active) * 100) - Math.round(verifiedRate * 100),
    breakdown,
    trend,
    offenders: [
      { name: 'Northside Mechanical', done: 14, verified: 6, broken: 5, review: 1, unverified: 2, judged: 12, verifiedRate: 0.5 },
      { name: 'R. Okafor', done: 11, verified: 6, broken: 3, review: 1, unverified: 1, judged: 10, verifiedRate: 0.6 },
      { name: 'QuickFix Ltd', done: 9, verified: 6, broken: 2, review: 1, unverified: 0, judged: 9, verifiedRate: 0.6667 },
    ],
    worst: demoWorst(projectKey),
    auditRun: { id: `${projectKey}-mock`, state: 'done', startedAt: new Date(Date.now() - 2 * 86400000).toISOString(), finishedAt: new Date(Date.now() - 2 * 86400000 + 600000).toISOString() },
    // Like the resolver: the newest FINISHED run ("last audit"); auditRun may be a newer running one.
    lastCompletedAudit: { id: `${projectKey}-mock`, startedAt: new Date(Date.now() - 2 * 86400000).toISOString(), finishedAt: new Date(Date.now() - 2 * 86400000 + 600000).toISOString() },
    generatedAt: new Date().toISOString(),
  };
}

/**
 * Still-broken tiles (resolver `worst`), with crops of the sample after photos (static/audit/public/sample/
 * history-05, -06, -13 after.jpg) around the still-visible defect, cut like gadget.js thumbRegion + image.js crop
 * (240x180 JPEG), and the box in 0..1 of the crop.
 */
const DEMO_WORST = [
  { n: 212, days: 4, confidence: 96, summary: 'Crack above fire door in stairwell C', reason: 'Problem still visible', detail: 'The reported problem is still visible in the after photo',
    thumb: { dataUrl: thumbFireDoor, width: 240, height: 180, box: { x1: 0.2937, y1: 0.1878, x2: 0.7063, y2: 0.8122 }, mark: 'still-visible' } },
  { n: 198, days: 9, confidence: 93, summary: 'Damp patch on ceiling in corridor outside lab 4', reason: 'Problem still visible', detail: 'The reported problem is still visible in the after photo',
    thumb: { dataUrl: thumbCeiling, width: 240, height: 180, box: { x1: 0.3838, y1: 0.1523, x2: 0.9053, y2: 0.9648 }, mark: 'still-visible' } },
  { n: 171, days: 17, confidence: 91, summary: 'Cracked tile in washroom W3', reason: 'Problem still visible', detail: 'The reported problem is still visible in the after photo',
    thumb: { dataUrl: thumbTile, width: 240, height: 180, box: { x1: 0.2537, y1: 0.1922, x2: 0.7463, y2: 0.8078 }, mark: 'still-visible' } },
];

function demoWorst(projectKey) {
  return DEMO_WORST.map((w) => ({
    issueKey: `${projectKey}-${w.n}`,
    summary: w.summary,
    assignee: 'Northside Mechanical',
    confidence: w.confidence,
    reason: w.reason,
    detail: w.detail,
    resolvedAt: new Date(Date.now() - w.days * 86400000 - 3600000).toISOString(),
    doneDaysAgo: w.days,
    hasPhoto: true,
  }));
}

function emptyFixRate(projectKey, days) {
  const trend = monthsBack(days <= 30 ? 2 : days <= 90 ? 4 : 7).map((m) => ({
    ...m, done: 8, verified: 0, broken: 0, review: 0, unverified: 8, judged: 0, passShare: null, verifiedRate: null,
  }));
  const done = trend.length * 8;
  return {
    projectKey, days,
    reported: { done, active: done + 3, rate: done / (done + 3) },
    verified: { rate: null, passShare: null, judged: 0, coverage: 0, fromLive: 0, fromAudit: 0 },
    gapPts: null,
    breakdown: { verified: 0, broken: 0, review: 0, unverified: done },
    trend, offenders: [], worst: [], auditRun: null, lastCompletedAudit: null, generatedAt: new Date().toISOString(),
  };
}

const handlers = {
  async getFixRate({ projectKey, days }) {
    await sleep(scenario === 'slow' ? 2500 : 350);
    if (scenario === 'error') return { error: `Project ${projectKey} wasn't found, or you don't have access to it.` };
    if (scenario === 'auditing' || scenario === 'audit-error') {
      const at = new Date(Date.now() - 120000).toISOString();
      return { ...emptyFixRate(projectKey, days), auditRun: { id: `${projectKey}-run`, state: scenario === 'auditing' ? 'running' : 'error', startedAt: at, finishedAt: null } };
    }
    return scenario === 'empty' ? emptyFixRate(projectKey, days) : demoFixRate(projectKey, days);
  },
  async getWorstThumb({ projectKey, issueKey }) {
    await sleep(scenario === 'slow' ? 3500 : 900);
    const w = DEMO_WORST.find((d) => issueKey === `${projectKey}-${d.n}`);
    return { thumb: w ? w.thumb : null };
  },
  async listProjects({ withTruncated } = {}) {
    await sleep(250);
    // ?cut=1: a site with more projects than the list reads.
    const truncated = new URLSearchParams(window.location.search).get('cut') === '1';
    return withTruncated ? { projects: PROJECTS, truncated } : PROJECTS;
  },
  async findProject({ projectKey }) {
    await sleep(250);
    const key = String(projectKey || '').toUpperCase();
    if (key === 'FAR') return { key, name: 'Far Down The List' };
    return PROJECTS.find((p) => p.key === key) || { error: `Project ${key} wasn't found, or you don't have access to it.` };
  },
};

export async function invoke(name, payload = {}) {
  log('invoke', name, payload);
  const fn = handlers[name];
  if (!fn) return { error: `mock: no resolver ${name}` };
  return fn(payload);
}

export const view = {
  async getContext() {
    return { extension: { type: 'jira:dashboardGadget', entryPoint, gadgetConfiguration, gadget: { id: 'mock-gadget' } } };
  },
  async submit(config) {
    log('view.submit', config);
    await sleep(200);
    gadgetConfiguration = config;
    entryPoint = undefined;
    const url = new URL(window.location.href);
    url.searchParams.delete('mode');
    url.searchParams.set('project', config.projectKey);
    url.searchParams.set('days', String(config.days));
    if (url.searchParams.get('scenario') === 'noconfig') url.searchParams.delete('scenario');
    window.location.href = url.toString();
  },
  async close() {
    log('view.close');
    const url = new URL(window.location.href);
    url.searchParams.delete('mode');
    window.location.href = url.toString();
  },
  theme: {
    async enable() {
      if (params.get('theme') === 'dark') applyDarkTokens();
    },
  },
};

export const router = {
  async open(location) {
    log('router.open', location);
  },
  async navigate(location) {
    log('router.navigate', location);
  },
};

export const showFlag = (opts) => {
  log('showFlag', opts);
  return { close: async () => {} };
};

/** Approximate Atlassian dark-theme token values, enough to eyeball dark-mode safety locally. */
function applyDarkTokens() {
  const tokens = {
    '--ds-surface': '#1f1f21',
    '--ds-surface-sunken': '#18191a',
    '--ds-text': '#cecfd2',
    '--ds-text-subtle': '#a9abaf',
    '--ds-text-subtlest': '#96999e',
    '--ds-border': '#e3e4f21f',
    '--ds-background-neutral': '#ceced912',
    '--ds-background-neutral-hovered': '#ceced91f',
    '--ds-background-selected': '#1c2b42',
    '--ds-text-selected': '#669df1',
    '--ds-background-brand-bold': '#669df1',
    '--ds-background-brand-bold-hovered': '#8fb8f6',
    '--ds-text-inverse': '#1f1f21',
    '--ds-link': '#669df1',
    '--ds-background-input': '#242528',
    '--ds-border-input': '#7e8188',
    '--ds-background-success-bold': '#4bce97',
    '--ds-text-success': '#7ee2b8',
    '--ds-background-danger-bold': '#f87168',
    '--ds-background-danger': '#42221f',
    '--ds-text-danger': '#fd9891',
    '--ds-background-warning-bold': '#fbc828',
    '--ds-background-discovery-bold': '#b8acf6',
    '--ds-background-discovery': '#2b2451',
    '--ds-text-discovery': '#b8acf6',
    '--ds-background-accent-gray-subtler': '#4b4d51',
    '--ds-chart-neutral': '#8c8f97',
  };
  const root = document.documentElement;
  for (const [k, v] of Object.entries(tokens)) root.style.setProperty(k, v);
  root.dataset.colorMode = 'dark';
}

