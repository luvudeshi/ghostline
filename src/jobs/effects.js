// Verdict effects for LIVE verifications: a Jira-native ADF verdict panel, an inline annotated
// evidence card and labels that make the outcome visible (and searchable) in Jira.
//
//   PASS      -> "Verified" comment + evidence PNG, labels: +ghostline-verified, -ghostline-fail, -ghostline-review
//   FAIL      -> "Not fixed" comment (Done is blocked, where the Done gate applies) + PNG with the remaining defect boxed, labels: +ghostline-fail
//   UNCERTAIN -> "Needs review" comment + evidence PNG, labels: +ghostline-review
//
// Comment wording follows docs/design/DESIGN_SYSTEM.md (10e evidence comment, 11 microcopy).
//
// Jira Service Management: the requester reads public comments in the portal. On a service project the
// evidence comment (certainty, photo checks, "Done is blocked") is posted as an internal note, and a PASS
// also gets one short public reply with none of that in it.
//
// Every step is best-effort: one failing call (e.g. an image decode error) never prevents the
// comment or labels from being written. The result lists what was done and what failed.
import { VERDICT, ANSWER, STATUS } from '../contracts.js';
import { addComment, addLabels, removeLabels, getIssue, getState, setState } from '../pipeline/jira.js';
import { isServiceRequest, SERVICE_PROJECT_TYPE } from '../pipeline/teamComment.js';
import { cleanUserText } from '../rovo/untrusted.js';
import { getAttachmentMediaId, uploadAttachment } from '../pipeline/attachments.js';
import { downloadAttachmentDecodable } from '../pipeline/photoSource.js';
import { sideBySide, normalize } from '../pipeline/image.js';
import { NOT_ASKED_WORD } from '../pipeline/card.js';
import { publishEvidence } from '../graph/publish.js';
import { describeFlag, certaintyText } from '../pipeline/verdict.js';
import { gateOn } from '../pipeline/gateStatus.js';
import { getSettings, isEnforcedFor } from '../settings.js';
import { nameable } from '../security/restricted.js';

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

/**
 * One answer's lozenge. A question that was never put to the model (`analysis.unanswered`) reads as
 * not asked, in the panel's words (static/panel/src/lib/status.js NOT_ASKED_TEXT), never as "Unsure".
 */
const answerStatus = (v, key) => {
  const reason = v.analysis?.unanswered?.[key];
  if (!reason) return status(v[key]);
  return { type: 'status', attrs: { text: NOT_ASKED_WORD[reason] || 'Not checked', color: 'neutral' } };
};

