# Bonus write-up: Best app with Atlassian MCP (primary) and Best Rovo Agents (secondary)

<!-- Before submission (#19): replace `<VIDEO_TIMESTAMP>` with the time of the MCP segment in the final video. The sample numbers are checked against the production deploy: see "What a live run gave". -->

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

## Try it in Claude Code: five prompts and the answers to expect

Five prompts, and what each should answer on fresh GHST sample data. Allow about 10 minutes: 5 to set up, 5 for the prompts. The video's MCP segment uses prompt 1 (asking it to explain the worst failure too, which adds prompt 2's `explain-verdict` call) and prompt 5.

**Where the expected answers come from.** They are the tools' own `summary` text from the offline acceptance run ([ROVO_ACCEPTANCE.md](ROVO_ACCEPTANCE.md)): the real actions over freshly loaded sample data, with the visual check steered to each sample's designed result. These prompts have not yet been run in Claude Code against a live site. Claude Code words its own answer, so compare the facts, not the sentences.

- **Fixed** facts hold on any fresh sample load, whatever the visual check says. They are in bold below.
- **Designed** facts need the visual check to agree with the sample's design: the 7, 7 and 2 split, every percentage, and each "still visible" result. If one differs on a live site, trust the tools: `explain-verdict` on that work item says why.

**What a live run gave.** On a fresh production install on Dec 21, the audit split the 16 closed samples 6 verified, 9 not fixed and 1 the photos can't settle ([#65](https://github.com/luvudeshi/ghostline/issues/65#issuecomment-7924627320)). So expect the designed numbers below to be off by a work item or two, and the percentages with them.

### Before you start (about 5 minutes)

