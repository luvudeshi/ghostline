/**
 * Tiny in-memory MySQL/TiDB interpreter covering exactly the statement shapes src/store/sql.js uses
 * (so the real store module, its column aliases and (de)serialisation are exercised):
 *
 *   CREATE TABLE IF NOT EXISTS t (col TYPE [NOT NULL] [DEFAULT x] [PRIMARY KEY] [AUTO_INCREMENT], ...,
 *                                 [UNIQUE KEY name (a, b)], [INDEX name (...)])
 *   INSERT INTO t (cols) VALUES (?|NULL|number|'str', ...) [ON DUPLICATE KEY UPDATE c = VALUES(c), ...]
 *   UPDATE t SET c = ?, ... WHERE <cond>
 *   DELETE FROM t WHERE <cond>
 *   SELECT <items> FROM t [WHERE <cond>] [GROUP BY col] [ORDER BY col [ASC|DESC], ...] [LIMIT n]
 *     items: col | col AS alias | col AS `alias` | COUNT(*) AS a | SUM(CASE WHEN <cond> THEN 1 ELSE 0 END) AS a
 *     cond:  <atom> [AND <atom>]*   atom: col (=|<>|!=|>|<|>=|<=) (?|'lit'|number) | col IS [NOT] NULL
 *
 * MySQL strict-mode behaviour that matters for real bugs: unknown columns/tables error, NOT NULL
 * violations error, VARCHAR(n) overflow errors ("Data too long"), duplicate PRIMARY/UNIQUE keys error
 * unless ON DUPLICATE KEY UPDATE is used. SUM() comes back as a string (DECIMAL), COUNT(*) as a number.
 * Anything unsupported throws loudly.
 */

const norm = (s) => s.replace(/\s+/g, ' ').trim();
const unq = (s) => s.replace(/^`|`$/g, '');

export class FakeSql {
  constructor() {
    this.reset();
  }

  /**
   * Clear all data but keep the schema: a Forge SQL database outlives invocations, while
   * src/store/sql.js memoises ensureSchema() per module instance.
   */
  reset() {
    if (!this.tables) this.tables = new Map();
    for (const t of this.tables.values()) {
      t.rows = [];
      t.nextId = 1;
    }
    this.log = [];
  }

  table(name) {
    const t = this.tables.get(name);
    if (!t) throw new Error(`FakeSql: Table '${name}' doesn't exist`);
    return t;
  }

