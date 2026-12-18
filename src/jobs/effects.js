// Verdict effects for LIVE verifications: an evidence comment, an annotated side-by-side PNG and
// labels that make the outcome visible (and searchable) in Jira.
//
//   PASS      -> "Verified" comment + evidence PNG, labels: +ghostline-verified, -ghostline-fail, -ghostline-review
//   FAIL      -> "Not fixed" comment (Done is blocked) + PNG with the remaining defect boxed, labels: +ghostline-fail
//   UNCERTAIN -> "Needs review" comment, labels: +ghostline-review
//
// Comment wording follows docs/design/DESIGN_SYSTEM.md (10e evidence comment, 11 microcopy).
//
// Every step is best-effort: one failing call (e.g. an image decode error) never prevents the
// comment or labels from being written. The result lists what was done and what failed.
import { VERDICT, ANSWER, STATUS } from '../contracts.js';
import { addComment, addLabels, removeLabels, setState } from '../pipeline/jira.js';
import { uploadAttachment } from '../pipeline/attachments.js';
import { downloadAttachmentDecodable } from '../pipeline/photoSource.js';
import { sideBySide } from '../pipeline/image.js';
import { publishEvidence } from '../graph/publish.js';
import { describeFlag, certaintyText } from '../pipeline/verdict.js';

export const LABELS = {
  VERIFIED: 'ghostline-verified',
  FAIL: 'ghostline-fail',
  REVIEW: 'ghostline-review',
};

const ANSWER_TEXT = { [ANSWER.YES]: 'Yes', [ANSWER.NO]: 'No', [ANSWER.UNCERTAIN]: 'Unsure' };
const answerText = (a) => ANSWER_TEXT[a] || 'Unsure';
const errMsg = (e) => (e && e.message ? e.message : String(e));

// ---------------------------------------------------------------------------------------------
// ADF builders (pure)
// ---------------------------------------------------------------------------------------------

const text = (t, marks) => ({ type: 'text', text: String(t), ...(marks ? { marks } : {}) });
const bold = (t) => text(t, [{ type: 'strong' }]);
const para = (...nodes) => ({ type: 'paragraph', content: nodes.filter(Boolean) });
const heading = (t, level = 3) => ({ type: 'heading', attrs: { level }, content: [text(t)] });
const bullets = (items) => ({
  type: 'bulletList',
  content: items.map((i) => ({ type: 'listItem', content: [para(text(i))] })),
});

/** The three questions as a bulleted list (design system 10e). */
function answersList(v) {
  return bullets([
    `Same place? ${answerText(v.samePlace)}`,
    `Fixed? ${answerText(v.defectResolved)}`,
    `Matches the comment? ${answerText(v.claimSupported)}`,
  ]);
}

const HEADINGS = {
  [VERDICT.PASS]: 'Ghostline: Verified',
  [VERDICT.FAIL]: 'Ghostline: Not fixed',
  [VERDICT.UNCERTAIN]: 'Ghostline: Needs review',
};

/**
 * Build the ADF comment for a verdict.
 * @param {object} verdict   Verdict (contracts.js)
 * @param {{baseline?:object, evidenceFilename?:string|null}} [ctx]
 */
