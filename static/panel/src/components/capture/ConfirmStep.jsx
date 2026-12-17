import { GhostStage, AlignmentMeter } from './GhostStage.jsx';
import { Banner, Button } from '../ui.jsx';
import { POOR_ALIGNMENT, GOOD_ALIGNMENT } from '../../lib/vision.js';
import { RefreshIcon, SpinnerIcon, TargetIcon } from '../Icons.jsx';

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

/** Review the frozen after photo against the ghost before uploading it. */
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
}) {
  const score = shot.alignment?.score;
  const poor = Number.isFinite(score) && score < POOR_ALIGNMENT;
  const good = Number.isFinite(score) && score >= GOOD_ALIGNMENT;
  const aspectDiffers = Math.abs(shot.canvas.width / shot.canvas.height - ghost.aspect) > 0.02;
  const hint = good
    ? 'Lined up with the before photo.'
    : poor
      ? 'This photo is from a different angle. Ghostline will still check it, but a mismatched angle is more likely to need review.'
      : 'Nearly lined up. Ghostline will check it as it is, or you can retake it.';

  return (
    <div className="gl-capture-grid gl-capture-body">
      <div className="gl-capture-main">
        <GhostStage
          aspect={ghost.aspect}
          ghost={ghost}
          mode={mode}
          opacity={opacity}
          defectBox={defectBox}
          defectSpace={defectSpace}
          score={score}
          rail={controls}
          showTarget={false}
          maxHeight={viewport?.maxHeight}
        >
          <img className="gl-stage-base" src={shot.previewUrl} alt="After photo preview" draggable={false} />
        </GhostStage>
      </div>
      <div className="gl-capture-side">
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
          <Banner
            tone="danger"
            title="The photo didn’t upload"
            action={
              onRetry ? (
                <Button appearance="link" className="gl-btn-touch" onClick={onRetry} disabled={busy}>
                  Try again
                </Button>
              ) : null
            }
          >
            {error.message || String(error)}
          </Banner>
        ) : (
          <p className="gl-subtle gl-confirm-note">Ghostline checks this photo against the before photo and the resolution comment on the work item.</p>
        )}
        <div className="gl-shutter-bar">
          <Button
            appearance="primary"
            className="gl-btn-touch gl-btn-shutter"
            icon={<TargetIcon size={20} />}
            onClick={error ? onRetry || onConfirm : onConfirm}
            loading={busy}
          >
            {busy ? (status?.phase === 'preparing' ? 'Preparing photo' : 'Uploading photo') : error ? 'Try again' : 'Verify fix'}
          </Button>
          <div className="gl-camera-tools">
            <Button appearance="link" className="gl-btn-touch gl-btn-tool" icon={<RefreshIcon size={20} />} onClick={onRetake} disabled={busy}>
              {shot.source === 'file' ? 'Choose another photo' : 'Retake'}
            </Button>
          </div>
        </div>
        <UploadStatus status={busy ? status : null} slow={slow} />
      </div>
    </div>
  );
}
