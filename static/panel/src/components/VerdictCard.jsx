import { useEffect, useId, useRef, useState } from 'react';
import { router, view } from '@forge/bridge';
import { RecurrenceNote } from './RecurrenceNote.jsx';
import { GateNote } from './GateNote.jsx';
import { CompareStage } from './CompareStage.jsx';
import { ComparedCrops, comparedCaption } from './ComparedCrops.jsx';
import { CloseUp, Photo, cropRect, usePhoto } from './Photo.jsx';
import { splitReasons } from '../lib/reasons.js';
import { ReviewStamp } from './ReviewStamp.jsx';
import { Button, PunchList, PunchRow, certaintyWord, photoCaption, toneState } from './ui.jsx';
import { CameraIcon, OpenIcon, RefreshIcon, VerdictGlyph } from './Icons.jsx';
import { formatWhen } from './format.js';
import { QUESTIONS, STATUS, TERMINAL_STATUSES, currentReview, flagText, hardFlagsOf, NOT_ASKED_TEXT, statusMeta, verdictAnswer } from '../lib/status.js';
import { orderPunchRows } from '../lib/punchOrder.js';

/** Sentence under the verdict word when the check gave no reason of its own. Never celebrates. */
const VERDICT_TEXT = {
  [STATUS.PASS]: 'The after photo shows the same spot with the problem gone.',
  [STATUS.FAIL]: 'The after photo doesn’t show the reported problem fixed.',
  [STATUS.UNCERTAIN]: 'Ghostline isn’t sure enough to decide, so a reviewer will.',
  [STATUS.OVERRIDDEN_PASS]: 'A reviewer approved this fix.',
  [STATUS.OVERRIDDEN_FAIL]: 'A reviewer rejected this fix.',
};

/** 1 to 4 words for the callout tag on the hero photo. */
const TAG_TEXT = { pass: 'Fixed', fail: 'Still visible', uncertain: 'Unsure' };

const ROW_STAGGER = 'var(--gl-dur-state)';

function isFresh(iso) {
  const t = new Date(iso || 0).getTime();
  return Number.isFinite(t) && Date.now() - t < 10 * 60 * 1000;
}

function scaleBox(box, from, to) {
  if (!box || !from?.width || !to?.width) return null;
  const kx = to.width / from.width;
  const ky = to.height / from.height;
  return { x1: box.x1 * kx, y1: box.y1 * ky, x2: box.x2 * kx, y2: box.y2 * ky };
}

function answerSentence(q, verdict) {
  const m = verdictAnswer(verdict, q.key);
  if (q.key === 'claimSupported' && verdict?.resolutionComment && !m.notAsked) {
    return (
      <>
        {m.text}. <span className="gl-quote">&ldquo;{verdict.resolutionComment}&rdquo;</span>
      </>
    );
  }
  return m.text;
}

