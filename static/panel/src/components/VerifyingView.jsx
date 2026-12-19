import { useEffect, useState } from 'react';
import { view } from '@forge/bridge';
import { Banner, Button, PunchList, PunchRow, printCaption } from './ui.jsx';
import { Photo } from './Photo.jsx';
import { ReviewStamp } from './ReviewStamp.jsx';
import { QUESTIONS } from '../lib/status.js';
import { progressRows } from '../lib/progress.js';
import { loadImage, useImage } from '../hooks/useImage.js';
import { RULER_TICKS, afterMark, doneSpans, rulerTick, traceOn } from '../lib/verifyMarks.js';
import './verifying.css';
import { handoffScope, rememberRow, setHandoffScope } from '../lib/handoff.js';

/**
 * The verify job streams its stage and the answers known so far (job.stage / job.partial): each row
 * inks in its real answer as soon as that step finishes. Without live progress (older job records,
 * still queued) every row shows what is being checked, with the pending tracing circle.
 */
const ROWS = [
  { key: 'forensics', label: 'Photo checks', detail: 'Capture time, reuse on other work items, location' },
  ...QUESTIONS.map((q) => ({ key: q.key, label: q.label, detail: q.progress })),
];

function useElapsed(since) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  return Math.max(0, Math.floor((now - since) / 1000));
}

function clock(s) {
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * The stage ruler in the stamp's meta line (#97): four ticks, finished spans re-inked, and the index over the
 * running stage. No live stage (queued, older backend, timed out): a hollow index at the first tick.
 * Decorative: the punch list is the accessible progress.
 */
function StageRuler({ stage, partial }) {
  const tick = rulerTick(stage, partial);
  const at = tick == null ? 0 : Math.min(tick, RULER_TICKS.length - 1);
  const last = RULER_TICKS.length - 1;
  return (
    <span className={`gl-vruler${tick == null ? ' is-idle' : ''}`} aria-hidden="true" style={{ '--at': at / last, '--done': doneSpans(stage, partial) / last }}>
      <span className="gl-vruler-line">
        <span className="gl-vruler-done" />
        {RULER_TICKS.map((t, i) => (
          <span key={t} className="gl-vruler-tick" style={{ '--x': i / last }} />
        ))}
        <svg className="gl-vruler-index" viewBox="0 0 8 8" width="8" height="8">
          <path d="M0.5 0.5h7L4 7.5z" />
        </svg>
      </span>
      <span className="gl-vruler-labels">
        {RULER_TICKS.map((t, i) => (
          <span key={t} className={`gl-vruler-label${i === at && tick != null ? ' is-current' : ''}`} style={{ '--x': i / last }}>
            {t}
          </span>
        ))}
      </span>
    </span>
  );
}

/** Screen 4: verification in progress (polling happens in App). */
export function VerifyingView({ since, previewUrl, afterId, beforeId, timedOut, onCheckAgain, onRerun, rerunning, onRecapture, hasApiKey, baseline, job }) {
  const elapsed = useElapsed(since);
  const live = timedOut ? null : progressRows(job, ROWS);
  const box = baseline?.defectBox || null;
  const space = baseline?.before?.analysedSize || null;
  const pendingMark = box && space ? [{ box, kind: 'pending' }] : [];
  // The prints follow the backend stage (#97): the before photo traced over the after print during the
  // same-place check, then the reported area marked on the after print from the close-up comparison on.
  const stage = live ? job?.stage : null;
  const partial = live ? job?.partial : null;
  const tracing = traceOn(stage, partial);
  const checking = box && space ? afterMark(stage, partial) : null;
  const afterMarks = checking ? [{ box, ...checking }] : [];
  const { image: beforeImage } = useImage(beforeId);

  // The verdict screen reads both photos at 1024 from the same cache: warm it now so they are there at frame 0.
  useEffect(() => {
    for (const id of [beforeId, afterId]) if (id) loadImage(id, 1024).catch(() => {});
  }, [beforeId, afterId]);
  useEffect(() => {
    view.getContext().then((ctx) => setHandoffScope(ctx?.extension?.issue?.key), () => {});
  }, []);
  // Remember the answers already shown, so the verdict does not spin them again. No dependency array on purpose:
  // the issue key arrives asynchronously, so re-running each render moves the rows from '' to the key.
  useEffect(() => {
    live?.forEach((row, i) => row?.done && rememberRow(handoffScope(), ROWS[i].label, row.state));
  });

  const timer = (
    <span>
      Running for <span aria-label={`${elapsed} seconds`}>{clock(elapsed)}</span>
    </span>
  );

  return (
    <section className="gl-stack">
      <div className="gl-split gl-verifying-split">
        <div className="gl-sheet gl-sheet-hero gl-sheet-pair">
          <div className="gl-pair">
            <Photo attachmentId={beforeId} role="before" space={space} marks={pendingMark} caption={printCaption('Before')} maxHeight={360} />
            <Photo
              src={previewUrl || undefined}
              attachmentId={previewUrl ? undefined : afterId}
              role="after"
              rule="pending"
              space={space}
              marks={afterMarks}
              className="gl-vafter"
              caption={printCaption('After')}
              emptyLabel="Waiting for the after photo"
              maxHeight={360}
            >
              {beforeImage ? (
                <span className={`gl-vtrace${tracing ? ' is-on' : ''}`} aria-hidden="true">
                  <span className="gl-vtrace-print">
                    <img src={beforeImage.dataUrl} alt="" draggable={false} />
                  </span>
                  <span className="gl-vtrace-tag">Before, traced</span>
                </span>
              ) : null}
            </Photo>
          </div>
          <div className="gl-title-strip">
            <ReviewStamp
              state="pending"
              word={timedOut ? 'No result yet' : 'Checking the fix'}
              reason={timedOut ? 'Your after photo is saved.' : 'Usually under a minute. You can leave this page.'}
              meta={
                <>
                  <StageRuler stage={stage} partial={partial} />
                  {timedOut ? null : timer}
                </>
              }
            />
          </div>
        </div>

        <div className="gl-split-detail">
          <PunchList label="Checks">
            {ROWS.map((r, i) => {
              const row = live?.[i];
              if (row) {
                return (
                  <PunchRow key={r.key} state={row.state} label={r.label} animate={row.done && row.state !== 'idle'}>
                    {row.text}
                  </PunchRow>
                );
              }
              const skipped = !hasApiKey && i > 0;
              return (
                <PunchRow key={r.key} state={timedOut || skipped ? 'idle' : 'pending'} label={r.label}>
                  {skipped ? 'Skipped: the visual check is off on this site' : timedOut ? 'Waiting' : r.detail}
                </PunchRow>
              );
            })}
          </PunchList>
        </div>
      </div>

      {timedOut ? (
        <Banner
          tone="warning"
          title="Verification didn’t finish in 4 minutes"
          action={
            <Button appearance="default" onClick={onCheckAgain}>
              Check again
            </Button>
          }
        >
          Your after photo is saved. The queue may be busy: Ghostline comments on the work item when it finishes, so you
          can leave this page. If nothing changes, start the check again or take a new after photo.
        </Banner>
      ) : null}
      {timedOut ? (
        <div className="gl-actions">
          {onRerun && afterId ? (
            <Button appearance="primary" loading={rerunning} onClick={onRerun}>
              Run verification again
            </Button>
          ) : null}
          {onRecapture ? (
            <Button appearance="default" onClick={onRecapture}>
              Take a new after photo
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
