import { GhostStage, AlignmentMeter } from './GhostStage.jsx';
import { Banner, Button } from '../ui.jsx';
import { POOR_ALIGNMENT, GOOD_ALIGNMENT } from '../../lib/vision.js';
import { RefreshIcon, TargetIcon } from '../Icons.jsx';

/** Review the frozen after photo against the ghost before uploading it. */
export function ConfirmStep({ shot, ghost, mode, opacity, defectBox, defectSpace, controls, onRetake, onConfirm, busy, progress }) {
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
    <div className="gl-stack gl-capture-body">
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
      >
        <img className="gl-stage-base" src={shot.previewUrl} alt="After photo preview" draggable={false} />
      </GhostStage>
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
      <p className="gl-subtle">Ghostline checks this photo against the before photo and the resolution comment on the work item.</p>
      <div className="gl-actions gl-actions-capture">
        <Button appearance="primary" className="gl-btn-touch" icon={<TargetIcon />} onClick={onConfirm} loading={busy}>
          {busy ? progress || 'Uploading photo' : 'Verify fix'}
        </Button>
        <Button appearance="link" className="gl-btn-touch" icon={<RefreshIcon />} onClick={onRetake} disabled={busy}>
          {shot.source === 'file' ? 'Choose another photo' : 'Retake'}
        </Button>
      </div>
    </div>
  );
}