export function buildVerdictComment(verdict, { baseline, evidenceFilename } = {}) {
  const v = verdict || {};
  const kind = HEADINGS[v.verdict] ? v.verdict : VERDICT.UNCERTAIN;
  const pct = Number.isFinite(Number(v.confidence)) && v.confidence !== null ? Math.max(0, Math.min(100, Math.round(Number(v.confidence)))) : null;
  const certainty = pct === null ? '' : ` (${certaintyText(pct)})`;
  const problem = baseline?.defectLabel ? `"${baseline.defectLabel}"` : 'the reported problem';
  const content = [heading(HEADINGS[kind])];

  if (kind === VERDICT.PASS) {
    content.push(para(text(`The after photo shows ${problem} is fixed, in the same place${certainty}.`)));
  } else if (kind === VERDICT.FAIL) {
    content.push(
      para(
        text(`The after photo doesn't show ${problem} fixed yet${certainty}. `),
        bold('Done is blocked'),
        text(' until a new after photo shows the fix.'),
      ),
    );
  } else {
    content.push(
      para(
        text(`Ghostline isn't sure ${problem} is fixed${certainty}. `),
        bold('Sent to the review queue.'),
        text(' Done stays blocked until a reviewer approves.'),
      ),
    );
  }

  const flags = (v.flags || []).filter((f) => f && f.code);
  const stoppedEarly =
    flags.some((f) => f.hard) && [v.samePlace, v.defectResolved, v.claimSupported].every((a) => answerText(a) === ANSWER_TEXT[ANSWER.UNCERTAIN]);
  if (stoppedEarly) content.push(para(text('Stopped before the visual check, because a photo check failed.')));
  else content.push(answersList(v));

  const reasons = (v.reasons || []).filter(Boolean).slice(0, 8);
  if (reasons.length) {
    content.push(para(bold('Why')));
    content.push(bullets(reasons));
  }
  if (flags.length) {
    content.push(para(bold('Photo checks')));
    content.push(bullets(flags.map((f) => `${f.hard ? '⛔' : '⚠️'} ${describeFlag(f)}`)));
  }
  if (evidenceFilename) {
    const what = kind === VERDICT.FAIL ? 'It marks where the problem is still visible.' : 'It marks the reported problem on both photos.';
    content.push(para(text('Evidence image: '), bold(evidenceFilename), text(`, attached to this work item. ${what}`)));
  }
  if (kind === VERDICT.FAIL) {
    content.push(para(text('Next step: finish the repair, then capture a new after photo in the Ghostline panel, lined up with the ghost.')));
  }
  const visualCheckRan = !stoppedEarly && v.model !== null && v.model !== 'none';
  content.push(para(text(visualCheckRan ? 'Checked by Ghostline with photo checks and Claude vision.' : 'Checked by Ghostline with photo checks.')));
  return { type: 'doc', version: 1, content };
}

// ---------------------------------------------------------------------------------------------
// Evidence image
// ---------------------------------------------------------------------------------------------

/** Which boxes to draw on each side for a verdict (pure). */
export function evidenceBoxes(verdict, baseline) {
  const v = verdict || {};
  const beforeBoxes = [];
  const afterBoxes = [];
  if (baseline?.defectBox) beforeBoxes.push({ box: baseline.defectBox, color: 'red', label: baseline.defectLabel || 'defect' });
  if (v.verdict === VERDICT.FAIL && v.remainingDefectBox) {
    afterBoxes.push({ box: v.remainingDefectBox, color: 'red', label: 'still visible' });
  } else if (v.afterRegionBox) {
    // A FAIL with only the region box (defect framed out) is still a fail mark, never the
    // amber "unsure" cloud: the mark kind is explicit so the card cannot contradict the verdict.
    const kind = v.verdict === VERDICT.PASS ? 'pass' : v.verdict === VERDICT.FAIL ? 'fail' : 'uncertain';
    const color = { pass: 'green', fail: 'red', uncertain: 'amber' }[kind];
    const label = { pass: 'fixed', fail: 'not fixed', uncertain: 'check' }[kind];
    afterBoxes.push({ box: v.afterRegionBox, color, label, kind });
  }
  return { beforeBoxes, afterBoxes };
}

/**
 * Render and upload the evidence card PNG. `ctx.summary` is the work item summary for the header.
 * @returns {Promise<{id:string, filename:string}>}
 */
export async function uploadEvidence(issueKey, state, { summary = null } = {}) {
  const { verdict, baseline } = state;
  const beforeId = baseline?.before?.attachmentId;
  const afterId = verdict?.after?.attachmentId;
  if (!beforeId || !afterId) throw new Error('missing before/after attachment for evidence');
  // HEIC/WebP or oversized originals come back as Jira's rendered thumbnail; boxes are rescaled via analysedSize.
  const [before, after] = await Promise.all([beforeId, afterId].map(async (id) => (await downloadAttachmentDecodable(id)).buffer));
  const { beforeBoxes, afterBoxes } = evidenceBoxes(verdict, baseline);
  // Boxes live in the analysed (normalized) pixel space; sideBySide rescales them to the panels.
  const png = await sideBySide({
    before,
    after,
    beforeBoxes,
    afterBoxes,
    verdict,
    beforeSize: baseline?.before?.analysedSize || null,
    afterSize: verdict?.after?.analysedSize || null,
    issueKey,
    summary: summary || baseline?.defectLabel || null,
    answers: { samePlace: verdict?.samePlace, defectResolved: verdict?.defectResolved, claimSupported: verdict?.claimSupported },
    reasons: verdict?.reasons ?? null,
    flags: verdict?.flags ?? null,
    createdAt: verdict?.createdAt || null,
    beforeAt: baseline?.before?.capturedAt || baseline?.before?.created || null,
    afterAt: verdict?.after?.capturedAt || verdict?.after?.created || null,
    // EXIF times without an offset tag are camera wall-clock, not UTC; Jira's `created` is zoned.
    beforeZoned: baseline?.before?.capturedAt ? baseline.before.capturedAtZoned === true : true,
    afterZoned: verdict?.after?.capturedAt ? verdict.after.capturedAtZoned === true : true,
    recurrenceOf: (state.recurrenceOf ?? []).map((r) => (typeof r === 'string' ? r : r?.issueKey)).filter(Boolean),
  });
  const filename = `ghostline-evidence-${Date.now()}.png`;
  const meta = await uploadAttachment(issueKey, filename, png, 'image/png');
  return { id: String(meta?.id ?? ''), filename };
}

