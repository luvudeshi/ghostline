/**
 * Minimal Jira Cloud REST client for the live check. Same auth, env names, retry-on-429/503 and
 * error shape as scripts/seed-demo.mjs (whose JiraError, adfParagraphs and escapeJql are reused;
 * its client itself is not exported). Never logs the token.
 */
import path from 'node:path';
import { JiraError, adfParagraphs, escapeJql } from '../../scripts/seed-demo.mjs';
import { ISSUE_PROPERTY_KEY } from './lib.mjs';

export { JiraError, adfParagraphs, escapeJql };

export const REQUIRED_ENV = ['JIRA_SITE', 'JIRA_EMAIL', 'JIRA_API_TOKEN'];

/** Env exactly as scripts/seed-demo.mjs reads it. */
export function readEnv(env = process.env) {
  let site = String(env.JIRA_SITE ?? '').trim();
  if (site && !/^https?:\/\//.test(site)) site = `https://${site}`;
  return {
    site: site.replace(/\/+$/, ''),
    email: env.JIRA_EMAIL ?? '',
    token: env.JIRA_API_TOKEN ?? '',
    issueType: env.ISSUE_TYPE || 'Task',
  };
}

export const missingEnv = (env = process.env) => REQUIRED_ENV.filter((k) => !env[k]);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createClient(site, email, token, { fetchImpl = fetch, log = () => {} } = {}) {
  const base = site.replace(/\/+$/, '');
  const auth = `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}`;
  async function request(method, apiPath, { body, form } = {}) {
    for (let attempt = 0; ; attempt++) {
      const init = { method, headers: { Accept: 'application/json', Authorization: auth } };
      if (form) {
        init.body = form();
        init.headers['X-Atlassian-Token'] = 'no-check';
      } else if (body !== undefined) {
        init.body = JSON.stringify(body);
        init.headers['Content-Type'] = 'application/json';
      }
      const res = await fetchImpl(base + apiPath, init);
      if ((res.status === 429 || res.status === 503) && attempt < 6) {
        const ra = Number(res.headers.get('retry-after'));
        const waitMs = Number.isFinite(ra) && ra > 0 ? ra * 1000 : Math.min(30000, 1000 * 2 ** attempt);
        log(`    ... ${res.status} from Jira, retrying in ${Math.round(waitMs / 1000)}s`);
        await sleep(waitMs);
        continue;
      }
      const text = await res.text();
      let json = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        json = null;
      }
      if (!res.ok) {
        const detail = json
          ? [...(json.errorMessages ?? []), ...Object.entries(json.errors ?? {}).map(([k, v]) => `${k}: ${v}`)].join('; ')
          : text.slice(0, 300);
        throw new JiraError(`${method} ${apiPath} -> ${res.status}${detail ? `: ${detail}` : ''}`, res.status, json ?? text);
      }
      return json;
    }
  }
  return { request, site: base };
}

/** Thin, named wrappers over the REST calls the live check makes (all v3). */
export function jiraApi(client) {
  const k = (key) => encodeURIComponent(key);
  const r = client.request;
  return {
    site: client.site,
    myself: () => r('GET', '/rest/api/3/myself'),
    project: (key) => r('GET', `/rest/api/3/project/${k(key)}`),
    createIssue: (fields) => r('POST', '/rest/api/3/issue', { body: { fields } }),
    unassign: (key) => r('PUT', `/rest/api/3/issue/${k(key)}/assignee`, { body: { accountId: null } }),
    getIssue: (key, fields) => r('GET', `/rest/api/3/issue/${k(key)}?fields=${fields.join(',')}`),
    getState: async (key) => {
      try {
        return await r('GET', `/rest/api/3/issue/${k(key)}/properties/${ISSUE_PROPERTY_KEY}`);
      } catch (e) {
        if (e?.status === 404) return null; // no property yet
        throw e;
      }
    },
    attach: async (key, filename, bytes, mime = 'image/jpeg') => {
      const res = await r('POST', `/rest/api/3/issue/${k(key)}/attachments`, {
        form: () => {
          const fd = new FormData();
          fd.append('file', new Blob([bytes], { type: mime }), path.basename(filename));
          return fd;
        },
      });
      return Array.isArray(res) ? res[0] : res;
    },
    comment: (key, text) => r('POST', `/rest/api/3/issue/${k(key)}/comment`, { body: { body: adfParagraphs(text) } }),
    labels: (key, add = [], remove = []) =>
      r('PUT', `/rest/api/3/issue/${k(key)}`, {
        body: { update: { labels: [...add.map((l) => ({ add: l })), ...remove.map((l) => ({ remove: l }))] } },
      }),
    transitions: async (key) => (await r('GET', `/rest/api/3/issue/${k(key)}/transitions`))?.transitions ?? [],
    /** Never throws for an HTTP error: the gate check needs the status and message. */
    transition: async (key, t) => {
      try {
        await r('POST', `/rest/api/3/issue/${k(key)}/transitions`, { body: { transition: { id: t.id } } });
        return { ok: true, status: 204, message: '' };
      } catch (e) {
        if (!(e instanceof JiraError)) throw e;
        const body = e.body && typeof e.body === 'object' ? e.body : null;
        const message = body
          ? [...(body.errorMessages ?? []), ...Object.values(body.errors ?? {})].join(' ')
          : String(e.body ?? e.message);
        return { ok: false, status: e.status, message: message || e.message };
      }
    },
    search: (jql, fields = ['summary'], maxResults = 10) => r('POST', '/rest/api/3/search/jql', { body: { jql, fields, maxResults } }),
    deleteIssue: (key) => r('DELETE', `/rest/api/3/issue/${k(key)}`),
  };
}