/** Screen 5: the verdict. The answers ink in, then the marks are drawn onto the evidence. */
export function VerdictCard({ state, photos, gate = null, onCloseVerified, closing, alreadyDone, onRecapture, onRerun, rerunning }) {
  const [showEvidence, setShowEvidence] = useState(false);
  const evidenceId = useId();
  const evidenceRef = useRef(null);
  const verdict = state?.verdict || null;
  // If a re-run failed the stored status may still read `verifying`; show the last real verdict instead.
  const status = TERMINAL_STATUSES.includes(state?.status) ? state.status : verdict?.verdict || state?.status;
  const meta = statusMeta(status);
  const vstate = toneState(meta.tone);
  const baseline = state?.baseline || null;
  // Only the review that decided the shown status: a later verdict for a new after photo supersedes it.
  const review = currentReview(state);
  const beforeId = baseline?.before?.attachmentId || photos?.before?.id;
  const afterId = verdict?.after?.attachmentId || photos?.after?.id;
  const flags = Array.isArray(verdict?.flags) ? verdict.flags : [];
  const reasons = Array.isArray(verdict?.reasons) ? verdict.reasons.filter(Boolean) : [];
  const isPass = status === STATUS.PASS || status === STATUS.OVERRIDDEN_PASS;
  const isFail = status === STATUS.FAIL || status === STATUS.OVERRIDDEN_FAIL;
  const isUncertain = status === STATUS.UNCERTAIN;
  // A pass whose verified after photo was removed (getState classifies the photos with the verified one
  // preferred, so it is missing exactly when it is no longer attached): the Done gate blocks, and so does
  // "Close as verified" (src/resolvers/panel.js handleCloseAsVerified). Same rule as getState's afterMissing.
  // While a status still reads `verifying` (a re-check that stalled), getState prefers the photo under
  // check instead, so a different photos.after there says nothing about the verified one.
  const verifiedAfterId = verdict?.after?.attachmentId;
  const afterGone =
    isPass &&
    !alreadyDone &&
    state?.status !== STATUS.VERIFYING &&
    verifiedAfterId != null &&
    photos != null &&
    String(photos.after?.id ?? '') !== String(verifiedAfterId);
  // The result card opens right under its button; bring it into view (without moving focus off the button)
  // where the button sits near the bottom of a phone's screen.
  const evidenceOpen = showEvidence && !afterGone && Boolean(state?.verdict?.evidenceAttachmentId); // the toggle is gone with the after photo, so the card closes too
  // ...and stays closed if the photo comes back: reset the choice, don't just mask it.
  useEffect(() => {
    if (afterGone) setShowEvidence(false);
  }, [afterGone]);
  useEffect(() => {
    if (!evidenceOpen) return;
    const el = evidenceRef.current;
    if (!el?.scrollIntoView) return;
    const reduce = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    el.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
  }, [evidenceOpen]);
  const confidence = state?.confidence ?? verdict?.confidence;
  const animate = isFresh(review?.at || verdict?.createdAt);

  const beforePhoto = usePhoto({ attachmentId: beforeId });
  const afterPhoto = usePhoto({ attachmentId: afterId });
  // The stamp seats after the marks are drawn on the hero print, so on a fresh verdict it waits for the print.
  const heroSettled = Boolean(afterPhoto.image) || (!afterPhoto.loading && (Boolean(beforePhoto.image) || !beforePhoto.loading));
  // The after photo is gone or couldn't be loaded, so the stage shows the before photo: say so, and offer no
  // After photo / Wipe / Ghost modes for a pair that can't be compared.
  const afterUnavailable = Boolean(afterId) && !afterPhoto.image && !afterPhoto.loading;
  const heroCaption = afterUnavailable
    ? afterGone
      ? 'Before photo. The after photo was removed from this work item.'
      : 'Before photo. The after photo couldn’t be loaded.'
    : photoCaption('After', verdict?.after?.capturedAt, verdict?.after?.created);
  const beforeSpace = baseline?.before?.analysedSize || (beforePhoto.image ? { width: beforePhoto.image.width, height: beforePhoto.image.height } : null);
  const afterSpace = verdict?.after?.analysedSize || (afterPhoto.image ? { width: afterPhoto.image.width, height: afterPhoto.image.height } : null);

  // Marks: the reported problem on the before photo; the verdict region on the after photo.
  // The region on the after photo is the model's evidence, so its tag says what the model saw. A reviewer's
  // decision shows in the stamp and the header, not as a "Fixed" tag on a spot the model was unsure about.
  const markKindForAfter = ['pass', 'fail', 'uncertain'].includes(verdict?.verdict)
    ? verdict.verdict
    : isPass
      ? 'pass'
      : isFail
        ? 'fail'
        : 'uncertain';
  const hardFlags = hardFlagsOf(verdict);
  // The reported box scaled onto the after photo stands in only where the after photo is (or may be)
  // the same place and the verdict doesn't claim anything is still visible: never on a fail (a red
  // "Still visible" at a spot the model never located), a hard photo-check fail or a different place.
  // A reviewer-approved model fail is still a fail for the mark: its tag reads "Still visible".
  const modelFail = isFail || markKindForAfter === 'fail';
  const fallbackBox =
    !modelFail && !hardFlags.length && verdict?.samePlace !== 'no' ? scaleBox(baseline?.defectBox, beforeSpace, afterSpace) : null;
  const afterBox =
    (modelFail && verdict?.remainingDefectBox) ||
    verdict?.afterRegionBox ||
    verdict?.remainingDefectBox ||
    fallbackBox;
  const beforeMarks = baseline?.defectBox ? [{ box: baseline.defectBox, kind: 'reported', label: 'Reported' }] : [];
  const afterMarks = afterBox ? [{ box: afterBox, kind: markKindForAfter, label: TAG_TEXT[markKindForAfter] }] : [];

  // One shape for every close-up pair on this screen (the loading pair, the client close-ups and the stored
  // crops), known before any photo loads, so the column never changes height while they arrive: the stored
  // before crop's region when the verdict has it, else the reported area's padded crop in the before photo.
  const pairAspect = aspectOf(verdict?.analysis?.beforeCropRegion) || aspectOf(baseline?.defectBox && beforeSpace ? cropRect(baseline.defectBox, beforeSpace, beforeSpace) : null);
  // Close-ups at the same scale: the after crop takes the before crop's shape.
  const beforeCrop =
    beforePhoto.image && baseline?.defectBox ? cropRect(baseline.defectBox, beforeSpace, beforePhoto.image, { aspect: pairAspect }) : null;
  const afterCrop =
    afterPhoto.image && afterBox && beforeCrop
      ? cropRect(afterBox, afterSpace, afterPhoto.image, { aspect: beforeCrop.w / beforeCrop.h })
      : null;

  // Punch list.
  // Any hard flag decides the verdict before the visual check (combine() short-circuits on it).
  const stoppedEarly = hardFlags.length > 0;
  // Same rule as the Jira evidence comment (src/jobs/effects.js): Claude vision ran only when the model was asked.
  const visualCheckRan = !stoppedEarly && Boolean(verdict?.model) && verdict.model !== 'none';
  // The job's own failure verdict (model 'none') and an unreadable photo (analysis null) never ran the photo checks.
  const checksRan = !(verdict?.model === 'none' || verdict?.analysis === null);
  // Stored crops exist only when the model compared close-ups (verdicts carry the crop region then).
  // The job's own failure verdict (model 'none') and an unreadable photo (analysis null) compared
  // nothing; only verdicts from before `analysis` existed fall back to asking.
  const cropsExpected =
    verdict?.analysis && typeof verdict.analysis === 'object'
      ? Boolean(verdict.analysis.afterCropRegion)
      : Boolean(verdict) && verdict.model !== 'none' && verdict.analysis !== null && !stoppedEarly;
  const cropsMarked = verdict?.verdict === 'fail' && Boolean(verdict?.remainingDefectBox);
  const photoChecksState = hardFlags.length ? 'fail' : flags.length ? 'uncertain' : checksRan ? 'pass' : 'idle';
  const rows = [];
  if (verdict) {
    rows.push({
      key: 'forensics',
      state: photoChecksState,
      label: 'Photo checks',
      answer: flags.length ? (
        <ul className="gl-flaglist">
          {flags.map((f, i) => {
            const t = flagText(f);
            return (
              <li key={`${t.label}-${i}`}>
                <strong>{t.label}.</strong> {t.text}
              </li>
            );
          })}
        </ul>
      ) : checksRan ? (
        'Passed. Taken after the report, not used on any other work item.'
      ) : (
        NOT_ASKED_TEXT['check-failed']
      ),
    });
    if (!stoppedEarly) {
      QUESTIONS.forEach((q) => {
        const m = verdictAnswer(verdict, q.key);
        rows.push({ key: q.key, state: toneState(m.tone), label: q.label, answer: answerSentence(q, verdict) });
      });
    }
  }
  const markDelay = animate ? `calc(${ROW_STAGGER} * ${rows.length + 1})` : '0ms';
  const isOverride = status === STATUS.OVERRIDDEN_PASS || status === STATUS.OVERRIDDEN_FAIL;
  // The model's own observation leads; lines that restate a punch-list answer (with their certainty) stay out.
  const { lead, why } = splitReasons(reasons, verdict?.verdict, flags);
  const sentence = isOverride ? VERDICT_TEXT[status] : lead || VERDICT_TEXT[status] || '';
  const certainty = certaintyWord(confidence);
  // The answer that set the verdict gets the larger glyph in the punch list. A reviewer's decision is set by
  // the reviewer, not by any one answer.
  const decisiveKey = isOverride
    ? null
    : stoppedEarly
    ? 'forensics'
    : (rows.find((r) => r.key === 'defectResolved' && r.state === vstate) || rows.find((r) => r.state === vstate))?.key;
  // Shown order: the three questions, then Photo checks, unless Photo checks decided the verdict.
  // A verified result whose after photo was removed is superseded: none of its reasoning or answers still applies.
  const shownRows = orderPunchRows(rows, { decisiveKey, stoppedEarly });

  // The stamp's last lines: certainty and when it was checked; a reviewer's decision countersigns it.
  const checkedWhen = formatWhen(verdict?.createdAt);
  const certaintyLine =
    certainty && !stoppedEarly && !isOverride ? `${certainty}, ${Math.round(Number(confidence))}%.` : null;
  const stampMeta = afterGone ? null : [certaintyLine, checkedWhen ? `Checked ${checkedWhen}` : null].filter(Boolean).join(' ') || null;
  const reviewedWhen = review ? formatWhen(review.at) : null;
  const stamp = (
    <ReviewStamp
      // A removed verified after photo: no outcome is inked on the before photo; the check's record stays.
      state={afterGone ? 'waiting' : vstate}
      word={afterGone ? 'After photo removed' : meta.label}
      reason={afterGone ? 'The after photo was removed; capture a new one.' : sentence || null}
      meta={stampMeta}
      sign={review ? `Reviewed${reviewedWhen ? ` ${reviewedWhen}` : ''}` : null}
      as="h2"
      role="status"
    />
  );

  // The audit page's review queue tab, on this work item's project (static/audit/src/lib/route.js).
  const openQueue = async () => {
    let project = null;
    try {
      const ctx = await view.getContext();
      project = ctx?.extension?.project?.key || String(ctx?.extension?.issue?.key || '').split('-')[0] || null;
    } catch {
      // Outside Jira: open the queue without a project.
    }
    const qs = new URLSearchParams();
    if (project) qs.set('project', project);
    qs.set('tab', 'review');
    router.open({ target: 'module', moduleKey: 'ghostline-audit', path: `/?${qs}` }).catch(() => {});
  };

  return (
    <section
      className={`gl-stack gl-verdict-screen${animate ? ' is-fresh' : ''}${animate && !heroSettled ? ' is-waiting-print' : ''}`}
      style={{ '--gl-mark-delay': markDelay }}
    >
      <div className="gl-split gl-verdict-split">
        <div className="gl-hero">
          {/* The stage (and its Wipe/Ghost row) is there from the first frame, with a loading mat the print's
              size, so nothing moves when the photos arrive. Photo covers only a missing or unreadable photo. */}
          {afterPhoto.image || beforePhoto.image || (afterId ? afterPhoto.loading : beforeId ? beforePhoto.loading : false) ? (
            <CompareStage
              before={{ image: beforePhoto.image, space: beforeSpace }}
              after={{ image: afterPhoto.image, space: afterSpace }}
              expectCompare={!afterUnavailable && Boolean(beforeId && afterId && String(beforeId) !== String(afterId))}
              beforeMarks={beforeMarks}
              afterMarks={afterMarks}
              animate={animate}
              rule={afterPhoto.image ? vstate : 'before'}
              maxHeight={520}
              caption={heroCaption}
              stamp={stamp}
            />
          ) : (
            <div className="gl-sheet gl-sheet-hero">
              <Photo
                attachmentId={afterId || beforeId}
                role="after"
                rule={vstate}
                maxHeight={520}
                caption={photoCaption('After', verdict?.after?.capturedAt, verdict?.after?.created)}
              />
              <div className="gl-title-strip">{stamp}</div>
            </div>
          )}

          {/* What the verdict means for Done, then what to do: straight under the stamp, so the verdict and the
              next move read together (on a phone too, before the close-ups). */}
          <div className="gl-hero-next">
            {/* Only promise a block Jira will enforce (lib/gateNote.js): blocked, checked but never blocked,
                not blocking yet, or allowed on an unsure check, in the settings page's words. */}
            <GateNote
              gate={gate}
              outcome={isPass && !afterGone ? 'pass' : isUncertain ? 'uncertain' : 'fail'}
              alreadyDone={alreadyDone}
              reviewed={status === STATUS.OVERRIDDEN_PASS}
            />
            {afterGone ? (
              <div className="gl-note gl-note-fail" role="status">
                <span className="gl-note-icon">
                  <CameraIcon />
                </span>
                <p>The after photo Ghostline checked was removed from this work item. Capture a new after photo to close it as verified.</p>
              </div>
            ) : null}
            <div className="gl-actions">
              {isPass && !alreadyDone && !afterGone ? (
                <Button appearance="primary" className="gl-btn-lg" icon={<VerdictGlyph state="pass" />} onClick={onCloseVerified} loading={closing}>
                  Close as verified
                </Button>
              ) : null}
              {!isPass || afterGone ? (
                <Button appearance={isFail || afterGone ? 'primary' : 'default'} className="gl-btn-lg" icon={<CameraIcon />} onClick={onRecapture}>
                  Capture after photo again
                </Button>
              ) : null}
              {isUncertain ? (
                <Button appearance="link" icon={<OpenIcon />} onClick={openQueue}>
                  Open review queue
                </Button>
              ) : null}
              {verdict?.evidenceAttachmentId && !afterGone ? (
                <Button
                  appearance="link"
                  aria-expanded={showEvidence}
                  aria-controls={showEvidence ? evidenceId : undefined}
                  onClick={() => setShowEvidence((v) => !v)}
                >
                  {showEvidence ? 'Hide result card' : 'Show result card'}
                </Button>
              ) : null}
              {/* A reviewer's decision on this after photo stands (the resolver refuses to re-run it): a new
                  after photo is the way forward, offered above. */}
              {isOverride || afterGone ? null : (
                <Button appearance="link" icon={<RefreshIcon />} onClick={() => onRerun(afterId)} loading={rerunning} disabled={!afterId}>
                  Verify fix again
                </Button>
              )}
              {isPass && !afterGone ? (
                <Button appearance="link" icon={<CameraIcon />} onClick={onRecapture}>
                  Capture after photo again
                </Button>
              ) : null}
            </div>
            {verdict?.evidenceAttachmentId && !afterGone ? (
              <p className="gl-subtle">The result card is the evidence image Ghostline attached to the work item.</p>
            ) : null}
          </div>

          {/* The result card opens straight under the button that shows it (#341 had left it at the end of the
              screen, about 1,600px below the button on a phone). */}
          {evidenceOpen ? (
            <div className="gl-evidence" id={evidenceId} ref={evidenceRef}>
              <Photo
                attachmentId={verdict.evidenceAttachmentId}
                maxEdge={1568}
                role="after"
                rule={vstate}
                caption="Result card, as attached to the work item"
              />
            </div>
          ) : null}
        </div>

        <div className="gl-split-detail">
          {/* The model's own crops when stored; the client-side close-ups otherwise. */}
          <ComparedCrops
            afterId={verdict ? afterId : null}
            verdictKey={verdict?.createdAt}
            vstate={vstate}
            expected={cropsExpected}
            pairAspect={pairAspect}
            region={verdict?.analysis?.afterCropRegion}
            marked={cropsMarked}
          >
          {beforeCrop && afterCrop ? (
            <figure className="gl-closeups">
              <div className="gl-closeup-pair">
                <CloseUp image={beforePhoto.image} crop={beforeCrop} role="before" mark={{ kind: 'reported' }} alt="Close-up of the reported area, before" />
                <CloseUp
                  image={afterPhoto.image}
                  crop={afterCrop}
                  role="after"
                  rule={vstate}
                  mark={{ kind: markKindForAfter }}
                  alt="Close-up of the reported area, after"
                />
              </div>
              {/* Standing in for the stored crops while they load, the close-ups carry their caption too. */}
              <figcaption className="gl-caption">
                {cropsExpected ? comparedCaption(cropsMarked) : 'Close-up of the reported area, before (left) and after (right)'}
              </figcaption>
            </figure>
          ) : null}
          </ComparedCrops>

          {shownRows.length && !afterGone ? (
            <PunchList label="What Ghostline checked">
              {shownRows.map((r, i) => (
                <PunchRow
                  key={r.key}
                  state={r.state}
                  label={r.label}
                  index={i}
                  animate={animate}
                  glyphTitle={statusWord(r.state)}
                  decisive={r.key === decisiveKey}
                >
                  {r.answer}
                </PunchRow>
              ))}
              {stoppedEarly ? (
                <li className="gl-punch-note">Stopped before the visual check: a photo check failed.</li>
              ) : null}
            </PunchList>
          ) : null}

          {why.length && !afterGone ? (
            <div className="gl-why">
              <h3 className="gl-h3">Why</h3>
              <ul>
                {why.map((r, i) => (
                  <li key={i}>{r}</li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="gl-notes">
            {review ? (
              <div className={`gl-note gl-note-${review.decision === 'approve' ? 'pass' : 'fail'}`}>
                <span className="gl-note-icon">
                  <VerdictGlyph state={review.decision === 'approve' ? 'pass' : 'fail'} />
                </span>
                <p>
                  <strong>{review.decision === 'approve' ? 'Fix approved' : 'Fix rejected'} by a reviewer</strong>
                  {review.at ? `, ${formatWhen(review.at)}` : ''}
                  {review.note ? (
                    <>
                      : <span className="gl-quote">&ldquo;{review.note}&rdquo;</span>
                    </>
                  ) : (
                    '.'
                  )}
                  {verdict ? (
                    <span className="gl-subtle"> Ghostline&rsquo;s own check said {statusMeta(verdict.verdict).label.toLowerCase()}.</span>
                  ) : null}
                </p>
              </div>
            ) : null}
          </div>
        </div>
      </div>

      {/* Came back, with the spot's repair history: a full-width row under the split (two columns from 760px). */}
      <RecurrenceNote recurrenceOf={state?.recurrenceOf} beforeId={beforeId} />

      {verdict?.createdAt ? (
        <p className="gl-footnote">
          Checked by Ghostline with photo checks{visualCheckRan ? ' and Claude vision' : ''}.
        </p>
      ) : null}
    </section>
  );
}

/** Width over height of a box or crop rectangle, or null. */
function aspectOf(r) {
  if (!r) return null;
  const w = r.w ?? (r.x2 - r.x1);
  const h = r.h ?? (r.y2 - r.y1);
  return w > 0 && h > 0 ? w / h : null;
}

function statusWord(state) {
  return { pass: 'Yes', fail: 'No', uncertain: 'Unsure', pending: 'Checking', idle: 'Not checked' }[state];
}
