/**
 * In-memory Confluence Cloud REST v2 fake for the Ghostline e2e suite (reached through
 * api.asUser().requestConfluence(route`...`), see fakes/forge.js).
 *
 *   GET  /wiki/api/v2/spaces?type&status&sort&limit&cursor&keys   (cursor paging, `_links.next`)
 *   GET  /wiki/api/v2/spaces/{id}/operations                       (create:page only for writers)
 *   GET  /wiki/api/v2/pages?space-id&title&status&limit
 *   POST /wiki/api/v2/pages                                        (unique title per space, 403 for readers)
 *   PUT  /wiki/api/v2/pages/{id}                                   (version.number must be current + 1)
 *
 * Page bodies must be `storage` representation and well-formed XHTML (Confluence rejects anything
 * else with 400), so a malformed report fails loudly. Unknown routes are recorded in `unhandled`.
 */
export const WIKI_BASE = 'https://fake-site.atlassian.net/wiki';
const SPACE_TYPES = ['global', 'personal', 'collaboration', 'knowledge_base'];

const clone = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
const json = (status, body) => new Response(body == null ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const error = (status, title) => json(status, { errors: [{ status, code: String(status), title, detail: null }] });

/** Throws when `xhtml` is not well-formed (balanced tags, quoted attributes, valid entities). */
export function assertWellFormedXhtml(xhtml) {
  const src = String(xhtml)
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '');
  const bad = src.match(/&(?!(?:[a-zA-Z][a-zA-Z0-9]*|#\d+|#x[0-9a-fA-F]+);)/);
  if (bad) throw new Error(`unescaped & near «${src.slice(bad.index, bad.index + 30)}»`);
  const stack = [];
  const re = /<(\/?)([a-zA-Z][\w:.-]*)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|<|>/g;
  let m;
  while ((m = re.exec(src))) {
    if (m[0] === '<') throw new Error(`stray < near «${src.slice(m.index, m.index + 40)}»`);
    if (m[0] === '>') throw new Error(`stray > near «${src.slice(Math.max(0, m.index - 40), m.index + 1)}»`);
    const [, closing, name, , selfClosing] = m;
    if (selfClosing) continue;
    if (closing) {
      const open = stack.pop();
      if (open !== name) throw new Error(`</${name}> closes <${open ?? 'nothing'}>`);
    } else stack.push(name);
  }
  if (stack.length) throw new Error(`unclosed <${stack.join('>, <')}>`);
}

export class FakeConfluence {
  constructor() {
    this.reset();
  }

  reset() {
    this.spaces = new Map(); // id -> { id, key, name, type, authorId, writers:Set|null, readers:Set|null }
    this.pages = new Map(); // id -> page record
    this.requests = [];
    this.unhandled = [];
    /** Space types this site's /spaces accepts (older sites reject newer enum values with 400). */
    this.supportedTypes = [...SPACE_TYPES];
    this.nextSpaceId = 300000;
    this.nextPageId = 400000;
  }

  /** writers/readers: account ids (null = everyone). */
  addSpace({ key, name = `${key} space`, type = 'global', authorId = null, writers = null, readers = null }) {
    const id = String(this.nextSpaceId++);
    const s = { id, key, name, type, authorId, writers: writers && new Set(writers), readers: readers && new Set(readers) };
    this.spaces.set(id, s);
    return s;
  }

  space(key) {
    return [...this.spaces.values()].find((s) => s.key === key) || null;
  }

  pagesIn(spaceKey) {
    const s = this.space(spaceKey);
    return [...this.pages.values()].filter((p) => p.spaceId === s?.id);
  }

  canRead(accountId, s) {
    return !s.readers || s.readers.has(accountId);
  }

  canWrite(accountId, s) {
    return this.canRead(accountId, s) && (!s.writers || s.writers.has(accountId));
  }

  renderSpace(s) {
    return { id: s.id, key: s.key, name: s.name, type: s.type, status: 'current', authorId: s.authorId, _links: { webui: `/spaces/${s.key}` } };
  }

  renderPage(p, { withBody = false } = {}) {
    const s = this.spaces.get(p.spaceId);
    return {
      id: p.id,
      status: 'current',
      title: p.title,
      spaceId: p.spaceId,
      parentId: p.parentId,
      authorId: p.authorId,
      version: { number: p.version, message: p.versions.at(-1).message, authorId: p.versions.at(-1).authorId },
      ...(withBody ? { body: { storage: { representation: 'storage', value: p.body } } } : {}),
      _links: { webui: `/spaces/${s.key}/pages/${p.id}/${encodeURIComponent(p.title.replace(/\s+/g, '+'))}`, base: WIKI_BASE },
    };
  }

  checkBody(b) {
    if (b?.body?.representation !== 'storage' || typeof b.body.value !== 'string') return 'body must be {representation:"storage", value}';
    try {
      assertWellFormedXhtml(b.body.value);
    } catch (e) {
      return `Error parsing xhtml: ${e.message}`;
    }
    return null;
  }

  async handle({ principal, accountId, path, init = {} }) {
    const method = String(init.method || 'GET').toUpperCase();
    const url = new URL(path, 'https://fake-site.atlassian.net');
    const p = url.pathname;
    const q = url.searchParams;
    this.requests.push({ principal, accountId, method, path });
    const body = () => (init.body == null ? {} : JSON.parse(typeof init.body === 'string' ? init.body : Buffer.from(init.body).toString('utf8')));
    let m;

    if (p === '/wiki/api/v2/spaces' && method === 'GET') {
      const type = q.get('type');
      if (type && !this.supportedTypes.includes(type)) return error(400, `Invalid value for type: ${type}`);
      const keys = q.get('keys') ? q.get('keys').split(',') : null;
      const limit = Math.min(Number(q.get('limit') || 25), 250);
      let list = [...this.spaces.values()].filter(
        (s) => this.canRead(accountId, s) && (!type || s.type === type) && (!keys || keys.includes(s.key)) && (!q.get('status') || q.get('status') === 'current'),
      );
      if (q.get('sort') === 'name') list.sort((a, b) => a.name.localeCompare(b.name));
      const start = q.get('cursor') ? Number(Buffer.from(q.get('cursor'), 'base64').toString()) : 0;
      const page = list.slice(start, start + limit);
      const links = { base: WIKI_BASE };
      if (start + page.length < list.length) {
        const next = new URLSearchParams(q);
        next.set('cursor', Buffer.from(String(start + page.length)).toString('base64'));
        links.next = `/wiki/api/v2/spaces?${next}`;
      }
      return json(200, { results: page.map((s) => this.renderSpace(s)), _links: links });
    }

    if ((m = p.match(/^\/wiki\/api\/v2\/spaces\/(\d+)\/operations$/)) && method === 'GET') {
      const s = this.spaces.get(m[1]);
      if (!s || !this.canRead(accountId, s)) return error(404, 'Space not found');
      const operations = [{ operation: 'read', targetType: 'space' }];
      if (this.canWrite(accountId, s)) operations.push({ operation: 'create', targetType: 'page' }, { operation: 'update', targetType: 'page' });
      return json(200, { operations });
    }

    if (p === '/wiki/api/v2/pages' && method === 'GET') {
      const spaceId = q.get('space-id');
      const title = q.get('title');
      const s = spaceId ? this.spaces.get(spaceId) : null;
      const list = [...this.pages.values()].filter(
        (pg) => (!spaceId || pg.spaceId === spaceId) && (!title || pg.title === title) && (!s || this.canRead(accountId, s)) && !pg.restrictedFrom?.has(accountId),
      );
      return json(200, { results: list.slice(0, Number(q.get('limit') || 25)).map((pg) => this.renderPage(pg)), _links: { base: WIKI_BASE } });
    }

    if (p === '/wiki/api/v2/pages' && method === 'POST') {
      const b = body();
      const s = this.spaces.get(String(b.spaceId));
      if (!s || !this.canRead(accountId, s)) return error(404, 'Space not found');
      if (!this.canWrite(accountId, s)) return error(403, 'You do not have permission to create pages in this space');
      if (typeof b.title !== 'string' || !b.title.trim()) return error(400, 'Title is required');
      const bad = this.checkBody(b);
      if (bad) return error(400, bad);
      if ([...this.pages.values()].some((pg) => pg.spaceId === s.id && pg.title === b.title)) {
        return error(400, 'A page with this title already exists: A page already exists with the same TITLE in this space');
      }
      if (b.parentId != null && this.pages.get(String(b.parentId))?.spaceId !== s.id) return error(400, 'Parent page not found in this space');
      const id = String(this.nextPageId++);
      const page = {
        id,
        spaceId: s.id,
        title: b.title,
        parentId: b.parentId != null ? String(b.parentId) : null,
        authorId: accountId,
        body: b.body.value,
        version: 1,
        versions: [{ number: 1, message: '', authorId: accountId, body: b.body.value }],
      };
      this.pages.set(id, page);
      return json(200, this.renderPage(page, { withBody: true }));
    }

    if ((m = p.match(/^\/wiki\/api\/v2\/pages\/(\d+)$/)) && method === 'PUT') {
      const pg = this.pages.get(m[1]);
      const s = pg && this.spaces.get(pg.spaceId);
      if (!pg || !this.canRead(accountId, s)) return error(404, 'Page not found');
      if (!this.canWrite(accountId, s) || pg.restrictedFrom?.has(accountId)) return error(403, 'You do not have permission to edit this page');
      const b = body();
      if (String(b.id) !== pg.id) return error(400, 'id in body does not match the path');
      if (b.status !== 'current') return error(400, 'status is required');
      const bad = this.checkBody(b);
      if (bad) return error(400, bad);
      if (Number(b?.version?.number) !== pg.version + 1) return error(409, `Version must be incremented when updating a page. Current Version: [${pg.version}]`);
      pg.title = b.title ?? pg.title;
      pg.body = b.body.value;
      pg.version += 1;
      pg.versions.push({ number: pg.version, message: b.version.message || '', authorId: accountId, body: b.body.value });
      return json(200, this.renderPage(pg, { withBody: true }));
    }

    const what = `${principal} ${method} ${path}`;
    this.unhandled.push(what);
    throw new Error(`FakeConfluence: unhandled route ${what}`);
  }

  /** Page JSON with version history (test side). */
  page(id) {
    return clone(this.pages.get(String(id)) ?? null);
  }
}
