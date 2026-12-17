import { useCallback, useEffect, useRef, useState } from 'react';
import { events, showFlag, view } from '@forge/bridge';
import { api } from './api.js';
import {
  POLL_INTERVAL_MS,
  POLL_TIMEOUT_MS,
  STATUS,
  screenFor,
  statusMeta,
  verificationProgress,
} from './lib/status.js';
import { Header } from './components/Header.jsx';
import { Banner, Button, Skeleton } from './components/ui.jsx';
import { EmptyState, PendingBaseline } from './components/EmptyState.jsx';
import { BaselineView } from './components/BaselineView.jsx';
import { CaptureFlow } from './components/capture/CaptureFlow.jsx';
import { VerifyingView } from './components/VerifyingView.jsx';
import { VerdictCard } from './components/VerdictCard.jsx';
import { ContextView } from './components/ContextView.jsx';

const CONTEXT_MODULE_KEY = 'ghostline-status';

function jobActive(job) {
  return Boolean(job && (job.state === 'queued' || job.state === 'running'));
}

function flag(options) {
  try {
    showFlag({ isAutoDismiss: true, ...options });
  } catch {
    // Flags are a nicety; the panel itself always shows the outcome.
  }
}

export default function App() {
  const [moduleKey, setModuleKey] = useState(null);
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [banner, setBanner] = useState(null);
  const [mode, setMode] = useState('view'); // 'view' | 'capture'
  const [captureStart, setCaptureStart] = useState('camera'); // 'camera' | 'file'
  const [wait, setWait] = useState(null); // verification we are waiting for
  const [timedOut, setTimedOut] = useState(false);
  const [busy, setBusy] = useState({});
  const [hideKeyNotice, setHideKeyNotice] = useState(false);
  const [baselineTimedOut, setBaselineTimedOut] = useState(false);
  const [closedLocally, setClosedLocally] = useState(false);

  const dataRef = useRef(null);
  const waitRef = useRef(null);
  const autoBaselineRef = useRef(false);
  const pollStartRef = useRef(0);
  const dismissedRef = useRef(new Set());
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
      .then((ctx) => setModuleKey(ctx?.moduleKey || null))
      .catch(() => setModuleKey(null));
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

  // Opening the panel while a verification is already running: attach to it.
  useEffect(() => {
    if (screen === 'verifying' && !wait && mode === 'view') {
      setTimedOut(false);
      setWait({
        since: Date.now(),
        sawActive: true,
        prevVerdictAt: data?.state?.verdict?.createdAt ?? null,
        afterAttachmentId: null,
      });
    }
  }, [screen, wait, mode, data]);

  // Surface job failures that the poller did not see (e.g. after a reload).
  useEffect(() => {
    const job = data?.job;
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
    if (screen !== 'needs-baseline' || autoBaselineRef.current) return;
    if (data?.job?.state === 'error') return;
    autoBaselineRef.current = true;
    api
      .requestBaseline()
      .then(() => load({ silent: true }))
      .catch((err) => setBanner({ tone: 'danger', title: 'Ghostline couldn’t read the before photo', text: err?.message }));
  }, [screen, data, load]);

  // Poll while something is running in the background.
  const polling = (Boolean(wait) && !timedOut) || (screen === 'baselining' && !baselineTimedOut);
  useEffect(() => {
    if (!polling) return undefined;
    pollStartRef.current = Date.now();
    const id = setInterval(async () => {
      const next = await load({ silent: true });
      const w = waitRef.current;
      if (!next) return;
      if (w) {
        if (next.state?.status === STATUS.VERIFYING || jobActive(next.job)) w.sawActive = true;
        const p = verificationProgress(next, w);
        if (p === 'done') {
          setWait(null);
          const meta = statusMeta(next.state?.status);
          flag({
            id: `ghostline-${Date.now()}`,
            title: `Ghostline: ${meta.title}`,
            type: meta.tone === 'success' ? 'success' : meta.tone === 'danger' ? 'error' : 'warning',
          });
          return;
        }
        if (p === 'error') {
          setWait(null);
          return; // banner effect shows job.error
        }
        if (Date.now() - w.since > POLL_TIMEOUT_MS) setTimedOut(true);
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
      await api.requestBaseline();
      await load({ silent: true });
    });

  const onVerify = (afterId) =>
    withBusy('verify', async () => {
      await api.requestVerify(afterId);
      setClosedLocally(false);
      startWaiting();
      load({ silent: true });
    });

  const onCloseVerified = () =>
    withBusy('close', async () => {
      await api.closeAsVerified();
      setClosedLocally(true);
      flag({ id: `ghostline-closed-${Date.now()}`, title: 'Closed as verified', type: 'success' });
      setBanner({ tone: 'success', title: 'Closed as verified', text: 'The work item moved to Done, with the evidence comment attached.' });
      await load({ silent: true });
    });

  const onUploaded = ({ attachmentId, previewUrl }) => {
    setMode('view');
    setClosedLocally(false);
    startWaiting({ afterAttachmentId: attachmentId, previewUrl, afterId: attachmentId });
    load({ silent: true });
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

  const status = data?.state?.status;
  const headerStatus = wait
    ? STATUS.VERIFYING
    : screen === 'needs-baseline' || screen === 'baselining'
      ? 'analysing'
      : status;

  let body;
  if (loadError && !data) {
    body = (
      <Banner
        tone="danger"
        title="Ghostline couldn’t load"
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
    body = <CaptureFlow state={data.state} photos={data.photos} initialStep={captureStart} onCancel={() => setMode('view')} onUploaded={onUploaded} />;
  } else if (wait) {
    body = (
      <VerifyingView
        since={wait.since}
        previewUrl={wait.previewUrl}
        afterId={wait.afterId || data.state?.verdict?.after?.attachmentId || data.photos?.after?.id}
        beforeId={data.state?.baseline?.before?.attachmentId || data.photos?.before?.id}
        timedOut={timedOut}
        onCheckAgain={onCheckAgain}
        hasApiKey={data.hasApiKey !== false}
        baseline={data.state?.baseline}
      />
    );
  } else if (screen === 'empty') {
    body = <EmptyState />;
  } else if (screen === 'needs-baseline' || screen === 'baselining') {
    body = (
      <PendingBaseline
        beforeId={data.photos?.before?.id}
        running={screen === 'baselining' || busy.baseline}
        failed={data.job?.kind === 'baseline' && data.job?.state === 'error'}
        onAnalyse={onAnalyse}
        busy={busy.baseline}
      />
    );
  } else if (screen === 'baselined') {
    body = (
      <BaselineView
        state={data.state}
        photos={data.photos}
        onCapture={(how) => {
          setCaptureStart(how === 'file' ? 'file' : 'camera');
          setMode('capture');
        }}
        onVerifyAttached={onVerify}
        verifyBusy={busy.verify}
      />
    );
  } else {
    body = (
      <VerdictCard
        state={data.state}
        photos={data.photos}
        onCloseVerified={onCloseVerified}
        closing={busy.close}
        alreadyDone={closedLocally || data.issueStatusCategory === 'done'}
        onRecapture={() => {
          setCaptureStart('camera');
          setMode('capture');
        }}
        onRerun={onVerify}
        rerunning={busy.verify}
      />
    );
  }

  return (
    <main className="gl-app">
      <Header status={headerStatus} refreshing={refreshing} onRefresh={
          mode === 'capture'
            ? null
            : () => {
                setBaselineTimedOut(false);
                load();
              }
        }
      />
      {data && data.hasApiKey === false && !hideKeyNotice && mode !== 'capture' ? (
        <Banner tone="info" title="The visual check is off on this site" onDismiss={() => setHideKeyNotice(true)}>
          Photo checks still run, but every result needs review until a Jira admin adds the Anthropic API key in Ghostline settings.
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
