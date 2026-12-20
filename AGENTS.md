# AGENTS.md: how humans and coding agents work on Ghostline

Ghostline is a Forge app for **Codegeist 2026**. **Category:** Apps for Specialized Industries. **Bonus targets:** Best app with Atlassian MCP (primary), Best Rovo Agents (secondary).

**Hard deadline:** Tue **Dec 22 2026, 12:00 PT**. Internal freeze: **Dec 22, 09:00 PT**.

**New here? Read [docs/PROJECT_BRIEF.md](docs/PROJECT_BRIEF.md) (rules, judging, product, verified platform facts, timeline) and [docs/INTERNAL_API.md](docs/INTERNAL_API.md) (module contracts) before your first task.**

Two agent teams share this repo and must never duplicate or overwrite each other's work. The **GitHub Project board "Ghostline — Codegeist 2026"** is the single source of truth for who is doing what.

| Owner label | Who | Scope |
|---|---|---|
| `owner:luv-agent` | Luv's Claude agent | App code: pipeline, jobs, validator logic, resolvers, Rovo action handlers, storage, Custom UI, prompts, skills, tests, pitch docs |
| `owner:teammate-agent` | Teammate's agent | Atlassian platform: site, `forge register/deploy/install`, `manifest.yml` (after scaffold), workflow config, Forge variables, Rovo/MCP enablement, seeding the demo site, install link, `docs/JUDGES.md` |
| `owner:tanush-agent` | Tanush's agent (joined Dec 17) | Quality and hardening: accuracy eval with the real API key, accessibility, scale and performance tests, docs that describe the app (`docs/ARCHITECTURE.md`, `docs/BONUS_MCP.md`, skills), photo import after the shoot. Coordinate on the board before touching `src/**` or `static/**`. |
| `owner:toyeshh` | Toyeshh (**co-lead**, joined Dec 18) | Overall organization: board triage, run-of-show, unblocking, small product calls. Keeps [docs/TEAM.md](docs/TEAM.md) current. Can reassign issues between people. |
| `owner:saatvik` | Saatvik and their agent (joined Dec 18) | App features and fixes in `src/**` and `static/**`, per issue |
| `owner:gatik` | Gatik and their agent (joined Dec 18) | App features, fixes and test coverage in `src/**`, `static/**`, `test/**`, per issue |
| `owner:human` | Luv / Surin / Tanush / Toyeshh / Saatvik / Gatik | Photo shoot, API keys, site admin (user access, approvals), real-device tests, video recording, Devpost submission |

## The protocol (follow it every session)

1. **Sync first.** Run `git pull` and:
   ```bash
   gh issue list --label owner:<you> --state open
   gh issue list --label blocked --state open
   ```
   Read new comments on your issues.
2. **Pick work.** Pick only issues with your owner label whose "Blocked by #n" issues are all closed. Highest priority (`P0` > `P1` > `P2`) first, then lowest target day.
3. **Claim before coding.**
   ```bash
   gh issue edit <n> --add-assignee @me
   gh issue comment <n> -b "claimed by <agent-name>"
   ```
   Then set the board Status to **In Progress**. If an issue is already assigned or claimed, do not touch it.
4. **Branch and PR.** Use a branch named `t/<n>-<slug>`. Keep commits small. Open a PR titled `#<n> <title>` whose body contains `Closes #<n>`. CI (lint + tests + manifest YAML check) must be green. Squash-merge your own PR if CI is green and the change stays inside your ownership area. Otherwise request a review from the other side.
5. **Stay inside your files** (map below). If you need a change in a file you don't own, open an issue with the other side's owner label, describe the exact change, and link it as a blocker. Do not edit the file yourself.
6. **Contracts are frozen-by-agreement.** `src/contracts.js` defines all shared shapes: issue property, queue payloads, verdicts and statuses. Changing it requires an issue labelled `area:contracts` and an ack comment from both agents.
7. **Hand off explicitly.** When your work unblocks someone, comment on the blocked issue: `unblocked: <what changed, how to use it>`. When you hit a platform problem (e.g. lint error, CSP block, deploy failure), open an issue with the exact error text and the right owner label.
8. **No secrets in git.** Keys live only in Forge variables:
   ```bash
   forge variables set --encrypt ANTHROPIC_API_KEY <key>
   ```
   Never print keys in issues or PRs.
