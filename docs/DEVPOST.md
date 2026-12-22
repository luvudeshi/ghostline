# Devpost submission text (draft)

<!--
Before submitting (issue #19). Paste each section into the matching Devpost field, then check:
- [x] Video link: the public YouTube link of the final video.
- [x] Install link: the production link, the same one as in README.md and JUDGES.md.
- [x] Test count: 2,762, from `npm test` on `main` at `b749389`. Run it again if code merges before submission.
- [x] Audit numbers: from the fresh-site run on production (#65): 6 verified, 9 not fixed, 1 for review, of 16.
      They are one run's verdicts, and the text says so. Drop that bullet if a later run disagrees badly.
- [x] Gate refusal: recorded on production 3.2.0 on a fresh site (#65) and by the live check on the dev site (#85).
- [ ] Re-check every number against the live site and the final `main`.
- [ ] Keep site URLs, account names and emails out of the public text.
-->

**Project name:** Ghostline

**Tagline:** Proof of fix for Jira. "Done" should mean fixed, not "someone said it's fixed."

**Category:** Apps for Specialized Industries (facilities, fleet, field service, construction and manufacturing maintenance).

**Bonus prize:** Best app with Atlassian MCP (primary). Best Rovo Agents is our second choice. The bonus write-up is in [BONUS_MCP.md](https://github.com/luvudeshi/ghostline/blob/main/docs/BONUS_MCP.md).

**Links:**
- Demo video: https://youtu.be/eLGnYLJySmU
- Installation link: https://developer.atlassian.com/console/install/48cba205-2753-4edb-90e6-8dad3a7321b4?signature=AYABeF5aloPCwxn6N6sWPCyYCCcAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBcI1oNJdrvRIPmEky71%2F8owAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDJm2HdOhk%2Flo6hVdFAIBEIA7tC3gxtOK3MIfdjS9BlRTw%2BfGDLFKf5NmTTZOW4aIxhE5UN%2FghFD05ZkVssIdgc65oQtFW0jkX32NQZ4AB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgE6L4vNoS88e62ve8u2Zy6mAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQM%2B2MCZEwoRFpqFzNqAgEQgDu90H0OwAWkqYfJGIqUZfFrII8YMnHyEUPCUp4kUDgJlnj%2BRUmCDAbRSdmMT921Ud5ZqikwIrID1i6hlQAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAbpdFj6HRvkjtS859SF%2FYPIAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAzCumwWmtNrSHo6My4CARCAO0XEQY%2Bcm5PDq4vLAExf%2BuNbgflDFWhlWq5wmTELPoFV73ZDvX3iOSKIciplG9ivieovtVEzOHWBTGQnAgAAAAAMAAAQAAAAAAAAAAAAAAAAABw0eqWSystKkbRLs6UvBtn%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADK2nuBNAiqFXKsY2FBYbOOZXQ3DCKzNCdsp%2FwNeUlJmWpCZDnGMsRXQ17HEnizEPXO5JtKWjOS%2FNnWvAK3qvklrQXs%3D&product=jira) (judge setup: [JUDGES.md](https://github.com/luvudeshi/ghostline/blob/main/docs/JUDGES.md))
- Source code: https://github.com/luvudeshi/ghostline
- Image gallery: upload [`docs/media/gallery/`](https://github.com/luvudeshi/ghostline/blob/main/docs/media/gallery/README.md) in order (`00-cover.jpg` is the thumbnail); the captions to paste are in that README.

![Ghostline cover](https://raw.githubusercontent.com/luvudeshi/ghostline/main/docs/media/gallery/00-cover.jpg)

---

## Inspiration

Ghostline keeps a Jira work item out of Done until an after photo proves the repair. In maintenance work, a ticket moves to Done when someone says the job is finished. Nobody checks. A leak that was never fixed, a crack that was painted over, or an after photo copied from another job all look the same in Jira as a real repair. The problem only shows up weeks later, when the same fault comes back as a new ticket.

The cost is real. These figures come from industry vendors, so treat them as indicative:
- The average field-service first-time-fix rate is **77%**, and failed visits make up about **25% of service cost** at the median (Aquant 2026 benchmark, 161 organisations, about 30 million service events).
- A missed first-time fix costs about **1.6 extra visits** (Aberdeen). Ghostline's audit uses the same figure for its estimated repeat visits.

Jira can already require an attachment before Done. It cannot tell whether the attached photo shows the repair. On the Atlassian Marketplace we found only "attachment must exist" validators, and none that compares the before and after photos. We wanted the Done transition to depend on evidence: the reporter's photo of the problem, the technician's photo of the fix, and a check that the two show the same place with the problem gone.

Ghostline's audit measures how many of your own Done tickets still show the problem, so the impact number is yours, not ours.

## What it does

Ghostline is a Forge app for Jira. It turns the reporter's photo into a baseline and checks the technician's after photo against it before a work item can close.

1. **Baseline.** When a work item is reported with a photo, Ghostline asks Claude to find the problem the ticket describes ("water stain next to the light fitting") and marks it on the photo.
2. **Capture with a ghost.** In the Ghostline issue panel, the technician opens the camera. The before photo is laid over the live view as a translucent "ghost" with an alignment meter, so the after photo is taken from the same angle. File upload is the fallback.
3. **Photo checks first.** Before any model call, fixed rules check the photos: image fingerprints (a 64-bit difference hash) catch an after photo that is the same as the before photo or reused from another work item, capture time catches a photo taken before the ticket existed, and GPS flags an after photo taken far from the before photo. A hard flag (a reused or identical photo, or one taken too early) fails the check without calling the model.
4. **Three questions.** Claude vision then answers: **Same place?** **Fixed?** **Matches the comment?** For "Fixed?", Ghostline does not compare two whole photos. It finds the problem in the before photo, finds the same region in the after photo, crops and enlarges both, and compares the close-ups.
5. **Verdict.** The result is **Verified**, **Not fixed** or **Needs review**. Verified work items get an evidence comment and an annotated side-by-side image. Not fixed work items have the remaining problem marked. Needs review goes to a review queue.
6. **Done gate.** A Jira workflow validator blocks the Done transition until the check passes or a reviewer approves. The `ghostline-exempt` label is an emergency bypass, ignored when the person whose fix is being judged added it.
7. **Review and calibration.** Reviewers need Administer Projects and approve or reject in the Ghostline Audit page. The assignee and whoever took the after photo can't review their own fix; a Jira admin is the only exception, and only on the Audit page, never through Rovo or MCP. Each project's pass bar moves with how often reviewers agree with the model, and recent reviewer corrections are given to the model as examples.
8. **Retroactive audit.** The Audit page checks past Done work items that have photos and answers "how many of last quarter's Done tickets still show the problem?" It shows a one-sentence headline, reported-vs-verified bars, a breakdown by person, a photo wall that quotes what each technician wrote, reused-photo clusters and a "came back" timeline. Audits never comment on, relabel or attach anything to the closed work items they check.
9. **Came back.** When a new before photo matches an earlier work item's "fixed" after photo, Ghostline links them. The panel lists every earlier visit to that spot in the technician's own words with how long each repair held, and offers to open one linked root-cause work item.
10. **Everywhere else in Jira.** A status lozenge on every work item, a JQL field (`ghostlineStatus = fail`), a "real fix rate" dashboard gadget, an admin page with a setup checklist and a drag ruler for the pass bar, and a one-click sample data set (a `GHST` project with 24 work items covering every scenario).
11. **Agents.** The same nine actions power a Rovo agent, **Fix Auditor**, and an Atlassian MCP server (`rovo:mcp`). Claude Code or any MCP client can ask "audit GHST and tell me which contractor has the worst real fix rate" or "is GHST-8 really fixed?", with the user's own Jira permissions.

## How we built it

![How Ghostline works](https://raw.githubusercontent.com/luvudeshi/ghostline/main/docs/media/architecture.png)

- **Forge, Jira and Rovo.** Modules: `jira:issuePanel`, `jira:issueContext`, `jira:workflowValidator`, `jira:entityProperty`, `jira:globalPage`, `jira:dashboardGadget`, `jira:adminPage`, `rovo:agent`, `rovo:skill`, `rovo:mcp`, nine `action` modules, `graph:connector`, triggers, a scheduled trigger and three queue consumers. Backend on the Node.js 24 runtime.
- **Four Custom UI apps** (React and Vite): the issue panel, the audit page, the dashboard gadget and the admin page. Each one runs on its own against mock data, so the UI can be developed and tested without Jira.
- **Vision on the Anthropic API.** Forge's built-in LLMs take text only, so photos go to `api.anthropic.com`, the app's only external host. `claude-opus-5-5` runs live checks and `claude-sonnet-5-5` runs bulk audits. Every call uses structured output, and the API key is an encrypted Forge variable that never reaches the browser.
- **Within Forge's time limits.** UI resolvers have 25 seconds and Rovo/MCP actions 55 seconds, so they only read state and enqueue work. All model calls run in Forge queue consumers (up to 900 seconds), and queue events carry IDs, never image bytes. The workflow validator reads the stored result and its seal and makes no model call.
- **Storage.** Per-ticket state in an indexed issue property (which also powers JQL), the photo fingerprint index and settings in Forge KVS, and audit runs, evidence and reviewer decisions in Forge SQL. Because anyone with Edit Issues can write an issue property, the Done gate also checks a seal in KVS that only the app can write.
- **Image work in pure JavaScript** (jimp and exifr): orientation, resizing, crops, fingerprints, EXIF time and GPS, and the annotated evidence image. No native modules.
- **Teamwork Graph.** Once an admin connects it, each Verified, Not fixed or reviewed work item is published as a document linked to that work item, so Rovo Search and Chat can see the evidence.
- **Testing.** Vitest unit and end-to-end tests run against fake Jira, Forge, SQL and Claude (2,762 tests on the final `main`). A headless Playwright and axe harness loads every UI scenario in light and dark mode at 1280 and 375 pixels wide. A post-deploy live check creates throwaway work items on the real site and checks the baseline, the verdict, the evidence and the Done gate. `main` only moves when the full gate is green.
- **Design.** A shared design system ("Blueline", from draftsmen's non-photo-blue pencil) and, for the final build, a "Blueprint" look across all four apps: a deep blueprint header band with a cyan grid, colored section stripes and colored stat tiles. Verdicts are never color alone: each has its own shape, glyph and word.

## Challenges we ran into

- **Vision models miss small changes.** A crack or a drip often fills a few percent of the frame, and comparing two whole photos misses it. Localize, crop and compare was our answer, and the close-ups double as the evidence a person sees.
- **Getting photos in and out of a Custom UI iframe.** Binary uploads through the browser bridge were unreliable and requests are capped at 500 KB. The panel downscales each capture until its base64 is 350 KB or less, and a backend resolver posts the attachment.
- **A validator with almost no time and no context.** The Done gate gets the work item key and the transition, with an undocumented timeout. All the slow work happens earlier, and the gate only reads a stored, sealed result.
- **Being honest about uncertainty.** A dark, blurred or rotated after photo should not pass or fail on a guess. Those cases go to Needs review, and if the vision service is down the photo checks still run and a person decides.
- **Knowing what a photo can't prove.** Ghostline is built for defects a photo can show. For other work, a project can leave the gate off or use the exempt label.
- **Agents that read user-written text.** Work item titles and comments end up in agent answers. Rovo and MCP results mark those fields as untrusted and strip control characters from them, so a title can't act as an instruction to the agent.
- **Wording that does not accuse.** A matching fingerprint shows two photos match, not why. In live Rovo testing, the agent's first answers said more than the evidence showed. We changed the agent's instructions so it explains what the photos show and never guesses what the technician did.

## Accomplishments that we're proud of

- The full loop works inside Jira: capture with the ghost overlay, verdict, evidence comment, and a Done gate that blocks the transition until the check passes.
- It holds up on a site that has never seen it. We installed the production build on a brand-new Jira site from the install link, following only the judges' guide. About 6 minutes after the install, the sample crack had come back **Not fixed** at 90% and Jira had refused Done with Ghostline's message. The 24 sample work items loaded in under 2 minutes.
- On that site the audit judged the 16 closed samples in about 90 seconds: 9 still showed the problem, 6 were verified and 1 went to a reviewer. Those are one run's verdicts from a model reading the photos. The sample set is designed for 7 not fixed, 7 verified and 2 for review, so expect a run to differ by a work item or two.
- The retroactive audit turns closed tickets into one sentence a manager can act on, with the photos to back it.
- The Fix Auditor agent has an [acceptance pack](https://github.com/luvudeshi/ghostline/blob/main/docs/ROVO_ACCEPTANCE.md) of 15 questions a judge might ask on the GHST sample project, each with the facts its answer must contain and the wording it must not use. Every test run puts all 15 to the real Rovo actions over the sample data and checks those facts. An [early live run](https://github.com/luvudeshi/ghostline/blob/main/docs/rovo-transcripts.md) of its four conversation starters (development 4.3.0, [#59](https://github.com/luvudeshi/ghostline/issues/59)) answered from the stored audit and evidence, and showed two wording problems that we then fixed ([#306](https://github.com/luvudeshi/ghostline/issues/306), [#307](https://github.com/luvudeshi/ghostline/issues/307)).
- An independent MCP client (TypeScript MCP SDK 2.6.0) connected through Atlassian's remote MCP server with OAuth, listed all nine Ghostline tools, and got the stored GHST audit report and the GHST-8 verdict explanation back.
- A judge can see every scenario on a fresh install: **Load sample data** creates 24 work items (16 closed for the audit, 8 open to try live), and **Reset live samples** puts the used open samples back to their before photo so they can be tried again.

## What we learned

- Deterministic checks belong in front of the model. They are free, repeatable and catch the cases a model can't, like a reused photo.
- In Forge, the time limits shape the architecture: queues for the slow work, and resolvers, actions and validators that only read and enqueue.
- One set of actions can serve three surfaces (the panel's backend, a Rovo agent and an MCP server) if each action returns small, plain JSON with a human summary.
- An agent's wording matters as much as its answer. "The after photo matches the before photo's fingerprint" is accurate. "Nobody went back" is not.

## What's next for Ghostline

- Real customer photos at scale, and an accuracy report per defect type.
- Work a photo can't show, such as an electrical fault or a noise. Today a project can leave the gate off or use the exempt label. Next, when the before photo doesn't show the problem, the check goes to a reviewer instead of passing on its own.
- Publish audits to Confluence as a "Fix quality report" page (the code is in the repo, switched off because Confluence would have to be a second product on the install).
- Field-service apps beyond Jira: the MCP server already lets other systems, such as invoicing or a maintenance system, ask "was this really fixed?" before they pay or close.
- Marketplace listing after judging.

## Built with

Atlassian Forge, Jira, Rovo (agent, skill and actions), Atlassian MCP (`rovo:mcp`), Teamwork Graph (`graph:connector`), Forge Custom UI, Forge KVS, Forge SQL, Forge queues (`@forge/events`), Node.js, React, Vite, Anthropic Claude API (Claude vision), jimp, exifr, Vitest, Playwright, axe-core.

---

## Bonus: Best app with Atlassian MCP

Short version for the Devpost bonus field (the full write-up, with setup steps and example prompts, is in [BONUS_MCP.md](https://github.com/luvudeshi/ghostline/blob/main/docs/BONUS_MCP.md)):

Ghostline exposes its proof-of-fix checks as tools through one `rovo:mcp` module. The same nine Forge actions power the in-Jira Rovo agent, so there is one implementation behind three surfaces. An MCP client such as Claude Code can verify a fix, read the stored evidence, explain a verdict, run or read a retroactive audit, list the review queue, find a fault that came back with its repair history, and record a reviewer's decision. Eight tools are active on a Jira-only install; Confluence publishing returns a clear error.

Every tool checks access as the calling user, returns compact JSON with a short human summary and no image bytes, and lists which fields hold text written by Jira users. Separation of duties is enforced by the server, not the agent: a person can't approve their own fix. The repo ships an MIT-licensed [`SKILL.md`](https://github.com/luvudeshi/ghostline/blob/main/mcp/SKILL.md) that teaches any agent which tool to call and how to read the results, and a Claude Code command ([`fix-audit-followup`](https://github.com/luvudeshi/ghostline/blob/main/mcp/commands/fix-audit-followup.md)) that combines Ghostline's MCP server with Atlassian's Rovo MCP server to open one re-inspection work item per failed fix.

Live proof on the development site: OAuth and `tools/list` returned all nine actions, `get-audit-report` returned the stored GHST audit, and `explain-verdict` returned `fail` for GHST-8 with its reasons. The tools answer from real data stored in Jira and Forge, not from fixtures.

**Rovo (second choice):** the **Fix Auditor** agent is a skeptical QA lead. It never calls a fix verified without a passing or approved result, it cites keys, verdicts and reasons, and it separates audit results the photos can't settle from the live review queue. A reusable `rovo:skill` (`ghostline-verifier`) lets any other Rovo agent on the site use the same workflows.
