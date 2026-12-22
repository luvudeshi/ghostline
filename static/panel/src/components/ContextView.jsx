import { Lozenge, PunchList, PunchRow, certaintyWord, toneState } from './ui.jsx';
import { Photo } from './Photo.jsx';
import { QUESTIONS, currentReview, statusMeta, screenFor, verdictAnswer, verdictNextStep, certaintyMeasured } from '../lib/status.js';
import { splitReasons } from '../lib/reasons.js';
import { sentenceCase } from './format.js';

/** Compact view for the `jira:issueContext` module (right-hand context panel, about 300px wide). */
export function ContextView({ data }) {
  const state = data?.state;
  const verdict = state?.verdict;
  const baseline = state?.baseline;
  const screen = screenFor(data);
  // With no before photo left (it was removed), the stored status no longer says anything.
  const status = screen === 'empty' ? 'none' : state?.status || 'none';
  // The lozenge follows the screen, as the panel's header does: a before photo being read is not "No before photo".
  // This view never starts a read (App's panelEffects), so with no read running the photo is "not read yet",
  // not "Reading": a person waiting here would wait forever (#475).
  const shown = screen === 'baselining' ? 'analysing' : screen === 'needs-baseline' ? 'not_read_yet' : status;
  // Waiting on a person (a before photo to attach, the panel to open, an after photo to capture): the still
  // waiting glyph. Ghostline's own work (reading the before photo, checking the after photo) keeps the pending one.
  const waitingOnPerson = screen === 'baselined' || screen === 'empty' || screen === 'needs-baseline';
  // A reviewer's decision speaks for the shown status, not the model's reason or certainty.
  const review = currentReview(state);
  const verifying = screen === 'verifying';
  // The stored verdict belongs to what is shown only on the verdict screen: a reopened item keeps its old
  // verdict in storage but is waiting for a new after photo.
  const onVerdict = screen === 'verdict';
  // A pass whose verified after photo was removed (getState's afterMissing, the Done gate's rule) reads as
  // the collapsed lozenge does, and waits for a new after photo.
  const removed = Boolean(data?.afterMissing) && !verifying;
  const meta = removed ? { tone: 'danger', label: 'After photo removed' } : statusMeta(shown);
  const confidence = state?.confidence ?? verdict?.confidence;
  const vstate = toneState(meta.tone);
  const next =
    screen === 'empty'
      ? 'Attach a photo of the problem to this work item.'
      : removed
        ? 'Open the Ghostline panel to capture a new after photo.'
        : screen === 'baselined'
          ? 'Open the Ghostline panel to capture the after photo.'
          : screen === 'verifying'
            ? 'Comparing the after photo with the before photo.'
            : screen === 'baselining'
              ? 'Finding the reported problem in the before photo.'
              : screen === 'needs-baseline'
                ? "Open the Ghostline proof of fix panel on this work item to read the before photo. This summary doesn't start the check."
                : verdictNextStep(status, { done: data?.issueStatusCategory === 'done' });
  // While a new after photo is being checked, show it, without the old verdict's mark.
  const afterId = verifying
    ? (data?.photos?.after?.id ?? verdict?.after?.attachmentId)
    : onVerdict && !removed
      ? verdict?.after?.attachmentId
      : null;
  const beforeId = data?.beforeMissing ? null : baseline?.before?.attachmentId;
  // The previous verdict's answers do not belong to the after photo being checked now, to a reopened item,
  // or to an after photo that was removed.
  const answered = onVerdict && !removed ? verdict : null;
  const lead = answered ? splitReasons(verdict.reasons, verdict.verdict, verdict.flags).lead : null;
  const kind = vstate === 'pass' ? 'pass' : vstate === 'fail' ? 'fail' : 'uncertain';
  const afterBox = (kind === 'fail' && verdict?.remainingDefectBox) || verdict?.afterRegionBox || verdict?.remainingDefectBox;
  // The empty after frame takes the before photo's shape, so the pair reads at a glance.
  const size = baseline?.before?.analysedSize;
  const afterSlotAspect = size?.width && size?.height ? size.width / size.height : 4 / 3;

  return (
    <section className="gl-context">
      <div className="gl-context-head">
        <Lozenge tone={meta.tone} glyph={waitingOnPerson ? 'waiting' : null}>
          {meta.label}
        </Lozenge>
        {baseline?.defectLabel ? <span className="gl-context-defect">{sentenceCase(baseline.defectLabel)}</span> : null}
      </div>
      {afterId || beforeId ? (
        <div className={`gl-sheet gl-context-thumbs${afterId ? '' : ' is-waiting'}`}>
          {beforeId ? (
            <Photo
              attachmentId={beforeId}
              role="before"
              space={baseline?.before?.analysedSize}
              marks={baseline?.defectBox ? [{ box: baseline.defectBox, kind: 'reported' }] : []}
              maxHeight={240}
              maxEdge={512}
              caption="Before"
            />
          ) : null}
          {afterId ? (
            <Photo
              attachmentId={afterId}
              role="after"
              rule={vstate}
              space={verifying ? undefined : verdict?.after?.analysedSize}
              marks={!verifying && afterBox ? [{ box: afterBox, kind }] : []}
              maxHeight={240}
              maxEdge={512}
              caption="After"
            />
          ) : (
            <figure className="gl-photo gl-after-slot">
              <div className="gl-after-frame" style={{ aspectRatio: afterSlotAspect }}>
                <span>After photo goes here</span>
              </div>
            </figure>
          )}
        </div>
      ) : null}
      {answered ? (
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
      {review ? (
        <p className="gl-context-reason">
          {review.decision === 'approve' ? 'A reviewer approved this fix.' : 'A reviewer rejected this fix.'}
          {review.note ? ` ${review.note}` : ''}
        </p>
      ) : lead ? (
        <p className="gl-context-reason">{lead}</p>
      ) : null}
      {!review && certaintyWord(confidence) && answered && certaintyMeasured(answered) ? (
        <p className="gl-subtle" data-gl-numeric>
          {certaintyWord(confidence)}, {Math.round(Number(confidence))}%
        </p>
      ) : null}
      {next ? <p className="gl-subtle">{next}</p> : null}
    </section>
  );
}
