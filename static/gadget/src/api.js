import { invoke } from '@forge/bridge';

/** Resolver calls return `{ error }` instead of throwing; surface that as an exception for the UI. */
async function call(name, payload) {
  const res = await invoke(name, payload);
  if (res && typeof res === 'object' && !Array.isArray(res) && typeof res.error === 'string') throw new Error(res.error);
  return res;
}

export const api = {
  getFixRate: (projectKey, days) => call('getFixRate', { projectKey, days }),
  getWorstThumb: (projectKey, issueKey) => call('getWorstThumb', { projectKey, issueKey }),
  listProjects: () => call('listProjects'),
};

export const WINDOW_OPTIONS = [30, 90, 180, 365];
export const DEFAULT_DAYS = 180;

/** Percent from a 0..1 ratio; '–' when unknown. */
export function pct(ratio, digits = 0) {
  if (ratio === null || ratio === undefined || !Number.isFinite(ratio)) return '–';
  return `${(ratio * 100).toFixed(digits)}%`;
}
