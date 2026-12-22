import { Photo } from './Photo.jsx';
import { ReviewStamp } from './ReviewStamp.jsx';
import { Button, photoCaption } from './ui.jsx';
import { CameraIcon, UploadIcon } from './Icons.jsx';
import { RecurrenceNote } from './RecurrenceNote.jsx';
import { GateNote } from './GateNote.jsx';
import { SampleAfterOffer } from './SampleAfterOffer.jsx';
import { sentenceCase } from './format.js';
import { verifiableAttachedAfter } from '../lib/status.js';

/**
 * Screen 2: the before photo is read; ask for the after photo.
 * The blueline brackets already mark exactly what will be checked, so the technician knows the target
 * before leaving the office. The waiting stamp under the reported problem shows the three outcomes the
 * check can end in, before any of them is inked.
 * On an open sample work item, `onUseSample` offers the sample's own after photo right under the capture
 * buttons, as the other way to get one.
 */
export function BaselineView({ state, photos, gate = null, onCapture, onVerifyAttached, verifyBusy, onUseSample = null, sampleBusy = false }) {
  const baseline = state?.baseline;
  const before = baseline?.before;
  const beforeId = before?.attachmentId || photos?.before?.id;
  const hasBox = Boolean(baseline?.defectBox);
  const attachedAfter = verifiableAttachedAfter(state, photos);
  const label = sentenceCase(baseline?.defectLabel) || 'Reported problem';

  return (
    <section className="gl-stack">
      <div className="gl-split gl-baseline-split">
        <div className="gl-hero">
          <div className="gl-sheet gl-sheet-hero">
            <Photo
              attachmentId={beforeId}
              space={before?.analysedSize}
              role="before"
              maxHeight={520}
              marks={hasBox ? [{ box: baseline.defectBox, kind: 'reported', label: hasBox ? '1' : null }] : []}
              caption={photoCaption('Before', before?.capturedAt, before?.created || photos?.before?.created)}
            />
          </div>

          <div className="gl-actions">
            <Button appearance="primary" className="gl-btn-lg" icon={<CameraIcon />} onClick={() => onCapture('camera')}>
              Capture after photo
            </Button>
            <Button appearance="link" icon={<UploadIcon />} onClick={() => onCapture('file')}>
              Upload a photo instead
            </Button>
          </div>

          {onUseSample ? <SampleAfterOffer onUse={onUseSample} busy={sampleBusy} /> : null}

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
        </div>

        <div className="gl-split-detail">
          {/* h2: the first heading on this screen (the band above has none), styled as a section head. */}
          <h2 className="gl-h3">The reported problem</h2>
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
          ) : baseline?.defectVisible === 'no' ? (
            <p>
              <strong>{label}.</strong> The before photo doesn&rsquo;t show this problem, so Ghostline can&rsquo;t verify
              the fix on its own: a reviewer will decide. The reporter can also replace it with a clearer photo.
            </p>
          ) : (
            <p>
              <strong>{label}.</strong> Ghostline couldn&rsquo;t find the exact spot in the photo, so it will compare the
              middle of the photo.
            </p>
          )}
          {baseline?.sceneDescription ? (
            <p className="gl-subtle">
              <span className="gl-detail-label">Scene</span>
              {baseline.sceneDescription}
            </p>
          ) : null}

          <ReviewStamp
            state="waiting"
            word="Not checked yet"
            reason="The after photo has to show this spot from the same angle, with the problem gone."
            className="gl-stamp-preview"
          />

          <div className="gl-notes">
            {/* Said before the after photo is taken too, so nobody expects a block this project won't give. */}
            <GateNote gate={gate} outcome="baseline" />
          </div>
        </div>
      </div>

      {/* Came back, with the spot's repair history: a full-width row under the split (two columns from 760px). */}
      <RecurrenceNote recurrenceOf={state?.recurrenceOf} beforeId={beforeId} />
    </section>
  );
}
