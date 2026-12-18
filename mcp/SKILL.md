---
name: ghostline-mcp
description: Use the Ghostline MCP server to check whether Jira maintenance, facilities, fleet or field-service work marked Done is really fixed, based on before/after photo evidence. Use it when asked whether a Jira work item is really fixed, to audit a project's closed tickets (still-broken rate, worst vendors or technicians, reused photos, recurring faults), to list uncertain verifications waiting for human review, or to find problems that keep coming back at the same asset. Requires the Ghostline Forge app installed on the Jira site and its MCP server connected to the agent.
license: MIT
---

# Ghostline MCP

Ghostline is a Forge app for Jira. It verifies "proof of fix". It compares the reporter's BEFORE photo with the technician's AFTER photo and the resolution comment. First it runs deterministic forensics: perceptual hashes, EXIF capture time and GPS. Then it uses Claude vision with a **localize → crop → compare** method. The result is `pass`, `fail` or `uncertain`, with confidence, reasons and flags.

The app exposes its tools through Atlassian's remote MCP gateway. Every call runs **as the signed-in Atlassian user**, so you only see work items that user can see.

## Setup

1. **Install Ghostline** on the Jira site, using the install link from the app owner.
2. **A site admin enables the tools.** Go to admin.atlassian.com → **Apps → Sites →** *your site* **→ Connected apps → Ghostline → Tools**, and turn on the Ghostline tools. Until this is done the MCP server lists no tools.
3. **Add the server to your agent.** For Claude Code, run:
   ```bash
   claude mcp add --transport http ghostline https://mcp.atlassian.com/forge/<APP_ID>
   ```
   `<APP_ID>` is the UUID part of the app id (`ari:cloud:ecosystem::app/<APP_ID>`). Any MCP client that supports streamable HTTP and OAuth works the same way.
4. **Authenticate.** In Claude Code, run `/mcp`, select `ghostline` and complete the Atlassian OAuth flow in the browser. Choose the site where Ghostline is installed.
5. **Check it.** `/mcp` should list the tools below. Some clients show them with a server prefix (e.g. `mcp__ghostline__get-fix-evidence`).

## Tool reference

| Tool | Inputs | Returns (JSON) |
|---|---|---|
| `get-fix-evidence` | `issueKey` (string, required, e.g. `FAC-12`) | Stored state: `status`, `verdict`, `confidence`, `samePlace` / `defectResolved` / `claimSupported`, `reasons[]`, `flags[{code,hard,detail}]`, `defect{label,description}`, `gateOpen`, `review` (if any), `recurrenceOf[]`, `verifiedAt` and the current `job`. Read-only and fast. |
| `verify-fix` | `issueKey` (string, required) | Queues verification and waits up to ~40s, then returns the same shape as above with `pending: false`. If the job is still running it returns `{status: "verifying", pending: true}`; call `get-fix-evidence` again later. |
| `run-fix-audit` | `projectKey` (string, required), `days` (integer, optional, default 180) | Starts a background audit of resolved work items with photos. Returns `runId`, `state`, `total`, `eligible` and a `message` at once. |
| `get-audit-report` | `projectKey` (string, required) | `run` (`id`, `state`, `days`, `total`, `eligible`, `processed`), a one-line `headline` (rate, denominator, uncertain upper bound, worst contractor), `stillBrokenPercent`, `stillBrokenUpperBoundPercent` (uncertain counted as broken), `counts{pass,fail,uncertain,skipped}`, `worstContractor`, `assigneeRanking[{rank, name, audited, verifiedFixed, stillBroken, needsReview, realFixRatePercent, lowSample}]` (worst first; fewer than 3 items = `lowSample`, ranked last), `worstOffenders[{issueKey, title, assignee, confidence, reason, flags}]`, `reusedPhotoClusters[{issueKeys, assignees}]`, `recurrenceChains[{chain (oldest → newest), times, assignees}]`, plus the raw `byAssignee`, `reusedClusters`, `recurrences`, `worst`. |
| `list-review-queue` | `projectKey` (string, optional) | Uncertain verifications: `count` and `items[{issueKey, summary, confidence, defect, topReason, flags[codes]}]`. |
| `find-recurrences` | `issueKey` (string, required) | Earlier Done work items whose verified AFTER photo resembles this item's BEFORE photo: `recurrences[{issueKey, distance, confirmed, summary, status}]` and a `message`. Lower distance means more similar; only items the caller can see are returned. |
| `explain-verdict` | `issueKey` (string, required) | How the verdict was reached, in plain language: `narrative[]` (forensics → localize/crop/compare → answers → decision), `forensics[{check, result: passed/flagged/not checkable, detail}]`, `questions[{key, question, answer, confidence, reason, claims?}]`, `compared` (photos, defect, zoomed crops, models, pass threshold), `decisionRule`, `reviewerChecklist[]`. Read-only. |
| `publish-audit-report` | `projectKey` (string, required), `spaceKey` (string, optional) | Publishes the latest audit as a Confluence "Fix Quality Report" page as the signed-in user: `url`, `pageId`, `title`, `spaceKey`, `action` (`created`/`updated`), `version`, `message`. Without `spaceKey` nothing is published: it returns `needsSpaceKey: true` and the `spaces` the user can write to; ask which one, then call again. Re-publishing on the same day updates the same page. **Not enabled on the current Jira-only install** (Confluence support is switched off in the manifest), so it returns an error there; do not offer it. |

