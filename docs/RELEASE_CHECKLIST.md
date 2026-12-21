# Release checklist

For the final production deploy (Mon Dec 21 in the [TEAM.md](TEAM.md) run-of-show). Surin deploys; Luv does the checks that need the demo site. Work top to bottom and stop at the first step that fails.

Every fact here comes from [AGENTS.md](../AGENTS.md), [TEAM.md](TEAM.md), [JUDGES.md](JUDGES.md) and the deploy thread [#28](https://github.com/luvudeshi/ghostline/issues/28). `TODO(swettimu)` marks what those four don't confirm. The install link and the judging window are in [SETUP.md](SETUP.md).

**Never paste a key, a token or a variable's value** into git, an issue, a PR or a chat. Names only.

## Before you start

| Check | How |
| --- | --- |
| Which commit | The newest deploy target Luv named on #28. `main` only advances when the full gate is green, so the latest `main` is safe to deploy. Write the commit down: step 6 needs it. |
| What production runs now | Ghostline `3.0.0` from `3b6006c`, deployed Dec 19. Surin confirmed it from the Forge deploy list on Dec 20 (#28). **No site has the production install yet:** the install list shows only the development install on the demo site. |
| Tools | Node 22 or 24, and the latest Forge CLI (`16.2.x` on #28). |
| No new permissions | `git diff 3b6006c <commit> -- manifest.yml` should show no change under `permissions:`. On Dec 20 the only differences were Rovo action descriptions, so Forge should not ask anyone to consent again. If the diff shows a scope or an address, stop and ask Luv first. |

## 1. Deploy

```bash
git checkout main && git pull
```

```bash
npm i -g @forge/cli@latest
```

```bash
forge settings set usage-analytics false
```

```bash
npm ci && npm run build:ui
```

```bash
npm run validate:manifest -- --strict-build
```

```bash
forge deploy -e production
```

```bash
forge install --upgrade -e production
```

- **Known and harmless on #28:** the warning `Could not perform some linting actions for PermissionLinter due to unhandled error "Unknown product"`, and Forge saying the version is not eligible for Runs on Atlassian. The deploy still succeeds.
- **`forge install --upgrade`** upgrades a site that already has the production install. On Dec 20 no site had one (#28), so skip it and do the first install below. Once a site has it, run this only when Forge asks, and stop if it lists a permission you didn't expect from the diff above.
- **First production install.** Step 3 needs a site with the production install. Use the install link once #17 has it, because that is what judges do. Until then, install from the command line:

  ```bash
  forge install -s <site>.atlassian.net -p Jira -e production
  ```

  Use a second site, not the demo site. The demo site already runs the development install, and Forge would run both side by side there. <!-- TODO(swettimu): name the site. -->
- **A first install on a judge's site** goes through the install link, which #17 tracks. On Dec 20 there was no link yet: the distribution form in the Developer Console still needs a signed-in admin. <!-- TODO(swettimu): confirm the link works after this deploy. -->
- **Anything else:** copy the exact error text into an issue with the right owner label (AGENTS.md rule 7) and link it on #28.

## 2. Variables, names only

```bash
forge variables list -e production
```

- `ANTHROPIC_API_KEY` must be in the list. Report "set" or "not set" on #28, nothing more. <!-- TODO(swettimu): confirm the list hides an encrypted value before you copy any of its output. -->
- On Dec 20 Surin reported on #28 that it wasn't set in production or in development, so expect to set it here.
- If it is missing, the key comes from Luv. Set it, then deploy again:

```bash
forge variables set --encrypt -e production ANTHROPIC_API_KEY <key>
```

```bash
forge deploy -e production
```

## 3. Click through, about 10 minutes

Use a Jira admin account on the site with the production install (the first install in step 1). The words in bold are what the page shows, as in JUDGES.md.

| # | Do this | Expect |
| --- | --- | --- |
| 1 | **Apps → Manage apps → Ghostline → Get started**. Select **Test connection**. | The **Claude API key** row shows **Done**. If not, go back to step 2: without the key every verdict is **Needs review**. |
| 2 | **Sample load.** Select **Load sample data**, keep **Create a sample project** with the key `GHST`, and select **Load sample data** in the **Sample data** card. On a site that already has it, the button reads **Take the tour**: skip to row 3. | A `GHST` project with 24 work items, 16 closed as Done and 8 open, and the Done gate on for GHST. If some rows fail, select **Retry … unfinished**. |
| 3 | **One live verify.** Open the GHST work item **Crack in wall next to meeting room 3.02 door**. On a sample project loaded by this build, the **Ghostline proof of fix** panel is already on it (#479). Write down whether it was. If it isn't, select **View app actions** (the hexagon icon under the title), then **Ghostline proof of fix**; the **Ghostline** group in the sidebar is only a summary. In the panel, select **Use the sample after photo**, then **Verify with this photo**. | The panel is there without a click on a fresh sample load. If it wasn't, the app log has `[ghostline] sample: the panel was not added to <key>`: note the reason on the release issue. Then **Verifying fix**, then **Not fixed** in under a minute, with the close-ups that show the crack. |
| 4 | **Gate refusal.** Change that work item's status to **Done**. | Jira refuses. The message starts `Ghostline: Done is blocked because the after photo doesn't show the fix yet.` Reload: it is still open. |
| 5 | **Gadget.** Open the dashboard with the **Ghostline real fix rate** gadget. <!-- TODO(swettimu): name the dashboard set up in #52, or add the gadget to a new one. --> | The gadget loads with numbers for the project, not an error. |
| 6 | **Settings.** Open **Ghostline settings → Done gate**. | The page loads and shows where the gate is enforced. Change nothing. |
| 7 | **One Rovo question.** In Jira, open **Ask Rovo**, pick **Fix Auditor** and choose the starter "What's waiting in the Ghostline review queue?". | An answer about the review queue, not an error. The queue can be empty before an audit has run. If the agent or its tools are missing, do the admin step in JUDGES.md section 4. |
| 8 | **One MCP call.** In Claude Code, run `/mcp`, select `ghostline`, sign in for the site, and call `get-audit-report` with `{"projectKey":"GHST"}`. | The GHST report, or "No audit has been run for GHST yet", not a sign-in or permission error. The `claude mcp add` line is in JUDGES.md section 4. |

**If a row fails:** note the row and the exact text, then decide with Luv between a fix and the rollback in step 5.

**Not a failure:** from `994ba04`, **Close as verified** runs as the person who selects it. Someone without the Resolve issues permission gets a plain refusal that names it. An admin account is unaffected (#28, Dec 20).

**If there is time** (3 to 8 more minutes, and it needs a person's Jira API token in the environment, never pasted anywhere):

```bash
npm run live:check -- --dry-run
```

```bash
npm run live:check -- --audit
```

Only `FAIL` rows need action. Paste the table and its `Overall:` line on #28.

## 4. Records with no seal

Since the Dec 17 security change, Ghostline only trusts a result it sealed itself. Results written before that have no seal. For those work items:

- the Fix Auditor agent reports the record as changed outside Ghostline;
- the Done gate blocks them, even one that passed, until it is verified again.

This matters only on a site where Ghostline verified work items before Dec 17, which is the demo site. A site that installs from the judge link has no old records.

The demo site runs the development install, which a production deploy doesn't change, so this part doesn't have to wait for step 1. It does have to wait for the key on the development environment: without it, a fresh check comes back **Needs review** and replaces the older result.

**The Teamwork Graph has a second, wider case.** From `994ba04` the seal also carries a digest of what the Graph connector publishes (#28, Dec 20). A result written before the deploy that brings that in has no digest, so the Graph backfill skips it until Ghostline writes the result again. This applies on any site that already has results and has the connector on.

**What to do:** one fresh check covers both cases. On each demo work item the video or a judge will open, run it once. Open its **Ghostline proof of fix** panel and select **Verify fix again**. The new result is sealed. The panel doesn't offer the button where a reviewer has already approved or rejected the fix.

- Start with the items verified live before Dec 17. TEAM.md names `FAC-277` as the one the Done gate was verified on. <!-- TODO(swettimu): list the others the video shows. -->
- Don't use the `ghostline-exempt` label for this. It lets a work item through the gate, but the record stays unsealed.

## 5. Roll back

Redeploy the previous release tag. This puts the old code back. The permissions are the same in `3b6006c` and `main`, so Forge should not ask for consent in either direction.

```bash
git fetch --tags
```

```bash
git checkout <previous tag>
```

```bash
npm ci && npm run build:ui
```

```bash
forge deploy -e production
```

Then run the click-through in step 3 again, and go back to `main` with `git checkout main`.

- **There are no release tags yet** (checked Dec 20). Until there is one, the previous production build is commit `3b6006c`: use it in place of the tag.
- **Tag every production deploy from now on**, before step 1, so the next rollback has a name:

```bash
git tag prod-<version> <commit>
```

```bash
git push origin prod-<version>
```

<!-- TODO(swettimu): confirm the tag name you want. -->
<!-- TODO(swettimu): confirm on #55 (upgrade safety) that results written by the newer version still read correctly after a rollback. -->

## 6. Write it down

- [ ] Reply on #28 with the production version, the commit, "key set" or "key not set", and the result of each row in step 3.
- [ ] Update the **Production** row of the Deploy status table in [TEAM.md](TEAM.md#deploy-status).
- [ ] Put the install link in place of `<INSTALL_LINK>` in JUDGES.md once #17 has it, and test it again on a second site.
