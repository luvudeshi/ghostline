import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { events, showFlag, view } from '@forge/bridge';
import { api } from './api.js';
import {
  POLL_INTERVAL_MS,
  POLL_TIMEOUT_MS,
  STATUS,
  alreadyQueuedStep,
  baselineHeaderStatus,
  checkStartedAt,
  currentReview,
  isStalledVerifying,
  jobInFlight,
  screenFor,
  statusMeta,
  uncheckedAfter,
  verificationProgress,
  waitStep,
} from './lib/status.js';
import { Header } from './components/Header.jsx';
import { Banner, Button, Skeleton } from './components/ui.jsx';
import { EmptyState, PendingBaseline } from './components/EmptyState.jsx';
import { BaselineView } from './components/BaselineView.jsx';
import { VerifyingView } from './components/VerifyingView.jsx';
import { VerdictCard } from './components/VerdictCard.jsx';
import { ContextView } from './components/ContextView.jsx';
import { SampleTour } from './components/SampleTour.jsx';
import { hasSampleAfter, loadSampleAfter } from './lib/sampleAfter.js';
import { samplePreset, sendPreset } from './lib/samplePreset.js';

const CONTEXT_MODULE_KEY = 'ghostline-status';

// The capture flow (camera, file picker, EXIF reader, line-up maths) is never the first screen: it is split into
// its own chunk so the panel paints sooner, and fetched once the panel has painted so opening it stays instant.
const loadCaptureFlow = () => import('./components/capture/CaptureFlow.jsx');
const CaptureFlow = lazy(() =>
  loadCaptureFlow().then(
    (m) => ({ default: m.CaptureFlow }),
    // The chunk didn't arrive (offline, a deploy mid-session): say so and offer the way back, never a blank panel.
    () => ({ default: CaptureLoadFailed }),
  ),
);
function CaptureLoadFailed({ onCancel }) {
  return (
    <Banner
      tone="danger"
      title="Ghostline couldn’t open the camera"
      action={
        <Button appearance="default" onClick={onCancel}>
          Back
        </Button>
      }
    >
      Check the connection, then reload the work item and try again.
    </Banner>
  );
}
function prefetchCaptureFlow() {
  const go = () => loadCaptureFlow().catch(() => {});
  if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(go, { timeout: 2000 });
  else setTimeout(go, 200);
}
/** Light follow-up poll for the evidence card after a fresh verdict (see startEvidenceWait). */
const EVIDENCE_POLL_MS = 3000;
const EVIDENCE_POLL_FOR_MS = 30000;

/** Mirrors src/jobs/effects.js planEffects: pass and fail get an evidence card, uncertain only when both photos exist. */
function awaitsEvidence(state) {
  const v = state?.verdict;
  if (!v || v.evidenceAttachmentId) return false;
  if (v.verdict === 'pass' || v.verdict === 'fail') return true;
  return v.verdict === 'uncertain' && Boolean(state?.baseline?.before?.attachmentId && v.after?.attachmentId);
}

function jobActive(job) {
  return jobInFlight(job);
}

/** Set once view.getContext() answered: the issue context (lozenge) view must not run panel side effects. */
const contextRef = { isContext: false };

function flag(options) {
  // Both the panel and the issue-context view can be open on one work item: only the panel flags.
  if (contextRef.isContext) return;
  try {
    showFlag({ isAutoDismiss: true, ...options });
  } catch {
    // Flags are a nicety; the panel itself always shows the outcome.
  }
}

