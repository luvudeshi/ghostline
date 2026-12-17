import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ALIGN_H, ALIGN_W, GOOD_ALIGNMENT, alignmentHint } from '../../lib/vision.js';
import { cameraSupported, scoreSource, snapVideo } from '../../lib/capture.js';
import { ghostFrame, nextLocked, stageBox } from '../../lib/mobileCapture.js';
import { useElementSize } from '../Photo.jsx';
import { GhostStage, AlignmentMeter, hintFor } from './GhostStage.jsx';
import { Button } from '../ui.jsx';
import { ShutterIcon, SpinnerIcon, SwitchCameraIcon, TorchIcon, UploadIcon } from '../Icons.jsx';

const SCORE_EVERY_MS = 300;
/** Short buzz when the shot lines up (Android; iOS has no Vibration API), at most this often. */
const HAPTIC_LOCK_MS = 35;
const HAPTIC_MIN_GAP_MS = 1500;
/** After this long without a frame, say why: the browser is most likely waiting on the permission prompt. */
const PERMISSION_HINT_MS = 1500;

function unsupportedError() {
  const e = new Error('Live camera is not available here.');
  e.name = 'Unsupported';
  return e;
}

async function openCamera(facing) {
  if (!cameraSupported()) throw unsupportedError();
  const constraints = {
    audio: false,
    // `ideal`, not `exact`: a laptop has no rear camera and must still open its webcam.
    video: { facingMode: { ideal: facing }, width: { ideal: 1920 }, height: { ideal: 1080 } },
  };
  try {
    return await navigator.mediaDevices.getUserMedia(constraints);
  } catch (err) {
    // Some desktop webcams reject resolution hints; retry with the bare minimum.
    if (err?.name === 'OverconstrainedError' || err?.name === 'ConstraintNotSatisfiedError') {
      return navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: facing } } });
    }
    throw err;
  }
}

/** iOS Safari plays a camera stream inline only with these set as attributes (React drops `muted`). */
function prepareVideo(video) {
  video.muted = true;
  video.defaultMuted = true;
  video.playsInline = true;
  video.setAttribute('muted', '');
  video.setAttribute('playsinline', '');
  video.setAttribute('webkit-playsinline', '');
  video.setAttribute('autoplay', '');
}

function vibrate(ms) {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') navigator.vibrate(ms);
  } catch {
    // Haptics are a nicety.
  }
}

/** Torch support: the track's capabilities, after an ImageCapture probe (some Android Chrome versions need it). */
async function detectTorch(track) {
  if (!track) return false;
  const has = () => Boolean(track.getCapabilities?.()?.torch);
  if (has()) return true;
  if (typeof window !== 'undefined' && typeof window.ImageCapture === 'function') {
    try {
      await new window.ImageCapture(track).getPhotoCapabilities();
    } catch {
      return false;
    }
    return has();
  }
  return false;
}

/** Tip shown while the phone is held across the before photo's orientation (the crop then narrows the view). */
function orientationTip(viewport, ghostAspect) {
  if (!viewport?.phone || !ghostAspect) return null;
  if (!viewport.landscape && ghostAspect >= 1.2) return 'Tip: hold the phone sideways, like the before photo.';
  if (viewport.landscape && ghostAspect <= 0.83) return 'Tip: hold the phone upright, like the before photo.';
  return null;
}

/**
 * Live camera with the ghost letterboxed over it and a live alignment score (NCC on 64x48 grayscale, every
 * ~300 ms) of exactly the pixels inside the ghost frame. Calls onSnap({canvas, alignment, capturedAt}) or
 * onError(err) when the camera cannot be used.
 */
