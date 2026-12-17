import { AnnotatedImage } from './AnnotatedImage.jsx';
import { Button, Chip } from './ui.jsx';
import { CameraIcon, ShieldIcon, WarningIcon } from './Icons.jsx';
import { RecurrenceNote } from './RecurrenceNote.jsx';

/** Screen 2: the before photo is analysed; ask for the after photo. */
export function BaselineView({ state, photos, onCapture, onVerifyAttached, verifyBusy }) {
  const baseline = state?.baseline;
  const before = baseline?.before;
  const beforeId = before?.attachmentId || photos?.before?.id;
  const hasBox = Boolean(baseline?.defectBox);
  const attachedAfter = photos?.after && String(photos.after.id) !== String(beforeId) ? photos.after : null;

  return (
    <section className="gl-stack">
      <div className="gl-defect">
        <div className="gl-defect-head">
          <span className="gl-eyebrow">Defect to fix</span>
          <Chip tone="danger" icon={<WarningIcon width={12} height={12} />}>
            {baseline?.defectLabel || 'Unlabelled defect'}
          </Chip>
        </div>
        {baseline?.defectDescription ? <p className="gl-defect-desc">{baseline.defectDescription}</p> : null}
      </div>

      <AnnotatedImage
        attachmentId={beforeId}
        space={before?.analysedSize}
        badge="BEFORE"
        boxes={hasBox ? [{ box: baseline.defectBox, tone: 'danger', label: baseline.defectLabel }] : []}
        caption={
          hasBox
            ? baseline.sceneDescription || 'The boxed area is what the after photo must show fixed.'
            : 'The defect could not be pinpointed, so the whole scene will be compared.'
        }
      />

      <RecurrenceNote recurrenceOf={state?.recurrenceOf} />

      <div className="gl-cta">
        <Button appearance="primary" className="gl-btn-xl" icon={<CameraIcon width={18} height={18} />} onClick={onCapture}>
          Capture after photo
        </Button>
        <p className="gl-muted gl-small">
          A ghost of this photo is overlaid on your camera so you can match the angle exactly.
        </p>
      </div>

      {attachedAfter ? (
        <div className="gl-alt-action">
          <span className="gl-muted gl-small">
            Already attached an after photo (<code>{attachedAfter.filename}</code>)?
          </span>
          <Button
            appearance="subtle"
            icon={<ShieldIcon width={14} height={14} />}
            loading={verifyBusy}
            onClick={() => onVerifyAttached(attachedAfter.id)}
          >
            Verify it
          </Button>
        </div>
      ) : null}
    </section>
  );
}
