// Test-only stand-in for @forge/bridge (vitest.config.js aliases the package here).
// UI code under static/*/src imports '@forge/bridge'. Without this alias the import resolves to
// static/<app>/node_modules/@forge/bridge once `npm run build:ui` has installed it, which a test's
// vi.mock('@forge/bridge') does not intercept, so the real bridge loads and throws outside Jira.
// Tests mock this module with vi.mock('@forge/bridge', ...); anything they don't mock throws.
const outside = (name) => () => {
  throw new Error(`@forge/bridge ${name} called in a unit test without vi.mock('@forge/bridge')`);
};
export const invoke = outside('invoke');
export const requestJira = outside('requestJira');
export const router = { open: outside('router.open'), navigate: outside('router.navigate'), reload: outside('router.reload') };
export const view = { getContext: outside('view.getContext'), submit: outside('view.submit'), close: outside('view.close'), refresh: outside('view.refresh'), theme: { enable: outside('view.theme.enable') } };
export const events = { on: outside('events.on'), emit: outside('events.emit') };
export const showFlag = outside('showFlag');