export function CameraStage({ ghost, mode, opacity, defectBox, defectSpace, onSnap, onError, onUseFile, controls, viewport }) {
  const videoRef = useRef(null);
  const trackRef = useRef(null);
  const sourceRef = useRef(null);
  const snappingRef = useRef(false);
  const lockedRef = useRef(false);
  const buzzAtRef = useRef(0);
  const [measureRef, avail] = useElementSize();
  const [facing, setFacing] = useState('environment');
  const [restart, setRestart] = useState(0);
  const [ready, setReady] = useState(false);
  const [slowStart, setSlowStart] = useState(false);
  const [needsTap, setNeedsTap] = useState(false);
  const [canSwitch, setCanSwitch] = useState(false);
  const [videoSize, setVideoSize] = useState(null);
  const [live, setLive] = useState(null);
  const [locked, setLocked] = useState(false);
  const [torch, setTorch] = useState({ supported: false, on: false });
  const [flash, setFlash] = useState(0);

  // Start / restart the stream when the facing mode changes (or the OS ended the track); always stop tracks.
  useEffect(() => {
    let stream = null;
    let cancelled = false;
    setReady(false);
    setNeedsTap(false);
    setSlowStart(false);
    setTorch({ supported: false, on: false });
    const slowTimer = setTimeout(() => !cancelled && setSlowStart(true), PERMISSION_HINT_MS);
    (async () => {
      try {
        stream = await openCamera(facing);
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const video = videoRef.current;
        if (!video) return;
        prepareVideo(video);
        video.srcObject = stream;
        const track = stream.getVideoTracks()[0] || null;
        trackRef.current = track;
        // iOS ends the track when the technician switches apps or takes a call: reopen when visible again.
        track?.addEventListener('ended', () => {
          if (cancelled) return;
          if (document.hidden) {
            const again = () => {
              if (document.hidden) return;
              document.removeEventListener('visibilitychange', again);
              if (!cancelled) setRestart((n) => n + 1);
            };
            document.addEventListener('visibilitychange', again);
          } else {
            setRestart((n) => n + 1);
          }
        });
        try {
          await video.play();
          if (!cancelled) setNeedsTap(false);
        } catch {
          // Autoplay refused (iOS Low Power Mode): one tap on the stage starts it.
          if (!cancelled) setNeedsTap(true);
        }
        if (cancelled) return;
        setReady(true);
        detectTorch(track).then((supported) => !cancelled && setTorch({ supported, on: false }));
        const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
        if (!cancelled) setCanSwitch(devices.filter((d) => d.kind === 'videoinput').length > 1);
      } catch (err) {
        if (!cancelled) onError(err);
      } finally {
        clearTimeout(slowTimer);
      }
    })();
    return () => {
      cancelled = true;
      clearTimeout(slowTimer);
      trackRef.current = null;
      if (stream) stream.getTracks().forEach((t) => t.stop());
      if (videoRef.current) videoRef.current.srcObject = null;
    };
    // onError is stable enough for our purposes; restarting the camera on its identity would flicker.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [facing, restart]);

  // Track the stream's real size: it flips between portrait and landscape when the phone rotates.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return undefined;
    const read = () => {
      if (!video.videoWidth || !video.videoHeight) return;
      setVideoSize((s) => (s && s.w === video.videoWidth && s.h === video.videoHeight ? s : { w: video.videoWidth, h: video.videoHeight }));
    };
    read();
    video.addEventListener('loadedmetadata', read);
    video.addEventListener('resize', read);
    return () => {
      video.removeEventListener('loadedmetadata', read);
      video.removeEventListener('resize', read);
    };
  }, [ready]);

  // Coming back to the tab: iOS pauses the element even when the track survives.
  useEffect(() => {
    const onVisible = () => {
      const video = videoRef.current;
      if (document.hidden || !video || !video.srcObject || !video.paused) return;
      video.play().then(() => setNeedsTap(false)).catch(() => setNeedsTap(true));
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);

  const box = useMemo(
    () => stageBox({ availWidth: avail.width, maxHeight: viewport?.maxHeight, videoAspect: videoSize ? videoSize.w / videoSize.h : null, ghostAspect: ghost.aspect }),
    [avail.width, viewport?.maxHeight, videoSize, ghost.aspect],
  );
  const layout = useMemo(() => {
    if (!box.width || !box.height) return null;
    // Before the first frame, lay the ghost out as if the camera matched the stage.
    const vw = videoSize?.w || box.width;
    const vh = videoSize?.h || box.height;
    return ghostFrame({ videoW: vw, videoH: vh, stageW: box.width, stageH: box.height, aspect: ghost.aspect });
  }, [box, videoSize, ghost.aspect]);
  sourceRef.current = videoSize && layout ? layout.source : null;

  // Live alignment scoring of the ghost frame. Restarts (fresh average) when the frame geometry changes.
  useEffect(() => {
    if (!ready || !ghost?.gray) return undefined;
    const canvas = document.createElement('canvas');
    canvas.width = ALIGN_W;
    canvas.height = ALIGN_H;
    let ema = null;
    lockedRef.current = false;
    setLocked(false);
    setLive(null);
    const id = setInterval(() => {
      const video = videoRef.current;
      if (!video || video.readyState < 2 || document.hidden) return;
      const a = scoreSource(video, ghost.gray, ghost.aspect, canvas, sourceRef.current);
      if (!a) return;
      ema = ema == null ? a.score : ema * 0.5 + a.score * 0.5;
      const nowLocked = nextLocked(lockedRef.current, ema, GOOD_ALIGNMENT);
      if (nowLocked && !lockedRef.current && Date.now() - buzzAtRef.current > HAPTIC_MIN_GAP_MS) {
        buzzAtRef.current = Date.now();
        vibrate(HAPTIC_LOCK_MS);
      }
      lockedRef.current = nowLocked;
      setLocked(nowLocked);
      setLive({ score: ema, hint: alignmentHint(a) });
    }, SCORE_EVERY_MS);
    return () => clearInterval(id);
  }, [ready, ghost, videoSize?.w, videoSize?.h]);

  const startTapped = () => {
    videoRef.current
      ?.play()
      .then(() => setNeedsTap(false))
      .catch(() => {});
  };

  const toggleTorch = useCallback(async () => {
    const track = trackRef.current;
    if (!track) return;
    const next = !torch.on;
    try {
      await track.applyConstraints({ advanced: [{ torch: next }] });
      setTorch({ supported: true, on: next });
    } catch {
      setTorch({ supported: false, on: false });
    }
  }, [torch.on]);

  const snap = () => {
    const video = videoRef.current;
    // One frame per press: a double tap (or a tap during the encode) must not freeze two photos.
    if (!video || !ready || snappingRef.current) return;
    snappingRef.current = true;
    setFlash((n) => n + 1);
    vibrate(15);
    try {
      const capturedAt = new Date().toISOString();
      const canvas = snapVideo(video, ghost.aspect, sourceRef.current);
      const alignment = scoreSource(canvas, ghost.gray, ghost.aspect);
      onSnap({ canvas, alignment, capturedAt, source: 'camera' });
    } catch (err) {
      snappingRef.current = false;
      onError(err);
    }
  };

  const score = ready && !needsTap ? live?.score : null;
  const tip = ready && !locked ? orientationTip(viewport, ghost.aspect) : null;
  let waitText = null;
  if (!ready) waitText = slowStart ? 'Allow camera access if your browser asks' : 'Starting the camera';

  return (
    <div className="gl-capture-grid gl-capture-body">
      <div className="gl-capture-main" ref={measureRef}>
        <GhostStage
          aspect={ghost.aspect}
          ghost={ghost}
          mode={mode}
          opacity={opacity}
          defectBox={defectBox}
          defectSpace={defectSpace}
          flash={flash}
          score={score}
          locked={locked}
          rail={viewport?.landscape ? null : controls}
          box={box.width ? box : null}
          frame={layout?.frame}
          maxHeight={viewport?.maxHeight}
          overlay={
            <>
              {waitText ? (
                <div className="gl-stage-wait" role="status">
                  <SpinnerIcon size={16} />
                  <span>{waitText}</span>
                </div>
              ) : null}
              {tip && !waitText ? <div className="gl-stage-wait gl-stage-tip">{tip}</div> : null}
              {needsTap ? (
                <button type="button" className="gl-stage-start" onClick={startTapped}>
                  <ShutterIcon size={20} />
                  <span>Tap to start the camera</span>
                </button>
              ) : null}
            </>
          }
        >
          <video ref={videoRef} className="gl-stage-base" playsInline muted autoPlay aria-label="Live camera" />
        </GhostStage>
      </div>
      <div className="gl-capture-side">
        {viewport?.landscape ? <div className="gl-rail gl-rail-docked">{controls}</div> : null}
        <AlignmentMeter
          score={score}
          locked={locked}
          hint={ready ? hintFor(score, live?.hint, locked) : waitText}
        />
        <div className="gl-shutter-bar">
          <Button
            appearance="primary"
            className="gl-btn-touch gl-btn-shutter"
            icon={<ShutterIcon size={20} />}
            onClick={snap}
            disabled={!ready || needsTap}
          >
            Take photo
          </Button>
          <div className="gl-camera-tools">
            {torch.supported ? (
              <Button
                appearance="link"
                className={`gl-btn-touch gl-btn-tool${torch.on ? ' is-on' : ''}`}
                icon={<TorchIcon size={20} />}
                onClick={toggleTorch}
                aria-pressed={torch.on}
              >
                Light
              </Button>
            ) : null}
            {canSwitch ? (
              <Button
                appearance="link"
                className="gl-btn-touch gl-btn-tool"
                icon={<SwitchCameraIcon size={20} />}
                onClick={() => setFacing((f) => (f === 'environment' ? 'user' : 'environment'))}
                disabled={!ready}
              >
                Switch camera
              </Button>
            ) : null}
            <Button appearance="link" className="gl-btn-touch gl-btn-tool" icon={<UploadIcon size={20} />} onClick={onUseFile}>
              Upload a photo instead
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
