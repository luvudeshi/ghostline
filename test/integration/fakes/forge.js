/**
 * In-memory Forge platform for the e2e suite: module factories for vi.mock plus one shared `world`.
 *
 *   vi.mock('@forge/api',    () => import('./fakes/forge.js').then((m) => m.forgeApiModule()));
 *   vi.mock('@forge/kvs',    () => import('./fakes/forge.js').then((m) => m.forgeKvsModule()));
 *   vi.mock('@forge/sql',    () => import('./fakes/forge.js').then((m) => m.forgeSqlModule()));
 *   vi.mock('@forge/events', () => import('./fakes/forge.js').then((m) => m.forgeEventsModule()));
 *
 * @forge/api: the REAL `route` tag (ReadonlyRoute + path-injection checks) is used; requestJira
 * rejects anything that is not a route (like the platform). asApp() talks to FakeJira as the app
 * account; asUser() as `world.currentUser` (set per invocation, like Forge's principal), and throws
 * NeedsAuthenticationError when there is no user. fetch() only reaches the fake Anthropic API.
 * @forge/events: the REAL push validators are used; pushes are captured in `world.queue` and the
 * test drains them by calling the exported consumer handlers from src/index.js.
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { FakeJira, APP_ACCOUNT_ID, FAKE_APP_ID, FAKE_ENVIRONMENT_ID } from './jira.js';
import { FakeClaude } from './claude.js';
import { FakeSql } from './sql.js';
import { FakeConfluence } from './confluence.js';

const require = createRequire(import.meta.url);
const forgeApiDir = path.dirname(require.resolve('@forge/api'));
const { route, isRoute, assumeTrustedRoute } = require(path.join(forgeApiDir, 'safeUrl.js'));
const eventsDir = path.dirname(require.resolve('@forge/events'));
const { validatePushEvents, validateQueueKey } = require(path.join(eventsDir, 'validators.js'));

// ---------------------------------------------------------------------------------------------
// KVS
// ---------------------------------------------------------------------------------------------

const KVS_KEY_RE = /^(?!\s+$)[a-zA-Z0-9:._\s\-#]+$/;
const KVS_MAX_VALUE_BYTES = 240 * 1024;
const KVS_MAX_LIMIT = 100;

export class FakeKvs {
  constructor() {
    this.store = new Map();
    this.ttls = new Map();
  }

  reset() {
    this.store.clear();
    this.ttls.clear();
  }

  checkKey(key) {
    if (typeof key !== 'string' || key.length === 0 || key.length > 500 || !KVS_KEY_RE.test(key)) {
      throw new Error(`FakeKvs: invalid key ${JSON.stringify(key)}`);
    }
  }

  async get(key) {
    this.checkKey(key);
    return this.store.has(key) ? JSON.parse(this.store.get(key)) : undefined;
  }

  // Options as @forge/kvs takes them: keyPolicy FAIL_IF_EXISTS throws when the key exists; OVERRIDE with
  // returnValue PREVIOUS / LATEST answers { key, value } (undefined when there was nothing before). A ttl is
  // recorded (this.ttls) but never purges anything: the platform may keep, return and conflict on an
  // expired key for up to 48 hours, and code must cope with that.
  async set(key, value, options = undefined) {
    this.checkKey(key);
    if (value === undefined) throw new Error('FakeKvs: value is undefined');
    const s = JSON.stringify(value);
    if (Buffer.byteLength(s) > KVS_MAX_VALUE_BYTES) throw new Error(`FakeKvs: value for ${key} exceeds 240 KiB`);
    if (options?.keyPolicy === 'FAIL_IF_EXISTS' && this.store.has(key)) throw new Error(`FakeKvs: KEY_ALREADY_EXISTS ${key}`);
    const previous = this.store.has(key) ? JSON.parse(this.store.get(key)) : undefined;
    this.store.set(key, s);
    if (options?.ttl) this.ttls.set(key, options.ttl);
    else this.ttls.delete(key);
    if (options && 'returnValue' in options) {
      if (options.returnValue === 'LATEST') return { key, value: JSON.parse(s) };
      return previous === undefined ? undefined : { key, value: previous };
    }
    return undefined;
  }

  async delete(key) {
    this.checkKey(key);
    this.store.delete(key);
    this.ttls.delete(key);
  }

  query() {
    const self = this;
    const opts = { where: null, cursor: null, limit: 10 };
    const builder = {
      where(property, condition) {
        if (property !== 'key') throw new Error(`FakeKvs: only where('key', ...) is supported, got ${property}`);
        opts.where = condition;
        return builder;
      },
      cursor(c) {
        opts.cursor = c;
        return builder;
      },
      limit(n) {
        if (!Number.isInteger(n) || n < 1 || n > KVS_MAX_LIMIT) throw new Error(`FakeKvs: limit must be 1..${KVS_MAX_LIMIT}`);
        opts.limit = n;
        return builder;
      },
      async getOne() {
        const { results } = await builder.limit(1).getMany();
        return results[0];
      },
      async getMany() {
        let keys = [...self.store.keys()].sort();
        if (opts.where) {
          if (opts.where.condition !== 'BEGINS_WITH') throw new Error(`FakeKvs: unsupported condition ${opts.where.condition}`);
          const prefix = opts.where.values[0];
          keys = keys.filter((k) => k.startsWith(prefix));
        }
        const start = opts.cursor ? Number(Buffer.from(opts.cursor, 'base64').toString()) : 0;
        const page = keys.slice(start, start + opts.limit);
        const next = start + page.length;
        return {
          results: page.map((key) => ({ key, value: JSON.parse(self.store.get(key)) })),
          nextCursor: next < keys.length ? Buffer.from(String(next)).toString('base64') : undefined,
        };
      },
    };
    return builder;
  }
}

// ---------------------------------------------------------------------------------------------
// The shared world
// ---------------------------------------------------------------------------------------------

export const world = {
  jira: new FakeJira(),
  claude: new FakeClaude(),
  kvs: new FakeKvs(),
  sql: new FakeSql(),
  confluence: new FakeConfluence(),
  /** Pending queue events in push order: { queueKey, body, concurrency, jobId } */
  queue: [],
  pushes: [],
  currentUser: null,
  fetchLog: [],
  /** Teamwork Graph objects sent with graph.setObjects, by object id. */
  graph: { objects: new Map(), calls: [] },
};

