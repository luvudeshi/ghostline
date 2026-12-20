/*
 * What the settings page says about the Done gate. The settings only choose the projects; Jira blocks
 * Done only on workflows that carry the Ghostline rule. So every "blocked" claim also depends on
 * whether the setup check found the rule on a published workflow (ruleOn):
 *   true  = the rule is on at least one workflow
 *   false = no workflow has it yet, so nothing is blocked
 *   null  = setup hasn't loaded, failed, or couldn't read the workflows: keep the plain wording
 */

/** ruleOn from the setup status (see above). A check that couldn't read the workflows (ok:null) stays null. */
export function ruleOnFrom(setup) {
  const ok = setup?.items?.validator?.ok;
  return ok === true ? true : ok === false ? false : null;
}

/** One project row in the Done gate list: is it blocked, and the words beside the lock. */
export function projectGate({ on, ruleOn }) {
  if (!on) return { blocked: false, text: 'Checked, never blocked' };
  if (ruleOn === false) return { blocked: false, text: 'Blocked once the rule is on its workflow' };
  // ruleOn only says some workflow has the rule, not this project's, so both modes stay conditional.
  return { blocked: true, text: 'Blocked if its workflow has the rule' };
}

/** Title block: the Done gate scope cell. */
export function scopeCell(enforcement, ruleOn, listKeys) {
  const e = enforcement;
  const value = e.allProjects ? 'Every project with the rule' : e.projects.length ? listKeys(e.projects) : 'No projects chosen';
  if (!e.allProjects && !e.projects.length) return { value, sub: 'Select at least one project', tone: null };
  if (ruleOn === false) return { value, sub: 'Not blocking yet. Add the rule to a workflow', tone: 'fail' };
  return { value, sub: 'Blocks Done where the workflow has the rule', tone: null };
}

/** Title block: what happens when Ghostline isn't sure. */
export function unsureCell(enforcement, ruleOn) {
  const allow = enforcement.uncertainPolicy === 'allow';
  return {
    value: allow ? 'Done allowed' : ruleOn === false ? 'Blocked once the rule is on' : 'Done blocked',
    sub: allow ? 'The fix stays in the review queue' : 'Until a reviewer approves the fix',
  };
}

/** Title block: the pass minimum, checked against the same limits as the field (never "150% certainty"). */
export function passMinCell(passMin, limits) {
  const [lo, hi] = limits?.passMinConfidence || [50, 99];
  if (passMin === '' || passMin == null) return { value: 'Not set', sub: 'Reviewer decisions tune it per project', tone: null };
  const n = Number(passMin);
  const valid = Number.isInteger(n) && n >= lo && n <= hi;
  return valid
    ? { value: `${n}% certainty`, sub: 'Reviewer decisions tune it per project', tone: null }
    : { value: 'Needs a fix', sub: `Enter a whole number from ${lo} to ${hi}`, tone: 'fail' };
}

/** The setup checklist's sign-off line (shown only when the rule is on): no per-project blocking claims. */
export function signoffLine(enforcement, listKeys) {
  if (enforcement.allProjects) return 'Done waits for an after photo that shows the fix in every project whose workflow has the rule.';
  const keys = listKeys(enforcement.projects || []);
  return keys
    ? `Done waits for an after photo that shows the fix in ${keys}, on workflows that have the rule.`
    : 'Done waits for an after photo that shows the fix in the projects you choose, on workflows that have the rule.';
}
