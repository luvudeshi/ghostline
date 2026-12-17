/** Local in-memory stand-in for @forge/kvs (enough for src/store/kvs.js). Reset with __reset(). */
const store = new Map();

export const WhereConditions = {
  beginsWith: (value) => ({ op: 'beginsWith', value: String(value) }),
  equalTo: (value) => ({ op: 'equalTo', value: String(value) }),
  between: (start, end) => ({ op: 'between', start: String(start), end: String(end) }),
  isGreaterThan: (value) => ({ op: 'gt', value: String(value) }),
  isLessThan: (value) => ({ op: 'lt', value: String(value) }),
};
export const Sort = { ASC: 'ASC', DESC: 'DESC' };

function matches(key, cond) {
  if (!cond) return true;
  switch (cond.op) {
    case 'beginsWith': return key.startsWith(cond.value);
    case 'equalTo': return key === cond.value;
    case 'between': return key >= cond.start && key <= cond.end;
    case 'gt': return key > cond.value;
    case 'lt': return key < cond.value;
    default: return true;
  }
}

function query() {
  const q = { cond: null, max: 100, cursor: null, sort: 'ASC' };
  const api = {
    where(_field, cond) { q.cond = cond; return api; },
    limit(n) { q.max = n; return api; },
    cursor(c) { q.cursor = c; return api; },
    sort(s) { q.sort = s; return api; },
    async getMany() {
      let keys = [...store.keys()].filter((k) => matches(k, q.cond)).sort();
      if (q.sort === 'DESC') keys.reverse();
      const start = q.cursor ? Number(q.cursor) : 0;
      const page = keys.slice(start, start + q.max);
      const next = start + q.max < keys.length ? String(start + q.max) : undefined;
      return { results: page.map((key) => ({ key, value: structuredClone(store.get(key)) })), nextCursor: next };
    },
    async getOne() { return (await api.limit(1).getMany()).results[0]; },
  };
  return api;
}

export const kvs = {
  async get(key) { return store.has(key) ? structuredClone(store.get(key)) : undefined; },
  async set(key, value) { store.set(key, structuredClone(value)); },
  async delete(key) { store.delete(key); },
  async getSecret(key) { return kvs.get(`secret:${key}`); },
  async setSecret(key, value) { return kvs.set(`secret:${key}`, value); },
  async deleteSecret(key) { return kvs.delete(`secret:${key}`); },
  query,
  entity() { throw new Error('@forge/kvs entity(): not available locally'); },
  transact() { throw new Error('@forge/kvs transact(): not available locally'); },
};
export const storage = kvs;
export function __reset() { store.clear(); }
export default kvs;
