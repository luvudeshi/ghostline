import { useEffect, useState } from 'react';
import { CheckIcon, GhostIcon, SpinnerIcon } from './Icons.jsx';
import { Banner, Button } from './ui.jsx';
import { AnnotatedImage } from './AnnotatedImage.jsx';

/**
 * Pipeline stages as they run in the verify job. The job does not stream progress, so stages advance on
 * typical timings and the last one waits for the real verdict; nothing here is reported as an answer.
 */
const STAGES = [
  { key: 'forensics', label: 'Forensics', detail: 'Timestamps, GPS and photo fingerprints', at: 0 },
  { key: 'samePlace', label: 'Same place?', detail: 'Matching the scene to the before photo', at: 4 },
  { key: 'fixed', label: 'Fixed?', detail: 'Locating the defect, cropping and comparing up close', at: 14 },
  { key: 'claim', label: 'Matches claim?', detail: 'Checking the resolution comment against the photos', at: 32 },
];

function useElapsed(since) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, []);
  return Math.max(0, Math.floor((now - since) / 1000));
}

/** Screen 4: verification in progress (polling happens in App). */
export function VerifyingView({ since, previewUrl, afterId, beforeId, timedOut, onCheckAgain, hasApiKey }) {
  const elapsed = useElapsed(since);
  const activeIdx = STAGES.reduce((acc, s, i) => (elapsed >= s.at ? i : acc), 0);
  const pct = Math.min(95, 8 + (elapsed / 75) * 87);

  return (
    <section className="gl-stack">
      <div className="gl-verifying">
        <div className="gl-verifying-visual">
          <div className="gl-pair">
            {beforeId ? <AnnotatedImage attachmentId={beforeId} badge="BEFORE" /> : null}
            {previewUrl ? (
              <figure className="gl-figure">
                <div className="gl-annotated gl-annotated-static">
                  <img src={previewUrl} alt="After photo" />
                  <span className="gl-badge gl-badge-after">AFTER</span>
                </div>
              </figure>
            ) : afterId ? (
              <AnnotatedImage attachmentId={afterId} badge="AFTER" />
            ) : null}
          </div>
          {!timedOut ? <div className="gl-scanline" aria-hidden="true" /> : null}
        </div>

        <div className="gl-verifying-head">
          <span className="gl-ghost-pulse">
            <GhostIcon size={18} />
          </span>
          <div>
            <strong>{timedOut ? 'Still working on it' : 'Verifying the fix'}</strong>
            <span className="gl-muted gl-small">
              {timedOut
                ? 'This is taking longer than usual. The verdict will appear here and on the work item when ready.'
                : `${elapsed}s · usually 30–90 seconds`}
            </span>
          </div>
        </div>

        <div className="gl-progress" aria-hidden="true">
          <div className="gl-progress-fill" style={{ width: `${timedOut ? 100 : pct}%` }} />
        </div>

        <ol className="gl-checklist">
          {STAGES.map((s, i) => {
            const done = i < activeIdx;
            const active = i === activeIdx && !timedOut;
            const skippedAi = !hasApiKey && i > 0;
            return (
              <li key={s.key} className={done ? 'is-done' : active ? 'is-active' : 'is-todo'}>
                <span className="gl-check-icon">
                  {done ? <CheckIcon width={12} height={12} /> : active ? <SpinnerIcon size={12} /> : <span className="gl-dot" />}
                </span>
                <div>
                  <strong>{s.label}</strong>
                  <span>{skippedAi ? 'AI analysis is not configured on this site' : s.detail}</span>
                </div>
              </li>
            );
          })}
        </ol>
      </div>
      {timedOut ? (
        <Banner
          tone="warning"
          title="No verdict after 4 minutes"
          action={
            <Button appearance="default" onClick={onCheckAgain}>
              Check again
            </Button>
          }
        >
          The verification queue may be busy. You can leave this page; Ghostline will comment on the work item when it
          finishes.
        </Banner>
      ) : null}
    </section>
  );
}
