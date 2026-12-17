import { GhostStage, AlignmentMeter } from './GhostStage.jsx';
import { Banner, Button } from '../ui.jsx';
import { alignmentHint, POOR_ALIGNMENT, GOOD_ALIGNMENT } from '../../lib/vision.js';
import { RefreshIcon, ShieldIcon } from '../Icons.jsx';

/** Review the frozen after photo against the ghost before uploading it. */
export function ConfirmStep({ shot, ghost, mode, opacity, defectBox, defectSpace, controls, onRetake, onConfirm, busy, progress }) {
  const score = shot.alignment?.score;
  const poor = Number.isFinite(score) && score < POOR_ALIGNMENT;
  const good = Number.isFinite(score) && score >= GOOD_ALIGNMENT;
  const aspectDiffers = Math.abs(shot.canvas.width / shot.canvas.height - ghost.aspect) > 0.02;

  return (
    <div className="gl-stack">
      <GhostStage
        aspect={ghost.aspect}
        ghost={ghost}
        mode={mode}
        opacity={opacity}
        defectBox={defectBox}
        defectSpace={defectSpace}
        footer={
          <AlignmentMeter
            score={score}
            hint={good ? 'Good match with the before photo' : alignmentHint(shot.alignment)}
          />
        }
      >
        <img className="gl-stage-base" src={shot.previewUrl} alt="After photo preview" draggable={false} />
        <span className="gl-badge gl-badge-after">AFTER</span>
      </GhostStage>
      {controls}
      {aspectDiffers ? (
        <p className="gl-muted gl-small">Preview is cropped to the before framing; the full photo will be uploaded.</p>
      ) : null}
      {poor ? (
        <Banner tone="warning" title="This doesn't line up with the before photo">
          Ghostline compares the same spot from the same angle. A mismatched photo is likely to be flagged. Retake it
          if you can.
        </Banner>
      ) : null}
      {shot.source === 'file' && !shot.capturedAt ? (
        <Banner tone="info">
          This file has no camera timestamp, so Ghostline cannot confirm when it was taken. A live capture avoids this.
        </Banner>
      ) : null}
      <div className="gl-actions gl-actions-split">
        <Button appearance="subtle" icon={<RefreshIcon width={14} height={14} />} onClick={onRetake} disabled={busy}>
          {shot.source === 'file' ? 'Choose another' : 'Retake'}
        </Button>
        <Button
          appearance="primary"
          icon={<ShieldIcon width={16} height={16} />}
          onClick={onConfirm}
          loading={busy}
          className="gl-btn-lg"
        >
          {busy ? progress || 'Uploading…' : 'Use photo & verify'}
        </Button>
      </div>
    </div>
  );
}