Every successful result also has **`summary`**, 2 to 5 lines written for a human (verdict or headline, key evidence, one next step), and **`links`**, a map of work item key → Jira browse URL (`publish-audit-report` links the Confluence page). Lead with `summary`; use `links` to make keys clickable.

Errors come back as `{ "error": "..." }`, for example when there is no access, the work item is not found or has no photos, or no audit has run yet. Report the error. Do not retry in a loop.

## Example workflows

**"Which vendor has the worst real fix rate in FAC over 6 months?"**
1. `get-audit-report {projectKey: "FAC"}`. If there is no run, or the run is older than the user's window, call `run-fix-audit {projectKey: "FAC", days: 180}`, then poll `get-audit-report` every 30 to 60s until `run.state` is `done`.
2. Use `worstContractor` / `assigneeRanking`: already ranked by real fix rate (verified fixed ÷ audited), worst first, with low-sample rows (< 3 items) last.
3. Answer: "Northside Plumbing: only 3 of 9 audited Done tickets are verified fixed (33% real fix rate, worst in FAC). Examples: FAC-31 (crack still visible), FAC-44." Add the project `headline`, the `worstOffenders` for that contractor and any `recurrenceChains`.

**"Why did FAC-12 fail?"**
`explain-verdict {issueKey: "FAC-12"}`. Walk through `narrative`, then quote `decisionRule` and the first `reviewerChecklist` items.

**"Is FAC-12 really fixed?"**
1. `get-fix-evidence {issueKey: "FAC-12"}`. If `status` is `none`, `baselined` or missing a verdict, call `verify-fix`.
2. Answer with the verdict line, the 2 to 4 main reasons and flags, and a next step.

**"What needs review this morning?"**
`list-review-queue {}`. Group the results by project and order them by what's quickest to decide. Reviewers act in Jira → Apps → **Ghostline Audit**.

**"The roof over bay 4 is leaking again (FAC-88). Has this been 'fixed' before?"**
`find-recurrences {issueKey: "FAC-88"}`, then `get-fix-evidence` on each earlier key to see how it was closed.

**"Write up the FAC audit for the ops director in Confluence."**
Confluence publishing is not enabled on the current Jira-only install: say so, and share the `get-audit-report {projectKey: "FAC"}` summary and links instead. (Once Confluence is connected: `publish-audit-report {projectKey: "FAC", spaceKey: "OPS"}` and share the returned `url`. Only publish when the user asks for it.)

## Interpreting results

- **Verified** means only `pass` or `override_pass` (a reviewer approved it). Everything else is *not verified*. Never report a fix as confirmed without one of those statuses.
- `fail` blocks the Jira Done transition. `uncertain` waits for a human in the review queue. `override_fail` means a reviewer rejected the fix.
- **Hard forensic flags** force `fail` without calling the model: `after_identical_to_before`, `after_reused_from_other_issue` (the detail names the other key), `after_captured_before_ticket`, `after_captured_before_before`. **Soft flags** only lower confidence: `after_similar_to_other_issue` (the after photo closely resembles a photo on another work item named in the detail; have a reviewer compare them), `gps_mismatch` (> 75 m apart), `no_exif`, `low_alignment` (the panel capture matched the ghost overlay at under 35%).
- Flags show what happened, not why. Say "the after photo is reused from FAC-7", not "fraud".
- Confidence runs from 0 to 100. The per-project pass threshold starts at 70 and adapts from reviewer decisions (55 to 90).
- `stillBrokenPercent` is the share of judged Done work items (pass + fail + uncertain) that the audit found not fixed; `stillBrokenUpperBoundPercent` also counts uncertain ones. Always give the denominator (`run.processed` of `run.eligible`). Partial runs are partial: say so.
- "The visual check is unavailable right now" (older verdicts: "AI analysis unavailable") in the reasons means only the photo checks ran. Suggest retrying later.

## Response style
Lead with a one-line answer that includes the work item keys and numbers. Follow with short bullets. End with one concrete next step: re-capture with the ghost overlay, send to review, reopen, or look at root cause for recurrences.
