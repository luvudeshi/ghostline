// Verdict effects for LIVE verifications: a Jira-native ADF verdict panel, an inline annotated
// evidence card and labels that make the outcome visible (and searchable) in Jira.
//
//   PASS      -> "Verified" comment + evidence PNG, labels: +ghostline-verified, -ghostline-fail, -ghostline-review
//   FAIL      -> "Not fixed" comment (Done is blocked, where the Done gate applies) + PNG with the remaining defect boxed, labels: +ghostline-fail
//   UNCERTAIN -> "Needs review" comment + evidence PNG, labels: +ghostline-review
//
// Comment wording follows docs/design/DESIGN_SYSTEM.md (10e evidence comment, 11 microcopy).
//
// Every step is best-effort: one failing call (e.g. an image decode error) never prevents the
// comment or labels from being written. The result lists what was done and what failed.
import { VERDICT, ANSWER, STATUS } from '../contracts.js';
import { addComment, addLabels, removeLabels, setState } from '../pipeline/jira.js';
import { getAttachmentMediaId, uploadAttachment } from '../pipeline/attachments.js';
import { downloadAttachmentDecodable } from '../pipeline/photoSource.js';
import { sideBySide } from '../pipeline/image.js';
import { publishEvidence } from '../graph/publish.js';
import { describeFlag, certaintyText } from '../pipeline/verdict.js';
import { gateOn } from '../pipeline/gateStatus.js';
import { getSettings, isEnforcedFor } from '../settings.js';

export const LABELS = {
  VERIFIED: 'ghostline-verified',
  FAIL: 'ghostline-fail',
  REVIEW: 'ghostline-review',
};

const ANSWER_TEXT = { [ANSWER.YES]: 'Yes', [ANSWER.NO]: 'No', [ANSWER.UNCERTAIN]: 'Unsure' };
const ANSWER_COLOR = { [ANSWER.YES]: 'green', [ANSWER.NO]: 'red', [ANSWER.UNCERTAIN]: 'yellow' };
const answerText = (a) => ANSWER_TEXT[a] || ANSWER_TEXT[ANSWER.UNCERTAIN];
const errMsg = (e) => (e && e.message ? e.message : String(e));

// ---------------------------------------------------------------------------------------------
// ADF builders (pure)
// ---------------------------------------------------------------------------------------------

const text = (t, marks) => ({ type: 'text', text: String(t), ...(marks ? { marks } : {}) });
const bold = (t) => text(t, [{ type: 'strong' }]);
const para = (...nodes) => ({ type: 'paragraph', content: nodes.filter(Boolean) });
const panel = (panelType, ...content) => ({ type: 'panel', attrs: { panelType }, content: content.filter(Boolean) });
const status = (answer) => ({
  type: 'status',
  attrs: { text: answerText(answer), color: ANSWER_COLOR[answer] || ANSWER_COLOR[ANSWER.UNCERTAIN] },
});
const mediaSingle = (id) => ({
  type: 'mediaSingle',
  attrs: { layout: 'center' },
  content: [{ type: 'media', attrs: { type: 'file', id, collection: '' } }],
});
const bulletNodes = (items) => ({
  type: 'bulletList',
  content: items.map((nodes) => ({ type: 'listItem', content: [para(...nodes)] })),
});
const bullets = (items) => bulletNodes(items.map((item) => [text(item)]));

/** The three answers on one physical line (design system 10e). */
function answersRow(v) {
  return para(
    text('Same place? '),
    status(v.samePlace),
    text('  Fixed? '),
    status(v.defectResolved),
    text('  Matches the comment? '),
    status(v.claimSupported),
  );
}

