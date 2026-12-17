/**
 * Preload for running the real Ghostline pipeline outside Forge:
 *
 *   node --import ./tools/shims/register.mjs tools/verify-local.mjs ...
 *
 * Installs an ESM resolve hook that maps the Forge runtime packages (@forge/api, kvs, sql, events,
 * resolver) to local stand-ins in this folder. Everything else resolves normally.
 * Prefers module.registerHooks() (in-thread; module.register() is deprecated from Node 26) and
 * falls back to module.register() on older runtimes.
 */
import * as nodeModule from 'node:module';
import { resolve } from './hooks.mjs';

if (typeof nodeModule.registerHooks === 'function') {
  nodeModule.registerHooks({ resolve });
} else {
  nodeModule.register('./hooks.mjs', import.meta.url);
}
globalThis.__ghostlineForgeShims = true;
