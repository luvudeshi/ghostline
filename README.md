# Ghostline: proof of fix for Jira

> "Done" should mean fixed, not "someone said it's fixed."

Ghostline is an Atlassian Forge app that keeps a Jira work item out of **Done** until an after photo proves the repair. It is built for facilities, fleet, field-service, construction and manufacturing teams.
- **Baseline:** the reporter's photo becomes the baseline.
- **Done gate:** before a work item can move to **Done**, Ghostline requires an **after** photo. It is taken with a translucent "ghost" of the before photo, so the angle lines up.
- **Checks:** Ghostline then checks three things:
  1. **Same place?** Is this the same asset or location? Photo checks (capture time, GPS, image fingerprints) run first.
  2. **Fixed?** Is the problem gone? Claude vision finds the problem in the before photo, finds the same region in the after photo, and compares close-up crops of both.
  3. **Matches the comment?** Does the photo support the resolution comment?

The result is **Verified**, **Not fixed** or **Needs review**:
- **Verified:** the work item can close, and gets an evidence image and comment.
- **Not fixed:** Done is blocked, and the problem that is still visible is marked.
- **Needs review:** the work item goes to a reviewer queue. Reviewer decisions tune each project's pass bar.

A **retroactive audit** answers "how many of last quarter's Done tickets still show the problem, and which ones came back?"

Built for **Codegeist 2026**:
- **Category:** Apps for Specialized Industries.
- **Bonus:** Best app with Atlassian MCP (`rovo:mcp`), plus the Fix Auditor Rovo agent.

---

## Screenshots

![Ghostline: proof of fix for Jira](docs/media/gallery/00-cover.jpg)

| | |
|---|---|
| <img src="docs/media/gallery/01-before-photo-baseline.jpg" width="420" alt="The reporter's photo becomes the baseline, with the problem marked"><br>The reporter's photo becomes the baseline, with the problem marked | <img src="docs/media/gallery/02-capture-ghost-overlay.jpg" width="420" alt="Capture with a ghost of the before photo and an alignment meter"><br>Capture with a ghost of the before photo and an alignment meter |
| <img src="docs/media/gallery/03-verdict-not-fixed.jpg" width="420" alt="Not fixed: the crack is still there"><br>Not fixed: the crack is still there | <img src="docs/media/gallery/04-verdict-verified-dark.jpg" width="420" alt="Verified, in Jira dark mode"><br>Verified, in Jira dark mode |
| <img src="docs/media/gallery/05-done-gate-refusal.jpg" width="420" alt="The Done gate: Jira refuses Done until the photo shows the fix"><br>The Done gate: Jira refuses Done until the photo shows the fix | <img src="docs/media/gallery/06-audit-headline-photo-wall.jpg" width="420" alt="Retroactive audit: headline and photo wall"><br>Retroactive audit: headline and photo wall |
| <img src="docs/media/gallery/07-came-back-repair-history.jpg" width="420" alt="Came back: the repair history of the spot"><br>Came back: the repair history of the spot | <img src="docs/media/gallery/08-dashboard-gadget.jpg" width="420" alt="Dashboard gadget: the real fix rate"><br>Dashboard gadget: the real fix rate |
| <img src="docs/media/gallery/09-admin-get-started.jpg" width="420" alt="Get started: setup checklist and sample data"><br>Get started: setup checklist and sample data | |

All screens use Ghostline's sample data. The images and their captions are in [docs/media/gallery](docs/media/gallery/README.md); `node tools/gallery/compose.mjs` re-makes them.

---

## Try it