const VERDICT_COPY = {
  [VERDICT.PASS]: { title: 'Verified.', panelType: 'success', evidenceSlug: 'verified' },
  [VERDICT.FAIL]: { title: 'Not fixed.', panelType: 'error', evidenceSlug: 'not-fixed' },
  [VERDICT.UNCERTAIN]: { title: 'Needs review.', panelType: 'warning', evidenceSlug: 'needs-review' },
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const formatWhen = (value) => {
  const date = new Date(value ?? '');
  if (Number.isNaN(date.getTime())) return null;
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mm = String(date.getUTCMinutes()).padStart(2, '0');
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}, ${hh}:${mm} UTC`;
};
const sentence = (value) => (/[.!?]$/.test(value) ? value : `${value}.`);

// What Done does here, in the panel's words (static/panel/src/lib/gateNote.js GATE_TEXT): the comment
// and the evidence card only promise a block Jira will enforce.
export const GATE_OFF_TEXT = {
  notEnforced: 'Checked, never blocked: Ghostline’s settings check this project but don’t block Done on it.',
  noRule: 'Not blocking yet: the Done gate rule isn’t on this project’s workflow, so nothing stops Done here.',
};
export const ALLOWED_UNSURE_TEXT = 'Done is allowed while it waits: Ghostline’s settings let unsure checks through.';

/**
 * Why Done is not blocked here at all, or null when the gate applies or is unknown (panel rule).
 * @param {{on?:boolean|null, enforced?:boolean|null}|null} gate
 * @returns {'notEnforced'|'noRule'|null}
 */
export function gateOffReason(gate) {
  if (gate?.enforced === false) return 'notEnforced';
  if (gate?.on === false) return 'noRule';
  return null;
}

/**
 * The evidence card's Done line for a verdict (src/pipeline/card.js CONSEQUENCE_DONE_NOTE), or null
 * for the usual wording.
 * @returns {'notEnforced'|'noRule'|'allowedUnsure'|null}
 */
export function doneNoteFor(verdictKind, gate) {
  if (verdictKind === VERDICT.PASS) return null;
  const off = gateOffReason(gate);
  if (off) return off;
  if (verdictKind !== VERDICT.FAIL && gate?.uncertainPolicy === 'allow') return 'allowedUnsure';
  return null;
}

/**
 * Whether Jira really blocks Done on this work item, with the same inputs the panel's getState uses.
 * Never throws; null parts mean unknown (the usual wording is kept).
 * @returns {Promise<{on:boolean|null, enforced:boolean|null, uncertainPolicy:string|null}>}
 */
export async function readGate(issueKey, { issueTypeId = null } = {}) {
  const projectKey = String(issueKey ?? '').replace(/-\d+$/, '').toUpperCase();
  try {
    const [settings, on] = await Promise.all([getSettings().catch(() => null), gateOn(projectKey, { issueTypeId })]);
    return {
      on: typeof on === 'boolean' ? on : null,
      enforced: settings ? isEnforcedFor(settings, projectKey) : null,
      uncertainPolicy: settings?.enforcement?.uncertainPolicy ?? null,
    };
  } catch (e) {
    console.warn(`[ghostline] gate status of ${issueKey} unknown: ${errMsg(e)}`);
    return { on: null, enforced: null, uncertainPolicy: null };
  }
}

/**
 * Build the ADF comment for a verdict.
 * @param {object} verdict   Verdict (contracts.js)
 * @param {{baseline?:object, evidenceFilename?:string|null, evidenceMediaId?:string|null, gate?:object|null}} [ctx]
 *   gate: readGate()'s answer; null or unknown keeps the usual "Done is blocked" wording.
 */
export function buildVerdictComment(verdict, { baseline, evidenceFilename, evidenceMediaId, gate = null } = {}) {
  const v = verdict || {};
  const kind = VERDICT_COPY[v.verdict] ? v.verdict : VERDICT.UNCERTAIN;
  const copy = VERDICT_COPY[kind];
  const pct = Number.isFinite(Number(v.confidence)) && v.confidence !== null ? Math.max(0, Math.min(100, Math.round(Number(v.confidence)))) : null;
  const problem = baseline?.defectLabel ? `"${baseline.defectLabel}"` : 'the reported problem';
  const flags = (v.flags || []).filter((f) => f && f.code);
  const hardFlags = flags.filter((f) => f.hard);
  const stoppedEarly =
    hardFlags.length > 0 && [v.samePlace, v.defectResolved, v.claimSupported].every((a) => answerText(a) === ANSWER_TEXT[ANSWER.UNCERTAIN]);
  let physical;

  if (stoppedEarly) {
    physical = `A photo check stopped the run: ${sentence(describeFlag(hardFlags[0]).replace(/^./, (c) => c.toLowerCase()))}`;
  } else if (kind === VERDICT.PASS) {
    physical = `The after photo shows ${problem} is fixed, in the same place.`;
  } else if (kind === VERDICT.FAIL) {
    physical = `The after photo doesn't show ${problem} fixed yet.`;
  } else {
    physical = `Ghostline isn't sure ${problem} is fixed.`;
  }

  let gateLine;
  const off = gateOffReason(gate);
  if (kind === VERDICT.PASS) gateLine = para(text('Done is allowed.'));
  else if (kind === VERDICT.FAIL && off) gateLine = para(text(GATE_OFF_TEXT[off]));
  else if (kind === VERDICT.FAIL) gateLine = para(bold('Done is blocked'), text(' until a new after photo shows the fix.'));
  else if (off) gateLine = para(bold('Sent to the review queue.'), text(` ${GATE_OFF_TEXT[off]}`));
  else if (gate?.uncertainPolicy === 'allow') gateLine = para(bold('Sent to the review queue.'), text(` ${ALLOWED_UNSURE_TEXT}`));
  else gateLine = para(bold('Sent to the review queue.'), text(' Done stays blocked until a reviewer approves.'));

  const content = [panel(copy.panelType, para(bold(copy.title), text(` ${physical}`)), gateLine)];
  if (evidenceMediaId) content.push(mediaSingle(evidenceMediaId));
  else if (evidenceFilename) content.push(para(text('Evidence image: '), bold(evidenceFilename), text(', attached to this work item.')));

  if (stoppedEarly) content.push(para(text('Stopped before the visual check, because a photo check failed.')));
  else content.push(answersRow(v));

  const reasons = (v.reasons || []).filter(Boolean).slice(0, 8);
  if (reasons.length) {
    content.push(para(bold('Why')));
    content.push(bullets(reasons));
  }
  if (flags.length) {
    content.push(para(bold('Photo checks')));
    content.push(
      bulletNodes(
        flags.map((f) => [
          { type: 'status', attrs: { text: f.hard ? 'Failed' : 'Check', color: f.hard ? 'red' : 'yellow' } },
          text(` ${sentence(describeFlag(f))}`),
        ]),
      ),
    );
  }
  if (kind === VERDICT.FAIL) {
    content.push(para(bold('Next step:'), text(' finish the repair, then capture a new after photo in the Ghostline panel, lined up with the ghost.')));
  }
  const visualCheckRan = !stoppedEarly && v.model !== null && v.model !== 'none';
  const checkedBy = visualCheckRan ? 'Checked by Ghostline with photo checks and Claude vision' : 'Checked by Ghostline with photo checks';
  const certainty = pct === null ? null : certaintyText(pct).replace(/^./, (c) => c.toUpperCase());
  const createdAt = formatWhen(v.createdAt);
  const checkFooter = [checkedBy, createdAt].filter(Boolean).join(', ');
  content.push(para(text(`${certainty ? `${certainty}. ` : ''}${checkFooter}.`)));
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
export async function uploadEvidence(issueKey, state, { summary = null, gate = null } = {}) {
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
    doneNote: doneNoteFor(verdict?.verdict, gate),
  });
  const kind = VERDICT_COPY[verdict?.verdict] ? verdict.verdict : VERDICT.UNCERTAIN;
  const filename = `ghostline-evidence-${issueKey}-${VERDICT_COPY[kind].evidenceSlug}-${Date.now()}.png`;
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
  // An uncertain run that stopped before a before photo existed has nothing to compare.
  const evidence = Boolean(state?.baseline?.before?.attachmentId && state?.verdict?.after?.attachmentId);
  return { verdict: VERDICT.UNCERTAIN, evidence, comment: true, addLabels: [LABELS.REVIEW], removeLabels: [LABELS.VERIFIED, LABELS.FAIL] };
}