// ---------------------------------------------------------------------------------------------
// Plan + apply
// ---------------------------------------------------------------------------------------------

/**
 * Pure: decide the effects for a state.
 * @returns {{verdict:string, evidence:boolean, addLabels:string[], removeLabels:string[], comment:boolean}}
 */
export function planEffects(state) {
  const v = state?.verdict?.verdict;
  if (v === VERDICT.PASS) {
    return { verdict: v, evidence: true, comment: true, addLabels: [LABELS.VERIFIED], removeLabels: [LABELS.FAIL, LABELS.REVIEW] };
  }
  if (v === VERDICT.FAIL) {
    return { verdict: v, evidence: true, comment: true, addLabels: [LABELS.FAIL], removeLabels: [LABELS.VERIFIED, LABELS.REVIEW] };
  }
  return { verdict: VERDICT.UNCERTAIN, evidence: false, comment: true, addLabels: [LABELS.REVIEW], removeLabels: [LABELS.VERIFIED, LABELS.FAIL] };
}

/**
 * Apply comment / evidence PNG / labels for the verdict in `state` (live mode only).
 * Never throws. @returns {Promise<{actions:string[], errors:string[], evidenceAttachmentId:string|null}>}
 */
export async function applyVerdictEffects(issueKey, state, { summary = null } = {}) {
  const actions = [];
  const errors = [];
  let evidenceAttachmentId = null;
  if (!issueKey || !state?.verdict) return { actions, errors: ['no verdict to apply'], evidenceAttachmentId };

  const plan = planEffects(state);
  const step = async (name, fn) => {
    try {
      const r = await fn();
      actions.push(name);
      return r;
    } catch (e) {
      errors.push(`${name}: ${errMsg(e)}`);
      console.warn(`[ghostline] effect ${name} failed on ${issueKey}: ${errMsg(e)}`);
      return undefined;
    }
  };

  let evidenceFilename = null;
  if (plan.evidence) {
    const ev = await step('evidence', () => uploadEvidence(issueKey, state, { summary }));
    if (ev?.id) {
      evidenceAttachmentId = ev.id;
      evidenceFilename = ev.filename;
      await step('store-evidence-id', () =>
        setState(issueKey, { verdict: { ...state.verdict, evidenceAttachmentId: ev.id } }),
      );
    }
  }
  await step('comment', () => addComment(issueKey, buildVerdictComment(state.verdict, { baseline: state.baseline, evidenceFilename })));
  if (plan.removeLabels.length) await step('remove-labels', () => removeLabels(issueKey, plan.removeLabels));
  if (plan.addLabels.length) await step('add-labels', () => addLabels(issueKey, plan.addLabels));

  // Teamwork Graph: publish the evidence document (no-op until an admin connects; never fails the job).
  try {
    const verdict = evidenceAttachmentId ? { ...state.verdict, evidenceAttachmentId } : state.verdict;
    const r = await publishEvidence(issueKey, { ...state, verdict });
    if (r?.error) console.warn(`[ghostline] teamwork graph publish skipped for ${issueKey}: ${r.error}`);
  } catch (e) {
    console.warn(`[ghostline] teamwork graph publish failed for ${issueKey}: ${errMsg(e)}`);
  }

  return { actions, errors, evidenceAttachmentId };
}

/** Status mapping helper shared with the verify job. */
export function statusForVerdict(verdict) {
  if (verdict === VERDICT.PASS) return STATUS.PASS;
  if (verdict === VERDICT.FAIL) return STATUS.FAIL;
  return STATUS.UNCERTAIN;
}