  executeDDL(query) {
    const q = norm(query);
    this.log.push(q);
    const m = q.match(/^CREATE TABLE IF NOT EXISTS (\w+) \((.*)\)$/i);
    if (!m) throw new Error(`FakeSql: unsupported DDL: ${q}`);
    const [, name, body] = m;
    if (this.tables.has(name)) return { rows: [] };
    const parts = splitTopLevel(body);
    const columns = new Map();
    const uniques = [];
    let primary = null;
    for (const part of parts) {
      let mm;
      if ((mm = part.match(/^UNIQUE KEY \w+ \(([^)]+)\)$/i))) {
        uniques.push(mm[1].split(',').map((s) => s.trim()));
        continue;
      }
      if (/^(INDEX|KEY) /i.test(part)) continue;
      if ((mm = part.match(/^PRIMARY KEY \(([^)]+)\)$/i))) {
        primary = mm[1].split(',').map((s) => s.trim());
        continue;
      }
      mm = part.match(/^(\w+) (BIGINT|INT|VARCHAR\((\d+)\)|TEXT)(.*)$/i);
      if (!mm) throw new Error(`FakeSql: unsupported column definition: ${part}`);
      const [, col, type, len, rest] = mm;
      const def = rest.match(/DEFAULT (\S+)/i);
      columns.set(col, {
        type: type.toUpperCase().startsWith('VARCHAR') ? 'VARCHAR' : type.toUpperCase(),
        length: len ? Number(len) : null,
        notNull: /NOT NULL|PRIMARY KEY/i.test(rest),
        autoIncrement: /AUTO_INCREMENT/i.test(rest),
        default: def ? parseLiteral(def[1]) : null,
      });
      if (/PRIMARY KEY/i.test(rest)) primary = [col];
    }
    if (primary) uniques.unshift(primary);
    this.tables.set(name, { name, columns, uniques, rows: [], nextId: 1 });
    return { rows: [] };
  }

  execute(query, params = []) {
    const q = norm(query);
    this.log.push(q);
    const p = [...params];
    const take = () => {
      if (!p.length) throw new Error(`FakeSql: not enough bind parameters for ${q}`);
      return p.shift();
    };
    let res;
    if (/^INSERT /i.test(q)) res = this.insert(q, take);
    else if (/^UPDATE /i.test(q)) res = this.update(q, take);
    else if (/^DELETE /i.test(q)) res = this.delete(q, take);
    else if (/^SELECT /i.test(q)) res = this.select(q, take);
    else throw new Error(`FakeSql: unsupported statement: ${q}`);
    if (p.length) throw new Error(`FakeSql: ${p.length} unused bind parameter(s) for ${q}`);
    return res;
  }

  coerce(table, col, value) {
    const c = table.columns.get(col);
    if (!c) throw new Error(`FakeSql: Unknown column '${col}' in '${table.name}'`);
    if (value === undefined) throw new Error(`FakeSql: undefined bound for column '${col}'`);
    if (value === null) {
      if (c.notNull && !c.autoIncrement) throw new Error(`FakeSql: Column '${col}' cannot be null`);
      return null;
    }
    if (c.type === 'INT' || c.type === 'BIGINT') {
      const n = Number(value);
      if (!Number.isFinite(n)) throw new Error(`FakeSql: Incorrect integer value '${value}' for column '${col}'`);
      return Math.round(n);
    }
    const s = typeof value === 'string' ? value : String(value);
    if (c.type === 'VARCHAR' && [...s].length > c.length) throw new Error(`FakeSql: Data too long for column '${col}' (${[...s].length} > ${c.length})`);
    if (c.type === 'TEXT' && Buffer.byteLength(s) > 65535) throw new Error(`FakeSql: Data too long for column '${col}' (TEXT)`);
    return s;
  }

  findConflict(table, row, ignore = null) {
    for (const cols of table.uniques) {
      const hit = table.rows.find((r) => r !== ignore && cols.every((c) => r[c] != null && r[c] === row[c]));
      if (hit) return hit;
    }
    return null;
  }

  insert(q, take) {
    const m = q.match(/^INSERT INTO (\w+) \(([^)]+)\) VALUES \((.*?)\)( ON DUPLICATE KEY UPDATE (.*))?$/i);
    if (!m) throw new Error(`FakeSql: unsupported INSERT: ${q}`);
    const t = this.table(m[1]);
    const cols = m[2].split(',').map((s) => unq(s.trim()));
    const vals = splitTopLevel(m[3]).map((v) => (v === '?' ? take() : parseLiteral(v)));
    if (cols.length !== vals.length) throw new Error(`FakeSql: Column count doesn't match value count`);
    const row = {};
    for (const [col, c] of t.columns) row[col] = c.default;
    cols.forEach((c, i) => {
      row[c] = this.coerce(t, c, vals[i]);
    });
    for (const [col, c] of t.columns) {
      if (c.autoIncrement && row[col] == null) row[col] = t.nextId++;
      if (row[col] == null && c.notNull) throw new Error(`FakeSql: Field '${col}' doesn't have a default value`);
    }
    const conflict = this.findConflict(t, row);
    if (conflict) {
      if (!m[4]) throw new Error(`FakeSql: Duplicate entry for key in '${t.name}'`);
      for (const assign of splitTopLevel(m[5])) {
        const a = assign.match(/^(\w+) = VALUES\((\w+)\)$/i);
        if (!a) throw new Error(`FakeSql: unsupported ON DUPLICATE KEY assignment: ${assign}`);
        if (!t.columns.has(a[1]) || !t.columns.has(a[2])) throw new Error(`FakeSql: Unknown column in '${assign}'`);
        conflict[a[1]] = row[a[2]];
      }
      return { rows: [], affectedRows: 2 };
    }
    t.rows.push(row);
    return { rows: [], affectedRows: 1, insertId: row.id };
  }

  update(q, take) {
    const m = q.match(/^UPDATE (\w+) SET (.*) WHERE (.*)$/i);
    if (!m) throw new Error(`FakeSql: unsupported UPDATE: ${q}`);
    const t = this.table(m[1]);
    const sets = splitTopLevel(m[2]).map((s) => {
      const a = s.match(/^(\w+) = (\?|.+)$/);
      if (!a) throw new Error(`FakeSql: unsupported SET ${s}`);
      return [a[1], a[2] === '?' ? take() : parseLiteral(a[2])];
    });
    const where = compileCond(m[3], take, t);
    let n = 0;
    for (const r of t.rows) {
      if (!where(r)) continue;
      for (const [c, v] of sets) r[c] = this.coerce(t, c, v);
      n++;
    }
    return { rows: [], affectedRows: n };
  }

  delete(q, take) {
    const m = q.match(/^DELETE FROM (\w+) WHERE (.*)$/i);
    if (!m) throw new Error(`FakeSql: unsupported DELETE: ${q}`);
    const t = this.table(m[1]);
    const where = compileCond(m[2], take, t);
    const before = t.rows.length;
    t.rows = t.rows.filter((r) => !where(r));
    return { rows: [], affectedRows: before - t.rows.length };
  }

  select(q, take) {
    const m = q.match(/^SELECT (.*?) FROM (\w+)(?: WHERE (.*?))?(?: GROUP BY (\w+))?(?: ORDER BY (.*?))?(?: LIMIT (\d+))?$/i);
    if (!m) throw new Error(`FakeSql: unsupported SELECT: ${q}`);
    const [, itemsSql, tableName, whereSql, groupBy, orderSql, limit] = m;
    const t = this.table(tableName);
    const items = splitTopLevel(itemsSql).map((it) => compileItem(it, t, take));
    const where = whereSql ? compileCond(whereSql, take, t) : () => true;
    let rows = t.rows.filter(where);
    if (orderSql) {
      const keys = splitTopLevel(orderSql).map((o) => {
        const om = o.match(/^(\w+)(?: (ASC|DESC))?$/i);
        if (!om || !t.columns.has(om[1])) throw new Error(`FakeSql: unsupported ORDER BY ${o}`);
        return { col: om[1], desc: /DESC/i.test(om[2] || '') };
      });
      rows = [...rows].sort((a, b) => {
        for (const k of keys) {
          const va = a[k.col];
          const vb = b[k.col];
          if (va === vb) continue;
          if (va == null) return k.desc ? 1 : -1;
          if (vb == null) return k.desc ? -1 : 1;
          const c = va < vb ? -1 : 1;
          return k.desc ? -c : c;
        }
        return 0;
      });
    }
    let out;
    if (groupBy || items.some((i) => i.aggregate)) {
      if (groupBy && !t.columns.has(groupBy)) throw new Error(`FakeSql: Unknown column '${groupBy}' in GROUP BY`);
      const groups = new Map();
      for (const r of rows) {
        const k = groupBy ? JSON.stringify(r[groupBy]) : '*';
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(r);
      }
      out = [...groups.values()].map((g) => Object.fromEntries(items.map((i) => [i.alias, i.aggregate ? i.aggregate(g) : g[0][i.col]])));
    } else {
      out = rows.map((r) => Object.fromEntries(items.map((i) => [i.alias, r[i.col]])));
    }
    if (limit) out = out.slice(0, Number(limit));
    return { rows: JSON.parse(JSON.stringify(out)) };
  }
}