export default function App() {
  const [moduleKey, setModuleKey] = useState(null);
  const [contextReady, setContextReady] = useState(false);
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [banner, setBanner] = useState(null);
  const [mode, setMode] = useState('view'); // 'view' | 'capture'
  const [captureStart, setCaptureStart] = useState('camera'); // 'camera' | 'file'
  // An already-loaded photo to review instead of capturing one (the sample after photo, lib/samplePreset.js).
  const [capturePreset, setCapturePreset] = useState(null);
  const [wait, setWait] = useState(null); // verification we are waiting for
  const [timedOut, setTimedOut] = useState(false);
  const [busy, setBusy] = useState({});
  const [hideKeyNotice, setHideKeyNotice] = useState(false);
  const [baselineTimedOut, setBaselineTimedOut] = useState(false);
  // The last request to read the before photo was refused (no Edit permission, resolver error). Kept apart
  // from the banner, which the user can dismiss and which other errors (a failed refresh) also set.
  const [baselineRefused, setBaselineRefused] = useState(false);
  const [closedLocally, setClosedLocally] = useState(false);
  const [evidenceWait, setEvidenceWait] = useState(null); // { key: verdict.createdAt, until }

  const dataRef = useRef(null);
  const waitRef = useRef(null);
  const autoBaselineRef = useRef(false);
  const pollStartRef = useRef(0);
  const dismissedRef = useRef(new Set());
  const evidenceTriedRef = useRef(new Set());
  waitRef.current = wait;

  const load = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setRefreshing(true);
    try {
      const next = await api.getState();
      dataRef.current = next;
      setData(next);
      setLoadError(null);
      return next;
    } catch (err) {
      if (!dataRef.current) setLoadError(err?.message || 'Ghostline couldn’t load this work item.');
      else if (!silent) setBanner({ tone: 'danger', title: 'Ghostline couldn’t refresh', text: err?.message });
      return null;
    } finally {
      if (!silent) setRefreshing(false);
    }
  }, []);

  // Context, first load, and live refresh when the Jira issue changes (new attachment, comment, transition).
  useEffect(() => {
    view
      .getContext()
      .then((ctx) => {
        contextRef.isContext = ctx?.moduleKey === CONTEXT_MODULE_KEY;
        setModuleKey(ctx?.moduleKey || null);
      })
      .catch(() => setModuleKey(null))
      .finally(() => setContextReady(true));
    load();
    let timer = null;
    const sub = events
      .on('JIRA_ISSUE_CHANGED', () => {
        clearTimeout(timer);
        timer = setTimeout(() => load({ silent: true }), 700);
      })
      .catch(() => null);
    return () => {
      clearTimeout(timer);
      sub.then((s) => s?.unsubscribe?.()).catch(() => {});
    };
  }, [load]);

  const screen = data ? screenFor(data) : null;
  const isContextView = moduleKey === CONTEXT_MODULE_KEY;
  // Side effects (auto-baseline, waiting + flags) belong to the panel only, once we know which view this is.
  const panelEffects = contextReady && !isContextView;

  // Warm the capture chunk after the first screen is up (the issue-context view never captures).
  const hasData = Boolean(data);
  useEffect(() => {
    if (panelEffects && hasData) prefetchCaptureFlow();
  }, [panelEffects, hasData]);

  // Opening the panel while a verification is already running: attach to it. A layout effect, so the
  // progress screen replaces the loading screen before the browser paints.
  useLayoutEffect(() => {
    if (!panelEffects) return;
    if (screen === 'verifying' && !wait && mode === 'view') {
      setTimedOut(false);
      setWait({
        // The check's own start: reopening the panel must not restart the timer or the timeout.
        since: checkStartedAt(data?.job),
        sawActive: true,
        prevVerdictAt: data?.state?.verdict?.createdAt ?? null,
        afterAttachmentId: null,
      });
    }
  }, [screen, wait, mode, data, panelEffects]);

  // Surface job failures that the poller did not see (e.g. after a reload).
  useEffect(() => {
    const job = data?.job;
    if (!wait && isStalledVerifying(data?.state, job) && !dismissedRef.current.has(`stalled-${data?.state?.updatedAt}`)) {
      const key = `stalled-${data?.state?.updatedAt}`;
      setBanner((b) =>
        b?.key === key
          ? b
          : {
              key,
              tone: 'warning',
              title: 'Verification didn’t finish',
              text: 'The last check stopped without a result. Verify the fix again, or capture the after photo again.',
            },
      );
      return;
    }
    if (job?.state === 'error' && !wait && !dismissedRef.current.has(`job-${job.at}`)) {
      setBanner((b) =>
        b?.key === `job-${job.at}`
          ? b
          : {
              key: `job-${job.at}`,
              tone: 'danger',
              title: job.kind === 'baseline' ? 'Ghostline couldn’t read the before photo' : 'Verification didn’t finish',
              text: job.error || 'The check stopped before it finished. Try again.',
            },
      );
    }
  }, [data, wait]);

  // Auto-baseline: the panel is the primary path (events can lag minutes), so analyse a fresh before photo.
  useEffect(() => {
    if (!panelEffects || screen !== 'needs-baseline' || autoBaselineRef.current) return;
    if (data?.job?.state === 'error') return;
    autoBaselineRef.current = true;
    api
      .requestBaseline()
      .then(() => load({ silent: true }))
      .catch((err) => {
        setBaselineRefused(true);
        setBanner({ tone: 'danger', title: 'Ghostline couldn’t read the before photo', text: err?.message });
      });
  }, [screen, data, load, panelEffects]);

  // Poll while something is running in the background.
  const polling = (Boolean(wait) && !timedOut) || (screen === 'baselining' && !baselineTimedOut);
  useEffect(() => {
    if (!polling) return undefined;
    pollStartRef.current = Date.now();
    const id = setInterval(async () => {
      const next = await load({ silent: true });
      const w = waitRef.current;
      if (w) {
        if (next && (next.state?.status === STATUS.VERIFYING || jobActive(next.job))) w.sawActive = true;
        // A failed read (offline, resolver error) still counts toward the timeout: polling never runs forever.
        const p = waitStep(next, w);
        if (p === 'done' || p === 'error') finishWait(next, p);
        else if (p === 'timeout') setTimedOut(true);
      } else if (Date.now() - pollStartRef.current > POLL_TIMEOUT_MS) {
        setBaselineTimedOut(true);
        setBanner({
          tone: 'warning',
          title: 'Still reading the before photo',
          text: 'This is taking longer than usual. Refresh in a minute to check again.',
        });
      }
    }, POLL_INTERVAL_MS);
    return () => clearInterval(id);
  }, [polling, load]);

  /** The check the panel waited for finished ('done') or failed ('error': the banner effect shows job.error). */
  function finishWait(next, outcome) {
    setWait(null);
    setTimedOut(false);
    if (outcome !== 'done') return;
    if (awaitsEvidence(next.state)) startEvidenceWait(next.state.verdict);
    const meta = statusMeta(next.state?.status);
    flag({
      id: `ghostline-${Date.now()}`,
      title: `Ghostline: ${meta.title}`,
      type: meta.tone === 'success' ? 'success' : meta.tone === 'danger' ? 'error' : 'warning',
    });
  }

  // "No result yet" stops polling, but a later read (Refresh, Ghostline's comment landing, the evidence
  // poll) may already hold the result: show it instead of leaving the panel on "No result yet".
  useEffect(() => {
    if (!wait || !timedOut || !data) return;
    const p = verificationProgress(data, wait);
    if (p === 'done' || p === 'error') finishWait(data, p);
  }, [data, wait, timedOut]);

  // The job reports done as soon as the verdict is stored; the evidence card is uploaded a few seconds later
  // (src/jobs/effects.js writes state.verdict.evidenceAttachmentId). Keep polling lightly until it lands so
  // "Show result card" appears without a refresh. Also covers opening the panel right after a verdict.
  const startEvidenceWait = useCallback((verdict) => {
    const key = verdict?.createdAt ?? 'unknown';
    if (evidenceTriedRef.current.has(key)) return;
    evidenceTriedRef.current.add(key);
    setEvidenceWait({ key, until: Date.now() + EVIDENCE_POLL_FOR_MS });
  }, []);
  useEffect(() => {
    if (!panelEffects || wait) return;
    const v = data?.state?.verdict;
    const age = Date.now() - Date.parse(v?.createdAt ?? '');
    if (awaitsEvidence(data?.state) && Math.abs(age) < EVIDENCE_POLL_FOR_MS) startEvidenceWait(v);
  }, [data, wait, panelEffects, startEvidenceWait]);
  useEffect(() => {
    if (!evidenceWait) return undefined;
    const id = setInterval(async () => {
      const next = await load({ silent: true });
      const v = next?.state?.verdict;
      const sameVerdict = (v?.createdAt ?? 'unknown') === evidenceWait.key;
      if (!sameVerdict || !awaitsEvidence(next?.state) || Date.now() > evidenceWait.until) setEvidenceWait(null);
    }, EVIDENCE_POLL_MS);
    return () => clearInterval(id);
  }, [evidenceWait, load]);

  const startWaiting = (extra = {}) => {
    setTimedOut(false);
    setWait({
      since: Date.now(),
      sawActive: false,
      prevVerdictAt: dataRef.current?.state?.verdict?.createdAt ?? null,
      afterAttachmentId: null,
      ...extra,
    });
  };

  const withBusy = async (key, fn) => {
    setBusy((b) => ({ ...b, [key]: true }));
    setBanner(null);
    try {
      await fn();
    } catch (err) {
      setBanner({ tone: 'danger', title: 'That didn’t work', text: err?.message || 'Try again.' });
    } finally {
      setBusy((b) => ({ ...b, [key]: false }));
    }
  };

  const onAnalyse = () =>
    withBusy('baseline', async () => {
      setBaselineTimedOut(false);
      setBaselineRefused(false);
      try {
        await api.requestBaseline();
      } catch (err) {
        setBaselineRefused(true);
        throw err;
      }
      await load({ silent: true });
    });

  const onVerify = (afterId) =>
    withBusy('verify', async () => {
      const prevVerdictAt = dataRef.current?.state?.verdict?.createdAt ?? null;
      const res = await api.requestVerify(afterId);
      setClosedLocally(false);
      if (!res?.alreadyQueued) {
        startWaiting();
        load({ silent: true });
        return;
      }
      // Another request holds the check of this photo: attach to it rather than wait blind for a new
      // verdict that may never come (the checking screen would stay up until POLL_TIMEOUT_MS).
      const step = alreadyQueuedStep(await load({ silent: true }), prevVerdictAt);
      if (step === 'wait') {
        startWaiting({ sawActive: true, prevVerdictAt, afterAttachmentId: afterId ?? null });
      } else if (step === 'idle') {
        setBanner({
          tone: 'info',
          title: 'No new check was started',
          text: 'A check of this photo was just finishing. Refresh in a moment to see its result.',
        });
      }
    });

  const onCloseVerified = () =>
    withBusy('close', async () => {
      await api.closeAsVerified();
      setClosedLocally(true);
      flag({ id: `ghostline-closed-${Date.now()}`, title: 'Closed as verified', type: 'success' });
      setBanner({ tone: 'success', title: 'Closed as verified', text: 'The work item moved to Done, with the evidence comment attached.' });
      await load({ silent: true });
    });

  const onUploaded = ({ attachmentId, previewUrl, queueError = null, needsEditor = false, commentWarning = null }) => {
    setMode('view');
    setCapturePreset(null);
    setClosedLocally(false);
    if (commentWarning) setBanner({ tone: 'warning', title: 'The repair note was not posted', text: commentWarning });
    if (queueError) {
      // The photo is attached but no verification is running: say so, and offer to verify it, unless
      // this person may not start the check (then the server's sentence says who can).
      setBanner({
        tone: 'warning',
        title: 'Photo attached, but the check didn’t start',
        text: needsEditor ? queueError : `${queueError} Select Verify attached photo to try again.`,
      });
      load({ silent: true });
      return;
    }
    startWaiting({ afterAttachmentId: attachmentId, previewUrl, afterId: attachmentId });
    load({ silent: true });
  };

  // Open sample work item ("Load sample data"): the bundled after photo, no phone needed. It opens on the
  // line-up review step (the ghost of the before photo over it, the alignment score, the retake hint);
  // "Verify with this photo" there attaches it and starts the check.
  const onUseSampleAfter = () =>
    withBusy('sample', async () => {
      const photo = await loadSampleAfter(dataRef.current?.sampleCase);
      setCapturePreset(samplePreset(photo));
      setMode('capture');
    });

  // The review step couldn't be shown (the photo or the ghost didn't load here): send the photo as before.
  const onSamplePresetFailed = (preset) => {
    setMode('view');
    setCapturePreset(null);
    withBusy('sample', async () => {
      const sent = await sendPreset(api, preset);
      setClosedLocally(false);
      startWaiting({ afterAttachmentId: sent.attachmentId, previewUrl: preset.photo.previewUrl, afterId: sent.attachmentId });
      if (sent.commentWarning) setBanner({ tone: 'warning', title: 'The repair note was not posted', text: sent.commentWarning });
      load({ silent: true });
    });
  };

  const onCheckAgain = () => {
    if (!wait) return;
    setWait({ ...wait, since: Date.now() });
    setTimedOut(false);
    load({ silent: true });
  };

  // ------------------------------------------------------------------ render

  if (moduleKey === CONTEXT_MODULE_KEY) {
    return (
      <main className="gl-app gl-app-context">
        {loadError ? <p className="gl-subtle">{loadError}</p> : data ? <ContextView data={data} /> : <Skeleton aspect={6} label="Loading" />}
      </main>
    );
  }

  // A stalled 'verifying' status (its job died) is shown as the status it replaced, not as 'Verifying'.
  const rawStatus = data?.state?.status;
  const status =
    rawStatus === STATUS.VERIFYING && screen !== 'verifying'
      ? data?.state?.priorStatus && data.state.priorStatus !== STATUS.VERIFYING
        ? data.state.priorStatus
        : screen === 'verdict'
          ? data?.state?.verdict?.verdict || STATUS.UNCERTAIN
          : STATUS.BASELINED
      : rawStatus;
  // The header's time is the reviewer's when a reviewer decided the shown status, and says so.
  const review = currentReview(data?.state);
  // A pass whose verified after photo was removed (getState's afterMissing, the Done gate's rule) is not shown as
  // Verified: the header reads as the issue-context view and the verdict stamp do. A closed item keeps its verdict.
  const afterRemoved =
    Boolean(data?.afterMissing) && screen === 'verdict' && !(closedLocally || data?.issueStatusCategory === 'done');
  const headerStatus = wait
    ? STATUS.VERIFYING
    : screen === 'needs-baseline' || screen === 'baselining'
      ? baselineHeaderStatus({ screen, job: data?.job, refused: baselineRefused, busy: busy.baseline, timedOut: baselineTimedOut })
      : screen === 'empty'
        ? STATUS.NONE
        : afterRemoved
          ? 'after_removed'
          : status;

  let body;
  if (loadError && !data) {
    body = (
      <Banner
        tone="danger"
        title="Ghostline didn’t load"
        action={
          <Button appearance="default" onClick={() => load()}>
            Try again
          </Button>
        }
      >
        {loadError}
      </Banner>
    );
  } else if (!data) {
    body = <Skeleton aspect={16 / 9} label="Loading the photos" />;
  } else if (mode === 'capture') {
    body = (
      <Suspense fallback={<Skeleton aspect={16 / 9} label="Loading the camera" />}>
        <CaptureFlow
          state={data.state}
          photos={data.photos}
          initialStep={captureStart}
          preset={capturePreset}
          onPresetFailed={onSamplePresetFailed}
          onCancel={() => {
            setMode('view');
            setCapturePreset(null);
          }}
          onUploaded={onUploaded}
        />
      </Suspense>
    );
  } else if (wait) {
    body = (
      <VerifyingView
        since={wait.since}
        previewUrl={wait.previewUrl}
        afterId={wait.afterId || data.photos?.after?.id || data.state?.verdict?.after?.attachmentId}
        beforeId={data.state?.baseline?.before?.attachmentId || data.photos?.before?.id}
        timedOut={timedOut}
        onCheckAgain={onCheckAgain}
        onRerun={() => {
          setWait(null);
          onVerify(wait.afterId || data.photos?.after?.id || data.state?.verdict?.after?.attachmentId);
        }}
        rerunning={busy.verify}
        onRecapture={() => {
          setWait(null);
          setCaptureStart('camera');
          setMode('capture');
        }}
        hasApiKey={data.hasApiKey !== false}
        baseline={data.state?.baseline}
        job={data.job}
      />
    );
  } else if (screen === 'verifying') {
    // Still waiting for the context, or for the attach effect above to set `wait`: never show the verdict
    // screen for a check that is still running.
    body = <Skeleton aspect={16 / 9} label="Loading the check" />;
  } else if (screen === 'empty') {
    body = <EmptyState />;
  } else if (screen === 'needs-baseline' || screen === 'baselining') {
    body = (
      <PendingBaseline
        beforeId={data.photos?.before?.id}
        beforeCreated={data.photos?.before?.created}
        running={(screen === 'baselining' && !baselineTimedOut) || busy.baseline}
        failed={data.job?.kind === 'baseline' && data.job?.state === 'error'}
        error={data.job?.kind === 'baseline' && data.job?.state === 'error' ? data.job.error : null}
        timedOut={screen === 'baselining' && baselineTimedOut}
        onAnalyse={onAnalyse}
        busy={busy.baseline}
      />
    );
  } else if (screen === 'baselined') {
    const beforeId = data.state?.baseline?.before?.attachmentId || data.photos?.before?.id;
    const hasAfter = Boolean(data.photos?.after) && String(data.photos.after.id) !== String(beforeId);
    const offerSample = Boolean(data.sampleCase) && !hasAfter && hasSampleAfter(data.sampleCase);
    body = (
      <BaselineView
        state={data.state}
        photos={data.photos}
        gate={data.gate}
        onCapture={(how) => {
          setCapturePreset(null);
          setCaptureStart(how === 'file' ? 'file' : 'camera');
          setMode('capture');
        }}
        onVerifyAttached={onVerify}
        verifyBusy={busy.verify}
        onUseSample={offerSample ? onUseSampleAfter : null}
        sampleBusy={busy.sample}
      />
    );
  } else {
    body = (
      <VerdictCard
        state={data.state}
        photos={data.photos}
        gate={data.gate}
        onCloseVerified={onCloseVerified}
        closing={busy.close}
        alreadyDone={closedLocally || data.issueStatusCategory === 'done'}
        onRecapture={() => {
          setCapturePreset(null);
          setCaptureStart('camera');
          setMode('capture');
        }}
        onRerun={onVerify}
        rerunning={busy.verify}
        canRerun={data.canRerun !== false}
        newerAfter={uncheckedAfter(data.state, data.photos, data.newestAfter)}
      />
    );
  }

  return (
    <main className="gl-app">
      {mode === 'capture' ? null : (
        <SampleTour
          sampleCase={data?.sampleCase}
          // Ghostline's own verdict while the verdict screen shows it (not a reviewer's decision, not a check still running).
          verdict={!wait && screen === 'verdict' ? data?.state?.verdict?.verdict ?? null : null}
        />
      )}
      {mode === 'capture' ? null : (
        <Header
          status={headerStatus}
          refreshing={refreshing}
          checkedAt={wait ? null : review?.at || data?.state?.verdict?.createdAt}
          reviewed={!wait && Boolean(review)}
          onRefresh={() => {
            setBaselineTimedOut(false);
            load();
          }}
        />
      )}
      {data && data.hasApiKey === false && !hideKeyNotice && mode !== 'capture' ? (
        <Banner tone="info" title="The visual check is off on this site" onDismiss={() => setHideKeyNotice(true)}>
          Photo checks still run, but every result needs review until the Claude API key is set. Ghostline settings shows how.
        </Banner>
      ) : null}
      {banner ? (
        <Banner
          tone={banner.tone}
          title={banner.title}
          onDismiss={() => {
            if (banner.key) dismissedRef.current.add(banner.key);
            setBanner(null);
          }}
        >
          {banner.text}
        </Banner>
      ) : null}
      {body}
    </main>
  );
}
