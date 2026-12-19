# Judge setup

**Install:** [installation link pending]

A Jira site administrator opens the installation link, selects the Jira site, reviews the permissions and installs Ghostline. You do not need to supply an Anthropic API key on your site. The Ghostline operator manages the connection.

- **Jira access.** Ghostline reads work items and users, writes repair evidence and status, uses Forge storage, manages Jira workflow configuration, and creates the demo space when requested. The personal-data reporting scope supports Atlassian account reporting for retained reviewer and administrator identifiers.
- **Sent to the Anthropic API.** Ghostline sends re-encoded before/after photos and close-up crops, relevant work-item text (summary, description and repair comment), model findings, and recent reviewer decisions and notes to the Anthropic API (api.anthropic.com) for repair verification. Recurrence checks can also send an earlier work item's after photo with the current before photo and relevant summary and baseline details.
- **Optional Teamwork Graph.** The connector uses workspace-level access controls for evidence text. Enable it only where that visibility is appropriate.

[Privacy Policy](legal/PRIVACY.md) · [Terms of Use](legal/TERMS.md) · [Support](https://github.com/luvudeshi/ghostline/issues)

## Take the five-step sample tour

After installation, open **Manage apps → Ghostline → Get started**. Select **Load sample data** or **Take the tour**, depending on whether the samples already exist. You can also open **Apps → Ghostline Audit → Getting started**.

1. **Load sample data.** Choose **Create a demo project** and keep the key `GHST` and name **Ghostline Demo — Facilities**. Leave the history and live cases selected and click **Load sample data**. It creates 24 work items (16 closed and 8 open). If some rows fail, select **Retry N unfinished**. An existing space is also supported.
2. **Run the audit.** Select **Run audit** and wait for the report below. The history includes reused after photos and a recurrence. Open a still-broken work item to inspect the marked evidence. Try **Side by side**, **Wipe**, **Ghost**, and **Line up photos** when alignment is available.
3. **Verify a fix live.** Open a suggested sample work item and find **Ghostline proof of fix**. Select **Use the sample after photo**, review the line-up with the before photo, and select **Verify fix**. The panel posts the repair note and shows the verdict when ready.
4. **Turn on the Done gate.** Select **Add Done gate** for the dedicated sample space. If Jira cannot add it automatically (for example, a shared workflow or insufficient administrator permissions), the guide shows the manual steps. Follow them, then select **Check again**.
5. **See the gate block a fake fix.** Select **Move to Done** in the tour for the suggested unverified or failed sample work item. The tour shows Jira's actual refusal and the work item should stay in its current status.

## Try the three verdicts

Repeat step 3 for the following open samples. When using your own photos, select **Capture after photo**, line up the view using the ghost overlay and capture hints, review the image, and select **Verify fix**. The file picker is available if the camera cannot open.

| Sample work item | Expected result | What to check |
| --- | --- | --- |
| Water stain on ceiling above reception sofa | Verified (pass) | The after photo shows a repair. The panel presents evidence and, with the gate enabled, **Close as verified** can move the work item to Done. |
| Crack in wall next to meeting room 3.02 door | Not fixed (fail) | The defect remains visible. The panel explains the result and the Done gate blocks closure. |
| Crack in plaster by electrical cupboard E2 | Needs review (uncertain) | Open **Ghostline Audit → Review queue**. Compare both photos. An authorized reviewer can approve or reject the fix. Approval allows the gate to pass. |

Results depend on the model response and photo evidence. If the AI connection is unavailable, Ghostline asks for human review.

## Add the Done gate to your own space

Use a Jira administrator account and a workflow dedicated to your test space. The sample tour offers the same manual workflow instructions when automatic installation is unavailable.

1. Open the space. Select **More actions** next to its name, then **Space settings**.
2. In a company-managed Jira Service Management space, open **Request management → Workflows**. Find the workflow assigned to the work type, such as **Task**, and select **Edit workflow**. In a company-managed Jira space, use its workflow settings.
3. Check **Used in** to confirm which spaces share the workflow. Choose a workflow dedicated to the intended space.
4. Switch to **Text** in the workflow editor and select each transition that leads to **Done**. A shared transition needs the rule only once.
5. Under **Rules → Validate details**, select **Add validate details rule**, choose **Ghostline proof-of-fix**, then select **Select → Add**. The rule needs no additional configuration.
6. In Jira Service Management, keep **Customers can make this transition** cleared on the gated transition because workflow rules do not run on customer transitions.
7. Select **Update workflow** and wait for Jira's confirmation. In **Ghostline settings → Done gate**, confirm enforcement applies to the space.

For a team-managed Jira space, use **Space settings → Work types**, select the work type and select **Edit workflow**. For a team-managed service space, use **Space settings → Request types**, select the request type and select **Edit workflow**. Follow steps 4–7 if the validator is available in that editor. See the [Jira workflow editor](https://support.atlassian.com/jira-cloud-administration/docs/edit-an-issue-workflow/) and [team-managed service workflow guidance](https://support.atlassian.com/jira-service-management-cloud/docs/add-or-remove-workflow-rules-in-team-managed-service-projects/).

To confirm the gate, create a disposable Task with no verification evidence attached and attempt to move it to Done. Ghostline should reject the transition with `Ghostline: Done is blocked because there is no before photo yet. Attach a photo of the problem, then capture an after photo of the repair in the Ghostline panel.` Reload the work item to confirm its original status.

## Run an audit on your own space

In **Ghostline Audit**, select the space and set a look-back period, then select **Run audit**. The audit checks Done work items with before and after photos in the background. Inspect the verdicts, reused photos, recurrences and evidence, or open the review queue for uncertain cases. For custom fixtures, see the [optional Jira seed script](../scripts/README.md).

## Try Fix Auditor and MCP

Open Jira's **Ask Rovo**, choose **Fix Auditor**, and select a GHST conversation starter. Ask for the latest audit of GHST, the evidence behind a failed fix, or the review queue.

A site administrator enables MCP tools in **Atlassian Administration → Apps → Sites → your site → Connected apps → Ghostline → Tools**. Connect Claude Code using the [MCP setup instructions](BONUS_MCP.md#setup-for-a-third-party-agent-claude-code), then complete Atlassian OAuth. The endpoint is `https://mcp.atlassian.com/forge/48cba205-2753-4edb-90e6-8dad3a7321b4`. Ask for the latest audit and the evidence for a sample work item.

## Troubleshooting

- **No before photo yet.** Confirm an image is attached to the work item (a filename containing "before" helps), then reopen the Ghostline panel. Jira attachment events can take up to three minutes.
- **Camera preview unavailable.** Use the file picker in the capture flow.
- **Audit has no eligible work items.** Confirm the history cases finished loading and allow time for Jira search indexing.
- **Verification needs review.** Open **Ghostline Audit → Review queue** to review the evidence. Reopen the work item panel after a decision.
- **AI connection unavailable or access denied.** Check the setup checklist under **Manage apps → Ghostline → Get started** or contact [Ghostline support](https://github.com/luvudeshi/ghostline/issues). Keep account credentials and work-item data out of public issues.
