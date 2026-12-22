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
  findProject: (projectKey) => call('findProject', { projectKey }),
  /**
   * `{ projects, truncated }` for the config form. The list stops at 500, so the saved project can be missing
   * from it: it is then looked up by key, and left out only when the user can't open it.
   */
  projectOptions: async (savedKey) => {
    const r = await call('listProjects', { withTruncated: true });
    const truncated = r?.truncated === true;
    const projects = (Array.isArray(r) ? r : r?.projects ?? []).filter((p) => p?.key);
    if (!truncated || !savedKey || projects.some((p) => p.key === savedKey)) return { projects, truncated };
    const saved = await api.findProject(savedKey).catch(() => null);
    return { projects: saved?.key ? [...projects, saved] : projects, truncated };
  },
};

export const WINDOW_OPTIONS = [30, 90, 180];
export const DEFAULT_DAYS = 90;

/** Percent from a 0..1 ratio; '–' when unknown. */
export function pct(ratio, digits = 0) {
  if (ratio === null || ratio === undefined || !Number.isFinite(ratio)) return '–';
  return `${(ratio * 100).toFixed(digits)}%`;
}
