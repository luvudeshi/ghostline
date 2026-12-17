/**
 * Preload for running the real Ghostline pipeline outside Forge:
 *
 *   node --import ./tools/shims/register.mjs tools/verify-local.mjs ...
 *
 * Installs an ESM resolve hook (node:module register) that maps the Forge runtime packages to
 * local stand-ins in this folder. Everything else resolves normally.
 */
import { register } from 'node:module';

register('./hooks.mjs', import.meta.url);
