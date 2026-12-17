/**
 * ESM loader hooks (runs on the loader thread). Redirects Forge runtime packages to local shims.
 * Only exact specifiers and their subpaths are redirected (e.g. '@forge/api' and '@forge/api/x').
 */
const SHIMS = {
  '@forge/api': './forge-api.mjs',
  '@forge/kvs': './forge-kvs.mjs',
  '@forge/sql': './forge-sql.mjs',
  '@forge/events': './forge-events.mjs',
  '@forge/resolver': './forge-resolver.mjs',
};

export async function resolve(specifier, context, nextResolve) {
  for (const [pkg, file] of Object.entries(SHIMS)) {
    if (specifier === pkg || specifier.startsWith(`${pkg}/`)) {
      return { url: new URL(file, import.meta.url).href, shortCircuit: true };
    }
  }
  return nextResolve(specifier, context);
}
