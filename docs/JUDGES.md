# Judge setup

## Configure the Done gate in Jira

Use a Jira administrator account on a site with Ghostline installed. Create a company-managed space named **Facilities Maintenance** with key `FAC`, or use a dedicated test space. The team's Forge demo site already has a company-managed Jira Service Management space named **Facilities** with key `FAC`. The seed script uses the **Task** work type by default.

1. Open the space. Select **More actions** next to its name, then **Space settings**.
2. For a Jira Service Management space, open **Request management → Workflows**. Find the workflow assigned to **Task** and select **Edit workflow**. In the demo site this is **FAC: Jira Service Management default workflow**, which serves **Task** and **Sub-task**.
3. Check **Used in** to confirm which spaces share the workflow. Use a workflow dedicated to your test space so the gate applies only there.
4. Switch to **Text** in the workflow editor. Select each transition that leads to **Done**. In the demo workflow, **Mark as done** (ID `61`) is one transition shared by **Open**, **Reopened**, and **Work in progress**, so it needs the rule once.
5. Under **Rules → Validate details**, select **Add validate details rule**. Choose **Ghostline proof-of-fix**, select **Select**, then **Add**. The rule needs no additional configuration.
6. For Jira Service Management, keep **Customers can make this transition** cleared on the gated transition. Jira's editor indicates that workflow rules do not run on customer transitions.
7. Select **Update workflow** and wait for Jira's confirmation.

## Confirm the gate is active

Create a disposable **Task** in the configured space. With no verification evidence attached, open its status menu and select **Mark as done**. If Jira shows a transition screen, select the **Done** resolution and submit it.

Ghostline should reject the transition with `Ghostline: Done is blocked because there is no before photo yet. Attach a photo of the problem, then capture an after photo of the repair in the Ghostline panel.` Reload the work item to confirm its original status. A transition dialog can display the proposed Done status before Jira accepts the change.

This check passed on the development installation using [FAC-277](https://one-atlas-l1q1g.atlassian.net/browse/FAC-277). The work item remained **Open** after reload.

## Connect an external MCP client

1. In [Atlassian Administration](https://admin.atlassian.com/), open **Apps → Sites → your site → Connected apps** and select Ghostline's **View app details** link.
2. On the **Details** tab, scroll down to **Tools**. Select **Enable tools**, confirm **Enable**, and check that **Expose tools to MCP-compatible apps** shows **Enabled**. This setting applies to the selected site.
3. In Claude Code, add the Ghostline endpoint and use `/mcp` to connect:

   ```sh
   claude mcp add --transport http ghostline https://mcp.atlassian.com/forge/48cba205-2753-4edb-90e6-8dad3a7321b4
   ```

4. Select the site where Ghostline is installed and approve the Atlassian OAuth consent. The custom read-only Jira MCP client used `read:me read:account offline_access email read:jira-work`. See [Atlassian's OAuth troubleshooting guide](https://support.atlassian.com/rovo/kb/mcp-v2-oauth-required-base-scopes-for-custom-clients/) for the required base scopes.
5. List the tools and call `get-audit-report` with `{"projectKey":"GHST"}`. Then use `explain-verdict` with an existing sample work item key from the report. Use the exact names returned by the server, including any environment suffix.

On the development demo site, the enablement setting, OAuth login and `tools/list` were verified with the TypeScript MCP SDK 2.6.0. All nine actions were exposed. On development version 4.2.0, `get-audit-report_development` returned a completed 180-day GHST report (16 processed, 3 failed, 13 uncertain), and `explain-verdict_development` returned `fail` for GHST-8. See the [sanitized live results](https://github.com/luvudeshi/ghostline/issues/15#issuecomment-7880584999). The Claude Code connection remains pending. For the four verified Fix Auditor conversation starters on 4.3.0, see the [Rovo transcripts](rovo-transcripts.md).
