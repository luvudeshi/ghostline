# Team, status and run-of-show

This is the one page for knowing **who is doing what, where we stand, and what happens when**, up to the deadline. The co-lead keeps it current. Read [AGENTS.md](../AGENTS.md) for the working protocol and [PROJECT_BRIEF.md](PROJECT_BRIEF.md) for the rules and judging.

**Hard deadline:** Tue **Dec 22 2026, 12:00 PT**. We submit by **09:00 PT** that morning.

## The one rule: work on what judges will notice

We have about 3 days. **Only work that a judge or the video will visibly notice counts.** Before you pick anything, ask: *will this show up on screen in the demo, or in a judge's first 5 minutes after installing?* If not, it waits.

- **Do first:** issues labelled **`demo-critical`**. Find them with `gh issue list -R luvudeshi/ghostline --label demo-critical`. They cover real photos, correct live verdicts with the API key, an install that works on a judge's site, a demo site that looks lived-in, the ghost overlay where judges will see it, the sample tour, the "came back" comparison, the technician's claim next to the photo, the repeat-visit headline, the Get started page, and Rovo/MCP that answers well.
- **Do later, only if your demo-critical work is merged:** internal hardening such as logs, caps, guards, scale tests and doc refreshes.
- **Don't:** refactor, rename, restyle working screens, or add features nobody will see. A small change that shows on camera beats a big one that doesn't.
- **Show it:** every demo-critical PR includes a screenshot or a short screen recording of the visible result.

## Who's who

