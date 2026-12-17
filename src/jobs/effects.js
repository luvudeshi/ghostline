// Verdict effects for LIVE verifications: an evidence comment, an annotated side-by-side PNG and
// labels that make the outcome visible (and searchable) in Jira.
//
//   PASS      -> "verified fix" comment + evidence PNG, labels: +ghostline-verified, -ghostline-fail, -ghostline-review
//   FAIL      -> "transition blocked" comment + PNG with the remaining defect boxed, labels: +ghostline-fail
//   UNCERTAIN -> "a reviewer will check" comment, labels: +ghostline-review
//
// Every step is best-effort: one failing call (e.g. an image decode error) never prevents the
// comment or labels from being written. The result lists what was done and what failed.
import { VERDICT, ANSWER, STATUS } from '../contracts.js';
import { addComment, addLabels, removeLabels, setState } from '../pipeline/jira.js';
import { uploadAttachment } from '../pipeline/attachments.js';
import { downloadAttachmentDecodable } from '../pipeline/photoSource.js';
import { sideBySide } from '../pipeline/image.js';
import { publishEvidence } from '../graph/publish.js';

export const LABELS = {
  VERIFIED: 'ghostline-verified',
  FAIL: 'ghostline-fail',
  REVIEW: 'ghostline-review',
};

const ANSWER_TEXT = { [ANSWER.YES]: 'Yes', [ANSWER.NO]: 'No', [ANSWER.UNCERTAIN]: 'Uncertain' };
const answerText = (a) => ANSWER_TEXT[a] || 'Uncertain';
const errMsg = (e) => (e && e.message ? e.message : String(e));

// ---------------------------------------------------------------------------------------------
// ADF builders (pure)
// ---------------------------------------------------------------------------------------------

const text = (t, marks) => ({ type: 'text', text: String(t), ...(marks ? { marks } : {}) });
const bold = (t) => text(t, [{ type: 'strong' }]);
const para = (...nodes) => ({ type: 'paragraph', content: nodes.filter(Boolean) });
const heading = (t, level = 3) => ({ type: 'heading', attrs: { level }, content: [text(t)] });
const cell = (type, nodes) => ({ type, attrs: {}, content: [para(...nodes)] });
const bullets = (items) => ({
  type: 'bulletList',
  content: items.map((i) => ({ type: 'listItem', content: [para(text(i))] })),
});

function answersTable(v) {
  const rows = [
    ['Same place as the BEFORE photo?', v.samePlace],
    ['Is the defect gone?', v.defectResolved],
    ['Does the photo support the resolution comment?', v.claimSupported],
  ];
  return {
    type: 'table',
    attrs: { isNumberColumnEnabled: false, layout: 'default' },
    content: [
      { type: 'tableRow', content: [cell('tableHeader', [bold('Question')]), cell('tableHeader', [bold('Answer')])] },
      ...rows.map(([q, a]) => ({ type: 'tableRow', content: [cell('tableCell', [text(q)]), cell('tableCell', [text(answerText(a))])] })),
    ],
  };
}

const HEADINGS = {
  [VERDICT.PASS]: 'Ghostline: verified fix ✅',
  [VERDICT.FAIL]: 'Ghostline: fix not verified ❌',
  [VERDICT.UNCERTAIN]: 'Ghostline: needs human review ⚠️',
};

/**
 * Build the ADF comment for a verdict.
 * @param {object} verdict   Verdict (contracts.js)
 * @param {{baseline?:object, evidenceFilename?:string|null}} [ctx]
 */
export function buildVerdictComment(verdict, { baseline, evidenceFilename } = {}) {
  const v = verdict || {};
  const kind = HEADINGS[v.verdict] ? v.verdict : VERDICT.UNCERTAIN;
  const confidence = Number.isFinite(Number(v.confidence)) ? `${Math.round(Number(v.confidence))}%` : 'n/a';
  const defect = baseline?.defectLabel ? `"${baseline.defectLabel}"` : 'the reported defect';
  const content = [heading(HEADINGS[kind])];

  if (kind === VERDICT.PASS) {
    content.push(para(text(`The AFTER photo shows ${defect} has been fixed at the same place. Confidence: `), bold(confidence), text('.')));
  } else if (kind === VERDICT.FAIL) {
    content.push(
      para(
        text(`The AFTER photo does not prove ${defect} was fixed (confidence `),
        bold(confidence),
        text('). '),
        bold('The transition to Done is blocked'),
        text(' by the Ghostline proof-of-fix gate until a new AFTER photo is verified.'),
      ),
    );
  } else {
    content.push(
      para(
        text(`Ghostline could not decide with enough confidence whether ${defect} was fixed (confidence `),
        bold(confidence),
        text('). '),
        bold('A reviewer will check the evidence'),
        text(' in Ghostline Audit → Review queue; Done stays blocked until they approve it.'),
      ),
    );
  }

  content.push(answersTable(v));

  const reasons = (v.reasons || []).filter(Boolean).slice(0, 8);
  if (reasons.length) {
    content.push(para(bold('Why')));
    content.push(bullets(reasons));
  }
  const flags = (v.flags || []).filter((f) => f && f.code);
  if (flags.length) {
    content.push(para(bold('Forensic checks')));
    content.push(bullets(flags.map((f) => `${f.hard ? '⛔' : '⚠️'} ${f.code}${f.detail ? `: ${f.detail}` : ''}`)));
  }
  if (evidenceFilename) {
    const what = kind === VERDICT.FAIL ? 'with the remaining defect boxed in red' : 'with the defect region highlighted';
    content.push(para(text('Evidence: '), bold(evidenceFilename), text(` (attached to this work item, ${what}).`)));
  }
  if (kind === VERDICT.FAIL) {
    content.push(para(text('Next step: finish the repair, then capture a new AFTER photo from the Ghostline panel (match the ghost overlay).')));
  }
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