export function resetWorld() {
  world.jira.reset();
  world.claude.reset();
  world.kvs.reset();
  world.sql.reset();
  world.confluence.reset();
  world.queue.length = 0;
  world.pushes.length = 0;
  world.currentUser = null;
  world.fetchLog.length = 0;
  world.graph.objects.clear();
  world.graph.calls.length = 0;
}

/** Run `fn` with `accountId` as the invoking user (Forge principal for asUser()). */
export async function asUserContext(accountId, fn) {
  const prev = world.currentUser;
  world.currentUser = accountId;
  try {
    return await fn();
  } finally {
    world.currentUser = prev;
  }
}

// ---------------------------------------------------------------------------------------------
// Module factories
// ---------------------------------------------------------------------------------------------

class NeedsAuthenticationError extends Error {
  constructor() {
    super('Authentication required');
    this.name = 'NeedsAuthenticationError';
  }
}

function requester(principal) {
  return {
    async requestJira(r, init = {}) {
      if (!isRoute(r)) throw new Error("You must create your route using the 'route' export from '@forge/api'.");
      let accountId = APP_ACCOUNT_ID;
      if (principal === 'user') {
        if (!world.currentUser) throw new NeedsAuthenticationError();
        accountId = world.currentUser;
      }
      return world.jira.handle({ principal, accountId, path: r.value, init });
    },
    async requestConfluence(r, init = {}) {
      if (!isRoute(r)) throw new Error("You must create your route using the 'route' export from '@forge/api'.");
      let accountId = APP_ACCOUNT_ID;
      if (principal === 'user') {
        if (!world.currentUser) throw new NeedsAuthenticationError();
        accountId = world.currentUser;
      }
      return world.confluence.handle({ principal, accountId, path: r.value, init });
    },
    async requestGraph() {
      throw new Error('FakeForge: requestGraph is not implemented');
    },
  };
}

async function fakeFetch(url, init) {
  world.fetchLog.push(String(url));
  if (String(url).startsWith('https://api.anthropic.com/')) return world.claude.fetch(url, init);
  throw new Error(`FakeForge: egress to ${url} is not declared/faked`);
}

