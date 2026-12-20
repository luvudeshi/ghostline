# Bonus write-up: Best app with Atlassian MCP (primary) and Best Rovo Agents (secondary)

> Draft for the Devpost bonus section (#19). Replace `<VIDEO_TIMESTAMP>` and the sample numbers with real values from the production deploy before submission.

## One-line pitch
Ghostline turns "is this repair really fixed?" into a tool that any agent can call. Nine proof-of-fix tools (eight active on the Jira-only install) are exposed through Atlassian's remote MCP server (`rovo:mcp`), together with an open-source `SKILL.md`. Claude Code, or any MCP client, can verify fixes, audit months of closed maintenance tickets and find recurring faults, with the user's own Jira permissions.

## What is exposed

A single `rovo:mcp` module (`ghostline-mcp`) publishes the same Forge `action` modules that power the in-Jira Rovo agent, so there is one implementation and three surfaces.

| Tool | Inputs | What it gives an agent |
|---|---|---|
| `verify-fix` | `issueKey`, `force?` | Runs the full proof-of-fix pipeline on a work item (photo checks, then Claude vision localize → crop → compare, then claim check; a hard photo-check flag fails it without the vision step). Waits up to ~40s and returns the verdict, or `pending: true` if the check is still running. |
| `get-fix-evidence` | `issueKey` | The stored verdict: pass, fail or uncertain, the confidence, answers to *same place? / defect gone? / matches the resolution comment?*, photo-check flags and reasons. |
| `run-fix-audit` | `projectKey`, `days?`, `force?` | Starts a retroactive audit of resolved work items that have photos, over the last 180 days unless `days` is given (rounded up to 30, 90, 180 or 365). Needs Administer Projects on the project. It runs in background queues for up to 900s per batch. If an audit is already running, it returns that run. If one covering the window finished in the last hour, it returns that run instead (`reused: true`) unless `force` is set. |
| `get-audit-report` | `projectKey` | Headline **still-broken rate**, counts, results by assignee or vendor, reused-photo clusters and recurrence chains. |
| `list-review-queue` | `projectKey?` | Uncertain verifications waiting for a human. |
| `find-recurrences` | `issueKey` | Earlier "fixed" work items for the same asset, found by perceptual-hash similarity, with the repair history of the spot: which visit this is, what each technician wrote, how long each repair held, and the root-cause work item if one is linked. |
| `explain-verdict` | `issueKey` | How the verdict was reached, in plain language: the photo checks, the three questions with certainty, what was compared, the decision rule and a reviewer checklist. Read-only. |
| `decide-review` | `issueKey`, `decision`, `note?` | A reviewer approves or rejects one Needs review work item. Ghostline enforces who may decide (Administer Projects, never on your own fix, only records the app wrote); Rovo asks the user to confirm first. |
| `publish-audit-report` | `projectKey`, `spaceKey?` | Publishes the latest audit as a Confluence page. **Off on the Jira-only install (Confluence disabled):** it returns an error there. |

Every tool:
- returns compact JSON: verdict codes, numbers, work item keys and short reasons, with no image bytes;
- authorizes **as the calling user** (`asUser` issue/project access) before it reads or triggers anything;
- returns `{error}` instead of failing opaquely (no access, no photos, no audit yet, or a verification job that failed). When the vision model can't be reached, that is not an error: the photo checks still run and, unless a hard flag already failed it, the verdict is `uncertain` with the reason "The visual check is unavailable right now", so a reviewer decides.

## Why it matters to third-party agents

Jira already holds the facts: who closed what, when, and with which photos. What it doesn't have is **ground truth about whether the work happened**. Ghostline adds that missing signal and makes it composable:

- **Operations analytics in natural language.** An agent in Claude Code can answer "which vendor has the worst *real* fix rate?". It combines `get-audit-report` with its own reasoning (ranking, minimum sample sizes) and can join the result with data from other MCP servers, such as contracts, invoices or a CMMS.
- **Trust before closing.** A dispatcher agent can call `get-fix-evidence` before approving an invoice or closing a work order. A CI-style bot can block payment runs for `fail` work items.
- **Root-cause hunting.** `find-recurrences` lets an agent link "the leak is back" to the ticket that claimed to fix it, by photo match rather than text.
- **Human in the loop.** Uncertain cases are never silently resolved. Agents surface them through `list-review-queue` and explain them with `explain-verdict`; a reviewer decides in Jira or tells the agent to (`decide-review`). The server, not the agent, enforces separation of duties: the assignee and whoever took the after photo can't decide on their own fix, Jira admins included, and an agent never overturns a reviewer. Those decisions recalibrate the project's threshold.
- **Safety.** All calls use user-level authorization, a site admin must enable the app's tools, and photos only ever leave the site for one purpose (vision analysis at `api.anthropic.com`). Text written by Jira users (titles, comments, notes, contractor names) is stripped of control, zero-width and bidi characters and line breaks, quoted inside summaries, and listed in each result's `untrustedFields`, so a work item title can't pose as an instruction to the agent.

## Setup for a third-party agent (Claude Code)

1. Install Ghostline on the Jira site with the install link (see [JUDGES.md](JUDGES.md)).
2. A **site admin enables the tools**: admin.atlassian.com → **Apps → Sites →** *site* **→ Connected apps → Ghostline → View app details → Details**. Scroll down to **Tools**, select **Enable tools**, confirm **Enable**, and check that **Expose tools to MCP-compatible apps** says **Enabled**.
3. Add the server:
   ```bash
   claude mcp add --transport http ghostline https://mcp.atlassian.com/forge/48cba205-2753-4edb-90e6-8dad3a7321b4
   ```
4. Run `/mcp` in Claude Code, select `ghostline` and complete the Atlassian OAuth sign-in for the site.
5. Optional but recommended: install the open-source skill:
   ```bash
   mkdir -p ~/.claude/skills/ghostline-mcp && cp mcp/SKILL.md ~/.claude/skills/ghostline-mcp/
   ```

Development connection verified with the TypeScript MCP SDK 2.6.0: OAuth succeeded, `tools/list` returned all nine actions with a `_development` suffix, and two read-only tool calls succeeded on version 4.2.0. With `projectKey: GHST`, `get-audit-report_development` returned the stored 180-day GHST audit, and with `issueKey: GHST-8`, `explain-verdict_development` returned `fail` with its reasons. This shows the tools answer live from real data stored in Jira and Forge. It is not an accuracy measure: that run used early demo data with no API key set, so most audit rows could not be settled by the photos. <!-- TODO(Luv): replace with the numbers from a fresh sample run with the API key set. --> See the [sanitized live results](https://github.com/luvudeshi/ghostline/issues/15#issuecomment-7880584999). Use the names returned by the live server. For custom OAuth clients, [Atlassian requires identity and refresh scopes](https://support.atlassian.com/rovo/kb/mcp-v2-oauth-required-base-scopes-for-custom-clients/) in addition to the relevant product scopes. The four Fix Auditor starters were answered live in Rovo on development 4.3.0 ([#59](https://github.com/luvudeshi/ghostline/issues/59)). A Claude Code session is still pending.

## Example prompts and expected outputs

The examples use the sample project that **Ghostline Audit → Load sample data** creates on a fresh install (key `GHST`). The outputs are illustrative: the real numbers, contractors and work item numbers come from the tools on your site (GHST work item numbers depend on creation order).

**1. "What share of Done work in GHST is really fixed, and which contractor has the worst real fix rate?"**
Tool calls: `get-audit-report {projectKey:"GHST"}` first. Only if there is no run, or `run.days` is narrower than the window the user asked for, `run-fix-audit {projectKey:"GHST", days:180}`, then `get-audit-report` polled until `run.state: "done"`.
Expected answer:
> GHST: **about a third of the audited Done work items still show the problem** (illustrative; the headline gives the real share and denominator).
> - Worst real fix rate: the contractor at the top of `assigneeRanking`, with its still-broken examples from `worstOffenders`.
> - Reused photos: two Done work items that share the same "after" image (`reusedPhotoClusters`).
> Next step: send that contractor's failures for re-inspection before the next invoice run.

**2. "Is the crack above the fire door in stairwell C really fixed?"**
Tool calls: `get-fix-evidence {issueKey:"GHST-<n>"}` (the key the user or the audit report names).
> GHST-<n>: **Not fixed** (sure). Checked by the audit after it was closed as Done: the after photo shows the same wall and the crack is still visible. Next step: reopen it and ask for a new after photo taken on site with the Ghostline panel.

**3. "What's waiting for review in GHST?"**
Tool calls: `list-review-queue {projectKey:"GHST"}`.
> 2 items, for example the stained ceiling tile above the server room door (Needs review: the after photo is the same tile, but the stain area is unclear). Review them in Jira → Apps → Ghostline Audit, or ask the agent to approve or reject one (`decide-review`).

**4. "The chilled water pipe in the plant room is leaking again. Has this been fixed before?"**
Tool calls: `find-recurrences {issueKey:"GHST-<n>"}`, then `get-fix-evidence` on each match.
> Yes: an earlier work item for the leaking joint on the chilled water pipe was closed as Done and verified, so the earlier repair held visually but the leak returned. This looks like a root-cause problem, not a missing repair.

## The open-source skill

[`mcp/SKILL.md`](../mcp/SKILL.md) follows the Agent Skills spec (`name: ghostline-mcp`) and is MIT licensed ([`mcp/README.md`](../mcp/README.md)). It teaches any agent:
- when to call which tool, and in what order (cheap reads before expensive runs, polling audits instead of guessing);
- what each verdict, status and photo-check flag means, including that flags describe *what* happened, not intent;
- how to compute derived metrics, such as real fix rate per vendor with a minimum sample size;
- a consistent answer format: key + verdict + confidence, reasons, then one next step.

## Secondary: Best Rovo Agents

Sanitized transcripts of the four live Fix Auditor conversation starters on development 4.3.0 are in [rovo-transcripts.md](rovo-transcripts.md).

Inside Jira, the same actions power the Rovo agent **Fix Auditor** (`rovo:agent` `fix-auditor`), with:
- a **skeptical QA persona** ([`prompts/fix-auditor.txt`](../prompts/fix-auditor.txt)). It never calls a fix verified without a `pass`/`override_pass`, it always cites keys, verdicts and reasons, and it explains uncertain cases with concrete next steps such as re-capturing with the ghost overlay or sending to review;
- a **reusable `rovo:skill`**, `ghostline-verifier` ([`skills/ghostline-verifier/SKILL.md`](../skills/ghostline-verifier/SKILL.md)). It packages the four workflows (verify one fix, audit a project, triage the review queue, investigate recurrences) and the flag reference, so any other Rovo agent on the site can reuse Ghostline's know-how;
- conversation starters that work on a fresh install with the sample data (project GHST): "What share of Done work in the Ghostline sample project (GHST) is really fixed?", "Which contractor has the worst real fix rate in GHST?", "Which GHST work item has the strongest evidence the fix wasn't done, and why?", "What's waiting in the Ghostline review queue?".

The demo video shows the MCP flow in Claude Code at `<VIDEO_TIMESTAMP>` and the Rovo agent in Jira right after.

## How it is built (for judges)
- Manifest: nine `action` modules → `rovo:mcp` (`ghostline-mcp`), `rovo:agent` (`fix-auditor`) and `rovo:skill` (`ghostline-verifier`). All of them use one handler, `rovoActions`, which dispatches on `context.moduleKey`.
- Long work never runs in the action: actions enqueue Forge Queue jobs (IDs only) and read state, staying within the 55s action limit. See [ARCHITECTURE.md](ARCHITECTURE.md) §6.
- MCP endpoint: `https://mcp.atlassian.com/forge/48cba205-2753-4edb-90e6-8dad3a7321b4`.
