import { useRef, useState } from 'react';
import { imageToCanvas, loadImageElement, readFileMeta, scoreSource } from '../../lib/capture.js';
import { AlignmentMeter, GhostStage } from './GhostStage.jsx';
import { Banner, Button } from '../ui.jsx';
import { ShutterIcon, SpinnerIcon, UploadIcon } from '../Icons.jsx';

const MAX_FILE_BYTES = 40 * 1024 * 1024;
/** Some browsers (Chrome on Windows / Android for HEIC) report an empty `type`: fall back to the extension. */
const IMAGE_EXT = /\.(jpe?g|png|heic|heif|webp|gif|bmp|avif)$/i;
const isHeic = (file) => /^image\/hei[cf]/i.test(file.type || '') || /\.(heic|heif)$/i.test(file.name || '');
/** A photo this browser can't decode: the HEIC advice only for a HEIC file, not for a damaged JPEG. */
export const unreadablePhotoText = (file) =>
  isHeic(file)
    ? 'This browser cannot open that photo format (HEIC is only supported in Safari). Try a JPEG.'
    : 'This photo couldn’t be opened. The file may be damaged. Try another photo.';
const looksLikeImage = (file) => (file.type ? file.type.startsWith('image/') : IMAGE_EXT.test(file.name || ''));

/**
 * Fallback when the live camera is unavailable: pick or take a photo. The upload input has no `capture`
 * attribute, so phones offer both the camera and the gallery (a technician whose live camera is blocked may
 * already have the photo). On a phone whose live camera is blocked, the primary button opens the phone's own
 * camera straight away (`capture="environment"`). The chosen image is scored against the ghost exactly like
 * a live frame.
 */
export function FilePicker({ ghost, mode, opacity, defectBox, defectSpace, reason, onPicked, onRetryCamera, controls, viewport = null }) {
  const inputRef = useRef(null);
  const cameraInputRef = useRef(null);
  const nativeCamera = Boolean(viewport?.phone && reason);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [dragging, setDragging] = useState(false);

  const handleFile = async (file) => {
    if (!file) return;
    setError(null);
    if (!looksLikeImage(file)) {
      setError('That file isn’t a photo. Select a JPEG or PNG photo.');
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      setError('That photo is larger than 40 MB. Select a smaller one.');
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
          ? unreadablePhotoText(file)
          : err?.message || 'The photo couldn’t be opened.',
      );
    } finally {
      URL.revokeObjectURL(url);
      setBusy(false);
      if (inputRef.current) inputRef.current.value = '';
      if (cameraInputRef.current) cameraInputRef.current.value = '';
    }
  };

  const dropProps = {
    onDragOver: (e) => {
      e.preventDefault();
      setDragging(true);
    },
    onDragLeave: () => setDragging(false),
    onDrop: (e) => {
      e.preventDefault();
      setDragging(false);
      handleFile(e.dataTransfer.files?.[0]);
    },
  };

  return (
    <div className="gl-capture-grid gl-capture-body">
      {reason ? (
        <Banner
          tone="warning"
          title="Ghostline can’t use the camera"
          action={
            onRetryCamera ? (
              <Button appearance="link" onClick={onRetryCamera}>
                Try the camera again
              </Button>
            ) : null
          }
        >
          {reason}
        </Banner>
      ) : null}
      <div className={`gl-capture-main gl-drop${dragging ? ' is-drag' : ''}`} {...dropProps}>
        <GhostStage
          aspect={ghost.aspect}
          ghost={ghost}
          mode={mode}
          opacity={opacity}
          defectBox={defectBox}
          defectSpace={defectSpace}
          rail={viewport?.phone ? null : controls}
          showTarget={false}
          maxHeight={viewport?.maxHeight}
          overlay={
            <div className="gl-drop-hint" aria-hidden="true">
              {busy ? <SpinnerIcon size={16} /> : viewport?.phone ? null : <UploadIcon />}
              <span>
                {busy
                  ? 'Reading the photo'
                  : dragging
                    ? 'Drop the after photo'
                    : viewport?.phone
                      ? 'Match the ghost: same spot, same angle'
                      : 'Drop the after photo here'}
              </span>
            </div>
          }
        >
          <div className="gl-stage-base gl-stage-empty" />
        </GhostStage>
      </div>
      <div className="gl-capture-side">
        {viewport?.phone ? <div className="gl-rail gl-rail-docked">{controls}</div> : null}
        <AlignmentMeter
          score={null}
          emptyText="No photo yet"
          hint="Ghostline measures alignment once you select a photo. Match the ghost: same spot, same angle."
          live={false}
        />
        <div className="gl-shutter-bar">
          {nativeCamera ? (
            <label className={`gl-btn gl-btn-primary gl-btn-touch gl-btn-shutter gl-file-btn${busy ? ' is-busy' : ''}`}>
              <input
                ref={cameraInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                className="gl-visually-hidden"
                onChange={(e) => handleFile(e.target.files?.[0])}
                disabled={busy}
              />
              {busy ? <SpinnerIcon size={16} /> : <ShutterIcon size={20} />}
              <span>{busy ? 'Reading the photo' : 'Take photo'}</span>
            </label>
          ) : null}
          <div className={nativeCamera ? 'gl-camera-tools' : 'gl-shutter-bar-solo'}>
            <label
              className={`gl-btn gl-btn-touch gl-file-btn${nativeCamera ? ' gl-btn-link gl-btn-tool' : ' gl-btn-primary gl-btn-shutter'}${busy ? ' is-busy' : ''}`}
            >
              <input
                ref={inputRef}
                type="file"
                accept="image/*"
                className="gl-visually-hidden"
                onChange={(e) => handleFile(e.target.files?.[0])}
                disabled={busy}
              />
              {busy && !nativeCamera ? <SpinnerIcon size={16} /> : <UploadIcon size={20} />}
              <span>{nativeCamera ? 'Upload a photo instead' : busy ? 'Reading the photo' : 'Upload a photo'}</span>
            </label>
            {onRetryCamera && !reason ? (
              <Button appearance="link" className="gl-btn-touch gl-btn-tool" onClick={onRetryCamera}>
                Use the camera
              </Button>
            ) : null}
          </div>
        </div>
        {error ? <Banner tone="danger">{error}</Banner> : null}
      </div>
    </div>
  );
}
