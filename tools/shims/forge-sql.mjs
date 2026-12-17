/**
 * Local stand-in for @forge/sql. There is no SQL engine here: DDL succeeds silently and every
 * query returns no rows, so calibration falls back to its defaults. Executed statements are kept
 * in `__log` for debugging.
 */
export const __log = [];

function statement(query) {
  const s = {
    params: [],
    bindParams(...p) { s.params = p; return s; },
    async execute() { __log.push({ query, params: s.params }); return { rows: [], metadata: { affectedRows: 0, insertId: 0 } }; },
  };
  return s;
}

export const sql = {
  prepare: (query) => statement(query),
  async executeRaw(query) { __log.push({ query, params: [] }); return { rows: [] }; },
  async executeDDL(query) { __log.push({ query, params: [] }); return { rows: [] }; },
};
export const migrationRunner = {
  enqueue() { return migrationRunner; },
  async run() { return []; },
  async list() { return []; },
};
export const errorCodes = {};
export default sql;
