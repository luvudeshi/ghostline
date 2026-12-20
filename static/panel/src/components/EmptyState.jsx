import { router } from '@forge/bridge';
import { Photo } from './Photo.jsx';
import { Button, PunchList, PunchRow, photoCaption } from './ui.jsx';
import './sample.css';

/** The Ghostline Audit page (manifest jira:globalPage key), opened on its getting-started guide with the sample data loader. */
const AUDIT_PAGE = { target: 'module', moduleKey: 'ghostline-audit', path: '/?guide=sample' };

function openSampleData() {
  router.navigate(AUDIT_PAGE).catch(() => router.open(AUDIT_PAGE).catch(() => {}));
}

/** Screen 1: no before photo yet. One invitation, and a picture of what will appear. */
export function EmptyState() {
  return (
    <section className="gl-stack gl-empty">
      <div className="gl-empty-mat" aria-hidden="true">
        <svg viewBox="0 0 320 180" preserveAspectRatio="xMinYMid meet" className="gl-empty-art">
          <rect className="gl-empty-ghost" x="24" y="22" width="190" height="128" />
          <rect className="gl-empty-print" x="52" y="38" width="190" height="128" />
          <g className="gl-empty-brackets">
            <path d="M150 88h-12v12M196 88h12v12M150 142h-12v-12M196 142h12v-12" />
          </g>
        </svg>
      </div>
      <div className="gl-prose">
        <h2 className="gl-h2">Ghostline needs a photo of the problem</h2>
        <p>
          Attach a photo of the problem to this work item: use Attach at the top of the work item, or drop the photo on
          Attachments. It appears here as the before photo, with the reported problem marked, and the technician lines up
          the after photo with it.
        </p>
        <p className="gl-subtle">A file with &ldquo;before&rdquo; in its name is always used as the before photo.</p>
      </div>
      <div className="gl-sample-next">
        <p>
          <strong>No photos to try it with?</strong> Load the sample data on the Ghostline Audit page. It adds closed work
          items with photos to audit, and open ones you can verify right here.
        </p>
        <Button appearance="link" onClick={openSampleData}>
          Load sample data
        </Button>
      </div>
    </section>
  );
}

/**
 * Before photo exists but has not been read yet (or reading is running / failed). The photo sits on the same
 * sheet, at the same size and with the same dated caption, as on the screen that follows (BaselineView).
 */
export function PendingBaseline({
  beforeId,
  beforeCreated = null,
  running,
  failed,
  error = null,
  timedOut = false,
  onAnalyse,
  busy,
}) {
  return (
    <section className="gl-stack">
      <div className="gl-sheet gl-sheet-hero">
        <Photo
          attachmentId={beforeId}
          role="before"
          maxHeight={520}
          caption={photoCaption('Before', null, beforeCreated)}
          marks={running ? [{ box: { x1: 22, y1: 24, x2: 78, y2: 76 }, kind: 'pending' }] : []}
          space={running ? { width: 100, height: 100 } : null}
        />
      </div>
      <PunchList label="Reading the before photo">
        <PunchRow state={running ? 'pending' : failed ? 'fail' : 'idle'} label="Reported problem">
          {running
            ? 'Finding the reported problem in the photo'
            : failed
              ? error || 'Ghostline couldn’t read this photo.'
              : timedOut
                ? 'Reading the photo is taking much longer than usual.'
                : 'Not read yet'}
        </PunchRow>
      </PunchList>
      {!running ? (
        <div className="gl-actions">
          <Button appearance="primary" loading={busy} onClick={onAnalyse}>
            {failed || timedOut ? 'Try again' : 'Read before photo'}
          </Button>
        </div>
      ) : (
        <p className="gl-subtle">Usually under 30 seconds. You can leave this page.</p>
      )}
    </section>
  );
}
