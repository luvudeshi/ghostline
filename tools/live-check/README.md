# Post-deploy live check

`tools/live-check/live-check.mjs` is an end-to-end check against the **real Jira site**. Run it after every `forge deploy`. It creates throwaway work items, attaches sample photos and waits for Ghostline to react. It then checks the gate, the evidence, and the JQL alias, and prints a compact PASS / WARN / FAIL table.

It only uses the public Jira REST API with your own API token. Forge resolvers (the panel, the audit page) aren't reachable over REST, so the tool never calls app internals.

## Usage

```bash
# credentials: same env vars as scripts/seed-demo.mjs (never commit or paste them)
export JIRA_SITE=https://<site>.atlassian.net
export JIRA_EMAIL=<your Atlassian account email>
export JIRA_API_TOKEN=<token from id.atlassian.com/manage-profile/security/api-tokens>
# optional: export ISSUE_TYPE=Task   (default Task)

npm run live:check -- --dry-run          # print the plan, no network, no env needed
npm run live:check                       # full run, automatic (about 3 to 8 minutes)
npm run live:check -- --audit            # also print the manual audit steps
npm run live:check -- --trigger panel    # you click "Verify fix" yourself; also tests the pass path of the gate
npm run live:check -- --cleanup          # delete this run's items at the end
```

You can also run it directly with `node tools/live-check/live-check.mjs [options]`.

| Option | Default | Meaning |
|---|---|---|
| `--dry-run` | off | Print the plan and the expected photo classification, with no network calls. |
| `--project <KEY>` | `GHST`, then `FAC` | Project to create the items in. The first project that exists is used. |
| `--trigger close\|panel` | `close` | How the verification starts. See below. |
| `--only pass\|fail` | both | Run only one of the two items. |
| `--pass-case <id>` / `--fail-case <id>` | `live-01` / `live-02` | Sample cases from `static/audit/public/sample/manifest.json`. |
| `--cleanup` | off | **Delete** the items this run created. Each item is re-checked first: it must carry the label `ghostline-livecheck` and have been created in this run. |
| `--audit` | off | Print the manual steps for the retroactive audit. |
| `--no-variant` | off | Upload the sample's exact pixels. On a repeat run, expect the reused-photo check to FAIL the pass item. |
| `--baseline-timeout <s>` | 180 | Wait limit for the baseline. Forge triggers can lag by about 3 minutes. |
| `--verdict-timeout <s>` | 300 | Wait limit for the verdict. |
| `--interval <s>` | 5 | Poll interval. |

Exit codes: `0` means no FAIL rows (WARN and SKIP are allowed), `1` means at least one FAIL, and `2` means a usage or env error.

## What it does

Two items run in parallel. The **pass** item uses case `live-01` (a repaired water stain). The **fail** item uses case `live-02` (a crack still visible).

| Row | Check |
|---|---|
| `1 project` | Confirms the credentials work and the project exists. Tries `--project`, else `GHST`, then `FAC`. |
| `2 create` | Creates the work item (label `ghostline-livecheck`, summary `[livecheck <run>] PASS: ...`) and unassigns it. Attaches `before-<case>-<run>.jpg`, with the EXIF capture time stamped as *now minus 4 min* using `stampCaptureTime` from `static/audit/src/lib/samplePlan.js`. |
| `3 baseline` | Polls the `ghostline` issue property until `baseline.before` is set, and reports the time taken. |
| `4 after photo` | Attaches `after-<case>-<run>.jpg` (EXIF time is *now*), plus the case's resolution comment for the claim check. |
| `5 verdict` | Starts the verification and polls until there is a verdict on **that** after photo. Reports the status, confidence, flags, reasons and time taken. |
| `6 done gate` | Tries the Done transition. A non-pass must be refused with HTTP 400 `Ghostline: Done is blocked ...`. A pass must be allowed, but only with `--trigger panel` (see the limits below). |
| `7 evidence` | Checks for a comment containing "Checked by Ghostline". A pass, fail or uncertain verdict also needs a `ghostline-evidence-*.png` attachment whose id matches `verdict.evidenceAttachmentId`. An override gets a comment only, by design. |
| `8 jql alias` | Checks that `key = <item> AND ghostlineStatus = "<status>"` finds the item, which shows the `jira:entityProperty` index works. Allows 90 s for indexing. |
| `9 audit` | Always `SKIP`. With `--audit`, the tool prints the manual steps instead. |
| `cleanup` | Default: removes `ghostline-exempt` and reopens anything left in Done, so the audit (Done items only) ignores the items. The items stay open with the label `ghostline-livecheck`. With `--cleanup`, the items are deleted. |

### Result meanings

- **FAIL**: something is broken in the deployment. Examples:
  - no baseline or verdict before the timeout;
  - Done allowed on a fail;
  - no evidence comment;
  - the JQL alias is rejected;
  - a ghost fix judged *pass*.