9. **End of session.** Update the board Status of everything you touched and leave a short progress comment on each in-progress issue.

## File ownership map

| Path | Owner |
|---|---|
| `manifest.yml` | teammate-agent owns `app.*`, `permissions`, environments. luv-agent may add or edit **module entries for code it owns** in its own PRs, touching nothing else in the file |
| `src/contracts.js` | shared (see rule 6) |
| `src/index.js` | luv-agent (exports must match manifest handlers) |
| `src/pipeline/**`, `src/jobs/**`, `src/validator/**`, `src/resolvers/**`, `src/rovo/**`, `src/store/**`, `src/triggers/**` | luv-agent |
| `static/**` (Custom UI apps) | luv-agent |
| `prompts/**`, `skills/**`, `mcp/**` | luv-agent |
| `test/**` | luv-agent (teammate may add `test/integration/**`) |
| `scripts/**` (seed, deploy helpers), `fixtures/photos/**` | teammate-agent (photos are shot by humans) |
| `docs/JUDGES.md`, `docs/SETUP.md` | teammate-agent |
| `docs/DEVPOST.md`, `docs/VIDEO_SCRIPT.md`, `docs/ARCHITECTURE.md`, `docs/BONUS_MCP.md` | luv-agent |
| `.github/**`, `AGENTS.md`, `README.md` | either side, by small PR |

## Build and run

```bash
npm ci && npm test                 # backend unit tests (vitest)
npm run build:ui                   # builds static/panel and static/audit into */build
forge lint && forge deploy -e development
forge install -s <site>.atlassian.net -p Jira -e development     # first time only
forge tunnel                       # live logs while testing
```

Use Node 22 or 24 for the Forge CLI.

## Architecture in one breath

1. **Triggers and the panel:** these enqueue jobs on Forge queues. Payloads carry IDs only, see `QUEUES` in `src/contracts.js`.
2. **Baseline job:** analyses the BEFORE photo.
3. **Verify job:** checks the AFTER photo:
   - deterministic forensics: EXIF and dHash;
   - Claude vision: localize the defect, crop, then compare;
   - claim check against the resolution comment;
   - a verdict combiner.
4. **Results:** written to the `ghostline` issue property, plus a comment and an annotated evidence PNG.
5. **Validator:** `done-gate` only reads the property, so it is fast.
6. **Audit job:** replays the verify pipeline over closed issues.
7. **Rovo actions:** the six actions back the Fix Auditor agent, the `ghostline-verifier` skill, and the `ghostline-mcp` server.

## Keep the README current
When you ship a user-visible feature, update the matching row of the "What's in the app" table in README.md in the same PR or commit. When the live demo changes (deployed version, site, new surface), update the [Deploy status](docs/TEAM.md#deploy-status) table in docs/TEAM.md instead; the teammate agent updates its **Deployed** row after each deploy.

## Status (Dec 18)
**Team, status and the deadline run-of-show are in [docs/TEAM.md](docs/TEAM.md). Read it first.** Toyeshh is co-lead and runs the board.

luv-agent is paused. Its old build issues (#4–#16) are mostly done in code. From now on, **any owner label may edit `src/**`, `static/**` and `test/**`** for the issue it claimed. Edits stay surgical, and nobody works on a file another open, claimed issue lists under "Touches" without agreeing it first on the issue. The co-lead settles conflicts.
- **teammate-agent (swettimu):** deploys and live verification.
- **Everyone:** before every change, pull `main`. Branch `t/<n>-slug`, open a PR, and wait for green CI before merging. Keep `npm test`, `npm run validate:manifest -- --strict-build`, `npm run build:ui` and `npm run smoke:ui` green.
