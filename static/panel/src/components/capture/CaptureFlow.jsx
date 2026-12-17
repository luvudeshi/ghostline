import { useCallback, useEffect, useState } from 'react';
import { useImage } from '../../hooks/useImage.js';
import { api } from '../../api.js';
import {
  cameraErrorMessage,
  cameraSupported,
  canvasPreviewUrl,
  edgeGhostDataUrl,
  encodeForUpload,
  grayTemplate,
  loadImageElement,
} from '../../lib/capture.js';
import { CameraStage } from './CameraStage.jsx';
import { FilePicker } from './FilePicker.jsx';
import { ConfirmStep } from './ConfirmStep.jsx';
import { GhostControls } from './GhostStage.jsx';
import { Banner, Button, Skeleton } from '../ui.jsx';

const DEFAULT_OPACITY = 0.45;

function formatKb(bytes) {
  return `${Math.round(bytes / 1024)} KB`;
}

/** Prepares the ghost (BEFORE image element, 64x48 grayscale template, edge overlay) from the data URL. */
function useGhost(image) {
  const [ghost, setGhost] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    if (!image?.dataUrl) return undefined;
    let alive = true;
    setGhost(null);
    loadImageElement(image.dataUrl)
      .then((img) => {
        if (!alive) return;
        const aspect = img.naturalWidth / img.naturalHeight;
        const gray = grayTemplate(img, aspect);
        let edgesUrl = null;
        try {
          edgesUrl = edgeGhostDataUrl(img);
        } catch {
          edgesUrl = null; // edge mode just stays disabled
        }
        setGhost({ img, dataUrl: image.dataUrl, aspect, gray, edgesUrl });
      })
      .catch((err) => alive && setError(err?.message || 'The before photo could not be prepared.'));
    return () => {
      alive = false;
    };
  }, [image?.dataUrl]);
  return { ghost, error };
}

/**
 * Screen 3: capture an after photo with the ghost overlay.
 * Steps: camera (or file fallback) -> confirm -> compress + upload -> onUploaded.
 */
export function CaptureFlow({ state, photos, onCancel, onUploaded, initialStep = 'camera' }) {
  const baseline = state?.baseline;
  const beforeId = baseline?.before?.attachmentId || photos?.before?.id;
  const { image, error: imageError, retry } = useImage(beforeId, 1024);
  const { ghost, error: ghostError } = useGhost(image);

  const [step, setStep] = useState(cameraSupported() && initialStep !== 'file' ? 'camera' : 'file');
  const [cameraReason, setCameraReason] = useState(
    cameraSupported() ? null : 'This browser does not allow live camera access here.',
  );
  const [mode, setMode] = useState('photo');
  const [opacity, setOpacity] = useState(DEFAULT_OPACITY);
  const [shot, setShot] = useState(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [uploadError, setUploadError] = useState(null);

  const defectBox = baseline?.defectBox || null;
  const defectSpace = baseline?.before?.analysedSize || null;

  const onCameraError = useCallback((err) => {
    setCameraReason(cameraErrorMessage(err));
    setStep('file');
  }, []);

  const accept = useCallback((s) => {
    setShot({ ...s, previewUrl: canvasPreviewUrl(s.canvas) });
    setUploadError(null);
    setStep('confirm');
  }, []);

  const retake = () => {
    const back = shot?.source === 'file' || cameraReason ? 'file' : 'camera';
    setShot(null);
    setUploadError(null);
    setStep(back);
  };

  const upload = async () => {
    if (!shot) return;
    setBusy(true);
    setUploadError(null);
    try {
      setProgress('Preparing photo');
      const encoded = await encodeForUpload(shot.canvas, { capturedAt: shot.capturedAt, gps: shot.gps || null });
      setProgress(`Uploading photo, ${formatKb(encoded.bytes)}`);
      const res = await api.uploadAfterPhoto({
        base64: encoded.base64,
        mimeType: encoded.mimeType,
        alignmentScore: Number.isFinite(shot.alignment?.score) ? Number(shot.alignment.score.toFixed(3)) : null,
        source: shot.source,
      });
      if (!res?.attachmentId) throw new Error('Jira did not return the uploaded photo.');
      onUploaded({ attachmentId: String(res.attachmentId), previewUrl: shot.previewUrl });
    } catch (err) {
      setUploadError(err?.message || 'Upload failed.');
    } finally {
      setBusy(false);
      setProgress('');
    }
  };

  const controls = (
    <GhostControls
      mode={mode}
      onMode={setMode}
      opacity={opacity}
      onOpacity={setOpacity}
      edgesReady={Boolean(ghost?.edgesUrl)}
    />
  );

  let body;
  if (imageError || ghostError) {
    body = (
      <Banner
        tone="danger"
        title="Ghostline couldn’t load the before photo"
        action={
          <Button appearance="link" onClick={retry}>
            Try again
          </Button>
        }
      >
        {imageError || ghostError}
      </Banner>
    );
  } else if (!ghost) {
    body = <Skeleton aspect={image ? image.width / image.height : 4 / 3} label="Preparing the ghost" />;
  } else if (step === 'camera') {
    body = (
      <CameraStage
        ghost={ghost}
        mode={mode}
        opacity={opacity}
        defectBox={defectBox}
        defectSpace={defectSpace}
        onSnap={accept}
        onError={onCameraError}
        onUseFile={() => {
          setCameraReason(null);
          setStep('file');
        }}
        controls={controls}
      />
    );
  } else if (step === 'file') {
    body = (
      <FilePicker
        ghost={ghost}
        mode={mode}
        opacity={opacity}
        defectBox={defectBox}
        defectSpace={defectSpace}
        reason={cameraReason}
        onPicked={accept}
        onRetryCamera={
          cameraSupported()
            ? () => {
                setCameraReason(null);
                setStep('camera');
              }
            : null
        }
        controls={controls}
      />
    );
  } else {
    body = (
      <ConfirmStep
        shot={shot}
        ghost={ghost}
        mode={mode}
        opacity={opacity}
        defectBox={defectBox}
        defectSpace={defectSpace}
        controls={controls}
        onRetake={retake}
        onConfirm={upload}
        busy={busy}
        progress={progress}
      />
    );
  }

  const label = baseline?.defectLabel ? `${baseline.defectLabel.charAt(0).toUpperCase()}${baseline.defectLabel.slice(1)}` : null;

  return (
    <section className="gl-capture" aria-labelledby="gl-capture-title">
      <div className="gl-capture-head">
        <div>
          <h2 className="gl-h2" id="gl-capture-title">
            {step === 'confirm' ? 'Check the after photo' : 'Line up with the before photo'}
          </h2>
          <p className="gl-subtle">
            {step === 'confirm'
              ? 'Slide the ghost to compare it with the before photo.'
              : label
                ? `Frame the marked spot (${label}) so the ghost sits on it.`
                : 'Frame the same spot so the ghost sits on it.'}
          </p>
        </div>
        <Button appearance="default" onClick={onCancel} disabled={busy}>
          Close
        </Button>
      </div>
      {body}
      {uploadError ? (
        <Banner tone="danger" title="The photo didn’t upload">
          {uploadError}
        </Banner>
      ) : null}
    </section>
  );
}
