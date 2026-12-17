import { useRef, useState } from 'react';
import { imageToCanvas, loadImageElement, readFileMeta, scoreSource } from '../../lib/capture.js';
import { GhostStage } from './GhostStage.jsx';
import { Banner } from '../ui.jsx';
import { CameraIcon, SpinnerIcon } from '../Icons.jsx';

const MAX_FILE_BYTES = 40 * 1024 * 1024;

/**
 * Fallback when the live camera is unavailable: pick or take a photo (capture="environment" opens the camera
 * app on phones). The chosen image is scored against the ghost exactly like a live frame.
 */
export function FilePicker({ ghost, mode, opacity, defectBox, defectSpace, reason, onPicked, onRetryCamera, controls }) {
  const inputRef = useRef(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [dragging, setDragging] = useState(false);

  const handleFile = async (file) => {
    if (!file) return;
    setError(null);
    if (!file.type.startsWith('image/')) {
      setError('That file is not an image. Choose a JPEG, PNG or HEIC photo.');
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      setError('That photo is larger than 40 MB. Choose a smaller one.');
      return;
    }
    setBusy(true);
    const url = URL.createObjectURL(file);
    try {
      const [img, meta] = await Promise.all([loadImageElement(url), readFileMeta(file)]);
      const canvas = imageToCanvas(img);
      const alignment = scoreSource(img, ghost.gray, ghost.aspect);
      onPicked({ canvas, alignment, capturedAt: meta.capturedAt, gps: meta.gps, source: 'file', filename: file.name });
    } catch (err) {
      setError(
        err?.message?.includes('could not be read')
          ? 'This browser cannot open that photo format (HEIC is only supported in Safari). Try a JPEG.'
          : err?.message || 'The photo could not be opened.',
      );
    } finally {
      URL.revokeObjectURL(url);
      setBusy(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  return (
    <div className="gl-stack">
      {reason ? (
        <Banner
          tone="warning"
          title="Live camera unavailable"
          action={
            onRetryCamera ? (
              <button type="button" className="gl-link" onClick={onRetryCamera}>
                Try camera again
              </button>
            ) : null
          }
        >
          {reason}
        </Banner>
      ) : null}
      <GhostStage
        aspect={ghost.aspect}
        ghost={ghost}
        mode={mode}
        opacity={opacity}
        defectBox={defectBox}
        defectSpace={defectSpace}
      >
        <label
          className={`gl-dropzone${dragging ? ' is-drag' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            handleFile(e.dataTransfer.files?.[0]);
          }}
        >
          <input
            ref={inputRef}
            type="file"
            accept="image/*"
            capture="environment"
            onChange={(e) => handleFile(e.target.files?.[0])}
            disabled={busy}
          />
          <span className="gl-dropzone-inner">
            {busy ? <SpinnerIcon size={22} /> : <CameraIcon width={24} height={24} />}
            <strong>{busy ? 'Reading photo…' : 'Take or choose the after photo'}</strong>
            <span>Match the ghost: same spot, same angle.</span>
          </span>
        </label>
      </GhostStage>
      {controls}
      {error ? <Banner tone="danger">{error}</Banner> : null}
    </div>
  );
}