/**
 * Apply comment / evidence PNG / labels for the verdict in `state` (live mode only).
 * Never throws. @returns {Promise<{actions:string[], errors:string[], evidenceAttachmentId:string|null}>}
 */
export async function applyVerdictEffects(issueKey, state, { summary = null, issueTypeId = null } = {}) {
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

  // The comment and the card only say "Done is blocked" where Jira blocks it (the panel's rule).
  const gate = await readGate(issueKey, { issueTypeId });
  let evidenceFilename = null;
  let evidenceMediaId = null;
  if (plan.evidence) {
    const ev = await step('evidence', () => uploadEvidence(issueKey, state, { summary, gate }));
    if (ev?.id) {
      evidenceAttachmentId = ev.id;
      evidenceFilename = ev.filename;
      // Store the id first so the panel's evidence image isn't delayed by the media-id lookup.
      await step('store-evidence-id', () =>
        setState(issueKey, { verdict: { ...state.verdict, evidenceAttachmentId: ev.id } }),
      );
      evidenceMediaId = await step('evidence-media', () => getAttachmentMediaId(ev.id));
    }
  }
  await step('comment', () =>
    addComment(issueKey, buildVerdictComment(state.verdict, { baseline: state.baseline, evidenceFilename, evidenceMediaId, gate })),
  );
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
