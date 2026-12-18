// Confluence "Fix Quality Report": turns a Ghostline audit (run + items + summary) into a Confluence
// storage-format (XHTML) page body. Pure: no I/O, so it is fully unit tested and reused by the audit
// page resolver and the `publish-audit-report` Rovo/MCP action.
import { VERDICT } from '../contracts.js';
import { certaintyText } from '../pipeline/verdict.js';

export const MAX_BROKEN_ROWS = 100;
export const MAX_UNCERTAIN_ROWS = 25;
export const MAX_CLUSTERS = 20;
export const MAX_RECURRENCES = 50;
/** At or above this still-broken rate the headline uses the warning panel instead of info. */
export const WARN_RATE = 0.1;

const FLAG_COPY = {
  after_identical_to_before: ['After photo same as before photo', 'The after photo is the same picture as the before photo.'],
  after_reused_from_other_issue: ['Reused photo', 'The after photo is already attached to another work item.'],
  after_similar_to_other_issue: ['Looks like a photo on another work item', 'The after photo closely resembles a photo on another work item.'],
  after_captured_before_ticket: ['Taken before the report', 'The after photo was taken before this work item was reported.'],
  after_captured_before_before: ['After photo older than before photo', 'The after photo was taken earlier than the before photo.'],
  gps_mismatch: ['Taken far apart', 'The before and after photos were taken far apart.'],
  no_exif: ['No capture time or location', "The after photo has no capture time or location (a screenshot, an edited photo, or one sent through a messaging app), so Ghostline can't date it."],
  low_alignment: ['Different angle', 'The after photo was not lined up with the ghost of the before photo.'],
};

/** Escapes text for XHTML element content and attribute values. Strips XML-illegal control characters. */
export function esc(value) {
  return String(value ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function pct(rate) {
  const n = Number(rate);
  if (!Number.isFinite(n)) return '0%';
  const v = Math.round(n * 1000) / 10;
  return `${Number.isInteger(v) ? v : v.toFixed(1)}%`;
}

/** Returns `timeZone` if it is a valid IANA zone (e.g. "America/New_York"), else null (UTC). */
export function validTimeZone(timeZone) {
  if (typeof timeZone !== 'string' || !timeZone || timeZone.length > 64) return null;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone }).format(0);
    return timeZone;
  } catch {
    return null;
  }
}

function toDate(value) {
  const d = value instanceof Date ? value : new Date(value ?? Date.now());
  return Number.isNaN(d.getTime()) ? new Date() : d;
}

/**
 * YYYY-MM-DD of a date-ish value in `timeZone` (the publisher's own day; UTC when omitted or
 * invalid); falls back to today.
 */
export function isoDate(value, timeZone) {
  const d = toDate(value);
  const tz = validTimeZone(timeZone);
  if (!tz || tz === 'UTC') return d.toISOString().slice(0, 10);
  return d.toLocaleDateString('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
}

/** "YYYY-MM-DD HH:MM <zone>" in `timeZone` (UTC when omitted or invalid). */
export function isoMinute(value, timeZone) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  const tz = validTimeZone(timeZone);
  if (!tz || tz === 'UTC') return `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZoneName: 'short',
    })
      .formatToParts(d)
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute} ${parts.timeZoneName || tz}`;
}

/**
 * Page title. One page per project per day: re-publishing the same day updates the page in place.
 * "Day" is the publisher's day in `timeZone` (from the browser), or the UTC day when unknown.
 * @param {string} projectKey
 * @param {Date|string} [date]
 * @param {string} [timeZone] IANA zone, e.g. "America/New_York"
 */
export function buildReportTitle(projectKey, date = new Date(), timeZone) {
  return `Ghostline Fix Quality Report — ${projectKey} — ${isoDate(date, timeZone)}`;
}

/** Normalizes a site base ("https://x.atlassian.net" or ".../wiki") to the bare site URL, or ''. */
export function siteRoot(base) {
  if (typeof base !== 'string' || !/^https:\/\/[^/\s]+/i.test(base)) return '';
  return base.replace(/\/+$/, '').replace(/\/wiki$/i, '');
}

function flagCode(f) {
  return typeof f === 'string' ? f : f?.code;
}

