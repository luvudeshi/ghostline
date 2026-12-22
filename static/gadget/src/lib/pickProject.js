// The sample data's project key: DEFAULT_SAMPLE_PROJECT in src/resolvers/sampleData.js.
const SAMPLE_KEY = 'GHST';

/**
 * The project the config form starts on: the saved one while it is still in the list. When it is gone
 * (deleted, or no longer browsable) the form must not keep it: the select would show another project and
 * Save would submit the missing one. Then the sample project (judges load it from Get started), the team's
 * dev project, or the first.
 */
export function pickProject(saved, projects = []) {
  const has = (key) => projects.some((p) => p.key === key);
  return [saved, SAMPLE_KEY, 'FAC'].find((key) => key && has(key)) || projects[0]?.key || '';
}