| Person | GitHub | Role | Owner label | Status (Dec 18) |
|---|---|---|---|---|
| Luv | `luvudeshi` | Lead. Product calls, API key, Devpost, video | `owner:human` / `owner:luv-agent` | No Jira access on the demo site yet (#45) |
| Toyeshh | `toyeshhm` | **Co-lead: overall organization.** Runs the board, the plan and the run-of-show below; unblocks people; makes small calls so Luv doesn't have to | `owner:toyeshh` | On #61. Local gate green on `c3e9f7d`; Jira access requested on #45 |
| Surin | `swettimu` | Atlassian platform: site admin, deploys (with a Codex agent), JUDGES.md, Rovo/MCP enablement | `owner:teammate-agent` (agent), `owner:human` (Surin) | #45 and #46 first: everything live waits on them |
| Tanush | `tagrawal029` | Quality: accuracy eval, accessibility, scale, docs | `owner:tanush-agent` | On #39 |
| Saatvik | `Saatvik538` | Build: app features and fixes | `owner:saatvik` | Repo invite pending, so issues can't be assigned yet. Starts at #67 |
| Gatik | `gatik-g` | Build and QA: app features, fixes, test coverage | `owner:gatik` | Repo invite pending, so issues can't be assigned yet. Starts at #74 |

Luv's coding agent (`owner:luv-agent`) built most of the app and is now paused. Its old build issues (#4–#16) are mostly done in code. Toyeshh is verifying and closing them in #62.

## Where we stand (Dec 18)

**Done and on `main`** (every commit on `main` has passed the full gate: tests, manifest checks, all four UI builds):
- **Issue panel:** before photo with the problem marked, live camera capture with the ghost overlay, verdict, Wipe/Ghost/Side-by-side compare.
- **Done gate:** blocks Done until the after photo passes. Verified live on FAC-277.
- **Audit page, dashboard gadget and admin page.**
- **Rovo agent and MCP:** a Rovo agent with 8 actions, plus an MCP server.
- **Teamwork Graph connector.**
- **One-click sample data:** creates a `GHST` project with 24 cases.
- **Post-deploy live check:** `npm run live:check`.
- **Design:** Blueline v2 across all apps.
- **Deployed:** see [Deploy status](#deploy-status) below.

**New on Dec 18:** the tasks in #51–#88, split into the per-person queues below.

**Blocking the demo right now:**

| Blocker | Issue | Owner |
|---|---|---|
| Luv has no Jira access on the demo site | #45 | Surin |
| Toyeshh, Saatvik and Gatik have no Jira access on the demo site either | #45 | Surin |
| Saatvik and Gatik can't be assigned issues until they accept the repo invite | n/a | Saatvik, Gatik |
| No `ANTHROPIC_API_KEY` on the site, so every live verdict is "Needs review" | #46, #2 | Luv → Surin |
| Photos are generated, not real | #48, #3 | Surin + anyone with a phone |
| Final production deployment and fresh-site rehearsal pending | #17 | Surin |
| JUDGES.md covers only the Done gate | #18 | Surin |

## Deploy status

Moved here from the README so the README stays judge-facing. The teammate agent updates the **Deployed** row after each deploy.

| | |
|---|---|
| **Demo site** | A private Atlassian site (URL kept out of the public repo). Ask in [#28](https://github.com/luvudeshi/ghostline/issues/28) for an invite. Demo project `FAC`; the Done gate is on its company-managed workflow. |
| **Deployed** | Development: Ghostline `4.8.0` from [`1757f59`](https://github.com/luvudeshi/ghostline/commit/1757f59), Dec 21 21:46Z. Production: `3.2.0` from the same commit, Dec 21 22:18Z, tested on a fresh site ([#65](https://github.com/luvudeshi/ghostline/issues/65#issuecomment-7930551125)). Both carry #480 (panel pinned on new sample work items) and #477. Neither carries #471 (a reopened work item loses `ghostline-verified`): it merged after `1757f59` and waits for the next deploy. Both have the encrypted Anthropic variable, and real model calls work on both. Dev acceptance of #480 passed ([#28](https://github.com/luvudeshi/ghostline/issues/28#issuecomment-7928372162)). The dev GHST reload is pending ([#28](https://github.com/luvudeshi/ghostline/issues/28)). [Automatic deployment](https://github.com/luvudeshi/ghostline/actions/workflows/deploy-dev.yml) is paused pending Forge repository secrets. |
| **Production** | Ghostline `3.2.0` from [`1757f59`](https://github.com/luvudeshi/ghostline/commit/1757f59), the approved build for the video ([#21](https://github.com/luvudeshi/ghostline/issues/21#issuecomment-7928520606)). The judge install link in `docs/JUDGES.md` installs it. No further production release without the team's yes and a re-check of the recorded video. |
| **Board** | [Project board](https://github.com/users/luvudeshi/projects/3). Onboarding thread [#23](https://github.com/luvudeshi/ghostline/issues/23); [#28](https://github.com/luvudeshi/ghostline/issues/28) tracks the current deploy. |

## Queues (start at the top of yours)

| Person | Start here | Then, in order |
|---|---|---|
| Toyeshh (co-lead) — **UI first** | #61 onboarding (quick) | **UI:** #83 Get started page, #94 verdict reveal, #97 verifying wait, #95 app icons, #96 verdict comment, #98, #99, #100, #101. **Org (light):** #62 triage, #63 scorecard, #64 run-of-show, #65, #66 |
| Surin + agent | #45 Luv's Jira access, #46 API key | #17, #18, #34, #35, #51 auto-deploy, #58 judging-window plan, #52 demo site staging, #84 Rovo starters, #53, #54, #55, #56, #57, #59, #60, #83, #85, #36, #37, #15, #47, #48, #49 |
| Tanush + agent | #39 onboarding | #40 accuracy eval, #81, #78, #79, #80, #41, #42, #44, #43, #82 |
| Saatvik + agent | #67 onboarding | #68, #69, #70, #71, #72, #73 |
| Gatik + agent | #74 onboarding | #75, #76, #86, #77, #87, #88 |

Saatvik and Gatik: accept the GitHub repo invite first, so issues can be assigned to you.

## Run-of-show (all times PT)

| When | What must be true | Owner |
|---|---|---|
| **Fri Dec 18** | Everyone onboarded and running the app locally. Luv has Jira access. API key set on dev. Photo shoot done. | Toyeshh checks; owners per issue |
| **Sat Dec 19** | Real photos imported. Accuracy eval run with the real key. Most new tasks in review. First production deploy plus install link, tested on a second site. | Tanush, Surin |
| **Sun Dec 20, 18:00** | **Feature freeze.** Only bug fixes merge after this. JUDGES.md complete. Fresh-site rehearsal using only JUDGES.md. | Toyeshh calls the freeze |
| **Mon Dec 21** | Video recorded and uploaded (public YouTube, under 5 min). Devpost draft complete. Final production deploy. Install link re-tested. | Luv, Surin |
| **Tue Dec 22, 09:00** | **Submitted.** Three hours of buffer before 12:00. | Luv |

## Rules of the road

- **Before work:** claim the issue (assign yourself, comment `claimed`). Branch `t/<n>-slug`, open a PR to `main`, and get green CI before merging.
- **Before merging:** keep it green: `npm test`, `npm run validate:manifest -- --strict-build`, `npm run build:ui`, `npm run smoke:ui`.
- **When blocked:** add the `blocked` label and write who and what you're waiting on. The co-lead chases it.
- **Secrets:** never put a secret in git, an issue or a PR. The API key lives only in Forge variables.
- **Two people, one file:** if two tasks touch the same files, the co-lead decides the order.