function parseLiteral(v) {
  const s = v.trim();
  if (/^NULL$/i.test(s)) return null;
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  const m = s.match(/^'((?:[^'\\]|\\.|'')*)'$/);
  if (m) return m[1].replace(/''/g, "'");
  throw new Error(`FakeSql: unsupported literal ${s}`);
}

/** Split on commas that are not inside parentheses or quotes. */
function splitTopLevel(s) {
  const out = [];
  let depth = 0;
  let quote = null;
  let cur = '';
  for (const ch of s) {
    if (quote) {
      cur += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '`') {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      out.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function compileCond(sql, take, table) {
  const atoms = sql.split(/ AND /i).map((a) => a.trim());
  const preds = atoms.map((a) => {
    let m = a.match(/^(\w+) IS (NOT )?NULL$/i);
    if (m) {
      if (!table.columns.has(m[1])) throw new Error(`FakeSql: Unknown column '${m[1]}'`);
      const neg = Boolean(m[2]);
      return (r) => (r[m[1]] == null) !== neg;
    }
    m = a.match(/^(\w+) (=|<>|!=|>=|<=|>|<) (.+)$/);
    if (!m) throw new Error(`FakeSql: unsupported condition ${a}`);
    const [, col, op, rhs] = m;
    if (!table.columns.has(col)) throw new Error(`FakeSql: Unknown column '${col}' in where clause`);
    const v = rhs === '?' ? take() : parseLiteral(rhs);
    const isNum = ['INT', 'BIGINT'].includes(table.columns.get(col).type);
    const cv = v == null ? null : isNum ? Number(v) : String(v);
    return (r) => {
      const x = r[col];
      if (x == null || cv == null) return false; // SQL NULL semantics
      switch (op) {
        case '=':
          return x === cv;
        case '<>':
        case '!=':
          return x !== cv;
        case '>':
          return x > cv;
        case '<':
          return x < cv;
        case '>=':
          return x >= cv;
        case '<=':
          return x <= cv;
        default:
          return false;
      }
    };
  });
  return (r) => preds.every((p) => p(r));
}

function compileItem(it, table, take) {
  let m = it.match(/^COUNT\(\*\) AS (`?\w+`?)$/i);
  if (m) return { alias: unq(m[1]), aggregate: (g) => g.length };
  m = it.match(/^SUM\(CASE WHEN (.+) THEN 1 ELSE 0 END\) AS (`?\w+`?)$/i);
  if (m) {
    const cond = compileCond(m[1], take, table);
    return { alias: unq(m[2]), aggregate: (g) => String(g.filter(cond).length) };
  }
  m = it.match(/^(\w+)(?: AS (`?\w+`?))?$/i);
  if (!m) throw new Error(`FakeSql: unsupported select item ${it}`);
  if (!table.columns.has(m[1])) throw new Error(`FakeSql: Unknown column '${m[1]}' in field list`);
  return { col: m[1], alias: m[2] ? unq(m[2]) : m[1] };
}