| | |
|---|---|
| **Install** | [Install Ghostline in Jira](https://developer.atlassian.com/console/install/48cba205-2753-4edb-90e6-8dad3a7321b4?signature=AYABeF5aloPCwxn6N6sWPCyYCCcAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBcI1oNJdrvRIPmEky71%2F8owAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDJm2HdOhk%2Flo6hVdFAIBEIA7tC3gxtOK3MIfdjS9BlRTw%2BfGDLFKf5NmTTZOW4aIxhE5UN%2FghFD05ZkVssIdgc65oQtFW0jkX32NQZ4AB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgE6L4vNoS88e62ve8u2Zy6mAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQM%2B2MCZEwoRFpqFzNqAgEQgDu90H0OwAWkqYfJGIqUZfFrII8YMnHyEUPCUp4kUDgJlnj%2BRUmCDAbRSdmMT921Ud5ZqikwIrID1i6hlQAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAbpdFj6HRvkjtS859SF%2FYPIAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAzCumwWmtNrSHo6My4CARCAO0XEQY%2Bcm5PDq4vLAExf%2BuNbgflDFWhlWq5wmTELPoFV73ZDvX3iOSKIciplG9ivieovtVEzOHWBTGQnAgAAAAAMAAAQAAAAAAAAAAAAAAAAABw0eqWSystKkbRLs6UvBtn%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADK2nuBNAiqFXKsY2FBYbOOZXQ3DCKzNCdsp%2FwNeUlJmWpCZDnGMsRXQ17HEnizEPXO5JtKWjOS%2FNnWvAK3qvklrQXs%3D&product=jira) (a Jira site admin installs it) |
| **Watch** | The demo video, under 5 minutes: `<YOUTUBE_LINK>` |
| **Try it in 5 minutes** | [docs/JUDGES.md](docs/JUDGES.md) starts with a fast path: load the sample data, verify one fix, watch Jira refuse Done. |
| **Sample data** | Audit page, then **Load sample data**. In the Sample data card, keep **Create a sample project** selected and select **Load sample data**. That creates a `GHST` project with 24 work items covering every scenario, and turns the Done gate on for `GHST`'s own workflow. The Getting started guide ends with **Move to Done** on a sample that isn't fixed, and shows Jira's refusal. **Reset live samples** puts used live samples back to their before photo (after photos, evidence images and verdicts removed, reopened if Done) so they can be tried again. |
| **Legal and support** | [Privacy Policy](docs/legal/PRIVACY.md) · [Terms of Use](docs/legal/TERMS.md) · [Ghostline support](https://github.com/luvudeshi/ghostline/issues) |

---

## What's in the app

| Surface | Forge module | What it does |
|---|---|---|
| **Issue panel** | `jira:issuePanel` | Shows the before photo with the reported problem marked. **Capture after photo** opens a live camera with the ghost overlay and an alignment meter (file upload as fallback; on an open sample work item, **Use the sample after photo** sits under the capture buttons in a **No phone at hand?** card). After the check you get the verdict, the three answers, **Wipe** and **Ghost** compare views, and the close-up crops Ghostline compared. When the spot was closed as fixed before, the panel lists every earlier visit in the technician's own words with how long each repair held, and **Open a root-cause work item** creates one linked work item for the cause (it asks first, and creates it as you). |
| **Status lozenge** | `jira:issueContext` | Verified / Not fixed / Needs review, on every work item. |
| **Done gate** | `jira:workflowValidator` | Blocks Done until the after photo passes, or a reviewer approves it. The `ghostline-exempt` label bypasses it in an emergency, but only when a project admin or Jira admin added it (never the person whose fix is being judged). |
| **JQL** | `jira:entityProperty` | `ghostlineStatus = fail` and so on, for filters and dashboards. |
| **Audit page** | `jira:globalPage` | Retroactive audit with a sentence headline, reported-vs-verified bars, a breakdown by person, a "came back" timeline, reused-photo clusters, a photo wall that quotes what each technician wrote under the photo, an evidence view that sets the claim against the photos, the review queue and calibration. |
| **Dashboard gadget** | `jira:dashboardGadget` | "Real fix rate" with the drop from reported to verified, and the after photos of the 3 worst Not fixed work items. Clicks deep-link into the audit. |
| **Admin page** | `jira:adminPage` | Setup checklist, API connection test, which projects the Done gate applies to, the pass bar (a drag ruler that shows what would pass), photo-check thresholds, model choice and usage. Right after install, **Apps → Manage apps → Ghostline → Get started** opens a welcome page with the setup checklist and one button (**Load sample data**) that opens the sample data loader and the Getting started guide (it reads **Take the tour** once sample data is loaded). |
| **Rovo agent "Fix Auditor"** | `rovo:agent` and `action` ×9 | Verify a fix, read the stored evidence, explain a verdict, run or read an audit, list the review queue, find recurrences, approve or reject a review (Confluence report publishing is off on this install). 15 questions to ask it, with the facts each answer must contain: [docs/ROVO_ACCEPTANCE.md](docs/ROVO_ACCEPTANCE.md). |
| **MCP server** | `rovo:mcp` | The same actions for Claude Code and other MCP clients. See [docs/BONUS_MCP.md](docs/BONUS_MCP.md). |
| **Teamwork Graph** | `graph:connector` | Publishes each verdict as evidence linked to its work item. See [docs/BONUS_TWG.md](docs/BONUS_TWG.md). |
| **Background jobs** | `trigger` and `consumer` | Baseline on create (backup for the panel), verify when a work item moves to Done without a passing verdict, audit jobs, recurrence sweep. |

Storage is split three ways:
- **Issue properties:** per-ticket state.
- **KVS:** settings and the photo index.
- **Forge SQL:** audit runs, evidence and reviewer decisions.

Vision runs on the Anthropic API: `claude-opus-5-5` for live checks and `claude-sonnet-5-5` for bulk audits. The key is an encrypted Forge variable, so judges need no key.

**Privacy:** Ghostline sends re-encoded before/after photos and close-up crops, relevant work-item text (summary, description and repair comment), model findings, and recent reviewer decisions and notes to the Anthropic API (api.anthropic.com) for repair verification. Recurrence checks can also send an earlier work item's after photo with the current before photo and relevant summary and baseline details. The latest version minimizes account IDs and raw GPS positions from new and rewritten work-item properties. See the [Privacy Policy](docs/legal/PRIVACY.md) for retention and optional integrations.

---

## Repo map

```
manifest.yml            Forge modules, scopes, egress
src/                    backend (Forge functions)
  pipeline/             photo IO, EXIF, hashes, forensics, Claude client, prompts, verdict, recurrence
  jobs/                 baseline / verify / audit consumers, verdict effects (comment, evidence card)
  resolvers/            Custom UI backends: panel, audit, gadget, admin, sample data, confluence
  validator/            Done gate
  rovo/                 Rovo / MCP actions
  graph/                Teamwork Graph connector
  store/                KVS + Forge SQL
static/                 Custom UI apps (Vite + React): panel, audit, gadget, admin
  shared/               design tokens + shared libs (synced into each app)
test/                   vitest unit + integration (fake Jira / Forge / SQL / Claude)
tools/                  local verifier, eval, sample photos, UI smoke harness
scripts/                seed-demo, manifest checks, commit helper
docs/                   PROJECT_BRIEF, ARCHITECTURE, INTERNAL_API, JUDGES, BONUS_*, design/
```

## Develop

```bash
npm ci
npm test                                   # vitest: unit + end-to-end against fake Jira/Forge/Claude
npm run lint:manifest                      # Ghostline manifest checks
npm run validate:manifest -- --strict-build  # Forge's own manifest validators, offline
npm run build:ui                           # build all 4 Custom UI apps
npm run smoke:ui                           # headless smoke test of every UI scenario (light/dark, 1280/375, axe)
```

Each UI runs on its own with mock data, so no Jira is needed:

```bash
npm --prefix static/panel run dev:mock    # ?scenario=empty|needs-baseline|baselined|verifying|pass|fail|uncertain|override_pass|copied|nokey|context|sample|sample-review|cameback|after-removed|already-queued  (&gate=off|unenforced|unknown, &unsure=allow, &crops=badbox, &ctx=1 for the issue-context view, sample: &case=live-01..08, cameback: &visits=4, &history=hidden|error|slow, &rootcause=open|closed|hidden|denied|error|warn|slow)
npm --prefix static/audit run dev:mock    # ?scenario=empty|running|done|review|fresh|fresh-loaded|fresh-audited  (fresh-audited: &project=KAN, &project=KAN&guide=open)
npm --prefix static/gadget run dev:mock   # ?scenario=demo|empty|auditing|audit-error|noconfig|error|slow  (&mode=edit)
npm --prefix static/admin run dev:mock    # ?scenario=default|getstarted|fresh|nokey|forbidden|slow|broken|sqldown|budget  (&module=getstarted)
```

## Deploy

```bash
git checkout main && git pull
npm ci && npm run build:ui && npm run validate:manifest -- --strict-build
npm run check:ui-fresh                    # fails if a Custom UI build is older than its sources
forge variables set --encrypt -e development ANTHROPIC_API_KEY <key>   # once
forge deploy -e development
forge install --upgrade -e development    # needed whenever scopes change
npm run live:check                        # end-to-end check on the live site, see tools/live-check/README.md
```

`main` is only updated when the full gate is green: tests, Forge manifest validation and every UI build. Any `main` commit is safe to deploy.

## Team workflow

Humans and coding agents coordinate through issues and PRs. **Read [AGENTS.md](AGENTS.md) first.** Deploy status and the run-of-show are in [docs/TEAM.md](docs/TEAM.md).

## Optional: Publish to Confluence

The **Publish to Confluence** code (`src/confluence/`) is in the repo but switched off. Confluence would have to be an optional second product, and that is hard to undo once the app is installed and changes how judges install it. Until it's enabled, the button is hidden and the `publish-audit-report` action returns a clear error.