/** The three answers on one physical line (design system 10e). */
function answersRow(v) {
  return para(
    text('Same place? '),
    answerStatus(v, 'samePlace'),
    text('  Fixed? '),
    answerStatus(v, 'defectResolved'),
    text('  Matches the comment? '),
    answerStatus(v, 'claimSupported'),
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
  // A hard photo flag decides the verdict before the visual check: no certainty (panel and card rule).
  const certainty = pct === null || hardFlags.length ? null : certaintyText(pct).replace(/^./, (c) => c.toUpperCase());
  const createdAt = formatWhen(v.createdAt);
  const checkFooter = [checkedBy, createdAt].filter(Boolean).join(', ');
  content.push(para(text(`${certainty ? `${certainty}. ` : ''}${checkFooter}.`)));
  return { type: 'doc', version: 1, content };
}

/** Longest defect label the public reply quotes. */
const REPLY_LABEL_MAX = 80;
/** Nothing a description of a defect needs: links, addresses, mentions, markup, work item keys, long numbers. */
const REPLY_LABEL_UNSAFE = /https?:|www\.|[@<>{}[\]\\`|]|\b[A-Z][A-Z0-9_]+-\d+\b|\d{5,}/;

/**
 * The defect label as a requester may read it, or '' when it must not be quoted. The label is model
 * output, read from a photo and from ticket text, so it goes through the guard Rovo results use
 * (src/rovo/untrusted.js). It is quoted only when that guard had nothing to remove or cut and the
 * text holds no link, address, mention, markup, work item key or long number.
 */
export function requesterSafeLabel(label) {
  if (typeof label !== 'string') return '';
  const raw = label.trim();
  const clean = cleanUserText(raw, REPLY_LABEL_MAX);
  if (!clean || clean !== raw || !/\p{L}/u.test(clean) || REPLY_LABEL_UNSAFE.test(clean)) return '';
  return clean.replace(/"/g, "'");
}

/**
 * The public reply a requester sees on a Jira Service Management request after a PASS: one plain
 * sentence about their problem. No certainty, no photo checks, no other work item keys. A label that
 * does not pass `requesterSafeLabel` is left out.
 */
export function buildRequesterReply(baseline) {
  const label = requesterSafeLabel(baseline?.defectLabel);
  const shows = label ? `"${label}" fixed` : 'the fix';
  return {
    type: 'doc',
    version: 1,
    content: [para(text(`Your request has been checked: the after photo shows ${shows}. The photo is attached to this request.`))],
  };
}

/**
 * Does this state earn the requester a public reply? Only a fresh PASS from a check. Never a FAIL,
 * never a Needs review, never a reviewer's decision (override_pass / override_fail).
 */
export function repliesToRequester(state) {
  if (state?.verdict?.verdict !== VERDICT.PASS) return false;
  if (state.status != null && state.status !== STATUS.PASS) return false;
  return !state.review;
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
 * The earlier work items for the evidence card's "Came back" note. The card is an attachment everyone
 * who sees this work item can open, so a match stored as restricted (#448), or as unchecked because its
 * security level could not be read (#457), is counted, never named: the keys that may be named, then one
 * `{ unnamed: n }` entry for the rest (card.js recurrenceNote).
 */
export function cardRecurrences(recurrenceOf) {
  const { keys, unnamed } = nameable(recurrenceOf);
  return unnamed.length ? [...keys, { unnamed: unnamed.length }] : keys;
}

/**
 * Render and upload the evidence card PNG. `ctx.summary` is the work item summary for the header.
 * @returns {Promise<{id:string, filename:string}>}
 */
export async function uploadEvidence(issueKey, state, { summary = null, gate = null, attachmentIds = null } = {}) {
  const { verdict, baseline } = state;
  const beforeId = baseline?.before?.attachmentId;
  const afterId = verdict?.after?.attachmentId;
  if (!beforeId || !afterId) throw new Error('missing before/after attachment for evidence');
  // The ids come from the user-writable record and are downloaded as the app: only this work item's own
  // attachments are drawn (`attachmentIds`: the ids the caller just read from the work item).
  const own = new Set((attachmentIds ?? (await getIssue(issueKey, ['attachment']))?.fields?.attachment?.map((a) => a?.id) ?? []).map(String));
  if (!own.has(String(beforeId)) || !own.has(String(afterId))) throw new Error('the before or after photo is not attached to this work item');
  // HEIC/WebP, oversized or undecodable originals come back as Jira's rendered thumbnail, the same
  // way the analysis read them (decode check below); boxes are rescaled via analysedSize.
  const [before, after] = await Promise.all(
    [beforeId, afterId].map(async (id) => (await downloadAttachmentDecodable(id, { decode: (b) => normalize(b) })).buffer),
  );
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
    answers: {
      samePlace: verdict?.samePlace,
      defectResolved: verdict?.defectResolved,
      claimSupported: verdict?.claimSupported,
      unanswered: verdict?.analysis?.unanswered ?? null,
    },
    reasons: verdict?.reasons ?? null,
    flags: verdict?.flags ?? null,
    createdAt: verdict?.createdAt || null,
    beforeAt: baseline?.before?.capturedAt || baseline?.before?.created || null,
    afterAt: verdict?.after?.capturedAt || verdict?.after?.created || null,
    // EXIF times without an offset tag are camera wall-clock, not UTC; Jira's `created` is zoned.
    beforeZoned: baseline?.before?.capturedAt ? baseline.before.capturedAtZoned === true : true,
    afterZoned: verdict?.after?.capturedAt ? verdict.after.capturedAtZoned === true : true,
    recurrenceOf: cardRecurrences(state.recurrenceOf),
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

// The service-project check lives with the team-comment rule (pipeline/teamComment.js); it is still
// exported from here for the callers and tests that import it from this file.
export { isServiceRequest, SERVICE_PROJECT_TYPE };

/** Whether `stored` (the record as read) holds another verdict than `verdict`: a later check settled. */
function holdsOtherVerdict(stored, verdict) {
  const mine = verdict?.createdAt;
  const at = stored?.verdict?.createdAt;
  return Boolean(mine) && Boolean(at) && at !== mine;
}

/**
 * Whether the record now holds another verdict than the one these effects are for (#366). The verify lock
 * is let go when the verdict is settled (#358), and a new after photo never shared it, so another check
 * of the work item can settle while this job still renders its card: that check's verdict, comment and
 * labels must stand. A read that fails counts as "still current", so one failed read never drops a
 * comment or a label. Never throws.
 */
async function verdictSuperseded(issueKey, verdict) {
  if (!verdict?.createdAt) return false;
  try {
    return holdsOtherVerdict(await getState(issueKey), verdict);
  } catch {
    return false;
  }
}

/**
 * Apply comment / evidence PNG / labels for the verdict in `state` (live mode only).
 * On a Jira Service Management request the evidence comment is an internal note, and a PASS adds one
 * short public reply (action `public-reply`; see `repliesToRequester`). When the project type can't be
 * read the evidence comment is still marked internal (it changes nothing outside service projects) and
 * no public reply is sent.
 * The effects stop at the next write once the record holds another verdict (a later check settled): the
 * result then has `superseded: true`, and nothing of this verdict is written after that point.
 * Never throws. @returns {Promise<{actions:string[], errors:string[], evidenceAttachmentId:string|null, superseded?:boolean}>}
 */
export async function applyVerdictEffects(issueKey, state, { summary = null, issueTypeId = null, attachmentIds = null } = {}) {
  const actions = [];
  const errors = [];
  let evidenceAttachmentId = null;
  if (!issueKey || !state?.verdict) return { actions, errors: ['no verdict to apply'], evidenceAttachmentId };
  // Started now, read when the comment is ready: the lookup runs alongside the evidence upload.
  const serviceRequest = isServiceRequest(issueKey);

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

  // A later check settled: stop here. Checked before the comment, the labels and the graph publish
  // (verdictSuperseded), and inside the record write itself (setState's onlyIf).
  const superseded = () => verdictSuperseded(issueKey, state.verdict);
  const stopped = () => {
    console.warn(`[ghostline] ${issueKey} has a newer verdict: the rest of this one's effects are skipped`);
    return { actions, errors, evidenceAttachmentId, superseded: true };
  };

  // The comment and the card only say "Done is blocked" where Jira blocks it (the panel's rule).
  const gate = await readGate(issueKey, { issueTypeId });
  let evidenceFilename = null;
  let evidenceMediaId = null;
  if (plan.evidence) {
    const ev = await step('evidence', () => uploadEvidence(issueKey, state, { summary, gate, attachmentIds }));
    if (ev?.id) {
      // Store the id first so the panel's evidence image isn't delayed by the media-id lookup. The card
      // took seconds, and this writes the whole verdict back: only while the record still holds it,
      // decided on the read the write merges into (null: another verdict is stored, nothing was written).
      const wrote = await step('store-evidence-id', () =>
        setState(issueKey, { verdict: { ...state.verdict, evidenceAttachmentId: ev.id } }, { onlyIf: (stored) => !holdsOtherVerdict(stored, state.verdict) }),
      );
      if (wrote === null) {
        actions.pop(); // 'store-evidence-id': nothing was stored
        return stopped();
      }
      evidenceAttachmentId = ev.id;
      evidenceFilename = ev.filename;
      evidenceMediaId = await step('evidence-media', () => getAttachmentMediaId(ev.id));
    }
  }
  const onServiceProject = await serviceRequest;
  if (await superseded()) return stopped();
  const evidenceComment = buildVerdictComment(state.verdict, { baseline: state.baseline, evidenceFilename, evidenceMediaId, gate });
  await step('comment', () =>
    // Unchanged call on software and business projects; an internal note on a service project or an unknown one.
    onServiceProject === false ? addComment(issueKey, evidenceComment) : addComment(issueKey, evidenceComment, { internal: true }),
  );
  if (onServiceProject === true && repliesToRequester(state)) {
    await step('public-reply', () => addComment(issueKey, buildRequesterReply(state.baseline)));
  }
  if (await superseded()) return stopped();
  if (plan.removeLabels.length) await step('remove-labels', () => removeLabels(issueKey, plan.removeLabels));
  if (plan.addLabels.length) await step('add-labels', () => addLabels(issueKey, plan.addLabels));

  // Teamwork Graph: publish the evidence document (no-op until an admin connects; never fails the job).
  if (await superseded()) return stopped();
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
