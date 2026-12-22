/**
 * The root-cause work item (components/RootCause.jsx): pure helpers. The resolver's answer (getRootCause,
 * src/resolvers/panelRootCause.js) is `{ rootCause, canCreate }`: `rootCause` is
 * `{ issueKey, summary, statusName, done }`, `{ hidden: true }` when one exists that this user can't
 * browse, or null.
 */
import { visitsOf } from './repairHistory.js';

/**
 * What the row says: `{ kind: 'tracked', issueKey, statusName, done }`, `{ kind: 'hidden' }`,
 * `{ kind: 'offer' }` (this user may open one, and there is a visit to hand over), `{ kind: 'none' }`
 * (none is linked, and this user is not offered one: the row says so and keeps its room), or null when
 * the lookup failed.
 */
export function rootCauseView(answer, history) {
  if (!answer || typeof answer !== 'object' || answer.error) return null;
  const rc = answer.rootCause;
  if (rc && typeof rc === 'object') {
    if (rc.hidden || !rc.issueKey) return { kind: 'hidden' };
    return { kind: 'tracked', issueKey: String(rc.issueKey), statusName: rc.statusName ? String(rc.statusName) : null, done: Boolean(rc.done) };
  }
  if (answer.canCreate === true && visitsOf(history).length) return { kind: 'offer' };
  return { kind: 'none' };
}

/** "FAC" from "FAC-12"; null for anything that is not a work item key. */
export function projectOf(issueKey) {
  const m = /^([A-Z][A-Z0-9_]*)-\d+$/i.exec(String(issueKey ?? '').trim());
  return m ? m[1].toUpperCase() : null;
}

/** "FAC-3", "FAC-3 and FAC-7", "FAC-3, FAC-7 and FAC-9". */
export function listKeys(keys) {
  const k = (Array.isArray(keys) ? keys : []).filter(Boolean);
  if (k.length <= 1) return k.join('');
  return `${k.slice(0, -1).join(', ')} and ${k.at(-1)}`;
}

/**
 * What the confirmation step says before anything is created: where the work item goes and what it is
 * linked to. `{ question, detail }`.
 */
export function confirmText(history) {
  const project = projectOf(history?.current?.issueKey);
  const keys = visitsOf(history).map((v) => v.issueKey);
  return {
    question: project ? `Create a root-cause work item in ${project}?` : 'Create a root-cause work item?',
    detail: `It lists the repair history above and is linked to this work item and ${listKeys(keys)}.`,
  };
}

/** What went half right when the work item was created, in words (the resolver's `warnings`). */
export const WARNING_TEXT = {
  links: 'Jira didn’t link it to every earlier work item. Add the missing links on the new work item.',
  labels: 'Jira didn’t label it, so the Done gate will ask it for photos. Add the label ghostline-exempt to the new work item.',
  exempt: 'Only a project admin or Jira admin can add the label ghostline-exempt, so until one does the Done gate will ask the new work item for photos.',
};

/** The resolver's warnings this panel has words for, in a fixed order. */
export function warningsOf(result) {
  const w = Array.isArray(result?.warnings) ? result.warnings : [];
  return ['links', 'labels', 'exempt'].filter((k) => w.includes(k));
}

/** The answer to show right after a create, before it is read back: tracked, or hidden from this user. */
export function afterCreate(result) {
  return {
    canCreate: false,
    rootCause: result?.hidden || !result?.issueKey ? { hidden: true } : { issueKey: String(result.issueKey), summary: null, statusName: null, done: false },
  };
}
