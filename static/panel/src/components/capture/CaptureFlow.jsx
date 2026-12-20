import { useCallback, useEffect, useRef, useState } from 'react';
import { useImage } from '../../hooks/useImage.js';
import { api } from '../../api.js';
import {
  cameraErrorMessage,
  cameraSupported,
  canvasPreviewUrl,
  edgeGhostDataUrl,
  encodeForUpload,
  grayTemplate,
  imageToCanvas,
  loadImageElement,
  newUploadId,
  scoreSource,
} from '../../lib/capture.js';
import { presetBytes, sendPreset } from '../../lib/samplePreset.js';
import { CameraStage } from './CameraStage.jsx';
import { FilePicker } from './FilePicker.jsx';
import { ConfirmStep } from './ConfirmStep.jsx';
import { GhostControls } from './GhostStage.jsx';
import { useCaptureViewport } from './useCaptureViewport.js';
import { isNetworkError } from '../../lib/mobileCapture.js';
import { Banner, Button, Skeleton } from '../ui.jsx';

const DEFAULT_OPACITY = 0.45;

/** After this long, the upload status says the connection is slow (it is never a fake percentage). */
const SLOW_UPLOAD_MS = 8000;
/** The resolver answered `{ pending: true }` (the first send is still running): poll getState this long. */
const PENDING_POLL_MS = 30000;
const PENDING_POLL_EVERY_MS = 2000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isOffline() {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

/** Resolves when the browser reports it is back online (or `signal.alive` turns false). */
function waitForOnline(signal) {
  return new Promise((resolve) => {
    if (!isOffline()) {
      resolve();
      return;
    }
    const done = () => {
      window.removeEventListener('online', done);
      clearInterval(poll);
      resolve();
    };
    // `online` can be missed inside iframes on iOS: poll as well.
    const poll = setInterval(() => (!isOffline() || !signal.alive) && done(), 2000);
    window.addEventListener('online', done);
  });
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
      .catch((err) => alive && setError(err?.message || 'The before photo couldn’t be prepared.'));
    return () => {
      alive = false;
    };
  }, [image?.dataUrl]);
  return { ghost, error };
}

/**
 * Screen 3: capture an after photo with the ghost overlay.
 * Steps: camera (or file fallback) -> confirm -> compress + upload -> onUploaded.
 *
 * With a `preset` (lib/samplePreset.js: an already-loaded photo, e.g. the sample after photo) the flow
 * opens straight on the confirm step, as if that photo had just been picked: same ghost, alignment score
 * and retake hint. Verify then sends the preset's own resolver call, and Back closes the flow. If the
 * photo can't be prepared here, `onPresetFailed(preset)` lets the caller fall back to sending it directly.
 */