1. **Data.** Fresh **Load sample data** (project `GHST`: 24 work items, 16 closed as Done). Then **Run audit** on the Ghostline Audit page and wait until it finishes, so prompt 1 answers at once. An audit takes a minute or two (about 90 seconds for the 16 sample work items).
2. **Tools on.** The site admin step in [Setup](#setup-for-a-third-party-agent-claude-code), step 2. For prompt 5, the org admin also allows the `read_jira`, `search_jira` and `write_jira` permission groups on Atlassian's Rovo MCP server ([mcp/commands/README.md](../mcp/commands/README.md)).
3. **Two servers.** Ghostline's, and Atlassian's own, which prompt 5 writes through:
   ```bash
   claude mcp add --transport http ghostline https://mcp.atlassian.com/forge/48cba205-2753-4edb-90e6-8dad3a7321b4
   ```
   ```bash
   claude mcp add --transport http atlassian https://mcp.atlassian.com/v2/mcp
   ```
4. **The command and the skill**, from the repo root:
   ```bash
   mkdir -p .claude/commands && cp mcp/commands/fix-audit-followup.md .claude/commands/
   ```
   ```bash
   mkdir -p ~/.claude/skills/ghostline-mcp && cp mcp/SKILL.md ~/.claude/skills/ghostline-mcp/
   ```
5. **Sign in.** Start `claude` in the repo root and run `/mcp`. Select `ghostline`, complete the Atlassian sign-in in the browser and pick the site where Ghostline is installed. Do the same for `atlassian`. Both must show as connected.

Development adds a `_development` suffix to the tool names; the prompts below work with either. The keys are the ones a new GHST project normally gets (they follow creation order), so check them in Jira if your project was not new.

### The prompts

**1. "What share of Done work in GHST is really fixed, and which contractor has the worst real fix rate?"**
- Calls: `get-audit-report {projectKey:"GHST"}`. One read, nothing else.
- Expected:
  > 43.8% of **16 audited Done work items** still show the problem, up to 56.3% counting 2 the photos can't settle. 7 are verified fixed, 7 still show the problem.
  > Worst real fix rate: Northside HVAC Ltd, 16.7% (1 of **6**). Apex Building Services and Brightline Facilities are level at 60% (3 of **5** each).
- What this shows: one tool call answers a manager's question in one sentence, and each rate comes with its count ("1 of 6" next to the two 60% rates).

**2. "Which GHST work item has the strongest evidence the fix wasn't done, and why?"**
- Calls: `get-audit-report`, then `explain-verdict` on the first of `worstOffenders`.
- Expected: one of these three, each **Not fixed (sure, 95%)** because a photo check failed. In the offline run it is GHST-8.
  - **GHST-8**, wall crack next to lift lobby call button: the after photo is already attached to GHST-1.
  - **GHST-9**, broken tile at main entrance mat well: the after photo is the same picture as the before photo.
  - **GHST-14**, water stain on ceiling in open office zone D: the after photo is already attached to GHST-2.
  > Checked by the audit after it was closed as Done. A photo check failed, so the visual check was skipped: these photos cannot prove this fix. Final: Not fixed (sure, 95%).
- What this shows: this result needed no model ("the visual check was skipped"), and the answer says what the photos show, not what anyone did.

**3. "GHST-22 is the chilled water pipe in the plant room, leaking again. Has this been fixed before?"**
- Calls: `find-recurrences {issueKey:"GHST-22"}`.
- Expected:
  > **GHST-22 is visit 2 to this spot.** It was closed as fixed once before: **GHST-4**, Verified in the audit, held under a day. The technician wrote: **"Replaced the joint gasket and fitted a new clamp. No more dripping after 30 min."** That repair was verified and still did not hold, so find the cause before GHST-22 is closed again. A root-cause work item can be opened from the Ghostline panel on GHST-22.
- What this shows: the repair history of one spot, matched by photo rather than text, in the technician's own words. The agent names the next step without claiming to have created anything.
- "Held under a day" is right for the sample: every sample work item is created on the same day.

**4. "What's waiting for review in GHST? Don't decide anything."**
- Calls: `list-review-queue {projectKey:"GHST"}`.
- Expected:
  > 2 verifications are waiting for a reviewer: GHST-15, leak at domestic cold water pipe coupling, and GHST-10, stained ceiling tile above server room door. For each, Ghostline is unsure (55%) and this project needs 70% to verify a fix. A project admin approves or rejects each one.
- What this shows: an unsure result goes to a person. The agent lists the two and decides nothing.
- The count is 3 once the after photo of GHST-21 has been captured in the panel.

**5. `/fix-audit-followup GHST label=ghostline-livecheck`** (both servers)
- Calls before the plan: on **ghostline**, `get-audit-report`, then `explain-verdict` five times. On **atlassian**, reads only: the site, each original, the link types, a search for earlier follow-ups. Then it stops and shows the plan.
- Expected plan: "5 of 7 failed items; the rest are in the Ghostline Audit page", then one row per item:

  | Original | Closed by | Result | Main reason |
  |---|---|---|---|
  | **GHST-8** | Apex Building Services | Not fixed (sure, 95%) | The after photo is already attached to GHST-1 |
  | **GHST-9** | Apex Building Services | Not fixed (sure, 95%) | The after photo is the same picture as the before photo |
  | **GHST-14** | Northside HVAC Ltd | Not fixed (sure, 95%) | The after photo is already attached to GHST-2 |
  | GHST-5 | Northside HVAC Ltd | Not fixed (sure, 91%) | The reported problem is still visible in the after photo |
  | GHST-6 | Northside HVAC Ltd | Not fixed (sure, 91%) | The reported problem is still visible in the after photo |

  The first three rows are fixed. The last two are designed: on a live site they are the next two failures by certainty, which may be other work items.
  The plan ends with **"Create these 5 work items, 5 links and 5 comments? Reply yes to go ahead."**
- Type `yes`.
- Expected report: "5 re-inspection work items created in GHST, nothing was transitioned", with a table from each original to its new key. On untouched sample data the new keys are GHST-25 to GHST-29. Each is a Task named "Re-inspect: GHST-8" and so on, linked to its original, labelled `ghostline-livecheck` and assigned like its original.
- What this shows: two MCP servers in one session. Every read comes from Ghostline's server and every write goes through Atlassian's. Nothing exists until "yes", and nothing is transitioned. In Jira, each "Re-inspect" work item is linked to its original, and the original has a comment.
- This prompt makes a few dozen tool calls, so it takes a while.
- Prompts 1 to 4 only read. Prompt 5 writes, once: a second run finds the open "Re-inspect" work items and skips all five, so it has nothing to create. Its comments on the originals start with "Ghostline:", so Ghostline never reads them as a technician's words.

### If something is off

| What you see | Why, and what to do |
|---|---|
| Ghostline's tools don't show up in `/mcp` | The site admin has not enabled them (Setup, step 2). |
| "No audit has been run for GHST yet" | Run the audit on the Ghostline Audit page first. The agent can also start one (`run-fix-audit` needs Administer Projects); ask again in a few minutes. |
| "Work item GHST-22 was not found or you do not have permission to see it." | A different key, another site picked at sign-in, or an account that can't browse GHST. Check the key in Jira. |
| The split is not 7, 7 and 2 | The visual check disagreed with the sample's design on some work item. `explain-verdict` on that work item says why. The bold facts still hold. |
| Nearly everything is "can't settle" | The AI connection is not set. The three photo-check failures are still Not fixed: prompt 2 works as written, prompt 3 still names visit 2, GHST-4 and the technician's words, and prompt 5 plans 3 work items. |
| Prompt 5 stops before the plan | It says which server is missing or not signed in. Sign in to it in `/mcp`. |
| A write in prompt 5 fails | The org admin has not allowed `write_jira` on Atlassian's server. The command reports the error, skips the rest of that work item and goes on to the next. |
| Prompt 5 asks which link type to use | The site has no "Relates" link type. Pick one from the list it shows. |

## The open-source skill

[`mcp/SKILL.md`](../mcp/SKILL.md) follows the Agent Skills spec (`name: ghostline-mcp`) and is MIT licensed ([`mcp/README.md`](../mcp/README.md)). It teaches any agent:
- when to call which tool, and in what order (cheap reads before expensive runs, polling audits instead of guessing);
- what each verdict, status and photo-check flag means, including that flags describe *what* happened, not intent;
- how to compute derived metrics, such as real fix rate per vendor with a minimum sample size;
- a consistent answer format: key + verdict + confidence, reasons, then one next step.

## Secondary: Best Rovo Agents

[ROVO_ACCEPTANCE.md](ROVO_ACCEPTANCE.md) is Fix Auditor's acceptance pack: 15 questions a judge might ask on the GHST sample, each with the action the agent should call, the facts the answer must contain and the wording it must not use. `test/rovo.acceptance.test.js` asks all 15 of the real Rovo actions over the sample data and checks those facts on every `npm test` run. [rovo-transcripts.md](rovo-transcripts.md) is an early live run of the four conversation starters on development 4.3.0, before the wording fixes for [#306](https://github.com/luvudeshi/ghostline/issues/306) and [#307](https://github.com/luvudeshi/ghostline/issues/307).

Inside Jira, the same actions power the Rovo agent **Fix Auditor** (`rovo:agent` `fix-auditor`), with:
- a **skeptical QA persona** ([`prompts/fix-auditor.txt`](../prompts/fix-auditor.txt)). It never calls a fix verified without a `pass`/`override_pass`, it always cites keys, verdicts and reasons, and it explains uncertain cases with concrete next steps such as re-capturing with the ghost overlay or sending to review;
- a **reusable `rovo:skill`**, `ghostline-verifier` ([`skills/ghostline-verifier/SKILL.md`](../skills/ghostline-verifier/SKILL.md)). It packages the four workflows (verify one fix, audit a project, triage the review queue, investigate recurrences) and the flag reference, so any other Rovo agent on the site can reuse Ghostline's know-how;
- conversation starters that work on a fresh install with the sample data (project GHST): "What share of Done work in the Ghostline sample project (GHST) is really fixed?", "Which contractor has the worst real fix rate in GHST?", "Which GHST work item has the strongest evidence the fix wasn't done, and why?", "What's waiting in the Ghostline review queue?".

The demo video shows the MCP flow in Claude Code at `<VIDEO_TIMESTAMP>`, including prompt 5 writing through Atlassian's server, and the Rovo agent in Jira right after.

## How it is built (for judges)
- Manifest: nine `action` modules → `rovo:mcp` (`ghostline-mcp`), `rovo:agent` (`fix-auditor`) and `rovo:skill` (`ghostline-verifier`). All of them use one handler, `rovoActions`, which dispatches on `context.moduleKey`.
- Long work never runs in the action: actions enqueue Forge Queue jobs (IDs only) and read state, staying within the 55s action limit. See [ARCHITECTURE.md](ARCHITECTURE.md) §6.
- MCP endpoint: `https://mcp.atlassian.com/forge/48cba205-2753-4edb-90e6-8dad3a7321b4`.
