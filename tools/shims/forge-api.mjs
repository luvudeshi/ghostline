/**
 * Local stand-in for @forge/api.
 *
 * - `fetch` is the platform fetch (Node 24), wrapped so calls to api.anthropic.com are timed and
 *   their token usage recorded for the local tools (see tools/lib/telemetry.mjs). The response
 *   handed back to the pipeline is untouched.
 * - Product APIs (`api.asApp().requestJira`, `route`, ...) throw "not available locally": the
 *   local tools never talk to Jira, so any such call is a bug in the tool, not something to fake.
 */
import { recordFetch } from '../lib/telemetry.mjs';

export const NOT_AVAILABLE = 'not available locally (Forge runtime shim: Jira/Confluence APIs are disabled)';

function unavailable(what) {
  const err = new Error(`@forge/api ${what}: ${NOT_AVAILABLE}`);
  err.code = 'FORGE_SHIM_UNAVAILABLE';
  return err;
}

export async function fetch(url, init) {
  return recordFetch(globalThis.fetch, url, init);
}

function thrower(name) {
  return () => {
    throw unavailable(name);
  };
}

export const route = thrower('route');
export const assumeTrustedRoute = thrower('assumeTrustedRoute');
export const routeFromAbsolute = thrower('routeFromAbsolute');
export const asApp = thrower('asApp');
export const asUser = thrower('asUser');
export const requestJira = thrower('requestJira');
export const requestConfluence = thrower('requestConfluence');
export const requestBitbucket = thrower('requestBitbucket');
export const authorize = thrower('authorize');
export const invokeRemote = thrower('invokeRemote');
export const invokeService = thrower('invokeService');
export const getAppContext = thrower('getAppContext');
export const bindInvocationContext = thrower('bindInvocationContext');
export const webTrigger = { getUrl: thrower('webTrigger.getUrl') };
export const storage = new Proxy({}, { get: (_t, p) => (typeof p === 'symbol' || p === 'then' ? undefined : thrower(`storage.${String(p)}`)) });
export const permissions = { hasPermission: thrower('permissions') };
export const privacy = { reportPersonalData: thrower('privacy.reportPersonalData') };
export const i18n = { getTranslations: thrower('i18n.getTranslations'), createTranslationFunction: thrower('i18n') };

export class FetchError extends Error {}
export class HttpError extends Error {}
export class NotAllowedError extends Error {}
export class ExternalEndpointNotAllowedError extends Error {}
export class ProductEndpointNotAllowedError extends Error {}
export class RequestProductNotAllowedError extends Error {}
export class NeedsAuthenticationError extends Error {}
export class ProxyRequestError extends Error {}
export class InvalidWorkspaceRequestedError extends Error {}
export const isExpectedError = () => false;
export const isForgePlatformError = () => false;
export const isHostedCodeError = () => false;

/** Default export: any property access other than `fetch` throws (e.g. api.asApp()). */
const api = new Proxy(
  { fetch },
  {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (typeof prop === 'symbol' || prop === 'then' || prop === 'toJSON') return undefined;
      throw unavailable(`api.${String(prop)}`);
    },
  },
);
export { api };
export default api;
