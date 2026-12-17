import { Lozenge, PunchList, PunchRow, certaintyWord, toneState } from './ui.jsx';
import { Photo } from './Photo.jsx';
import { QUESTIONS, hardFlagsOf, statusMeta, screenFor, verdictAnswer } from '../lib/status.js';
import { sentenceCase } from './format.js';

/** Compact view for the `jira:issueContext` module (right-hand context panel, about 300px wide). */
export function ContextView({ data }) {
  const state = data?.state;
  const status = state?.status || 'none';
  const meta = statusMeta(status);
  const verdict = state?.verdict;
  const baseline = state?.baseline;
  const screen = screenFor(data);
  const confidence = state?.confidence ?? verdict?.confidence;
  const vstate = toneState(meta.tone);
  const next =
    screen === 'empty'
      ? 'Attach a photo of the problem to this work item.'
      : screen === 'baselined'
        ? 'Open the Ghostline panel to capture the after photo.'
        : screen === 'verifying'
          ? 'Comparing the after photo with the before photo.'
          : screen === 'baselining'
            ? 'Finding the reported problem in the before photo.'
            : screen === 'needs-baseline'
              ? 'Open the Ghostline panel to read the before photo.'
              : null;
  const afterId = verdict?.after?.attachmentId;
  const beforeId = baseline?.before?.attachmentId;
  const kind = vstate === 'pass' ? 'pass' : vstate === 'fail' ? 'fail' : 'uncertain';
  const afterBox = (kind === 'fail' && verdict?.remainingDefectBox) || verdict?.afterRegionBox || verdict?.remainingDefectBox;

  return (
    <section className="gl-context">
      <div className="gl-context-head">
        <Lozenge tone={meta.tone} bold={['success', 'danger', 'warning'].includes(meta.tone)}>
          {meta.label}
        </Lozenge>
        {baseline?.defectLabel ? <span className="gl-context-defect">{sentenceCase(baseline.defectLabel)}</span> : null}
      </div>
      {afterId || beforeId ? (
        <div className="gl-context-thumbs">
          {beforeId ? (
            <Photo
              attachmentId={beforeId}
              role="before"
              space={baseline?.before?.analysedSize}
              marks={baseline?.defectBox ? [{ box: baseline.defectBox, kind: 'reported' }] : []}
              maxHeight={120}
              maxEdge={512}
              caption="Before"
            />
          ) : null}
          {afterId ? (
            <Photo
              attachmentId={afterId}
              role="after"
              rule={vstate}
              space={verdict?.after?.analysedSize}
              marks={afterBox ? [{ box: afterBox, kind }] : []}
              maxHeight={120}
              maxEdge={512}
              caption="After"
            />
          ) : null}
        </div>
      ) : null}
      {verdict ? (
        <PunchList label="Answers">
          {QUESTIONS.map((q) => {
            const m = verdictAnswer(verdict, q.key);
            return (
              <PunchRow key={q.key} state={toneState(m.tone)} label={q.label}>
                {m.text}
              </PunchRow>
            );
          })}
        </PunchList>
      ) : null}
      {verdict?.reasons?.[0] ? <p className="gl-context-reason">{verdict.reasons[0]}</p> : null}
      {certaintyWord(confidence) && verdict && !hardFlagsOf(verdict).length ? (
        <p className="gl-subtle" data-gl-numeric>
          Certainty: {certaintyWord(confidence)} {Math.round(Number(confidence))}%
        </p>
      ) : null}
      {next ? <p className="gl-subtle">{next}</p> : null}
    </section>
  );
}
