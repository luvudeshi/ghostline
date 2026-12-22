import { router } from '@forge/bridge';
import { LockIcon, UnlockIcon } from './Icons.jsx';
import { gateNote } from '../lib/gateNote.js';

/** The admin page ("Ghostline settings"): the Done gate projects, and the setup checklist step that adds the rule. */
const ADMIN_PAGE = { target: 'module', moduleKey: 'ghostline-admin' };

/**
 * The one Done gate note (lib/gateNote.js decides the words): blocked only where Jira will block it,
 * "Checked, never blocked" on a project the settings leave out, "Not blocking yet" where no workflow
 * here has the rule, and Done allowed on an unsure check when the settings let those through.
 * @param {{ gate?: object|null, outcome: 'pass'|'fail'|'uncertain'|'baseline', alreadyDone?: boolean, reviewed?: boolean }} props
 */
export function GateNote({ gate = null, outcome, alreadyDone = false, reviewed = false }) {
  const note = gateNote({ gate, outcome, alreadyDone, reviewed });
  if (!note) return null;
  const openSettings = () => {
    router.open(ADMIN_PAGE).catch(() => {});
  };
  return (
    <div className={`gl-note gl-gate gl-gate-${note.tone}`}>
      <span className="gl-note-icon">{note.icon === 'lock' ? <LockIcon /> : <UnlockIcon />}</span>
      <p>
        {note.text}
        {note.fix ? (
          <span className="gl-subtle">
            {' '}
            {note.fix.before}
            <button type="button" className="gl-link" onClick={openSettings}>
              {note.fix.label}
            </button>
            .
          </span>
        ) : null}
        {note.bypass ? (
          <span className="gl-subtle">
            {' '}
            In an emergency, a project admin or Jira admin can add the{' '}
            <span className="gl-nowrap">&ldquo;ghostline-exempt&rdquo;</span> label to let Done through. The bypass stays
            visible on the work item.
          </span>
        ) : null}
      </p>
    </div>
  );
}
