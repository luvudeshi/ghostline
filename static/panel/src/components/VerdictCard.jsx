import { useState } from 'react';
import { router } from '@forge/bridge';
import { AnnotatedImage } from './AnnotatedImage.jsx';
import { RecurrenceNote } from './RecurrenceNote.jsx';
import { Banner, Button, Chip, ConfidenceBar } from './ui.jsx';
import {
  CameraIcon,
  CheckIcon,
  CrossIcon,
  ImageIcon,
  QuestionIcon,
  RefreshIcon,
  ShieldIcon,
  WarningIcon,
} from './Icons.jsx';
import {
  QUESTIONS,
  STATUS,
  TERMINAL_STATUSES,
  answerMeta,
  flagText,
  formatConfidence,
  statusMeta,
  timeAgo,
} from '../lib/status.js';

const HERO_ICON = {
  success: <CheckIcon width={20} height={20} />,
  danger: <CrossIcon width={20} height={20} />,
  warning: <QuestionIcon width={20} height={20} />,
};

const HERO_TEXT = {
  [STATUS.PASS]: 'The after photo shows the same spot with the defect gone.',
  [STATUS.FAIL]: 'The evidence does not show this defect fixed.',
  [STATUS.UNCERTAIN]: 'Ghostline could not decide with enough confidence, so a person will review it.',
  [STATUS.OVERRIDDEN_PASS]: 'A reviewer approved this fix.',
  [STATUS.OVERRIDDEN_FAIL]: 'A reviewer rejected this fix.',
};

function AnswerChip({ label, answer }) {
  const m = answerMeta(answer);
  const icon =
    m.tone === 'success' ? (
      <CheckIcon width={11} height={11} />
    ) : m.tone === 'danger' ? (
      <CrossIcon width={11} height={11} />
    ) : (
      <QuestionIcon width={11} height={11} />
    );
  return (
    <div className={`gl-answer gl-tone-${m.tone}`}>
      <span className="gl-answer-q">{label}</span>
      <span className="gl-answer-a">
        {icon} {m.text}
      </span>
    </div>
  );
}

