import { Lozenge, ConfidenceBar } from './ui.jsx';
import { GhostIcon } from './Icons.jsx';
import { QUESTIONS, answerMeta, statusMeta, screenFor } from '../lib/status.js';

/** Compact view for the `jira:issueContext` module (right-hand context panel). */
export function ContextView({ data }) {
  const state = data?.state;
  const status = state?.status || 'none';
  const meta = statusMeta(status);
  const verdict = state?.verdict;
  const screen = screenFor(data);
  const next =
    screen === 'empty'
      ? 'Attach a before photo of the problem.'
      : screen === 'baselined'
        ? 'Open the Ghostline panel to capture the after photo.'
        : screen === 'verifying' || screen === 'baselining'
          ? 'Analysis in progress…'
          : screen === 'needs-baseline'
            ? 'Open the Ghostline panel to analyse the before photo.'
            : null;

  return (
    <section className="gl-context">
      <div className="gl-context-row">
        <GhostIcon size={16} />
        <Lozenge tone={meta.tone} bold={['success', 'danger'].includes(meta.tone)}>
          {meta.label}
        </Lozenge>
        {state?.baseline?.defectLabel ? <span className="gl-context-defect">{state.baseline.defectLabel}</span> : null}
      </div>
      {verdict || state?.confidence != null ? <ConfidenceBar value={state?.confidence ?? verdict?.confidence} tone={meta.tone} /> : null}
      {verdict ? (
        <div className="gl-context-answers">
          {QUESTIONS.map((q) => {
            const m = answerMeta(verdict[q.key]);
            return (
              <span key={q.key} className={`gl-mini gl-tone-${m.tone}`} title={`${q.label} ${m.text}`}>
                {q.label.replace('?', '')}: {m.text}
              </span>
            );
          })}
        </div>
      ) : null}
      {verdict?.reasons?.[0] ? <p className="gl-small gl-muted">{verdict.reasons[0]}</p> : null}
      {next ? <p className="gl-small gl-muted">{next}</p> : null}
    </section>
  );
}
