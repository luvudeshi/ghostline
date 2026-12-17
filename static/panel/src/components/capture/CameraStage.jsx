import { useEffect, useRef, useState } from 'react';
import { ALIGN_H, ALIGN_W, alignmentHint } from '../../lib/vision.js';
import { cameraSupported, scoreSource, snapVideo } from '../../lib/capture.js';
import { GhostStage, AlignmentMeter, hintFor } from './GhostStage.jsx';
import { Button } from '../ui.jsx';
import { ShutterIcon, SpinnerIcon, SwitchCameraIcon, UploadIcon } from '../Icons.jsx';

const SCORE_EVERY_MS = 300;

function unsupportedError() {
  const e = new Error('Live camera is not available here.');
  e.name = 'Unsupported';
  return e;
}

async function openCamera(facing) {
  if (!cameraSupported()) throw unsupportedError();
  const constraints = {
    audio: false,
    video: { facingMode: facing, width: { ideal: 1920 }, height: { ideal: 1080 } },
  };
  try {
    return await navigator.mediaDevices.getUserMedia(constraints);
  } catch (err) {
    // Some desktop webcams reject resolution hints; retry with the bare minimum.
    if (err?.name === 'OverconstrainedError' || err?.name === 'ConstraintNotSatisfiedError') {
      return navigator.mediaDevices.getUserMedia({ audio: false, video: true });
    }
    throw err;
  }
}

/**
 * Live camera with the ghost overlay and a live alignment score (NCC on 64x48 grayscale, every ~300 ms).
 * Calls onSnap({canvas, alignment, capturedAt}) or onError(err) when the camera cannot be used.
 */
export function CameraStage({ ghost, mode, opacity, defectBox, defectSpace, onSnap, onError, onUseFile, controls }) {
  const videoRef = useRef(null);
  const [facing, setFacing] = useState('environment');
  const [ready, setReady] = useState(false);
  const [canSwitch, setCanSwitch] = useState(false);
  const [live, setLive] = useState(null);
  const [flash, setFlash] = useState(0);
  const [snapping, setSnapping] = useState(false);

  // Start / restart the stream when the facing mode changes; always stop tracks on cleanup.
  useEffect(() => {
    let stream = null;
    let cancelled = false;
    setReady(false);
    (async () => {
      try {
        stream = await openCamera(facing);
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play().catch(() => {});
        setReady(true);
        const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
        if (!cancelled) setCanSwitch(devices.filter((d) => d.kind === 'videoinput').length > 1);
      } catch (err) {
        if (!cancelled) onError(err);
      }
    })();
    return () => {
      cancelled = true;
      if (stream) stream.getTracks().forEach((t) => t.stop());
      if (videoRef.current) videoRef.current.srcObject = null;
    };
    // onError is stable enough for our purposes; restarting the camera on its identity would flicker.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [facing]);

  // Live alignment scoring.
  useEffect(() => {
    if (!ready || !ghost?.gray) return undefined;
    const canvas = document.createElement('canvas');
    canvas.width = ALIGN_W;
    canvas.height = ALIGN_H;
    let ema = null;
    const id = setInterval(() => {
      const video = videoRef.current;
      if (!video || video.readyState < 2 || document.hidden) return;
      const a = scoreSource(video, ghost.gray, ghost.aspect, canvas);
      if (!a) return;
      ema = ema == null ? a.score : ema * 0.5 + a.score * 0.5;
      setLive({ score: ema, hint: alignmentHint(a) });
    }, SCORE_EVERY_MS);
    return () => clearInterval(id);
  }, [ready, ghost]);

  const snap = async () => {
    const video = videoRef.current;
    if (!video || !ready) return;
    setSnapping(true);
    setFlash((n) => n + 1);
    try {
      const capturedAt = new Date().toISOString();
      const canvas = snapVideo(video, ghost.aspect);
      const alignment = scoreSource(canvas, ghost.gray, ghost.aspect);
      onSnap({ canvas, alignment, capturedAt, source: 'camera' });
    } catch (err) {
      onError(err);
    } finally {
      setSnapping(false);
    }
  };

  return (
    <div className="gl-stack gl-capture-body">
      <GhostStage
        aspect={ghost.aspect}
        ghost={ghost}
        mode={mode}
        opacity={opacity}
        defectBox={defectBox}
        defectSpace={defectSpace}
        flash={flash}
        score={ready ? live?.score : null}
        rail={controls}
      >
        <video ref={videoRef} className="gl-stage-base" playsInline muted autoPlay />
        {!ready ? (
          <div className="gl-stage-wait" role="status">
            <SpinnerIcon size={16} />
            <span>Starting the camera</span>
          </div>
        ) : null}
      </GhostStage>
      <AlignmentMeter score={ready ? live?.score : null} hint={ready ? hintFor(live?.score, live?.hint) : 'Starting the camera'} />
      <div className="gl-actions gl-actions-capture">
        <Button
          appearance="primary"
          className="gl-btn-touch gl-btn-shutter"
          icon={<ShutterIcon size={20} />}
          onClick={snap}
          disabled={!ready || snapping}
        >
          Take photo
        </Button>
        <Button appearance="link" className="gl-btn-touch" icon={<UploadIcon />} onClick={onUseFile}>
          Upload a photo instead
        </Button>
        {canSwitch ? (
          <Button
            appearance="link"
            className="gl-btn-touch"
            icon={<SwitchCameraIcon />}
            onClick={() => setFacing((f) => (f === 'environment' ? 'user' : 'environment'))}
            disabled={!ready}
          >
            Switch camera
          </Button>
        ) : null}
      </div>
    </div>
  );
}