/** Screen 5: the verdict. */
export function VerdictCard({ state, photos, onCloseVerified, closing, alreadyDone, onRecapture, onRerun, rerunning }) {
  const [showEvidence, setShowEvidence] = useState(false);
  const verdict = state?.verdict || null;
  // If a re-run failed the stored status may still read `verifying`; show the last real verdict instead.
  const status = TERMINAL_STATUSES.includes(state?.status) ? state.status : verdict?.verdict || state?.status;
  const meta = statusMeta(status);
  const baseline = state?.baseline || null;
  const review = state?.review || null;
  const beforeId = baseline?.before?.attachmentId || photos?.before?.id;
  const afterId = verdict?.after?.attachmentId || photos?.after?.id;
  const flags = Array.isArray(verdict?.flags) ? verdict.flags : [];
  const reasons = Array.isArray(verdict?.reasons) ? verdict.reasons.filter(Boolean) : [];
  const isPass = status === STATUS.PASS || status === STATUS.OVERRIDDEN_PASS;
  const isFail = status === STATUS.FAIL || status === STATUS.OVERRIDDEN_FAIL;
  const isUncertain = status === STATUS.UNCERTAIN;
  const confidence = state?.confidence ?? verdict?.confidence;

  const beforeBoxes = baseline?.defectBox
    ? [{ box: baseline.defectBox, tone: 'warning', label: baseline.defectLabel || 'reported', dashed: true }]
    : [];
  const afterBoxes = [];
  if (verdict?.afterRegionBox) {
    afterBoxes.push({ box: verdict.afterRegionBox, tone: isPass ? 'success' : 'warning', label: 'matched area', dashed: true, labelBelow: true });
  }
  if (verdict?.remainingDefectBox) {
    afterBoxes.push({ box: verdict.remainingDefectBox, tone: 'danger', label: 'still visible' });
  }

  const openQueue = () => {
    router.open({ target: 'module', moduleKey: 'ghostline-audit' }).catch(() => {});
  };

  return (
    <section className="gl-stack">
      <div className={`gl-hero gl-hero-${meta.tone}`}>
        <span className="gl-hero-icon">{HERO_ICON[meta.tone] || <ShieldIcon width={20} height={20} />}</span>
        <div className="gl-hero-text">
          <strong>{meta.title}</strong>
          <span>{HERO_TEXT[status] || ''}</span>
        </div>
        <div className="gl-hero-conf">
          <span className="gl-eyebrow">Confidence</span>
          <ConfidenceBar value={confidence} tone={meta.tone} />
        </div>
      </div>

      {review ? (
        <div className="gl-review-note">
          <ShieldIcon width={14} height={14} />
          <div>
            <strong>Reviewer {review.decision === 'approve' ? 'approved' : 'rejected'}</strong>
            {review.at ? <span className="gl-muted"> · {timeAgo(review.at)}</span> : null}
            {review.note ? <p>“{review.note}”</p> : null}
            {verdict ? (
              <span className="gl-muted gl-small">
                Model said {verdict.verdict} at {formatConfidence(verdict.confidence)}.
              </span>
            ) : null}
          </div>
        </div>
      ) : null}

      {verdict ? (
        <div className="gl-answers">
          {QUESTIONS.map((q) => (
            <AnswerChip key={q.key} label={q.label} answer={verdict[q.key]} />
          ))}
        </div>
      ) : null}

      {flags.length ? (
        <div className="gl-flags">
          {flags.map((f, i) => {
            const t = flagText(f);
            return (
              <Chip
                key={`${f.code}-${i}`}
                tone={t.hard ? 'danger' : 'warning'}
                icon={<WarningIcon width={12} height={12} />}
                title={[t.help, t.detail].filter(Boolean).join(' · ')}
              >
                {t.label}
                {t.detail ? <span className="gl-chip-detail"> · {t.detail}</span> : null}
              </Chip>
            );
          })}
        </div>
      ) : null}

      {reasons.length ? (
        <ul className="gl-reasons">
          {reasons.map((r, i) => (
            <li key={i}>{r}</li>
          ))}
        </ul>
      ) : null}

      {verdict?.resolutionComment ? (
        <blockquote className="gl-claim">
          <span className="gl-eyebrow">Resolution claim</span>
          {verdict.resolutionComment}
        </blockquote>
      ) : null}

      <div className="gl-pair">
        <AnnotatedImage
          attachmentId={beforeId}
          space={baseline?.before?.analysedSize}
          badge="BEFORE"
          boxes={beforeBoxes}
        />
        <AnnotatedImage attachmentId={afterId} space={verdict?.after?.analysedSize} badge="AFTER" boxes={afterBoxes} />
      </div>

      <RecurrenceNote recurrenceOf={state?.recurrenceOf} />

      {verdict?.evidenceAttachmentId ? (
        <div className="gl-evidence">
          <div className="gl-evidence-row">
            <ImageIcon width={16} height={16} />
            <span>Annotated evidence image attached to this work item.</span>
            <button type="button" className="gl-link" onClick={() => setShowEvidence((v) => !v)}>
              {showEvidence ? 'Hide' : 'Show'}
            </button>
          </div>
          {showEvidence ? <AnnotatedImage attachmentId={verdict.evidenceAttachmentId} maxEdge={1568} /> : null}
        </div>
      ) : null}

      {isUncertain ? (
        <Banner
          tone="warning"
          title="Awaiting reviewer"
          action={
            <button type="button" className="gl-link" onClick={openQueue}>
              Open review queue
            </button>
          }
        >
          The Done transition stays blocked until a reviewer approves this fix in the Ghostline review queue.
          For an emergency, the label <code>ghostline-exempt</code> lets the transition through; the bypass
          stays visible on the work item.
        </Banner>
      ) : null}

      <div className="gl-actions gl-actions-split">
        <div className="gl-actions-left">
          <Button
            appearance="subtle"
            icon={<RefreshIcon width={14} height={14} />}
            onClick={() => onRerun(afterId)}
            loading={rerunning}
            disabled={!afterId}
          >
            Re-run verification
          </Button>
          {!isFail ? (
            <Button appearance="subtle" icon={<CameraIcon width={14} height={14} />} onClick={onRecapture}>
              New after photo
            </Button>
          ) : null}
        </div>
        {isPass && alreadyDone ? (
          <span className="gl-done-note">
            <CheckIcon width={14} height={14} /> Closed with proof of fix
          </span>
        ) : isPass ? (
          <Button
            appearance="success"
            className="gl-btn-lg"
            icon={<CheckIcon width={16} height={16} />}
            onClick={onCloseVerified}
            loading={closing}
          >
            Close as verified
          </Button>
        ) : isFail ? (
          <Button appearance="primary" className="gl-btn-lg" icon={<CameraIcon width={16} height={16} />} onClick={onRecapture}>
            Re-capture
          </Button>
        ) : null}
      </div>

      {verdict?.createdAt ? (
        <p className="gl-footnote">
          Verified {timeAgo(verdict.createdAt)}
          {verdict.model ? ` · ${verdict.model}` : ''}
        </p>
      ) : null}
    </section>
  );
}