/** @forge/api getAppContext(): the ids FakeJira builds the app's extension keys from. */
function getAppContext() {
  return {
    appAri: { appId: FAKE_APP_ID, toString: () => `ari:cloud:ecosystem::app/${FAKE_APP_ID}` },
    environmentAri: { environmentId: FAKE_ENVIRONMENT_ID, toString: () => `ari:cloud:ecosystem::environment/${FAKE_APP_ID}/${FAKE_ENVIRONMENT_ID}` },
    environmentType: 'DEVELOPMENT',
    appVersion: '1.0.0',
    moduleKey: 'fake-module',
  };
}

export function forgeApiModule() {
  const api = {
    asApp: () => requester('app'),
    asUser: () => requester('user'),
    fetch: fakeFetch,
  };
  return {
    __esModule: true,
    default: api,
    route,
    assumeTrustedRoute,
    fetch: fakeFetch,
    asApp: api.asApp,
    asUser: api.asUser,
    getAppContext,
    NeedsAuthenticationError,
  };
}

export function forgeKvsModule() {
  const WhereConditions = {
    beginsWith: (value) => ({ condition: 'BEGINS_WITH', values: [value] }),
  };
  return { __esModule: true, kvs: world.kvs, WhereConditions, default: { kvs: world.kvs, WhereConditions } };
}

export function forgeSqlModule() {
  const sql = {
    async executeDDL(query) {
      return world.sql.executeDDL(query);
    },
    prepare(query) {
      let params = [];
      const stmt = {
        bindParams(...p) {
          params = p;
          return stmt;
        },
        async execute() {
          return world.sql.execute(query, params);
        },
      };
      return stmt;
    },
    async executeRaw(query) {
      return world.sql.execute(query, []);
    },
  };
  return { __esModule: true, sql, default: sql };
}

let jobSeq = 0;
export function forgeEventsModule() {
  class Queue {
    constructor({ key }) {
      validateQueueKey(key);
      this.key = key;
    }

    async push(events) {
      const valid = validatePushEvents(events); // real @forge/events validation (≤50 events, body object, ≤200KB)
      const jobId = `job-${++jobSeq}`;
      world.pushes.push({ queueKey: this.key, count: valid.length, jobId });
      for (const e of valid) {
        if (e.concurrency) {
          const c = e.concurrency;
          if (typeof c.key !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(c.key) || !Number.isInteger(c.limit) || c.limit < 1) {
            throw new Error(`FakeQueue: invalid concurrency ${JSON.stringify(c)}`);
          }
        }
        world.queue.push({ queueKey: this.key, body: JSON.parse(JSON.stringify(e.body)), concurrency: e.concurrency || null, jobId });
      }
      return { jobId };
    }
  }
  // The real retry response types: a consumer returns `new InvocationError(...)` to ask for redelivery.
  const { InvocationError } = require(path.join(eventsDir, 'invocationError.js'));
  const { InvocationErrorCode } = require(path.join(eventsDir, 'invocationErrorCode.js'));
  return { __esModule: true, Queue, InvocationError, InvocationErrorCode, default: { Queue, InvocationError, InvocationErrorCode } };
}

/** @forge/teamwork-graph: records setObjects/deleteObjectsByExternalId (SDK result shape). */
export function forgeTeamworkGraphModule() {
  const graph = {
    async setObjects(request) {
      world.graph.calls.push({ op: 'setObjects', request: JSON.parse(JSON.stringify(request)) });
      if (!request?.connectionId) return { success: false, error: 'connectionId is required' };
      const objects = Array.isArray(request.objects) ? request.objects : [];
      if (objects.length > 100) return { success: false, error: 'At most 100 objects per call' };
      for (const o of objects) world.graph.objects.set(o.id, JSON.parse(JSON.stringify(o)));
      return { success: true, results: { accepted: objects.map((o) => ({ entityType: o.objectType ?? null, entityId: { id: o.id } })), rejected: [] } };
    },
    async deleteObjectsByExternalId(request) {
      world.graph.calls.push({ op: 'deleteObjectsByExternalId', request: JSON.parse(JSON.stringify(request)) });
      for (const id of request?.externalIds || []) world.graph.objects.delete(id);
      return { success: true };
    },
  };
  return { __esModule: true, graph, default: { graph } };
}
