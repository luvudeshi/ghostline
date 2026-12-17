import { Photo } from './Photo.jsx';
import { Button } from './ui.jsx';
import { CameraIcon, UploadIcon } from './Icons.jsx';
import { RecurrenceNote } from './RecurrenceNote.jsx';
import { photoCaption, sentenceCase } from './format.js';

/**
 * Screen 2: the before photo is read; ask for the after photo.
 * The blueline brackets already mark exactly what will be checked, so the technician knows the target
 * before leaving the office.
 */
export function BaselineView({ state, photos, onCapture, onVerifyAttached, verifyBusy }) {
  const baseline = state?.baseline;
  const before = baseline?.before;
  const beforeId = before?.attachmentId || photos?.before?.id;
  const hasBox = Boolean(baseline?.defectBox);
  const attachedAfter = photos?.after && String(photos.after.id) !== String(beforeId) ? photos.after : null;
  const label = sentenceCase(baseline?.defectLabel) || 'Reported problem';

  return (
    <section className="gl-stack">
      <div className="gl-split">
        <Photo
          attachmentId={beforeId}
          space={before?.analysedSize}
          role="before"
          marks={hasBox ? [{ box: baseline.defectBox, kind: 'reported', label: hasBox ? '1' : null }] : []}
          caption={photoCaption('Before', before?.capturedAt || before?.created || photos?.before?.created)}
        />
        <div className="gl-split-detail">
          <h3 className="gl-h3">The reported problem</h3>
          {hasBox ? (
            <ol className="gl-regions">
              <li>
                <span className="gl-region-n" aria-hidden="true">
                  1
                </span>
                <div>
                  <strong>{label}</strong>
                  {baseline?.defectDescription ? <p>{baseline.defectDescription}</p> : null}
                </div>
              </li>
            </ol>
          ) : (
            <p>
              <strong>{label}.</strong> Ghostline couldn&rsquo;t pinpoint it in the photo, so it will compare the whole
              scene.
            </p>
          )}
          {baseline?.sceneDescription ? (
            <p className="gl-subtle">
              <span className="gl-detail-label">Scene</span>
              {baseline.sceneDescription}
            </p>
          ) : null}
          <p className="gl-subtle">The after photo has to show this spot from the same angle, with the problem gone.</p>
        </div>
      </div>

      <RecurrenceNote recurrenceOf={state?.recurrenceOf} />

      <div className="gl-actions">
        <Button appearance="primary" className="gl-btn-lg" icon={<CameraIcon />} onClick={() => onCapture('camera')}>
          Capture after photo
        </Button>
        <Button appearance="link" icon={<UploadIcon />} onClick={() => onCapture('file')}>
          Upload a photo instead
        </Button>
      </div>

      {attachedAfter ? (
        <p className="gl-attached">
          <span>
            An after photo is already attached: <span className="gl-filename">{attachedAfter.filename}</span>
          </span>
          <Button appearance="link" loading={verifyBusy} onClick={() => onVerifyAttached(attachedAfter.id)}>
            Verify attached photo
          </Button>
        </p>
      ) : null}
    </section>
  );
}
