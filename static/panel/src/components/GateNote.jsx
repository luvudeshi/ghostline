import { router } from '@forge/bridge';
import { UnlockIcon } from './Icons.jsx';

/** The admin page: its setup checklist has the step that adds the Done gate to a workflow. */
const ADMIN_PAGE = { target: 'module', moduleKey: 'ghostline-admin' };

/** The one sentence the panel uses wherever Jira will not stop Done on this project. */
export const GATE_OFF_TEXT = 'The Done gate isn’t on this project’s workflow yet, so Jira won’t stop Done here.';

/**
 * `gate` comes with getState: `{ on: true | false | null, projectKey }`. Only a definite `false` changes
 * the wording; `null` (unknown, or an older backend without the field) keeps the usual text.
 */
export const gateIsOff = (gate) => gate?.on === false;

/**
 * Shown in place of any "Done is blocked" wording when the gate is off: the panel must not promise a
 * block that Jira will not enforce.
 * @param {{ lead?: string|null }} props lead: a sentence that still holds and comes first
 *   (for example "Sent to the review queue.")
 */
export function GateOffNote({ lead = null }) {
  const openChecklist = () => {
    router.open(ADMIN_PAGE).catch(() => {});
  };
  return (
    <div className="gl-note gl-gate gl-gate-off">
      <span className="gl-note-icon">
        <UnlockIcon />
      </span>
      <p>
        {lead ? `${lead} ` : null}
        {GATE_OFF_TEXT}
        <span className="gl-subtle">
          {' '}
          A Jira admin can add it from the{' '}
          <button type="button" className="gl-link" onClick={openChecklist}>
            setup checklist
          </button>
          .
        </span>
      </p>
    </div>
  );
}
