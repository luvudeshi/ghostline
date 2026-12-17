/** Local stand-in for @forge/resolver so modules that build resolvers can be imported. */
export default class Resolver {
  constructor() { this.defs = {}; }
  define(name, fn) { this.defs[name] = fn; return this; }
  getDefinitions() {
    const defs = this.defs;
    return async ({ call, context }) => defs[call.functionKey]?.({ payload: call.payload, context });
  }
}
