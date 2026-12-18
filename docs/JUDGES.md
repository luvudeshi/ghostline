# Judge setup

## Install Ghostline on Jira

Ghostline 2.0.0 has been deployed to production. The judge installation link is pending public distribution setup in issue #17 and approved Privacy Policy and Terms of Use URLs in issue #115. A site administrator opens the link, selects the Jira site, reviews the requested permissions, and installs Ghostline. Open **Apps → Ghostline Audit** in Jira after installing.

Ghostline reads work items and users, writes work item evidence and status, uses Forge storage, and manages Jira configuration for its workflow integration. The sample data installer needs project-management permission to create a demo space. The optional Teamwork Graph connector requests read, write, and delete access for Jira graph objects. Ghostline sends re-encoded before/after photos and close-up crops, relevant work-item text (summary, description and repair comment), model findings, and recent reviewer decisions and notes to the Anthropic API (api.anthropic.com) for repair verification. The optional Teamwork Graph connector publishes text evidence under workspace-level access controls, so enable it only on a site where that visibility is appropriate. The team configures the Anthropic key in Forge for the installed environment.

## Load sample work items

1. In **Apps → Ghostline Audit**, select **Load sample data**.
2. Select **Create a demo project** and keep `GHST` and **Ghostline Demo — Facilities**. Creating a space requires a Jira administrator. To load into a dedicated project you already administer, select **Use an existing project** and choose it.
3. Keep both history and live cases selected, then select **Load sample data**. Wait for the summary. The installer skips cases it has already loaded in the selected project. If some rows fail, use **Retry unfinished** and check the error shown on each row.
4. Use the sample rows to open work items and attach their matching after photos. For a custom photo set, see the [optional Jira seed script](../scripts/README.md).

## Configure the Done gate in Jira

Use a Jira administrator account on a site with Ghostline installed. Create a company-managed space named **Facilities Maintenance** with key `FAC`, or use a dedicated test space. The team's Forge demo site already has a company-managed Jira Service Management space named **Facilities** with key `FAC`. The seed script uses the **Task** work type by default.

1. Open the space. Select **More actions** next to its name, then **Space settings**.
2. For a Jira Service Management space, open **Request management → Workflows**. Find the workflow assigned to **Task** and select **Edit workflow**. In the demo site this is **FAC: Jira Service Management default workflow**, which serves **Task** and **Sub-task**.
3. Check **Used in** to confirm which spaces share the workflow. Use a workflow dedicated to your test space so the gate applies only there.
4. Switch to **Text** in the workflow editor. Select each transition that leads to **Done**. In the demo workflow, **Mark as done** (ID `61`) is one transition shared by **Open**, **Reopened**, and **Work in progress**, so it needs the rule once.
5. Under **Rules → Validate details**, select **Add validate details rule**. Choose **Ghostline proof-of-fix**, select **Select**, then **Add**. The rule needs no additional configuration.
6. For Jira Service Management, keep **Customers can make this transition** cleared on the gated transition. Jira's editor indicates that workflow rules do not run on customer transitions.
7. Select **Update workflow** and wait for Jira's confirmation.

For a team-managed Jira project, start at **Space settings → Work types**, select the work type, and select **Edit workflow**. In a team-managed service project, use **Space settings → Request types**, select the request type, then select **Edit workflow**. Then follow steps 4–7. These team-managed paths follow the [Jira workflow editor guidance](https://support.atlassian.com/jira-cloud-administration/docs/edit-an-issue-workflow/) and [Jira Service Management workflow guidance](https://support.atlassian.com/jira-service-management-cloud/docs/add-or-remove-workflow-rules-in-team-managed-service-projects/). The live smoke check used a company-managed service project.

## Confirm the gate is active

Create a disposable **Task** in the configured space. With no verification evidence attached, open its status menu and select **Mark as done**. If Jira shows a transition screen, select the **Done** resolution and submit it.

Ghostline should reject the transition with `Ghostline: Done is blocked because there is no before photo yet. Attach a photo of the problem, then capture an after photo of the repair in the Ghostline panel.` Reload the work item to confirm its original status. A transition dialog can display the proposed Done status before Jira accepts the change.

This check passed on the development installation using [FAC-277](https://one-atlas-l1q1g.atlassian.net/browse/FAC-277). The work item remained **Open** after reload.

## Try the three verdicts

For each case, open the linked sample work item and choose **Use the sample after photo** in **Ghostline · Proof of Fix**. Ghostline attaches the bundled after photo, posts the repair note, and starts the check. If the after photo is already attached, select **Verify attached photo**. With your own photos, select **Capture after photo**, line up the view using the ghost overlay and capture hints, and select **Verify fix**. Use the file picker if camera access is unavailable.

| Sample work item | Expected result | What to check |
| --- | --- | --- |
| Water stain on ceiling above reception sofa | Pass | The after photo shows a repair. The panel shows the evidence and **Close as verified** can move the work item to Done. |
| Crack in wall next to meeting room 3.02 door | Fail | The after photo still shows the defect. The panel explains the result and the Done gate blocks closure. |
| Crack in plaster by electrical cupboard E2 | Uncertain | Open **Ghostline Audit → Review queue**. Compare both photos, then choose **Approve fix** or reject the evidence. An approval lets the gate pass. |

The table describes the expected sample outcomes. The live model-backed checks require the configured Anthropic key and remain part of the fresh-site rehearsal.

## Run an audit

After the sample history finishes loading, select **Run audit on GHST now**. For another project, select it in **Ghostline Audit**, set the look-back period, and select **Run audit**. The audit processes resolved work items with before and after photos in the background. After it finishes, open the result to inspect the verdicts, photo reuse, and recurrences for the eligible work items. In an evidence view, switch between **Side by side**, **Wipe**, and **Ghost**. When automatic registration finds a reliable match, **Line up photos** aligns the shared view for comparison. On the development site, GHST-8 (reused after photo) loaded both images and exposed the Wipe divider, Ghost opacity and automatic alignment controls. The live audit report contains 16 historical examples.

## Try Fix Auditor and MCP

In Jira, open Rovo Chat, choose **Fix Auditor**, and ask it for the latest audit of `GHST` or the evidence on a work item you verified.

A site administrator enables the MCP tools under **Atlassian Administration → Apps → Sites → your site → Connected apps → Ghostline → Tools**. Use the [MCP setup instructions](BONUS_MCP.md#setup-for-a-third-party-agent-claude-code) to connect Claude Code and complete Atlassian OAuth. Ask for the latest audit and the evidence on one verified work item. Use the production app's endpoint from the release instructions once it is available.

## Troubleshooting

- **No before photo yet**. Confirm the photo is attached to the work item as `before.jpg`, then reopen the Ghostline panel. Jira attachment events can take up to three minutes to arrive.
- **The camera preview is unavailable**. Use the file picker in the capture flow.
- **The audit finds no eligible work items**. Confirm the history cases finished loading and have a resolution, then allow time for Jira search to index them.
- **A verification needs review**. Check **Ghostline Audit → Review queue** for the decision and reopen the work item panel to see the updated state.
