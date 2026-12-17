#!/usr/bin/env node
/**
 * Ghostline demo seed script (issue #14).
 *
 * Loads fixtures/photos/<case>/ (scripted live cases) and fixtures/photos/history/<nn>/
 * (closed history for the retroactive audit) into a Jira project via the REST API.
 *
 *   JIRA_SITE=https://x.atlassian.net JIRA_EMAIL=me@x.com JIRA_API_TOKEN=... \
 *     node scripts/seed-demo.mjs --dry-run
 *
 * Standalone Node 24 ESM: global fetch / FormData / Blob, no dependencies.
 * See scripts/README.md for every flag. Never logs tokens. Never deletes anything.
 */
import { readFile, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');
export const DEFAULT_PHOTOS_DIR = path.join(REPO_ROOT, 'fixtures', 'photos');
export const SEED_LABEL = 'ghostline-seed';
export const DEMO_LABEL = 'ghostline-demo';
export const HISTORY_LABEL = 'ghostline-history';
export const EXEMPT_LABEL = 'ghostline-exempt';
export const EXPECTED_VALUES = ['pass', 'fail', 'uncertain'];
const PHOTO_EXTS = ['jpg', 'jpeg', 'png', 'heic'];
const MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', heic: 'image/heic' };

export const USAGE = `Usage: node scripts/seed-demo.mjs [options]

Env:  JIRA_SITE, JIRA_EMAIL, JIRA_API_TOKEN   (required unless --dry-run)
      TECH_EMAIL, TECH_API_TOKEN              (optional second account = technician)
      PROJECT_KEY (default FAC), ISSUE_TYPE (default Task)

Options:
  --dry-run          print the plan, no network
  --only <case>      seed one case (its recurrenceOf / reuseAfterFrom dependencies are pulled in)
  --history-only     only history cases (fixtures/photos/history/<nn> or meta.history = true)
  --cases-only       only scripted live cases
  --reset            list issues labelled ${SEED_LABEL} (read-only; never deletes)
  --bypass-label     add ${EXEMPT_LABEL} before closing history issues, remove it after
  --wait <seconds>   delay between before and after photo on history cases (default 5)
  --dir <path>       photos directory (default fixtures/photos)
  -h, --help         this help`;

// ---------------------------------------------------------------------------
// Pure helpers (exported for tests)
// ---------------------------------------------------------------------------

/** Parses CLI args (pass process.argv.slice(2)). Throws on unknown flags / missing values. */
export function parseArgs(argv = []) {
  const opts = {
    dryRun: false,
    only: null,
    historyOnly: false,
    casesOnly: false,
    reset: false,
    bypassLabel: false,
    waitSeconds: 5,
    dir: null,
    help: false,
  };
  const value = (i, flag) => {
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) throw new Error(`${flag} needs a value`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    let arg = argv[i];
    let inline = null;
    if (arg.startsWith('--') && arg.includes('=')) {
      inline = arg.slice(arg.indexOf('=') + 1);
      arg = arg.slice(0, arg.indexOf('='));
    }
    const take = (flag) => {
      if (inline !== null) return inline;
      const v = value(i, flag);
      i++;
      return v;
    };
    switch (arg) {
      case '--dry-run': opts.dryRun = true; break;
      case '--history-only': opts.historyOnly = true; break;
      case '--cases-only': opts.casesOnly = true; break;
      case '--reset': opts.reset = true; break;
      case '--bypass-label': opts.bypassLabel = true; break;
      case '-h': case '--help': opts.help = true; break;
      case '--only': opts.only = take('--only').replace(/\/+$/, ''); break;
      case '--dir': opts.dir = take('--dir'); break;
      case '--wait': {
        const n = Number(take('--wait'));
        if (!Number.isFinite(n) || n < 0) throw new Error('--wait must be a number of seconds >= 0');
        opts.waitSeconds = n;
        break;
      }
      default: throw new Error(`Unknown argument: ${argv[i]}`);
    }
  }
  if (opts.historyOnly && opts.casesOnly) throw new Error('--history-only and --cases-only are mutually exclusive');
  return opts;
}

/** Escapes a value for use inside a double-quoted JQL string literal. */
export function escapeJql(value) {
  return String(value ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/**
 * JQL for the idempotency check: an exact-phrase text search on summary.
 * Text-search operators and quotes are replaced by spaces in the phrase; callers compare the
 * summary exactly on the results.
 */
export function existingIssueJql(projectKey, summary) {
  const phrase = String(summary ?? '')
    .replace(/["\\+\-&|!(){}[\]^~*?:/]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return `project = "${escapeJql(projectKey)}" AND labels = ${SEED_LABEL} AND summary ~ "${escapeJql(`"${phrase}"`)}"`;
}

/** Plain text -> ADF doc. Blank lines split paragraphs; single newlines become hard breaks. */
export function adfParagraphs(text) {
  const paragraphs = String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  return {
    type: 'doc',
    version: 1,
    content: paragraphs.map((p) => {
      const content = [];
      p.split('\n').forEach((line, idx) => {
        if (idx > 0) content.push({ type: 'hardBreak' });
        if (line) content.push({ type: 'text', text: line });
      });
      return { type: 'paragraph', content };
    }),
  };
}

/** Description text for a case (description + location / asset tag lines). */
export function descriptionText(meta = {}) {
  const parts = [];
  if (meta.description) parts.push(String(meta.description));
  const facts = [];
  if (meta.location) facts.push(`Location: ${meta.location}`);
  if (meta.assetTag) facts.push(`Asset tag: ${meta.assetTag}`);
  if (facts.length) parts.push(facts.join('\n'));
  return parts.join('\n\n');
}

async function isDir(p) {
  try {
    return (await stat(p)).isDirectory();
  } catch {
    return false;
  }
}

async function findPhoto(dir, files, base) {
  const match = files
    .filter((f) => {
      const m = /^(.*)\.([^.]+)$/.exec(f);
      return m && m[1].toLowerCase() === base && PHOTO_EXTS.includes(m[2].toLowerCase());
    })
    .sort()[0];
  return match ? path.join(dir, match) : null;
}

async function loadOne(dir, name, { historyDir }) {
  const files = await readdir(dir);
  const c = {
    name,
    dir,
    history: historyDir,
    template: path.basename(name).startsWith('_'),
    meta: {},
    before: await findPhoto(dir, files, 'before'),
    after: await findPhoto(dir, files, 'after'),
    errors: [],
  };
  if (!files.includes('meta.json')) {
    c.errors.push('missing meta.json');
  } else {
    try {
      c.meta = JSON.parse(await readFile(path.join(dir, 'meta.json'), 'utf8'));
    } catch (e) {
      c.errors.push(`meta.json is not valid JSON (${e.message})`);
    }
  }
  const m = c.meta;
  if (m.history === true) c.history = true;
  if (!m.summary || typeof m.summary !== 'string') c.errors.push('meta.summary is required');
  if (m.expected !== undefined && !EXPECTED_VALUES.includes(m.expected)) {
    c.errors.push(`meta.expected must be one of ${EXPECTED_VALUES.join('|')}`);
  }
  if (!c.before) c.errors.push('missing before photo (before.jpg|jpeg|png|heic)');
  if (c.history && !c.after && !m.reuseAfterFrom) c.errors.push('history case needs an after photo (or reuseAfterFrom)');
  if (c.history && !m.resolutionComment) c.errors.push('history case needs meta.resolutionComment');
  return c;
}

/**
 * Reads every case directory under `dir`. Top-level dirs are cases; `history/<nn>/` are history
 * cases named "history/<nn>". Dot-dirs are ignored; `_`-prefixed dirs are templates.
 */
export async function loadCases(dir = DEFAULT_PHOTOS_DIR) {
  if (!(await isDir(dir))) return [];
  const cases = [];
  const entries = (await readdir(dir)).filter((e) => !e.startsWith('.')).sort();
  for (const entry of entries) {
    const full = path.join(dir, entry);
    if (!(await isDir(full))) continue;
    if (entry === 'history') {
      const subs = (await readdir(full)).filter((e) => !e.startsWith('.')).sort();
      for (const sub of subs) {
        const subFull = path.join(full, sub);
        if (await isDir(subFull)) cases.push(await loadOne(subFull, `history/${sub}`, { historyDir: true }));
      }
      continue;
    }
    cases.push(await loadOne(full, entry, { historyDir: false }));
  }
  return cases;
}

/**
 * Orders cases so that recurrenceOf / reuseAfterFrom targets are seeded first (history before
 * live, then by name), applies --only / --history-only / --cases-only, and pulls in dependencies.
 * Throws on unknown --only or a dependency cycle.
 * @returns {Array<object>} plan entries
 */
export function planSeed(cases, opts = {}) {
  const byName = new Map(cases.map((c) => [c.name, c]));
  const kindOf = (c) => (c.history ? 'history' : 'live');
  const depsOf = (c) => [c.meta?.recurrenceOf, c.meta?.reuseAfterFrom].filter(Boolean).map((d) => String(d).replace(/\/+$/, ''));

  let selected;
  if (opts.only) {
    if (!byName.has(opts.only)) throw new Error(`Unknown case "${opts.only}". Known: ${[...byName.keys()].join(', ') || '(none)'}`);
    selected = [byName.get(opts.only)];
  } else if (opts.historyOnly) {
    selected = cases.filter((c) => c.history);
  } else if (opts.casesOnly) {
    selected = cases.filter((c) => !c.history);
  } else {
    selected = [...cases];
  }
  const selectedNames = new Set(selected.map((c) => c.name));
  selected.sort((a, b) => (a.history === b.history ? a.name.localeCompare(b.name) : a.history ? -1 : 1));

  const order = [];
  const state = new Map(); // name -> 'visiting' | 'done'
  const visit = (c, trail) => {
    const s = state.get(c.name);
    if (s === 'done') return;
    if (s === 'visiting') throw new Error(`Dependency cycle: ${[...trail, c.name].join(' -> ')}`);
    state.set(c.name, 'visiting');
    for (const d of depsOf(c)) {
      const dep = byName.get(d);
      if (dep) visit(dep, [...trail, c.name]);
    }
    state.set(c.name, 'done');
    order.push(c);
  };
  for (const c of selected) visit(c, []);

  return order.map((c) => {
    const m = c.meta ?? {};
    const problems = [...c.errors];
    const recurrenceOf = m.recurrenceOf ? String(m.recurrenceOf).replace(/\/+$/, '') : null;
    const reuseAfterFrom = m.reuseAfterFrom ? String(m.reuseAfterFrom).replace(/\/+$/, '') : null;
    if (recurrenceOf && !byName.has(recurrenceOf)) problems.push(`recurrenceOf "${recurrenceOf}" not found`);
    if (recurrenceOf && byName.get(recurrenceOf) && !byName.get(recurrenceOf).history) {
      problems.push(`recurrenceOf "${recurrenceOf}" is not a history (closed) case`);
    }
    let afterFile = c.after;
    if (reuseAfterFrom) {
      const src = byName.get(reuseAfterFrom);
      if (!src) problems.push(`reuseAfterFrom "${reuseAfterFrom}" not found`);
      else if (!src.after) problems.push(`reuseAfterFrom "${reuseAfterFrom}" has no after photo`);
      else afterFile = src.after;
    }
    const kind = kindOf(c);
    return {
      name: c.name,
      kind,
      template: c.template,
      dependency: !selectedNames.has(c.name),
      summary: m.summary ?? null,
      expected: m.expected ?? null,
      meta: m,
      beforeFile: c.before,
      afterFile,
      recurrenceOf,
      reuseAfterFrom,
      problems,
      steps: kind === 'history' ? historySteps(m, reuseAfterFrom, opts) : liveSteps(afterFile),
    };
  });
}

function liveSteps(afterFile) {
  return [
    `create issue + labels ${SEED_LABEL}, ${DEMO_LABEL}`,
    'attach before photo (reporter)',
    'transition to In Progress (if available)',
    `leave open for the live demo${afterFile ? ` (after photo to upload live: ${afterFile})` : ''}`,
  ];
}

function historySteps(meta, reuseAfterFrom, opts) {
  const steps = [
    `create issue + labels ${SEED_LABEL}, ${HISTORY_LABEL}`,
    'attach before photo (reporter)',
    `wait ${opts.waitSeconds ?? 5}s`,
    `attach after photo (technician)${reuseAfterFrom ? ` - SAME BYTES as ${reuseAfterFrom}` : ''}`,
    'add resolution comment (technician)',
  ];
  if (opts.bypassLabel) steps.push(`add label ${EXEMPT_LABEL}`);
  steps.push('transition to Done');
  if (opts.bypassLabel) steps.push(`remove label ${EXEMPT_LABEL}`);
  return steps;
}

// ---------------------------------------------------------------------------
// Jira client (network)
// ---------------------------------------------------------------------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function basicAuth(email, token) {
  return `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}`;
}

export class JiraError extends Error {
  constructor(message, status, body) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

function createClient(site, auth) {
  const base = site.replace(/\/+$/, '');
  async function request(method, apiPath, { body, form, headers = {} } = {}) {
    for (let attempt = 0; ; attempt++) {
      const init = { method, headers: { Accept: 'application/json', Authorization: auth, ...headers } };
      if (form) {
        init.body = form();
        init.headers['X-Atlassian-Token'] = 'no-check';
      } else if (body !== undefined) {
        init.body = JSON.stringify(body);
        init.headers['Content-Type'] = 'application/json';
      }
      const res = await fetch(base + apiPath, init);
      if ((res.status === 429 || res.status === 503) && attempt < 6) {
        const ra = Number(res.headers.get('retry-after'));
        const waitMs = Number.isFinite(ra) && ra > 0 ? ra * 1000 : Math.min(30000, 1000 * 2 ** attempt);
        console.log(`    ... ${res.status} from Jira, retrying in ${Math.round(waitMs / 1000)}s`);
        await sleep(waitMs);
        continue;
      }
      const text = await res.text();
      let json = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        json = null;
      }
      if (!res.ok) {
        const detail = json
          ? [...(json.errorMessages ?? []), ...Object.entries(json.errors ?? {}).map(([k, v]) => `${k}: ${v}`)].join('; ')
          : text.slice(0, 300);
        throw new JiraError(`${method} ${apiPath} -> ${res.status}${detail ? `: ${detail}` : ''}`, res.status, json ?? text);
      }
      return json;
    }
  }
  return { request };
}

// ---------------------------------------------------------------------------
// Seeding steps
// ---------------------------------------------------------------------------

function mimeFor(file) {
  return MIME[path.extname(file).slice(1).toLowerCase()] ?? 'application/octet-stream';
}

async function findExisting(main, projectKey, summary) {
  const res = await main.request('POST', '/rest/api/3/search/jql', {
    body: {
      jql: existingIssueJql(projectKey, summary),
      fields: ['summary', 'status', 'labels', 'attachment'],
      maxResults: 50,
    },
  });
  return (res?.issues ?? []).find((i) => i.fields?.summary === summary) ?? null;
}

async function getIssue(main, key) {
  return main.request('GET', `/rest/api/3/issue/${encodeURIComponent(key)}?fields=summary,status,labels,attachment`);
}

async function createIssue(main, env, entry, labels) {
  const res = await main.request('POST', '/rest/api/3/issue', {
    body: {
      fields: {
        project: { key: env.projectKey },
        issuetype: { name: env.issueType },
        summary: entry.summary,
        description: adfParagraphs(descriptionText(entry.meta) || entry.summary),
        labels,
      },
    },
  });
  return res.key;
}

async function attach(client, key, file, uploadName) {
  const bytes = await readFile(file);
  const name = uploadName + path.extname(file).toLowerCase();
  await client.request('POST', `/rest/api/3/issue/${encodeURIComponent(key)}/attachments`, {
    form: () => {
      const fd = new FormData();
      fd.append('file', new Blob([bytes], { type: mimeFor(file) }), name);
      return fd;
    },
  });
  return { name, size: bytes.length };
}

async function addComment(client, key, text) {
  await client.request('POST', `/rest/api/3/issue/${encodeURIComponent(key)}/comment`, { body: { body: adfParagraphs(text) } });
}

async function editLabels(main, key, label, op) {
  await main.request('PUT', `/rest/api/3/issue/${encodeURIComponent(key)}`, {
    body: { update: { labels: [{ [op]: label }] } },
  });
}

async function transitions(main, key) {
  const res = await main.request('GET', `/rest/api/3/issue/${encodeURIComponent(key)}/transitions`);
  return res?.transitions ?? [];
}

async function doTransition(main, key, t) {
  await main.request('POST', `/rest/api/3/issue/${encodeURIComponent(key)}/transitions`, { body: { transition: { id: t.id } } });
}

const isDone = (issue) => issue?.fields?.status?.statusCategory?.key === 'done';
const hasAttachment = (issue, prefix) =>
  (issue?.fields?.attachment ?? []).some((a) => String(a.filename ?? '').toLowerCase().startsWith(prefix));

async function seedLive(ctx, entry, result) {
  const { main, env } = ctx;
  let issue = await findExisting(main, env.projectKey, entry.summary);
  if (issue) {
    result.key = issue.key;
    result.note = 'exists';
  } else {
    result.key = await createIssue(main, env, entry, [SEED_LABEL, DEMO_LABEL]);
    result.note = 'created';
    issue = await getIssue(main, result.key);
  }
  if (!hasAttachment(issue, 'before')) {
    await attach(main, result.key, entry.beforeFile, 'before');
    result.note += ', before attached';
  }
  const status = issue?.fields?.status;
  if (status?.statusCategory?.key === 'new') {
    const ts = await transitions(main, result.key);
    const t =
      ts.find((x) => String(x.to?.name ?? x.name).toLowerCase() === 'in progress') ??
      ts.find((x) => x.to?.statusCategory?.key === 'indeterminate');
    if (t) {
      await doTransition(main, result.key, t);
      result.note += `, -> ${t.to?.name ?? t.name}`;
    } else {
      result.note += ', no In Progress transition';
    }
  }
  result.status = 'ok';
}

async function seedHistory(ctx, entry, result) {
  const { main, tech, env, opts } = ctx;
  let issue = await findExisting(main, env.projectKey, entry.summary);
  if (issue) {
    result.key = issue.key;
    if (isDone(issue)) {
      result.status = 'ok';
      result.note = 'exists (Done)';
      return;
    }
    result.note = 'exists, resuming';
  } else {
    result.key = await createIssue(main, env, entry, [SEED_LABEL, HISTORY_LABEL]);
    result.note = 'created';
    issue = await getIssue(main, result.key);
  }
  const key = result.key;
  if (!hasAttachment(issue, 'before')) await attach(main, key, entry.beforeFile, 'before');
  if (!hasAttachment(issue, 'after')) {
    if (opts.waitSeconds > 0) await sleep(opts.waitSeconds * 1000);
    await attach(tech, key, entry.afterFile, 'after');
    if (entry.meta.resolutionComment) await addComment(tech, key, entry.meta.resolutionComment);
    result.note += entry.reuseAfterFrom ? `, after = reused bytes of ${entry.reuseAfterFrom}` : ', after attached';
  }

  const ts = await transitions(main, key);
  const done = ts.find((t) => t.to?.statusCategory?.key === 'done');
  if (!done) {
    result.status = 'error';
    result.note += ', no transition to a Done-category status available';
    return;
  }
  if (opts.bypassLabel) await editLabels(main, key, EXEMPT_LABEL, 'add');
  try {
    await doTransition(main, key, done);
    result.status = 'ok';
    result.note += `, -> ${done.to?.name ?? 'Done'}`;
  } catch (e) {
    result.status = 'blocked';
    result.note += `, Done transition rejected: ${e.message}`;
    if (!opts.bypassLabel) result.note += ' (likely the Ghostline validator; re-run with --bypass-label)';
  } finally {
    if (opts.bypassLabel) {
      try {
        await editLabels(main, key, EXEMPT_LABEL, 'remove');
      } catch (e) {
        result.note += `, WARNING could not remove ${EXEMPT_LABEL}: ${e.message}`;
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

function table(rows, headers) {
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i] ?? '').length)));
  const line = (cells) => cells.map((c, i) => String(c ?? '').padEnd(widths[i])).join('  ');
  return [line(headers), widths.map((w) => '-'.repeat(w)).join('  '), ...rows.map(line)].join('\n');
}

function printPlan(plan, opts) {
  console.log(`Plan: ${plan.length} case(s)${opts.dryRun ? ' (dry run, no network)' : ''}\n`);
  plan.forEach((p, i) => {
    const tags = [p.kind, p.expected && `expected ${p.expected}`, p.dependency && 'dependency', p.template && 'template: skipped in a live run unless --only']
      .filter(Boolean)
      .join(', ');
    console.log(`${String(i + 1).padStart(2)}. ${p.name}  [${tags}]`);
    console.log(`    summary: ${p.summary ?? '(missing)'}`);
    if (p.recurrenceOf) console.log(`    recurrence of: ${p.recurrenceOf}`);
    for (const s of p.steps) console.log(`    - ${s}`);
    for (const pr of p.problems) console.log(`    ! ${pr}`);
  });
  console.log('');
}

async function writeOutput(file, env, results) {
  let existing = {};
  try {
    existing = JSON.parse(await readFile(file, 'utf8'));
  } catch {
    existing = {};
  }
  const cases = { ...(existing.cases ?? {}) };
  for (const r of results) {
    if (r.key) cases[r.name] = { issueKey: r.key, kind: r.kind, expected: r.expected, status: r.status, liveAfterFile: r.liveAfterFile ?? undefined };
  }
  const out = { generatedAt: new Date().toISOString(), site: env.site, projectKey: env.projectKey, cases };
  await writeFile(file, JSON.stringify(out, null, 2) + '\n');
}

function readEnv() {
  let site = (process.env.JIRA_SITE ?? '').trim();
  if (site && !/^https?:\/\//.test(site)) site = `https://${site}`;
  return {
    site: site.replace(/\/+$/, ''),
    email: process.env.JIRA_EMAIL ?? '',
    token: process.env.JIRA_API_TOKEN ?? '',
    techEmail: process.env.TECH_EMAIL ?? '',
    techToken: process.env.TECH_API_TOKEN ?? '',
    projectKey: process.env.PROJECT_KEY || 'FAC',
    issueType: process.env.ISSUE_TYPE || 'Task',
  };
}

async function listSeeded(main, env) {
  const rows = [];
  let nextPageToken;
  do {
    const res = await main.request('POST', '/rest/api/3/search/jql', {
      body: {
        jql: `project = "${escapeJql(env.projectKey)}" AND labels = ${SEED_LABEL} ORDER BY created ASC`,
        fields: ['summary', 'status', 'labels'],
        maxResults: 100,
        ...(nextPageToken ? { nextPageToken } : {}),
      },
    });
    for (const i of res?.issues ?? []) {
      rows.push([i.key, i.fields?.status?.name ?? '', (i.fields?.labels ?? []).join(','), i.fields?.summary ?? '']);
    }
    nextPageToken = res?.nextPageToken;
  } while (nextPageToken);
  console.log(`${rows.length} issue(s) labelled ${SEED_LABEL} in ${env.projectKey} (nothing was changed or deleted):\n`);
  if (rows.length) console.log(table(rows, ['Key', 'Status', 'Labels', 'Summary']));
  console.log(`\nTo remove them, delete or archive them yourself in Jira (JQL: labels = ${SEED_LABEL}).`);
}

export async function main(argv = process.argv.slice(2)) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    console.error(`${e.message}\n\n${USAGE}`);
    return 2;
  }
  if (opts.help) {
    console.log(USAGE);
    return 0;
  }
  const dir = opts.dir ? path.resolve(opts.dir) : DEFAULT_PHOTOS_DIR;
  const env = readEnv();

  const needNetwork = !opts.dryRun;
  if (needNetwork) {
    const missing = ['JIRA_SITE', 'JIRA_EMAIL', 'JIRA_API_TOKEN'].filter((k) => !process.env[k]);
    if (missing.length) {
      console.error(`Missing env: ${missing.join(', ')}. Use --dry-run to only print the plan.`);
      return 2;
    }
  }
  const main = needNetwork ? createClient(env.site, basicAuth(env.email, env.token)) : null;
  const hasTech = Boolean(env.techEmail && env.techToken);
  const tech = needNetwork && hasTech ? createClient(env.site, basicAuth(env.techEmail, env.techToken)) : main;

  if (opts.reset) {
    if (opts.dryRun) {
      console.log(`--reset --dry-run: would list issues with label ${SEED_LABEL} in ${env.projectKey}. Nothing is ever deleted.`);
      return 0;
    }
    await listSeeded(main, env);
    return 0;
  }

  const cases = await loadCases(dir);
  if (!cases.length) {
    console.log(`No cases found in ${dir}. See fixtures/photos/README.md.`);
    return 0;
  }
  let plan;
  try {
    plan = planSeed(cases, opts);
  } catch (e) {
    console.error(e.message);
    return 2;
  }
  console.log(`Ghostline seed -> ${env.site || '(JIRA_SITE unset)'} project ${env.projectKey}, issue type ${env.issueType}`);
  console.log(`Technician account: ${hasTech ? 'TECH_EMAIL (separate author)' : 'same as JIRA_EMAIL (set TECH_EMAIL/TECH_API_TOKEN for distinct authors)'}\n`);
  printPlan(plan, opts);
  if (opts.dryRun) return 0;

  const ctx = { main, tech, env, opts };
  const results = [];
  const failed = new Set();
  for (const entry of plan) {
    const result = {
      name: entry.name,
      kind: entry.kind,
      expected: entry.expected,
      key: null,
      status: 'skipped',
      note: '',
      liveAfterFile: entry.kind === 'live' && entry.afterFile ? path.relative(REPO_ROOT, entry.afterFile) : null,
    };
    results.push(result);
    if (entry.template && opts.only !== entry.name) {
      result.note = 'template (name starts with _)';
      console.log(`- ${entry.name}: skipped (template)`);
      continue;
    }
    if (entry.problems.length) {
      result.status = 'invalid';
      result.note = entry.problems.join('; ');
      failed.add(entry.name);
      console.log(`- ${entry.name}: skipped, ${result.note}`);
      continue;
    }
    const brokenDep = [entry.recurrenceOf, entry.reuseAfterFrom].find((d) => d && failed.has(d));
    if (brokenDep) {
      result.note = `dependency ${brokenDep} failed`;
      failed.add(entry.name);
      console.log(`- ${entry.name}: skipped, ${result.note}`);
      continue;
    }
    console.log(`- ${entry.name} ...`);
    try {
      if (entry.kind === 'history') await seedHistory(ctx, entry, result);
      else await seedLive(ctx, entry, result);
    } catch (e) {
      result.status = 'error';
      result.note = [result.note, e.message].filter(Boolean).join(', ');
    }
    if (result.status !== 'ok') failed.add(entry.name);
    console.log(`  ${entry.name}  ${result.key ?? '-'}  ${result.status}: ${result.note}`);
  }

  const outFile = path.join(dir, '.seed-output.json');
  await writeOutput(outFile, env, results);

  console.log('\nSummary\n');
  console.log(
    table(
      results.map((r) => [r.name, r.kind, r.expected ?? '', r.key ?? '-', r.status, r.note]),
      ['Case', 'Kind', 'Expected', 'Issue', 'Result', 'Note'],
    ),
  );
  const live = results.filter((r) => r.kind === 'live' && r.key && r.liveAfterFile);
  if (live.length) {
    console.log('\nLive demo: upload these after photos in the Ghostline panel');
    for (const r of live) console.log(`  ${r.key}  ${r.name}  ${r.liveAfterFile}`);
  }
  if (results.some((r) => r.status === 'blocked') && !opts.bypassLabel) {
    console.log(`\nSome Done transitions were blocked. Re-run with --bypass-label (adds ${EXEMPT_LABEL} temporarily).`);
  }
  console.log(`\nCase -> issue key map written to ${path.relative(REPO_ROOT, outFile)}`);
  return results.some((r) => r.status === 'error' || r.status === 'blocked' || r.status === 'invalid') ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().then(
    (code) => process.exit(code),
    (e) => {
      console.error(e?.message ?? e);
      process.exit(1);
    },
  );
}
