import { useEffect, useState } from 'react';
import { Banner, Button, PunchList, PunchRow } from './ui.jsx';
import { Photo } from './Photo.jsx';
import { QUESTIONS } from '../lib/status.js';
import { progressRows } from '../lib/progress.js';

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

/** Screen 4: verification in progress (polling happens in App). */
export function VerifyingView({ since, previewUrl, afterId, beforeId, timedOut, onCheckAgain, onRerun, rerunning, onRecapture, hasApiKey, baseline, job }) {
  const elapsed = useElapsed(since);
  const live = timedOut ? null : progressRows(job, ROWS);
  const box = baseline?.defectBox || null;
  const space = baseline?.before?.analysedSize || null;
  const pendingMark = box && space ? [{ box, kind: 'pending' }] : [];

  return (
    <section className="gl-stack">
      <div className="gl-pair">
        <Photo attachmentId={beforeId} role="before" space={space} marks={pendingMark} caption="Before" maxHeight={300} />
        <Photo
          src={previewUrl || undefined}
          attachmentId={previewUrl ? undefined : afterId}
          role="after"
          rule="pending"
          caption="After"
          emptyLabel="Waiting for the after photo"
          maxHeight={300}
        />
      </div>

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
      ) : (
        <p className="gl-subtle gl-timer">
          Usually under a minute. You can leave this page.{' '}
          <span data-gl-numeric aria-label={`${elapsed} seconds so far`}>
            {clock(elapsed)}
          </span>
        </p>
      )}
    </section>
  );
}
