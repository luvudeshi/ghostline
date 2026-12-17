import { CameraIcon, GhostIcon, ShieldIcon, SpinnerIcon } from './Icons.jsx';
import { AnnotatedImage } from './AnnotatedImage.jsx';
import { Button } from './ui.jsx';

const STEPS = [
  { icon: <CameraIcon width={16} height={16} />, title: 'Attach a before photo', text: 'Photograph the problem and attach it to this work item.' },
  { icon: <GhostIcon size={16} />, title: 'Capture the after photo', text: 'Line up the fix with a ghost of the before photo, right here.' },
  { icon: <ShieldIcon width={16} height={16} />, title: 'Get a verdict', text: 'Forensic checks + AI vision decide if it is really fixed.' },
];

/** Screen 1: no photos yet. */
export function EmptyState() {
  return (
    <section className="gl-empty">
      <div className="gl-empty-hero">
        <div className="gl-ghost-float" aria-hidden="true">
          <GhostIcon size={40} />
        </div>
        <div>
          <h2>No before photo yet</h2>
          <p>
            Attach a photo of the problem to this work item (drag it into <em>Attachments</em>). Ghostline uses it as
            the baseline and will ask for a matching after photo when the work is done.
          </p>
        </div>
      </div>
      <ol className="gl-steps">
        {STEPS.map((s, i) => (
          <li key={s.title}>
            <span className="gl-step-num">{i + 1}</span>
            <span className="gl-step-icon">{s.icon}</span>
            <div>
              <strong>{s.title}</strong>
              <span>{s.text}</span>
            </div>
          </li>
        ))}
      </ol>
      <p className="gl-muted gl-small">Tip: a photo named with "before" is always treated as the baseline.</p>
    </section>
  );
}

/** Before photo exists but has not been analysed yet (or analysis is running / failed). */
export function PendingBaseline({ beforeId, running, failed, onAnalyse, busy }) {
  return (
    <section className="gl-stack">
      <AnnotatedImage
        attachmentId={beforeId}
        badge="BEFORE"
        caption={
          running ? (
            <span className="gl-inline">
              <SpinnerIcon size={12} /> Locating the defect in the before photo…
            </span>
          ) : failed ? (
            'The defect could not be located automatically.'
          ) : (
            'Before photo found. Analyse it to set the baseline.'
          )
        }
      />
      {!running ? (
        <div className="gl-actions">
          <Button appearance="primary" loading={busy} onClick={onAnalyse}>
            {failed ? 'Retry analysis' : 'Analyse before photo'}
          </Button>
        </div>
      ) : (
        <div className="gl-scan" aria-hidden="true" />
      )}
    </section>
  );
}