export function CaptureFlow({ state, photos, onCancel, onUploaded, initialStep = 'camera', preset = null, onPresetFailed = null }) {
  const baseline = state?.baseline;
  const beforeId = baseline?.before?.attachmentId || photos?.before?.id;
  const { image, error: imageError, retry } = useImage(beforeId, 1024);
  const { ghost, error: ghostError } = useGhost(image);

  const [step, setStep] = useState(preset ? 'preset' : cameraSupported() && initialStep !== 'file' ? 'camera' : 'file');
  const [cameraReason, setCameraReason] = useState(
    cameraSupported() ? null : 'This browser does not allow live camera access here.',
  );
  const [mode, setMode] = useState('photo');
  const [opacity, setOpacity] = useState(DEFAULT_OPACITY);
  const [shot, setShot] = useState(null);
  const [busy, setBusy] = useState(false);
  const [uploadError, setUploadError] = useState(null);
  const [uploadStatus, setUploadStatus] = useState(null); // { phase, bytes, startedAt }
  const [slow, setSlow] = useState(false);
  const viewport = useCaptureViewport();
  // The button that opened this screen is gone: keyboard and screen reader users land on its heading.
  const titleRef = useRef(null);
  useEffect(() => {
    titleRef.current?.focus({ preventScroll: true });
  }, []);

  // One upload at a time, ever: a double tap on Verify fix (or Try again while a slow request is still out)
  // must not attach two photos. The encoded JPEG is kept so Try again resends the same bytes.
  const uploadingRef = useRef(false);
  const uploadedRef = useRef(false);
  const encodedRef = useRef(null);
  const aliveRef = useRef({ alive: true });
  const priorCaptureRef = useRef(state?.capture?.attachmentId ?? null);
  useEffect(() => {
    const signal = aliveRef.current;
    signal.alive = true;
    return () => {
      signal.alive = false;
    };
  }, []);
  useEffect(() => {
    if (uploadStatus?.phase !== 'uploading') {
      setSlow(false);
      return undefined;
    }
    const id = setTimeout(() => setSlow(true), SLOW_UPLOAD_MS);
    return () => clearTimeout(id);
  }, [uploadStatus]);

  const defectBox = baseline?.defectBox || null;
  const defectSpace = baseline?.before?.analysedSize || null;

  const onCameraError = useCallback((err) => {
    setCameraReason(cameraErrorMessage(err));
    setStep('file');
  }, []);

  const accept = useCallback((s) => {
    encodedRef.current = null;
    // One uploadId per captured photo: every send of it (and each "Try again") reuses it.
    setShot({ ...s, previewUrl: canvasPreviewUrl(s.canvas), uploadId: newUploadId() });
    setUploadError(null);
    setStep('confirm');
  }, []);

  // A preset photo is scored against the ghost exactly like a picked file, then shown on the confirm step.
  // If it (or the ghost) can't be prepared here, the caller is told once and sends the photo directly.
  const presetFailedRef = useRef(onPresetFailed);
  presetFailedRef.current = onPresetFailed;
  const presetGaveUpRef = useRef(false);
  const [presetError, setPresetError] = useState(null);
  const presetFailed = useCallback(
    (err) => {
      if (presetGaveUpRef.current) return;
      presetGaveUpRef.current = true;
      if (presetFailedRef.current) presetFailedRef.current(preset, err);
      else setPresetError(err?.message || 'The photo couldn’t be prepared.');
    },
    [preset],
  );
  useEffect(() => {
    if (!preset || !ghost) return undefined;
    let alive = true;
    loadImageElement(preset.photo.previewUrl)
      .then((img) => {
        if (!alive) return;
        const canvas = imageToCanvas(img);
        const alignment = scoreSource(img, ghost.gray, ghost.aspect);
        setShot({ canvas, alignment, capturedAt: null, gps: null, source: 'preset', previewUrl: preset.photo.previewUrl, preset });
        setUploadError(null);
        setStep('confirm');
      })
      .catch((err) => alive && presetFailed(err));
    return () => {
      alive = false;
    };
  }, [preset, ghost, presetFailed]);
  const ghostUnavailable = imageError || ghostError;
  useEffect(() => {
    if (preset && ghostUnavailable && onPresetFailed) presetFailed(new Error(String(ghostUnavailable)));
  }, [preset, ghostUnavailable, onPresetFailed, presetFailed]);

  const retake = () => {
    if (uploadingRef.current) return;
    if (shot?.preset) {
      onCancel();
      return;
    }
    encodedRef.current = null;
    const back = shot?.source === 'file' || cameraReason ? 'file' : 'camera';
    setShot(null);
    setUploadError(null);
    setStep(back);
  };

  /** Did an upload that reported an error actually land? (A slow link can drop the reply, not the request.) */
  const landedAnyway = async () => {
    try {
      const fresh = await api.getState();
      const id = fresh?.state?.capture?.attachmentId;
      return id && String(id) !== String(priorCaptureRef.current ?? '') ? String(id) : null;
    } catch {
      return null;
    }
  };

  /** The server is still attaching this photo from an earlier send: wait until getState shows it. */
  const waitForPendingUpload = async (signal) => {
    const deadline = Date.now() + PENDING_POLL_MS;
    while (signal.alive && Date.now() < deadline) {
      await sleep(PENDING_POLL_EVERY_MS);
      const landed = await landedAnyway();
      if (landed) return landed;
    }
    return null;
  };

  const upload = async () => {
    if (!shot || uploadingRef.current || uploadedRef.current) return;
    uploadingRef.current = true;
    setBusy(true);
    setUploadError(null);
    const signal = aliveRef.current;
    try {
      if (shot.preset) {
        // Already encoded, and its own resolver call (the sample path also posts the repair note).
        setUploadStatus({ phase: 'uploading', bytes: presetBytes(shot.preset), startedAt: Date.now() });
        const sent = await sendPreset(api, shot.preset);
        uploadedRef.current = true;
        onUploaded({ attachmentId: sent.attachmentId, previewUrl: shot.previewUrl, queueError: null, commentWarning: sent.commentWarning });
        return;
      }
      let encoded = encodedRef.current?.shot === shot ? encodedRef.current.encoded : null;
      if (!encoded) {
        setUploadStatus({ phase: 'preparing' });
        encoded = await encodeForUpload(shot.canvas, { capturedAt: shot.capturedAt, gps: shot.gps || null });
        encodedRef.current = { shot, encoded };
      }
      if (isOffline()) {
        setUploadStatus({ phase: 'offline', bytes: encoded.bytes });
        await waitForOnline(signal);
        if (!signal.alive) return;
      }
      setUploadStatus({ phase: 'uploading', bytes: encoded.bytes, startedAt: Date.now() });
      const payload = {
        base64: encoded.base64,
        mimeType: encoded.mimeType,
        alignmentScore: Number.isFinite(shot.alignment?.score) ? Number(shot.alignment.score.toFixed(3)) : null,
        source: shot.source,
        uploadId: shot.uploadId,
      };
      let res;
      try {
        res = await api.uploadAfterPhoto(payload);
      } catch (err) {
        // Any error, not only a dropped connection: the photo may be attached even though the reply
        // says otherwise, and "Try again" would then attach the same photo a second time.
        if (isNetworkError(err, !isOffline())) setUploadStatus({ phase: 'checking', bytes: encoded.bytes });
        const landed = await landedAnyway();
        if (!landed) throw err;
        res = { attachmentId: landed };
      }
      // An earlier send of this same photo (same uploadId) is still being attached: never send it as a
      // new photo; wait for it, then ask once more (the server then answers with that send's result).
      for (let round = 0; res?.pending && round < 2; round += 1) {
        setUploadStatus({ phase: 'checking', bytes: encoded.bytes });
        const landed = await waitForPendingUpload(signal);
        if (!signal.alive) return;
        res = landed ? { attachmentId: landed } : await api.uploadAfterPhoto(payload);
      }
      if (res?.pending) {
        throw new Error('Ghostline is still receiving this photo. Wait a moment, then try again; the same photo is sent.');
      }
      if (!res?.attachmentId) throw new Error('Jira didn’t return the uploaded photo.');
      uploadedRef.current = true;
      let queueError = null;
      if (res.queued === false) {
        if (res.needsEditor) {
          // This person may attach photos but not start the check: asking again would only be refused.
          queueError = res.queueError;
        } else {
          // Attached, but the verification was not queued: ask for it once more, never re-upload.
          try {
            await api.requestVerify(res.attachmentId);
          } catch (err) {
            queueError = err?.message || res.queueError || 'The verification couldn’t be started.';
          }
        }
      }
      onUploaded({
        attachmentId: String(res.attachmentId),
        previewUrl: shot.previewUrl,
        queueError,
        needsEditor: Boolean(res?.needsEditor),
      });
    } catch (err) {
      if (!signal.alive) return;
      const offline = isOffline();
      setUploadError({
        message: offline
          ? 'Your phone lost its connection. Try again when you have signal; the same photo is sent.'
          : err?.message || 'Upload failed.',
        network: offline || isNetworkError(err),
      });
    } finally {
      if (!uploadedRef.current) uploadingRef.current = false;
      if (signal.alive) {
        setBusy(false);
        setUploadStatus(null);
      }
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
  if (ghostUnavailable && preset && onPresetFailed && !shot) {
    // No ghost to line the preset up with: the caller sends the photo directly instead.
    body = <Skeleton aspect={4 / 3} label="Sending the photo" />;
  } else if (imageError || ghostError) {
    body = (
      <Banner
        tone="danger"
        title="The before photo didn’t load"
        action={
          <Button appearance="default" onClick={retry}>
            Try again
          </Button>
        }
      >
        {imageError || ghostError}
      </Banner>
    );
  } else if (presetError) {
    body = (
      <Banner tone="danger" title="Ghostline couldn’t open that photo">
        {presetError}
      </Banner>
    );
  } else if (!ghost || step === 'preset') {
    body = <Skeleton aspect={image ? image.width / image.height : 4 / 3} label={ghost ? 'Lining up the photo' : 'Preparing the ghost'} />;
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
        viewport={viewport}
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
        viewport={viewport}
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
        status={uploadStatus}
        slow={slow}
        viewport={viewport}
        error={uploadError}
        onRetry={upload}
        caption={shot?.preset?.caption || null}
        confirmLabel={shot?.preset?.confirmLabel || undefined}
        retakeLabel={shot?.preset?.backLabel || null}
        note={shot?.preset?.note || null}
      />
    );
  }

  const label = baseline?.defectLabel ? `${baseline.defectLabel.charAt(0).toUpperCase()}${baseline.defectLabel.slice(1)}` : null;

  return (
    <section
      className={`gl-capture${viewport.phone ? ' is-phone' : ''}${viewport.landscape ? ' is-landscape' : ''}`}
      aria-labelledby="gl-capture-title"
    >
      <div className="gl-capture-head">
        <div>
          <h2 className="gl-h2" id="gl-capture-title" ref={titleRef} tabIndex={-1}>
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
        {/* Waiting for a connection has no time limit: Close stays usable then. Leaving unmounts the flow,
            which ends the wait and sends nothing. */}
        <Button
          appearance="default"
          className="gl-btn-touch"
          onClick={onCancel}
          disabled={busy && uploadStatus?.phase !== 'offline'}
        >
          Close
        </Button>
      </div>
      {body}
    </section>
  );
}
