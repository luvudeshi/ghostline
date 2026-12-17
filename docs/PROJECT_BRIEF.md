# Ghostline: Project Brief (read this first)

This file is the shared context for every human and coding agent on the team. If something here conflicts with a chat message, this file and [AGENTS.md](../AGENTS.md) win until someone updates them in a PR. Last updated: Dec 17 2026.

---

## 1. The competition: Codegeist 2026 (Atlassian × Devpost)

- **Theme:** "Build with context. Ship with confidence."
- **Deadline:** **Tue Dec 22 2026, 12:00 PT**. Our internal freeze is **Dec 22, 09:00 PT**. Late submissions are impossible, and no edits are allowed after the deadline.
- **Judging:** Jan 5 – Feb 3 2027. Winners are announced around Feb 15 2027.
- **Category we enter:** **Apps for Specialized Industries**. The rules describe it as experts in healthcare, finance, manufacturing, automotive and other fields. Ours are facilities, fleet, field service, construction and manufacturing maintenance. Prizes are $15k / $8k / $5k.
- **Bonus prizes:** $1.5k each, 6 per bonus. **One submission can win at most one Grand Prize + one Bonus**, and Atlassian may move us to a different bonus.
  - **Primary target: Best app with Atlassian MCP.** We expose tools through the `rovo:mcp` module and ship an open-source `skill.md` that third-party agents can use.
  - **Secondary: Best Agents.** We use `rovo:agent` plus a reusable `rovo:skill` and `action` modules.
  - Teamwork Graph is a stretch goal only (#22). We skip the Marketplace bonus because a Marketplace submission blocks the installation link judges need. Working around that would require a second copy of the app.

### Hard requirements (failing any one disqualifies us)
1. Built on **Forge**, integrating at least one Atlassian product. We use Jira and Rovo.
2. **Installation link** for judges: production deploy → developer console → Distribution → Sharing. It must install and run on a judge's site **exactly as shown in the video**.
3. **Demo video under 5 minutes**, public on YouTube, showing the app working end to end. It must not include copyrighted music or third-party trademarks or material. **All photos must be our own originals.**
4. Text description, an explanation of how we meet the tech requirement, the category and bonus choice with bonus write-ups, and **detailed judge setup instructions** for every configuration step (`docs/JUDGES.md`).
5. The app must be new work created during the submission period (Oct 27 – Dec 22). It is.
6. Third-party APIs must be used within their terms. We call the Anthropic API with our own key.

### How judges score
Stage 1 is pass/fail on fitting the theme and using the APIs. Stage 2 has 5 criteria, equally weighted:
1. **Technological Implementation.** "genuine, working, non-trivial … not a shallow wrapper or a single hardcoded demo path". Ties are broken on this criterion first.
2. **Design.** A complete, coherent product, not a proof of concept.
3. **Potential Impact.** A specific, credible case for a real audience.
4. **Innovation.** A novel idea.
5. **Presentation.** The video shows the full flow end to end and is easy to follow.

What this means for us: the app must work on *any* photos a judge uploads, not only our demo set. It must degrade gracefully when something fails. It must look like a finished product. Every claim in the video must be reproducible from JUDGES.md.

---

## 2. The product

### Problem
In facilities, fleet, field service, construction and manufacturing, "Done" means "someone said it's fixed", and nobody checks. Repairs that never happened, rushed jobs and copy-pasted photos stay hidden until the problem comes back as a new ticket. Teams report a 95% resolution rate while a real share of those tickets aren't resolved. Jira can *require an attachment* (AttachPulse, ScriptRunner validators), but **nothing in Jira checks whether the photo shows the fix**.

Supporting numbers for the pitch. All are vendor-sourced, so say so.
- Field-service first-time-fix rate averages **77%** (top performers 88%, bottom 60%). Failed visits make up **25%** of service cost at the median and **44%** for bottom performers (Aquant 2026 benchmark, 161 organisations, ~30M service events).
- A missed first-time fix costs about **1.6 extra visits** (Aberdeen).
- One FM vendor case study (OxMaint, unverified) reported "1 in 8 contractor invoices" for incomplete, duplicate or never-done work, and callbacks falling from 29% to 7% once photo verification was enforced.
- Insurance fraud precedent: Verisk found one appraiser reused **170 duplicate photos** across claims worth over $1M.

### Competitive gap (researched Dec 17)
- **Inside the Atlassian Marketplace:** only "attachment must exist" validators, plus OCR and document AI apps. **No app compares before and after photos.**
- **Outside Atlassian:**
  - Facilio Photo Validator gives an advisory before/after "completion score".
  - OxMaint uses a model plus a GPS geofence.
  - Service Stream built an in-house system on AWS Bedrock.
  - Switchlabs sells a photo-fraud API.
- **None of them:** checks the photo against the technician's *resolution comment*, runs a *retroactive audit* of past closed tickets, gates the Jira workflow, or gives MCP and agent access.

### What Ghostline does
1. **Before:** when a work item opens, the reporter's photo becomes the baseline. Claude localizes the defect, using the ticket's own wording as the prompt (e.g. "oil leak under pump 3").
2. **After:** the Ghostline issue panel captures an after photo with a **translucent ghost of the before photo** overlaid, so the technician can match the angle. It also shows a live alignment score.
3. **Verify:**
   - **Deterministic forensics** run first and can't hallucinate:
     - EXIF capture time vs. ticket time;
     - a perceptual-hash (dHash) check for photos **reused** across tickets, or an "after" identical to the "before";
     - GPS distance.
   - **Then Claude vision answers three questions:**
     - **Same place?** Full-pair scene match.
     - **Fixed?** This uses our **localize → crop → compare** method. Find the defect region in both images, crop and zoom both, then judge on the crops. Frontier VLMs catch only ~41% of fine-grained changes when comparing whole images (DiffSpot, 2026). This method is our core technical answer to that.
     - **Matches the claim?** Does the evidence support the resolution comment?
4. **Verdict:**
   - **Pass:** verified lozenge, evidence comment, and an annotated side-by-side PNG. The Done transition is allowed.
   - **Fail:** the Done transition is **blocked by our workflow validator**, and a comment shows the remaining defect boxed on the image.
   - **Uncertain:** goes to a human **review queue**. Every reviewer decision is logged and **used to tune the system**: recent corrections become few-shot exemplars, and the per-project confidence threshold adapts.
5. **Retroactive audit:** point it at the last 6 months of closed tickets that have photos. It reports **what % of "Done" tickets still visibly show the problem**, which is the headline number. It also reports reused-photo clusters and **recurrences**, where a new ticket's before photo matches an older ticket's "fixed" after photo.
6. **Agents:** the same 6 actions power the Rovo **Fix Auditor** agent, a reusable `rovo:skill`, and a `rovo:mcp` server. So Claude Code or any MCP client can ask "audit FAC for the last 6 months" or "is FAC-12 really fixed?".

### Changes from the original idea, and why
| Change | Why |
|---|---|
| Name **Ghostline** | Memorable and our own (no third-party marks). The ghost overlay is the visual signature. |
| Localize → crop → compare instead of SAM segmentation | Hosted SAM would add a third external service and needs public image URLs, which Jira attachments aren't. Claude's boxes + crops are more robust in 5 days, and the crops are still shown as "highlighted defect". |
| Deterministic forensics layer | Makes the tech non-trivial and trustworthy. Catches fraud that models can't detect, like reused images. |
| Recurrence detection | Directly measures "the same broken thing comes back". Makes the audit headline stronger. |
| MCP + Rovo agent | Bonus-prize eligibility, and it fits the "context" theme. |

### Demo personas
Facilities manager (reporter / reviewer), technician or contractor (assignee), ops director (audit headline). Demo project: **FAC, Facilities Maintenance**.

---

## 3. Platform facts we verified (Dec 2026 Forge docs). Don't relearn these the hard way
- **Forge LLMs (`@forge/llm`) only handle text.** They can't take images. So vision calls go to `api.anthropic.com` via `permissions.external.fetch.backend`. That makes the app not "Runs on Atlassian", which isn't a 2026 criterion. The key is the Forge variable `ANTHROPIC_API_KEY`, set encrypted per environment.
- **Time limits:**
  - UI resolvers: **25s**.
  - Web triggers and actions (Rovo/MCP): **55s**.
  - Queue consumers and scheduled triggers: 55s by default, **up to 900s** with `timeoutSeconds`.
  - So all AI work runs in **queue consumers** (`@forge/events` `Queue`). Resolvers and actions only enqueue jobs and read results.
- **Payload limits:**
  - Browser `invoke` requests: **500 KB**; responses: 5 MB.
  - Queue event: 100 KB when the timeout is over 55s, so we send IDs only, never image bytes.
  - Function memory: up to 1024 MB (we set 1024).
- **Binary transfer:** browser `requestJira` has a history of corrupting binary uploads and downloads. Upload path: the browser downscales to a JPEG of 350 KB or less, sends base64 to a resolver, and the resolver POSTs the multipart attachment with `X-Atlassian-Token: no-check`. Display path: a resolver returns data URLs.
- **Workflow validator** (`jira:workflowValidator`):
  - It's a **Preview** module. Its function receives only `{issue:{id,key}, transition:{from,to}, context, user}` and returns `{result, errorMessage}`.
  - The timeout is undocumented, so we treat it as 25s and **only read the issue property** inside it.
  - `projectTypes: [company-managed, team-managed]`.
  - Admins add it in the new workflow editor: select the transition → Rules → Add → "Validate details" → Ghostline proof-of-fix → Publish.
- **Issue properties:** the `ghostline` property is indexed via `jira:entityProperty`, so JQL like `ghostlineStatus = uncertain` works.
- **Issue context:** `jira:issueContext` with `dynamicProperties` renders the status lozenge.
- **Custom UI iframe** allows `camera`, so `getUserMedia` should work. Test it in #8. The fallback is `<input type=file accept=image/* capture=environment>`.
- **Content security:** use `unsafe-eval`, not `wasm-unsafe-eval`, if WASM is ever needed. We avoid WASM.
- **Triggers:** `avi:jira:created:issue`, `avi:jira:created:attachment`, `avi:jira:updated:issue`. **Events can lag up to 3 minutes**, so the panel is the primary path and triggers are the backup.
- **Storage:** issue properties hold per-issue state; **KVS** (`@forge/kvs`) holds the hash index, job status and settings; **Forge SQL** (`@forge/sql`, module `sql`) holds audit runs, audit items and review decisions. SQL SELECTs time out after 5s, so paginate.
- **Rovo:**
  - The `action` module key is `action`. There's no `rovo:action` key.
  - `rovo:agent` lists actions and `skills`.
  - `rovo:skill` (Preview) points at a dir with a `SKILL.md` (Agent Skills spec; dir name must equal the `name` in frontmatter).
  - `rovo:mcp` (Preview, CLI ≥13.3, max 1 per app, up to 50 tools) exposes actions at `https://mcp.atlassian.com/forge/<appId-uuid>`.
  - A **site admin must enable the tools**: Admin → Apps → Sites → site → Connected apps → Ghostline → Tools.
  - The `app.rovo` metadata block is required for rovo:skill/mcp deploys from Jan 5 2027, so it's already in the manifest.
- **Install link gotchas:**
  - Regenerating the link kills the old one.
  - Apps submitted to the Marketplace can't use install links.
  - A Dec 15 community thread reports "Choose a site: No options" for some installers. Test on a second site early (#8).
- **Codegeist free dev site:** `forge site provision` gives a 90-day site with Jira, JSM, Rovo Enterprise and Studio. You can have only one at a time. `forge install --demo-site` installs to it.

---

## 4. Architecture
```
Browser (Custom UI)                 Forge backend                                  External
┌──────────────────────┐  invoke   ┌──────────────────────────────┐
│ Issue panel          │─────────▶ │ panel resolver (≤25s)        │── enqueue ──┐
│  ghost capture       │           └──────────────────────────────┘             │
│  verdict / evidence  │                                                        ▼
└──────────────────────┘           ┌──────────────────────────────┐   ┌──────────────────┐
┌──────────────────────┐  invoke   │ audit resolver               │   │ Queues (≤900s)   │
│ Audit page           │─────────▶ │  audit/review/calibration    │──▶│ baseline-job     │── Claude vision ──▶ api.anthropic.com
│  headline, queue     │           └──────────────────────────────┘   │ verify-job       │
└──────────────────────┘           ┌──────────────────────────────┐   │ audit-job        │
Jira events ──────────────────────▶│ triggers (created/updated)   │──▶└────────┬─────────┘
Workflow "Done" ──────────────────▶│ done-gate validator (reads)  │            │ writes
Rovo agent / MCP clients ─────────▶│ rovo actions (≤55s)          │            ▼
                                   └──────────────────────────────┘   issue property `ghostline`,
                                                                      comments, evidence PNG, labels,
                                                                      KVS hash index, Forge SQL
```
Function-level interfaces are in [docs/INTERNAL_API.md](INTERNAL_API.md). Shared data shapes are in [src/contracts.js](../src/contracts.js).

## 5. Demo script outline (the video must show all of this live)
1. **Hook (20s):** "95% resolved. But how many are actually fixed?" Show the audit headline.
2. **Fail path:** the technician drags FAC-x to Done → **blocked** by Ghostline. They open the panel, capture with the ghost overlay, and upload a photo where the leak is still visible → **FAIL** comment with the defect boxed.
3. **Pass path:** a real fix → PASS → verified lozenge + evidence → closes.
4. **Fraud:** a reused photo is caught by the hash, with no AI needed.
5. **Uncertain path:** goes to the review queue. The reviewer approves, the calibration stats update, and the gate allows Done.
6. **Retroactive audit:** run on 6 months of FAC history. Headline %, recurrence chains, worst offenders.
7. **MCP:** in Claude Code, "audit FAC and tell me which vendor has the worst real fix rate". The Rovo Fix Auditor agent does the same in Jira.
8. **Close:** who it's for, the impact, and the fact that it's on any Jira project in 5 minutes.

## 6. Timeline
| Day | Luv-agent | Teammate-agent | Humans |
|---|---|---|---|
| Wed Dec 17 | Scaffold ✔, pipeline libs, Claude client, jobs, panel UI | Site, `forge register`, first deploy (#1) | API key (#2), photo shoot starts (#3) |
| Thu Dec 18 | Verdict effects, validator, panel polish | Risk spikes (#8), FAC project + validator (#9) | Finish photos |
| Fri Dec 19 | Review queue + calibration, Rovo actions + skills | Seed script (#14) | n/a |
| Sat Dec 20 | Audit + recurrence + dashboard, design polish | Rovo/MCP E2E (#15), prod deploy + link + fresh-site rehearsal (#17), JUDGES.md (#18) | n/a |
| Sun Dec 21 | Devpost/video/bonus docs (#19), bug bash | Bug bash on prod | Record + upload video (#20) |
| Mon Dec 22 | Fixes only | Fixes only | **Submit by 09:00 PT (#21)** |

## 7. Decision log
- Dec 17: chose the Specialized Industries category, the name Ghostline, and the Anthropic API for vision (Forge LLM is text-only). Default models: `claude-opus-5-5` (live), `claude-sonnet-5-5` (audit), overridable with Forge variables `GHOSTLINE_MODEL_LIVE` / `GHOSTLINE_MODEL_AUDIT`. Primary bonus is MCP. No Marketplace listing. TWG is stretch only.
- Dec 17: audit can be published as a Confluence "Fix Quality Report" page (REST v2 as the user; scopes `read:space:confluence`, `read:page:confluence`, `write:page:confluence`; UI button + `publish-audit-report` action). Calling Confluence from this Jira app needs Confluence connected as an *optional* product: `app.compatibility: {jira: {required: true}, confluence: {required: false}}` (teammate-owned `app.*`, not yet added) and a site admin connecting Ghostline to Confluence; until then the feature returns a clear `{error}`.
- Add new decisions here in PRs, with a date.