function listOf(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string' && value) {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

export function flagLabel(code) {
  return FLAG_COPY[code]?.[0] ?? String(code ?? '').replace(/_/g, ' ');
}

// ---------- storage-format building blocks ----------

const param = (name, value) => `<ac:parameter ac:name="${esc(name)}">${esc(value)}</ac:parameter>`;

/** Panel macro: info | note | warning | tip (Confluence's built-in panels). */
export function panel(kind, title, innerXhtml) {
  return (
    `<ac:structured-macro ac:name="${esc(kind)}" ac:schema-version="1">` +
    (title ? param('title', title) : '') +
    `<ac:rich-text-body>${innerXhtml}</ac:rich-text-body></ac:structured-macro>`
  );
}

const STATUS_COLOUR = { pass: 'Green', fail: 'Red', uncertain: 'Yellow', skipped: 'Grey' };
const STATUS_TITLE = { pass: 'Verified', fail: 'Still broken', uncertain: 'Needs review', skipped: 'Skipped' };

/** Status lozenge macro for a verdict. */
export function lozenge(verdict) {
  const v = STATUS_COLOUR[verdict] ? verdict : 'skipped';
  return `<ac:structured-macro ac:name="status" ac:schema-version="1">${param('colour', STATUS_COLOUR[v])}${param('title', STATUS_TITLE[v])}</ac:structured-macro>`;
}

const ISSUE_KEY_RE = /^[A-Z][A-Z0-9_]*-\d+$/;

/**
 * Link to a Jira work item. With a known site URL we use a plain link (always renders, no app link
 * needed). Without one we print the plain key: a Jira macro with no server/serverId renders as
 * "Unable to locate Jira server" on Cloud, which is worse than text.
 */
export function issueLink(issueKey, site) {
  const key = String(issueKey ?? '').toUpperCase();
  if (!ISSUE_KEY_RE.test(key)) return esc(issueKey);
  if (site) return `<a href="${esc(`${site}/browse/${key}`)}">${esc(key)}</a>`;
  return esc(key);
}

function table(headers, rows) {
  const head = `<tr>${headers.map((h) => `<th><p><strong>${esc(h)}</strong></p></th>`).join('')}</tr>`;
  const body = rows.map((cells) => `<tr>${cells.map((c) => `<td><p>${c}</p></td>`).join('')}</tr>`).join('');
  return `<table data-layout="default"><tbody>${head}${body}</tbody></table>`;
}

function truncate(s, n) {
  const str = String(s ?? '').replace(/\s+/g, ' ').trim();
  return str.length > n ? `${str.slice(0, n - 1)}…` : str;
}

// ---------- derived numbers ----------

/** Per-assignee rows with the real fix rate (verified fixed / audited). Accepts summary.byAssignee. */
export function assigneeRows(byAssignee = [], items = []) {
  let rows = Array.isArray(byAssignee) ? byAssignee : [];
  if (!rows.length && items.length) {
    const m = new Map();
    for (const it of items) {
      if (![VERDICT.PASS, VERDICT.FAIL, VERDICT.UNCERTAIN].includes(it.verdict)) continue;
      const name = it.assignee || 'Unassigned';
      const r = m.get(name) ?? { name, total: 0, fail: 0, uncertain: 0 };
      r.total++;
      if (it.verdict === VERDICT.FAIL) r.fail++;
      if (it.verdict === VERDICT.UNCERTAIN) r.uncertain++;
      m.set(name, r);
    }
    rows = [...m.values()];
  }
  return rows
    .map((r) => {
      const total = Number(r.total) || 0;
      const fail = Number(r.fail) || 0;
      const uncertain = Number(r.uncertain) || 0;
      const pass = Math.max(0, total - fail - uncertain);
      return {
        name: r.name || 'Unassigned',
        total,
        pass,
        fail,
        uncertain,
        realFixRate: total ? pass / total : 0,
        stillBrokenRate: total ? fail / total : 0,
      };
    })
    .filter((r) => r.total > 0)
    .sort((a, b) => a.realFixRate - b.realFixRate || b.fail - a.fail || b.total - a.total || a.name.localeCompare(b.name));
}

/** Headline numbers, tolerant of a partial or missing summary. */
export function headlineOf(summary = {}, run = {}) {
  const counts = { pass: 0, fail: 0, uncertain: 0, skipped: 0, ...(summary.counts ?? run?.counts ?? {}) };
  const judged = Number(summary.judged) || counts.pass + counts.fail + counts.uncertain;
  const rate = summary.stillBrokenRate ?? (judged ? counts.fail / judged : 0);
  const upper = summary.stillBrokenUpperBound ?? (judged ? (counts.fail + counts.uncertain) / judged : 0);
  return { counts, judged, rate: Number(rate) || 0, upper: Number(upper) || 0 };
}

// ---------- sections ----------

function headlineSection(run, h, projectKey) {
  const active = run?.state === 'queued' || run?.state === 'running';
  if (!h.judged) {
    return panel(
      'note',
      'No audited work items yet',
      `<p>The latest audit of ${esc(projectKey)} found ${esc(run?.total ?? 0)} Done work items, ` +
        `${esc(run?.eligible ?? 0)} of which had a before and after photo to check. ` +
        (active ? 'It is still running; publish again when it finishes.' : 'Attach a before photo and an after photo to Done work items, then run a new audit.') +
        '</p>',
    );
  }
  const kind = h.rate >= WARN_RATE ? 'warning' : 'info';
  const title = `${pct(h.rate)} of Done work items still show the problem`;
  const lines = [
    `<p><strong>${esc(h.counts.fail)} of ${esc(h.judged)}</strong> audited Done work items in <strong>${esc(projectKey)}</strong> ` +
      'still show the reported problem in their own after photo.</p>',
  ];
  if (h.counts.uncertain) {
    lines.push(
      `<p>Up to <strong>${esc(pct(h.upper))}</strong> if the ${esc(h.counts.uncertain)} work item(s) that need review ` +
        'turn out to be broken too. They are waiting in the Ghostline review queue.</p>',
    );
  }
  lines.push(`<p>Only ${esc(pct(h.judged ? h.counts.pass / h.judged : 0))} were verified as fixed.</p>`);
  if (active) lines.push('<p><em>Partial results: the audit was still running when this page was published.</em></p>');
  if (run?.state === 'error') lines.push('<p><em>The audit stopped early; these are partial results.</em></p>');
  return panel(kind, title, lines.join(''));
}

function statsSection(run, h, summary, timeZone) {
  const rows = [
    ['Look-back window', `${esc(run?.days ?? '?')} days`],
    ['Done work items found', esc(run?.total ?? 0)],
    ['With a before and an after photo', esc(run?.eligible ?? 0)],
    ['Audited', esc(h.judged)],
    [`${lozenge('pass')} Verified`, esc(h.counts.pass)],
    [`${lozenge('fail')} Still broken`, esc(h.counts.fail)],
    [`${lozenge('uncertain')} Needs review`, esc(h.counts.uncertain)],
    [`${lozenge('skipped')} Skipped (unusable photos)`, esc(h.counts.skipped)],
    ['Reused photos', esc(summary.reusedPhotos ?? run?.reusedPhotos ?? 0)],
    ['Problems that came back', esc((summary.recurrences ?? []).length || run?.recurrences || 0)],
    ['Audit started', esc(isoMinute(run?.startedAt, timeZone))],
    ['Audit finished', esc(run?.finishedAt ? isoMinute(run.finishedAt, timeZone) : run?.state ?? '')],
  ];
  return `<h2>At a glance</h2>${table(['Measure', 'Value'], rows)}`;
}

function assigneeSection(rows) {
  if (!rows.length) return '';
  const body = rows.map((r) => [
    esc(r.name),
    esc(r.total),
    esc(r.pass),
    esc(r.fail),
    esc(r.uncertain),
    `<strong>${esc(pct(r.realFixRate))}</strong>`,
  ]);
  return (
    '<h2>Real fix rate by assignee</h2>' +
    '<p>Real fix rate = work items whose after photo proves the fix ÷ audited work items. ' +
    'Sorted worst first. Every row was closed as Done, so the reported fix rate for each of them is 100%.</p>' +
    table(['Assignee', 'Audited', 'Verified', 'Still broken', 'Needs review', 'Real fix rate'], body)
  );
}

function itemRows(list, site) {
  return list.map((it) => {
    const flags = listOf(it.flags).map(flagCode).filter(Boolean);
    const reason = listOf(it.reasons)[0] ?? it.reason ?? '';
    return [
      issueLink(it.issueKey, site),
      esc(truncate(it.summary, 120)),
      esc(it.assignee || 'Unassigned'),
      it.confidence == null || !Number.isFinite(Number(it.confidence)) ? '' : esc(certaintyText(Math.round(Number(it.confidence)))),
      esc(truncate(reason, 220)) + (flags.length ? `<br/><em>${esc(flags.map(flagLabel).join(', '))}</em>` : ''),
    ];
  });
}

function sortByConfidence(list) {
  return [...list].sort(
    (a, b) => (Number(b.confidence) || 0) - (Number(a.confidence) || 0) || String(a.issueKey).localeCompare(String(b.issueKey), 'en', { numeric: true }),
  );
}

function brokenSection(items, site) {
  const broken = sortByConfidence(items.filter((i) => i.verdict === VERDICT.FAIL));
  if (!broken.length) {
    return '<h2>Still broken</h2><p>No audited Done work item still shows the problem.</p>';
  }
  const shown = broken.slice(0, MAX_BROKEN_ROWS);
  const more = broken.length - shown.length;
  return (
    `<h2>Still broken (${esc(broken.length)})</h2>` +
    '<p>Closed as Done, but the after photo still shows the reported problem, or a photo check failed (for example, a reused photo). ' +
    'Most certain first. Consider reopening these.</p>' +
    table(['Work item', 'Summary', 'Assignee', 'Certainty', 'Why'], itemRows(shown, site)) +
    (more > 0 ? `<p><em>…and ${esc(more)} more. See the Ghostline Audit page in Jira for the full list.</em></p>` : '')
  );
}

function uncertainSection(items, site) {
  const list = sortByConfidence(items.filter((i) => i.verdict === VERDICT.UNCERTAIN));
  if (!list.length) return '';
  const shown = list.slice(0, MAX_UNCERTAIN_ROWS);
  return (
    `<h2>Waiting for review (${esc(list.length)})</h2>` +
    '<p>The photos did not settle it. A reviewer decides in the Ghostline review queue; every decision tunes the pass threshold.</p>' +
    table(['Work item', 'Summary', 'Assignee', 'Certainty', 'Why'], itemRows(shown, site)) +
    (list.length > shown.length ? `<p><em>…and ${esc(list.length - shown.length)} more in the review queue.</em></p>` : '')
  );
}

function clustersSection(clusters, site) {
  const list = (clusters ?? []).filter((c) => Array.isArray(c) && c.length);
  if (!list.length) return '';
  const rows = list.slice(0, MAX_CLUSTERS).map((c, i) => [esc(i + 1), esc(c.length), c.map((k) => issueLink(k, site)).join(', ')]);
  return (
    `<h2>Reused photos (${esc(list.length)})</h2>` +
    '<p>Groups of work items whose after photos are the same picture. ' +
    'One photo cannot prove several different repairs. This comes from the photo checks, which compare photo fingerprints and need no visual check.</p>' +
    table(['Group', 'Work items', 'Keys'], rows)
  );
}

function recurrencesSection(recurrences, items, site) {
  const list = (recurrences ?? []).filter((r) => r?.issueKey && r?.of);
  if (!list.length) return '';
  const byKey = new Map(items.map((i) => [i.issueKey, i]));
  const rows = list.slice(0, MAX_RECURRENCES).map((r) => [
    issueLink(r.of, site),
    esc(truncate(byKey.get(r.of)?.summary, 90)),
    issueLink(r.issueKey, site),
    esc(truncate(byKey.get(r.issueKey)?.summary, 90)),
  ]);
  return (
    `<h2>Problems that came back (${esc(list.length)})</h2>` +
    '<p>A newer work item\'s before photo matches an older work item\'s after photo: the same broken thing was reported again.</p>' +
    table(['Closed as fixed', 'Summary', 'Came back as', 'Summary'], rows)
  );
}

function flagsSection(flagCounts) {
  const entries = Object.entries(flagCounts ?? {}).filter(([, n]) => Number(n) > 0).sort((a, b) => b[1] - a[1]);
  if (!entries.length) return '';
  return (
    '<h2>Photo check findings</h2>' +
    table(
      ['Finding', 'Work items', 'What it means'],
      entries.map(([code, n]) => [esc(flagLabel(code)), esc(n), esc(FLAG_COPY[code]?.[1] ?? '')]),
    )
  );
}

function methodologySection() {
  return (
    '<h2>How Ghostline checked each work item</h2>' +
    '<ol>' +
    '<li><p><strong>Photo checks first.</strong> Capture time against the work item and the before photo, the distance between where the two photos were taken, ' +
    'and a fingerprint of every photo to catch an after photo that is the same as the before photo or reused from another work item. These checks are fixed rules, not judgment calls.</p></li>' +
    '<li><p><strong>Same place?</strong> Claude vision compares the full before and after photos to confirm they show the same asset and location.</p></li>' +
    '<li><p><strong>Fixed?</strong> Ghostline first finds the reported problem in the before photo using the work item\'s own wording, ' +
    'finds the same area in the after photo, and compares close-ups of both. Comparing whole photos misses most small changes; close-ups do not.</p></li>' +
    '<li><p><strong>Matches the comment?</strong> The after photo is checked against the technician\'s resolution comment.</p></li>' +
    '<li><p><strong>Review and calibration.</strong> Results Ghostline is unsure about go to the review queue. Reviewer decisions become worked examples and ' +
    'adjust the project\'s pass threshold, so the audit gets more accurate the more it is used.</p></li>' +
    '</ol>' +
    '<p>Still-broken rate = still broken ÷ audited (verified + still broken + needs review). The upper bound also counts the ones that need review. ' +
    'Work items without a usable before and after photo are skipped and not counted.</p>'
  );
}

/**
 * Builds the Confluence storage-format body for a Ghostline audit.
 * @param {object|null} run      AuditRun (contracts.js)
 * @param {object[]} items       normalized audit items
 * @param {object} summary       summarizeAudit() output
 * @param {{site?:string, projectKey?:string, projectName?:string, generatedAt?:Date|string, timeZone?:string}} [opts]
 *   timeZone: IANA zone used for dates/times on the page (UTC when omitted)
 * @returns {string} XHTML storage body
 */
export function buildReportStorage(run, items = [], summary = {}, opts = {}) {
  const list = Array.isArray(items) ? items : [];
  const sum = summary ?? {};
  const site = siteRoot(opts.site);
  const projectKey = opts.projectKey || run?.projectKey || 'this project';
  const generatedAt = opts.generatedAt ? new Date(opts.generatedAt) : new Date();
  const timeZone = validTimeZone(opts.timeZone);
  if (!run) {
    return panel('note', 'No audit yet', `<p>Ghostline has not audited ${esc(projectKey)} yet. Run an audit from the Ghostline Audit page in Jira, then publish again.</p>`);
  }
  const h = headlineOf(sum, run);
  const intro =
    `<p>Retroactive proof-of-fix audit of <strong>${esc(opts.projectName ? `${opts.projectName} (${projectKey})` : projectKey)}</strong>: ` +
    `every Done work item from the last ${esc(run.days ?? '?')} days with a before and an after photo was re-checked by Ghostline. ` +
    'Nothing in Jira was changed by this audit.</p>';
  const footer =
    '<hr/>' +
    `<p><sub>Generated by Ghostline on ${esc(isoMinute(generatedAt, timeZone))} from audit run ${esc(run.id ?? '')}. ` +
    `Re-publishing on the same day (${esc(timeZone || 'UTC')}) updates this page; earlier versions stay in the page history.</sub></p>`;
  return [
    headlineSection(run, h, projectKey),
    intro,
    statsSection(run, h, sum, timeZone),
    assigneeSection(assigneeRows(sum.byAssignee, list)),
    brokenSection(list, site),
    uncertainSection(list, site),
    clustersSection(sum.reusedClusters, site),
    recurrencesSection(sum.recurrences, list, site),
    flagsSection(sum.flagCounts),
    methodologySection(),
    footer,
  ]
    .filter(Boolean)
    .join('');
}
