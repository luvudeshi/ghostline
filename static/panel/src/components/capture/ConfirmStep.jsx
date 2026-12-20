import { GhostStage, AlignmentMeter } from './GhostStage.jsx';
import { Banner, Button } from '../ui.jsx';
import { POOR_ALIGNMENT, GOOD_ALIGNMENT } from '../../lib/vision.js';
import { RefreshIcon, SpinnerIcon, TargetIcon } from '../Icons.jsx';
import { useRegistration } from '../../lib/registerPhotos.js';
import { captureHint } from '../../lib/captureHint.js';

function kb(bytes) {
  return `${Math.round(bytes / 1024)} KB`;
}

/** One honest status line for the upload: what is happening now, never a made-up percentage. */
function UploadStatus({ status, slow }) {
  if (!status || status.phase === 'preparing') return null;
  let text = '';
  if (status.phase === 'offline') text = `No connection. The photo (${kb(status.bytes)}) uploads when your phone is back online.`;
  else if (status.phase === 'checking') text = 'The connection dropped. Checking whether the photo reached Jira.';
  else if (status.phase === 'uploading') {
    text = slow
      ? `Still uploading ${kb(status.bytes)}. The connection is slow; keep this page open.`
      : `Uploading photo, ${kb(status.bytes)}`;
  }
  return (
    <p className="gl-upload-status" role="status" aria-live="polite">
      <SpinnerIcon size={16} />
      <span>{text}</span>
    </p>
  );
}

/**
 * Review the frozen after photo against the ghost before uploading it.
 * A preset photo (the sample after photo, CaptureFlow `preset`) brings its own words: `caption` under the
 * stage, `confirmLabel` on the primary button, `retakeLabel` for the way back and `note` above the buttons.
 */
export function ConfirmStep({
  shot,
  ghost,
  mode,
  opacity,
  defectBox,
  defectSpace,
  controls,
  onRetake,
  onConfirm,
  busy,
  status = null,
  slow = false,
  viewport = null,
  error = null,
  onRetry,
  caption = null,
  confirmLabel = 'Verify fix',
  retakeLabel = null,
  note = null,
}) {
  const score = shot.alignment?.score;
  const poor = Number.isFinite(score) && score < POOR_ALIGNMENT;
  const good = Number.isFinite(score) && score >= GOOD_ALIGNMENT;
  const aspectDiffers = Math.abs(shot.canvas.width / shot.canvas.height - ghost.aspect) > 0.02;
  // Once per photo (not in the live loop): line the frozen photo up with the before photo and turn the difference
  // into one specific move for a retake ("Step back a little", "Move left", "Level the phone").
  const reg = useRegistration(good ? null : ghost?.dataUrl, good ? null : shot.previewUrl);
  const move = good ? null : captureHint(reg.result)?.text;
  // A preset photo can't be retaken here, so the hint doesn't offer it.
  const canRetake = !shot.preset;
  const hint = good
    ? 'Lined up with the before photo.'
    : poor
      ? `This photo is from a different angle.${move ? ` To line it up, ${move.charAt(0).toLowerCase()}${move.slice(1)}` : ''} Ghostline will still check it, but a mismatched angle is more likely to need review.`
      : `Nearly lined up.${move ? ` To line it up, ${move.charAt(0).toLowerCase()}${move.slice(1)}` : ''} Ghostline will check it as it is${canRetake ? `, or you can ${shot.source === 'file' ? 'choose another photo' : 'retake it'}` : ''}.`;

  return (
    <div className="gl-capture-grid gl-capture-body gl-confirm-grid">
      <div className="gl-capture-main">
        <GhostStage
          aspect={ghost.aspect}
          ghost={ghost}
          mode={mode}
          opacity={opacity}
          defectBox={defectBox}
          defectSpace={defectSpace}
          score={score}
          rail={viewport?.landscape ? null : controls}
          showTarget={false}
          maxHeight={viewport?.maxHeight}
        >
          <img className="gl-stage-base" src={shot.previewUrl} alt="After photo preview" draggable={false} />
        </GhostStage>
        {caption ? <p className="gl-subtle gl-confirm-caption">{caption}</p> : null}
      </div>
      <div className="gl-capture-side">
        {viewport?.landscape ? <div className="gl-rail gl-rail-docked">{controls}</div> : null}
        <AlignmentMeter score={score} hint={hint} live={false} />
        {aspectDiffers ? (
          <p className="gl-subtle">The preview is cropped to the before photo&rsquo;s framing. The whole photo is uploaded.</p>
        ) : null}
        {shot.source === 'file' && !shot.capturedAt ? (
          <Banner tone="info">
            This file has no capture time, so Ghostline can&rsquo;t confirm when it was taken. A photo taken with the
            camera here avoids this.
          </Banner>
        ) : null}
        {error ? (
          <Banner tone="danger" title="The photo didn’t upload">
            {error.message || String(error)}
            {error.network ? ' Try again sends the same photo.' : ''}
          </Banner>
        ) : (
          <p className="gl-subtle gl-confirm-note">
            {note || 'Ghostline checks this photo against the before photo and the resolution comment on the work item.'}
          </p>
        )}
        <div className="gl-shutter-bar">
          <Button
            appearance="primary"
            className="gl-btn-touch gl-btn-shutter"
            icon={<TargetIcon size={20} />}
            onClick={error ? onRetry || onConfirm : onConfirm}
            loading={busy}
          >
            {busy ? (status?.phase === 'preparing' ? 'Preparing photo' : 'Uploading photo') : error ? 'Try again' : confirmLabel}
          </Button>
          <div className="gl-camera-tools">
            <Button
              appearance="link"
              className="gl-btn-touch gl-btn-tool"
              icon={retakeLabel ? null : <RefreshIcon size={20} />}
              onClick={onRetake}
              disabled={busy}
            >
              {retakeLabel || (shot.source === 'file' ? 'Choose another photo' : 'Retake')}
            </Button>
          </div>
        </div>
        <UploadStatus status={busy ? status : null} slow={slow} />
      </div>
    </div>
  );
}
