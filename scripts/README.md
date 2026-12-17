# scripts/

| Script | What it does |
|---|---|
| `seed-demo.mjs` | Loads `fixtures/photos/` into a Jira project (default `FAC`): the scripted live demo cases plus closed history for the retroactive audit (#14). |
| `check-manifest.mjs` | `npm run lint:manifest`: sanity checks `manifest.yml`. |
| `commit-own.sh` | Commits and pushes only the given paths (used by parallel agents). |

## seed-demo.mjs

Standalone Node 24 ESM. No dependencies, no `npm ci` needed.

### 1. Check the plan (no network)

```bash
node scripts/seed-demo.mjs --dry-run
```

This lists every case it found, the steps it will run, and any problems, such as a missing photo or an unknown `recurrenceOf` target.

### 2. Seed for real

```bash
JIRA_SITE=https://<site>.atlassian.net \
JIRA_EMAIL=you@example.com \
JIRA_API_TOKEN=<api token> \
TECH_EMAIL=tech@example.com TECH_API_TOKEN=<tech api token> \
node scripts/seed-demo.mjs --bypass-label
```

Create API tokens at https://id.atlassian.com/manage-profile/security/api-tokens. Keep them in your shell or an untracked `.env`. **Never commit them.** The script never prints them.

| Env var | Required | Meaning |
|---|---|---|
| `JIRA_SITE` | yes | `https://<site>.atlassian.net` |
| `JIRA_EMAIL`, `JIRA_API_TOKEN` | yes | Reporter / admin account (basic auth). It creates issues, attaches before photos and runs transitions. |
| `TECH_EMAIL`, `TECH_API_TOKEN` | no | Second account that acts as the technician. It attaches the after photo and writes the resolution comment, so the authors differ like they would in real life. Falls back to the main account. |
| `PROJECT_KEY` | no | Default `FAC` |
| `ISSUE_TYPE` | no | Default `Task` |

| Flag | Meaning |
|---|---|
| `--dry-run` | Print the plan only. No network calls. |
| `--only <case>` | Seed a single case, e.g. `--only fail-reused` or `--only history/07`. Its `recurrenceOf` / `reuseAfterFrom` dependencies are pulled in automatically. |
| `--history-only` / `--cases-only` | Only the closed history set, or only the scripted live cases. |
| `--bypass-label` | Before closing a history issue, add the label `ghostline-exempt`. The Ghostline Done validator lets that label through. The label is removed after the transition. Use it once the validator is on the workflow. |
| `--wait <s>` | Delay between the before and after photo on history cases (default 5). |
| `--reset` | **Read-only.** Lists every issue labelled `ghostline-seed`. Nothing is ever deleted or transitioned. To start over, delete or archive those issues yourself in Jira. |
| `--dir <path>` | Use a different photos folder. |

### What it does

- **Live cases** (`fixtures/photos/<case>/`): creates the issue with labels `ghostline-seed` and `ghostline-demo`, attaches `before.*` as the reporter, and moves it to In Progress if that transition exists. The after photo is **not** attached; the presenter uploads it live in the Ghostline panel. The summary prints the issue key and the after file to use for each case.
- **History cases** (`fixtures/photos/history/<nn>/`, or `"history": true`): creates the issue (labels `ghostline-seed`, `ghostline-history`) with the before photo, waits about 5s, attaches the after photo as the technician, adds the resolution comment as the technician, then moves it to the first transition whose target status category is Done.
- **`reuseAfterFrom`**: uploads the exact same bytes as the other case's after photo (the reused-photo fraud case). The source case is always seeded first.
- **`recurrenceOf`**: the older case is created and closed first, then the new one.
- **Idempotent:** before creating, it searches `project = FAC AND labels = ghostline-seed AND summary ~ "\"<summary>\""` and reuses an exact summary match. Partly seeded history issues are resumed: missing photos are attached and the issue is closed.
- **Rate limits:** requests run one at a time. A 429 or 503 is retried, honouring `Retry-After`.

If a Done transition is rejected (usually the Ghostline validator), the case is reported as `blocked` with Jira's error text. Re-run with `--bypass-label`.

### Output

- A summary table: case, kind, expected verdict, issue key, result.
- `fixtures/photos/.seed-output.json`: a machine-readable map of case to `issueKey`, merged across runs. It's site-specific, so **don't commit it**. Leave it untracked; it isn't in `.gitignore` yet.
- Exit code 0 if every case is ok, 1 if any case errored, was blocked or was invalid, and 2 for usage or env errors.

### Tests

```bash
npx vitest run test/seed.test.js
```
