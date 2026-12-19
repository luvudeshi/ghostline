# Bonus write-up: Best app with Atlassian MCP (primary) and Best Rovo Agents (secondary)

> Draft for the Devpost bonus section (#19). Replace `<APP_ID>`, `<VIDEO_TIMESTAMP>` and the sample numbers with real values from the production deploy before submission.

## One-line pitch
Ghostline turns "is this repair really fixed?" into a tool that any agent can call. Six proof-of-fix tools are exposed through Atlassian's remote MCP server (`rovo:mcp`), together with an open-source `SKILL.md`. Claude Code, or any MCP client, can verify fixes, audit months of closed maintenance tickets and find recurring faults, with the user's own Jira permissions.

## What is exposed

A single `rovo:mcp` module (`ghostline-mcp`) publishes the same Forge `action` modules that power the in-Jira Rovo agent, so there is one implementation and three surfaces.

| Tool | Inputs | What it gives an agent |
|---|---|---|
| `verify-fix` | `issueKey` | Runs the full proof-of-fix pipeline on a work item (forensics, then Claude vision localize → crop → compare, then claim check). Waits up to ~40s and returns the verdict. |
| `get-fix-evidence` | `issueKey` | The stored verdict: pass, fail or uncertain, the confidence, answers to *same place? / defect gone? / matches the resolution comment?*, forensic flags and reasons. |
| `run-fix-audit` | `projectKey`, `days?` | Starts a retroactive audit of resolved work items that have photos. It runs in background queues for up to 900s per batch. |
| `get-audit-report` | `projectKey` | Headline **still-broken rate**, counts, results by assignee or vendor, reused-photo clusters and recurrence chains. |
| `list-review-queue` | `projectKey?` | Uncertain verifications waiting for a human. |
| `find-recurrences` | `issueKey` | Earlier "fixed" work items for the same asset, found by perceptual-hash similarity. |
| `explain-verdict` | `issueKey` | How the verdict was reached, in plain language: the photo checks, the three questions with certainty, what was compared, the decision rule and a reviewer checklist. Read-only. |
| `decide-review` | `issueKey`, `decision`, `note?` | A reviewer approves or rejects one Needs review work item. Ghostline enforces who may decide (Administer Projects, never on your own fix, only records the app wrote); Rovo asks the user to confirm first. |

Every tool:
- returns compact JSON designed for LLM reasoning: verdict codes, numbers, work item keys and short reasons, with no image bytes;
- authorizes **as the calling user** (`asUser` issue/project access) before it reads or triggers anything;
- returns `{error}` instead of failing opaquely (no access, no photos, AI unavailable, no audit yet).

## Why it matters to third-party agents

Jira already holds the facts: who closed what, when, and with which photos. What it doesn't have is **ground truth about whether the work happened**. Ghostline adds that missing signal and makes it composable:

- **Operations analytics in natural language.** An agent in Claude Code can answer "which vendor has the worst *real* fix rate?". It combines `get-audit-report` with its own reasoning (ranking, minimum sample sizes) and can join the result with data from other MCP servers, such as contracts, invoices or a CMMS.
- **Trust before closing.** A dispatcher agent can call `get-fix-evidence` before approving an invoice or closing a work order. A CI-style bot can block payment runs for `fail` work items.
- **Root-cause hunting.** `find-recurrences` lets an agent link "the leak is back" to the ticket that claimed to fix it, which no text search can do.
- **Human in the loop.** Uncertain cases are never silently resolved. Agents surface them through `list-review-queue` and explain them with `explain-verdict`; a reviewer decides in Jira or tells the agent to (`decide-review`). The server, not the agent, enforces separation of duties: the assignee and whoever took the after photo can't decide on their own fix, Jira admins included, and an agent never overturns a reviewer. Those decisions recalibrate the project's threshold.
- **Safe by construction.** All calls use user-level authorization, a site admin must opt in to each tool, and photos only ever leave the site for one purpose (vision analysis at `api.anthropic.com`). Text written by Jira users (titles, comments, notes, contractor names) is stripped of control, zero-width and bidi characters and line breaks, quoted inside summaries, and listed in each result's `untrustedFields`, so a work item title can't pose as an instruction to the agent.

## Setup for a third-party agent (Claude Code)

1. Install Ghostline on the Jira site with the install link (see [JUDGES.md](JUDGES.md)).
2. A **site admin enables the tools**: admin.atlassian.com → **Apps → Sites →** *site* **→ Connected apps → Ghostline → Tools**, then turn on all of them.
3. Add the server:
   ```bash
   claude mcp add --transport http ghostline https://mcp.atlassian.com/forge/<APP_ID>
   ```
4. Run `/mcp` in Claude Code, select `ghostline` and complete the Atlassian OAuth sign-in for the site.
5. Optional but recommended: install the open-source skill:
   ```bash
   mkdir -p ~/.claude/skills/ghostline-mcp && cp mcp/SKILL.md ~/.claude/skills/ghostline-mcp/
   ```

## Example prompts and expected outputs

The outputs below are illustrative. The final numbers come from the seeded FAC demo project (#14).

**1. "Audit FAC for the last 6 months and tell me which vendor has the worst real fix rate."**
Tool calls: `run-fix-audit {projectKey:"FAC", days:180}`, then `get-audit-report {projectKey:"FAC"}`, polled until `state: "done"`.
Expected answer:
> FAC, last 180 days: **31% of verified Done tickets still show the problem** (11 of 36 audited, 52 resolved).
> - Worst real fix rate: **Northwind HVAC**, 5 of 9 still broken (44% real fix rate). Examples: FAC-31, FAC-44.
> - Reused photos: FAC-18 and FAC-27 share the same "after" image.
> - Recurrence: FAC-52 is the same leak as FAC-9, which was closed as fixed in August.
> Next step: send Northwind's 5 failures for re-inspection before the next invoice run.

**2. "Is FAC-12 really fixed?"**
Tool calls: `get-fix-evidence {issueKey:"FAC-12"}`.
> FAC-12: **FAIL (95%)**. The after photo is the same image as the before photo (`after_identical_to_before`), so the AI check was skipped. Next step: reopen and ask for a new after photo taken on site with the Ghostline panel.

**3. "What's waiting for review in FAC?"**
Tool calls: `list-review-queue {projectKey:"FAC"}`.
> 2 items: FAC-40 (uncertain, 58%: the after photo shows the same valve, but the drip area is out of frame) and FAC-41 (uncertain, 64%: the photo supports the repair but has no EXIF). Review them in Jira → Apps → Ghostline Audit.

**4. "The roof over bay 4 is leaking again (FAC-88). Has this been fixed before?"**
Tool calls: `find-recurrences {issueKey:"FAC-88"}`, then `get-fix-evidence` on each match.
> Yes: FAC-61 (distance 9) was closed in October and verified PASS, so the earlier repair held visually but the leak returned. This looks like a root-cause problem, not a missing repair.

## The open-source skill

[`mcp/SKILL.md`](../mcp/SKILL.md) follows the Agent Skills spec (`name: ghostline-mcp`) and is MIT licensed ([`mcp/README.md`](../mcp/README.md)). It teaches any agent:
- when to call which tool, and in what order (cheap reads before expensive runs, polling audits instead of guessing);
- what each verdict, status and forensic flag means, including that flags describe *what* happened, not intent;
- how to compute derived metrics, such as real fix rate per vendor with a minimum sample size;
- a consistent answer format: key + verdict + confidence, reasons, then one next step.

## Secondary: Best Rovo Agents

Inside Jira, the same actions power the Rovo agent **Fix Auditor** (`rovo:agent` `fix-auditor`), with:
- a **skeptical QA persona** ([`prompts/fix-auditor.txt`](../prompts/fix-auditor.txt)). It never calls a fix verified without a `pass`/`override_pass`, it always cites keys, verdicts and reasons, and it explains uncertain cases with concrete next steps such as re-capturing with the ghost overlay or sending to review;
- a **reusable `rovo:skill`**, `ghostline-verifier` ([`skills/ghostline-verifier/SKILL.md`](../skills/ghostline-verifier/SKILL.md)). It packages the four workflows (verify one fix, audit a project, triage the review queue, investigate recurrences) and the flag reference, so any other Rovo agent on the site can reuse Ghostline's know-how;
- conversation starters that work on a fresh install with the sample data (project GHST): "Audit the Ghostline sample project (GHST): what share of Done work is really fixed?", "Which contractor has the worst real fix rate in GHST?", "Which GHST work item has the strongest evidence the fix wasn't done, and why?", "What's waiting in the Ghostline review queue?".

The demo video shows the MCP flow in Claude Code at `<VIDEO_TIMESTAMP>` and the Rovo agent in Jira right after.

## How it is built (for judges)
- Manifest: nine `action` modules → `rovo:mcp` (`ghostline-mcp`), `rovo:agent` (`fix-auditor`) and `rovo:skill` (`ghostline-verifier`). All of them use one handler, `rovoActions`, which dispatches on `context.moduleKey`.
- Long work never runs in the action: actions enqueue Forge Queue jobs (IDs only) and read state, staying within the 55s action limit. See [ARCHITECTURE.md](ARCHITECTURE.md) §6.
- MCP endpoint: `https://mcp.atlassian.com/forge/<APP_ID>`.
