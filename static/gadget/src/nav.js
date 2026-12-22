import { router } from '@forge/bridge';

const AUDIT_MODULE = 'ghostline-audit';

/**
 * Opens the Ghostline Audit page. `filter` ({ project, assignee, status, days }) travels as the page's route so the
 * audit page can pre-filter; if the host rejects the route we still open the page unfiltered.
 */
export function openAudit(filter = {}) {
  const qs = new URLSearchParams(Object.entries(filter).filter(([, v]) => v != null && v !== '')).toString();
  const plain = { target: 'module', moduleKey: AUDIT_MODULE };
  const go = qs ? router.open({ ...plain, path: `/?${qs}` }) : router.open(plain);
  return Promise.resolve(go).catch(() => (qs ? router.open(plain).catch(() => {}) : undefined));
}

/** Opens a work item (Jira's issue view); falls back to the browse URL if the host rejects the target. */
export function openIssue(issueKey) {
  const go = router.open({ target: 'issue', issueKey });
  return Promise.resolve(go).catch(() => router.open(`/browse/${encodeURIComponent(issueKey)}`).catch(() => {}));
}
