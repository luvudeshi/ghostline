/**
 * Thin wrapper over @forge/bridge invoke for the admin resolver (src/resolvers/admin.js).
 * Resolvers return `{ error, code?, errors? }` instead of throwing; we turn that into a rejected
 * promise so components handle every failure in one place.
 */
import { invoke, router } from '@forge/bridge';

export class ApiError extends Error {
  constructor(message, { code = null, errors = null } = {}) {
    super(message);
    this.code = code;
    this.errors = errors;
  }
}

async function call(name, payload = {}) {
  let res;
  try {
    res = await invoke(name, payload);
  } catch (e) {
    throw new ApiError(e?.message || 'Could not reach Ghostline. Try again in a moment.');
  }
  if (res && typeof res === 'object' && !Array.isArray(res) && typeof res.error === 'string' && res.error) {
    throw new ApiError(res.error, { code: res.code || null, errors: Array.isArray(res.errors) ? res.errors : null });
  }
  return res;
}

export const api = {
  getSettings: () => call('getSettings'),
  // expectedUpdatedAt: the updatedAt this page loaded; the resolver rejects the save with code
  // 'conflict' when another admin saved in between.
  saveSettings: (settings, expectedUpdatedAt = null) => call('saveSettings', { settings, expectedUpdatedAt }),
  testConnection: () => call('testConnection'),
  getUsage: () => call('getUsage'),
  listProjects: async () => {
    const r = await call('listProjects');
    return Array.isArray(r) ? r : r?.projects || [];
  },
  getCalibrations: (projectKeys) => call('getCalibrations', { projectKeys }),
  resetCalibration: (projectKey) => call('resetCalibration', { projectKey }),
  getSetupStatus: () => call('getSetupStatus'),
};

/** Open a Jira/Atlassian URL in a new tab (the iframe cannot navigate the host page itself). */
export function openUrl(url, e) {
  if (e) e.preventDefault();
  router.open(url).catch(() => {
    try {
      window.open(url, '_blank', 'noopener');
    } catch {
      /* ignore */
    }
  });
}
