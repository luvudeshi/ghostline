/**
 * ESM resolve hook that redirects Forge runtime packages to local shims. Synchronous so it works
 * both with module.registerHooks() (in-thread, Node >= 22.15) and module.register() (loader thread).
 * Exact specifiers and their subpaths are redirected (e.g. '@forge/api' and '@forge/api/x').
 */
export const SHIMS = {
  '@forge/api': './forge-api.mjs',
  '@forge/kvs': './forge-kvs.mjs',
  '@forge/sql': './forge-sql.mjs',
  '@forge/events': './forge-events.mjs',
  '@forge/resolver': './forge-resolver.mjs',
};

export function resolve(specifier, context, nextResolve) {
  for (const [pkg, file] of Object.entries(SHIMS)) {
    if (specifier === pkg || specifier.startsWith(`${pkg}/`)) {
      return { url: new URL(file, import.meta.url).href, shortCircuit: true };
    }
  }
  return nextResolve(specifier, context);
}