- **WARN**: the run worked, but the outcome isn't the ideal one:
  - **"API key missing"**: Ghostline has no `ANTHROPIC_API_KEY` Forge variable, or can't reach the model. Every verdict is then `uncertain` by design. This is reported as a warning, never as a failure.
  - The model judged the pass case as fail or uncertain.
  - The admin "uncertain policy" lets uncertain verdicts through Done.
- **SKIP**: the check couldn't apply. For example, the allow-on-pass check is skipped when there is no pass verdict.

## The two triggers

Over REST, uploading the after photo starts **nothing**. The panel's "Verify fix" button and the Rovo action are the normal ways to start a verification, and neither can be reached with an API token. Choose how to start it:

- **`--trigger close`** (default, fully automatic). This uses the backup path in `src/triggers/issueUpdated.js`:
  1. Add `ghostline-exempt` (the item is unassigned, so the gate honours the escape hatch).
  2. Move the item to Done. The `on-issue-updated` trigger queues the verify job.
  3. Wait for the verdict.
  4. Remove the label, reopen the item, and try Done again.
  
  A reopened **pass** is reset to `baselined` by design (security review, `reopenIfNeeded`). So in this mode the gate row of the pass item shows a correct *block*, and "allow on pass" is `SKIP`.
- **`--trigger panel`**: the tool prints `ACTION: open <site>/browse/<KEY> -> Ghostline panel -> "Verify fix"` for each item and waits. This is the real product path. It's the only mode that proves the gate **allows** a pass, because no reopen is needed.

## Limits

- **Photo classification.** Both photos are uploaded by the same account, a minute apart. With plain names, `classifyPhotos` (`src/pipeline/attachments.js`) would treat the second photo as another "before" shot: same author within 15 minutes. The upload names solve this. They start with the whole words `before-` and `after-`, which is the same scheme the sample-data installer uses, and filename hints beat author and timing. A second technician account isn't needed. `--dry-run` runs the real `classifyPhotos` on the planned names and shows the result.
- **Photo variants.** Ghostline indexes every photo per project. If the same sample were re-uploaded on every run, the reused-photo check would fail the pass item, and it should. Each run therefore uploads both photos with the same random crop (82 to 94 % of the frame). The sample EXIF is kept and the capture time is re-stamped. The variant's dHash is at least 14 bits from the sample's and from earlier runs' photos, which are remembered in `tools/live-check/.history.json` (git-ignored). The reuse flag fires at 8 bits or fewer.
- **Placeholder photos.** The bundled sample photos are rendered placeholders, so even with an API key the model's verdict on them may vary. A wrong verdict on the pass case is a WARN. Only *pass on the fail case* is a FAIL.
- **Exempt label.** If the item can't be unassigned (for example, because the project requires an assignee who is you), the gate refuses the self-added exempt label. Row 5 then FAILs with the gate message. Use `--trigger panel`.
- **Review queue.** Items that end `uncertain` (for example, with no API key) appear in the review queue (`ghostlineStatus = uncertain`) until deleted. Use `--cleanup`, or delete them later with JQL `labels = ghostline-livecheck`.
- **Done transitions.** Transitions are picked by status category: Done prefers a status named "Done", and reopen prefers "In Progress". A workflow whose Done transition needs a screen field (for example, Resolution) can return a non-Ghostline 400. That shows up as a WARN with Jira's message.
- **Credentials.** The tool never prints the token. Credentials are read from env only.

## Example output (fake Jira, no API key)

```
Check          Item         Result  Time  Detail
-------------  -----------  ------  ----  ----------------------------------------
1 project      GHST         PASS          GHST (Ghostline demo, team-managed)
2 create       pass/GHST-1  PASS          GHST-1 + before-live-01-lctest.jpg (id 101)
3 baseline     pass/GHST-1  PASS    5s    baseline after 5s (API key missing: stored without the vision model)
5 verdict      pass/GHST-1  WARN    5s    API key missing -> uncertain 0% after 5s; The visual check is unavailable ...
6 done gate    fail/GHST-2  PASS          blocked (400): Ghostline: Done is blocked because the fix is waiting for a reviewer.
6 done gate    pass/GHST-1  SKIP          allow-on-pass not exercised: API key missing, so no pass verdict
7 evidence     fail/GHST-2  PASS          comment yes; evidence ghostline-evidence-104.png; property evidenceAttachmentId matches
8 jql alias    fail/GHST-2  PASS    0s    key = GHST-2 AND ghostlineStatus = "uncertain" -> found after 0s
...
Overall: WARN  (15 pass, 2 warn, 0 fail, 2 skip)  run lctest  project GHST  items: pass GHST-1, fail GHST-2
```

Tests: `test/live-check.test.js` covers the plan, the classification, polling with fake timers, the row rules, and a full run against a fake Jira. It makes no network calls.
