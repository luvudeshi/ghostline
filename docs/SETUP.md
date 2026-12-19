# Ghostline judging-window operations

**January 5 to February 3, 2027.** Surin owns the Forge deployment and Jira site. Luv owns the Anthropic account and budget. Toyeshh coordinates the team and escalates failures on [#28](https://github.com/luvudeshi/ghostline/issues/28). Judge installation steps live in [JUDGES.md](JUDGES.md).

## Before submission

- Record the production commit, deployment version, and working judge install link on [#17](https://github.com/luvudeshi/ghostline/issues/17). Rehearse the install on a separate site.
- In Atlassian Administration, confirm the demo site remains active through February 3. Forge-provisioned demo sites normally last 90 days and cannot be extended through the CLI. If the site is at risk of expiry, arrange a replacement before submission and rehearse it. [Demo site lifecycle](https://developer.atlassian.com/platform/forge/provision-a-demo-development-site/).
- Forge development deployments expire after 90 days and staging after 180 days when the new TTL enforcement begins February 1, 2027. Production deployments have unlimited TTL. The December 19 development deployment is active through March 19 according to the CLI. [Deployment TTL](https://developer.atlassian.com/platform/forge/deployment-time-to-live/).
- Leave production distribution set to Sharing for judges outside our organization. Preserve the existing install URL. Generating a replacement invalidates the previous URL. [Forge distribution](https://developer.atlassian.com/platform/forge/distribute-your-apps/).
- Luv confirmed ownership of the Anthropic workspace spend limit, usage alert and credit balance for the judging window on [#58](https://github.com/luvudeshi/ghostline/issues/58#issuecomment-7857166912). Check the January and February balances and alerts in [Spend limits](https://platform.claude.com/spending/spend-limits). [Anthropic workspace limits](https://platform.claude.com/docs/en/manage-claude/workspaces).
- Ghostline defaults to a monthly AI budget of $40 per installation and a cap of 150 work items per audit run. Keep these defaults on production judge sites. In **Ghostline settings → Usage**, confirm the `This month: $x of $40` readout and the saved audit cap. A budget of 0 removes the site's budget limit. Any increase or removal of the demo site's limit needs agreement from the budget owner. The site budget uses estimated model spend. Maintain the Anthropic workspace limit as well.
- Configure encrypted `ANTHROPIC_API_KEY` in development and production. Forge variables take effect after deploying their environment. In Ghostline settings, inspect the configured live and audit models under **Visual check**. Select **Test connection** under **Setup checklist**, then inspect **Usage** for estimated model cost. Confirm the chosen models using a real verification before freezing production.

## Weekly check schedule (2027, Pacific time)

| Date | Surin | Luv |
| --- | --- | --- |
| Jan 5, 12, 19, 26 and Feb 2 | Check the site, install link, logs, live smoke result, and monthly AI budget line on each test site | Check available credits, month-to-date spend and spend alerts |
| Feb 3 | Final availability and site-budget check | Final budget check |

Use a dedicated team test project on the appropriate site and authenticated Jira REST credentials, held outside git. Run the harness:

```bash
npm run live:check -- --dry-run
npm run live:check -- --audit
```

The full check creates two labelled test items and exercises the photo baseline, verdict, gate, evidence and JQL alias. Follow the printed manual audit steps, then check Ghostline settings **Usage**. Review the corresponding Forge environment's logs and Developer Console metrics. Post the result and any failure on #58. Keep the production judge installation available and avoid running the smoke check in a judge's own site.

## Forge usage and limits

The free monthly allowance is per Forge app, across its environments. Check **Usage and charges** in the Developer Console:

| Capability | Monthly free allowance |
| --- | --- |
| Compute | 200,000 GB-seconds |
| KVS reads / writes | 0.1 GB each |
| Log writes | 1 GB |
| SQL compute / requests / stored data | 1 hour / 100,000 requests / 730 GB-hours |

Usage beyond the allowance is billed to the Developer Space. [Forge pricing](https://developer.atlassian.com/platform/forge/forge-platform-pricing/). Operational limits still apply, including 100 egress calls per configured runtime minute, 5 MB invocation payloads, KVS values up to 240 KiB, and 128 MiB dev / 1 GiB production SQL storage per installation. See [invocation limits](https://developer.atlassian.com/platform/forge/limits-invocation/), [KVS limits](https://developer.atlassian.com/platform/forge/limits-kvs-ce/) and [SQL limits](https://developer.atlassian.com/platform/forge/limits-sql/).

## Incident and production freeze

- If the Anthropic key fails due to credit or spend limits, Luv checks [Claude Console limits](https://platform.claude.com/spending/spend-limits) and restores funded access under the agreed budget. Ghostline can return **Needs review** while visual checks are unavailable. Test the connection and rerun the model-backed smoke check once restored.
- If a site's Ghostline AI budget is reached, visual verification pauses and becomes **Needs review** with the message `AI check paused: this site reached its monthly Ghostline AI budget`. The deterministic reuse, capture-time and GPS checks continue. Review the site's **Usage** readout with the operator before changing its budget.
- If a key must rotate, Luv supplies the replacement through the agreed secure channel. Surin sets the encrypted Forge variable and redeploys the affected environment, then verifies the installation and smoke result. Never place keys or Jira tokens in GitHub, screenshots or logs.
- During judging, keep production on the submitted version unless Luv and Toyeshh agree to a critical fix on #28. Deploy to development for verification first, then use the agreed production revision and re-test the existing judge install link. The development auto-deploy workflow must target development only.
- If a site, app, or API stops working, record the exact error, UTC time, environment and version in #28. Check [Atlassian developer status](https://status.developer.atlassian.com/) and the Forge Developer Console before a recovery deploy.

Exact demo site expiry and live model/usage checks remain pending in #58. The budget defaults have been verified in the source and tests.
