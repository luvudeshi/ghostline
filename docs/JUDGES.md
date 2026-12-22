# Judge guide

Ghostline checks that a repair closed as Done really is fixed, by comparing the before and after photos on the Jira work item.

## Fast path after install (about 5 minutes)

**Check first.** On **Get started**, the **Claude API key** row should show **Done**; select **Test connection** to confirm. If every verdict says **Needs review**, select **Test connection** again: **Claude is not reachable** means the key or the connection is the problem. Every check also goes to review once the site's monthly AI budget is used up (**Ghostline settings → Usage**).

| Do this | Expect |
| --- | --- |
| 1. In the Jira sidebar, open **Apps → Ghostline Audit**, then select **Load sample data** in the page header. | The **Sample data** card opens. |
| 2. In the **Sample data** card, select **Load sample data**. | A `GHST` project with 24 work items, and the Done gate turned on for GHST. |
| 3. When the card reads **Sample data ready in GHST**, find **Crack in wall next to meeting room 3.02 door** under **Try a live verification** and select **Open**. If the work item doesn't show the **Ghostline proof of fix** panel, select **View app actions** (the hexagon icon under the title), then **Ghostline proof of fix**. In that panel, select **Use the sample after photo**, then **Verify with this photo**. | **Verifying fix**, then the verdict **Not fixed**, with the close-ups that show the crack is still there. |
| 4. Change the same work item's status to **Done**. | Jira refuses. The message starts `Ghostline: Done is blocked because the after photo doesn't show the fix yet.` Reload: the work item is still open. |

Timed on a new Jira site: about 5 minutes from **Load sample data** to the refused Done. The 24 sample work items load in under 2 minutes (1:39 and 1:50 in two runs), and the verdict takes about 15 to 30 seconds.

The full tour, with the audit, the review queue and the other verdicts, is in section 2.

## 1. Install

**[Install Ghostline in Jira](https://developer.atlassian.com/console/install/48cba205-2753-4edb-90e6-8dad3a7321b4?signature=AYABeF5aloPCwxn6N6sWPCyYCCcAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBcI1oNJdrvRIPmEky71%2F8owAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDJm2HdOhk%2Flo6hVdFAIBEIA7tC3gxtOK3MIfdjS9BlRTw%2BfGDLFKf5NmTTZOW4aIxhE5UN%2FghFD05ZkVssIdgc65oQtFW0jkX32NQZ4AB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgE6L4vNoS88e62ve8u2Zy6mAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQM%2B2MCZEwoRFpqFzNqAgEQgDu90H0OwAWkqYfJGIqUZfFrII8YMnHyEUPCUp4kUDgJlnj%2BRUmCDAbRSdmMT921Ud5ZqikwIrID1i6hlQAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAbpdFj6HRvkjtS859SF%2FYPIAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAzCumwWmtNrSHo6My4CARCAO0XEQY%2Bcm5PDq4vLAExf%2BuNbgflDFWhlWq5wmTELPoFV73ZDvX3iOSKIciplG9ivieovtVEzOHWBTGQnAgAAAAAMAAAQAAAAAAAAAAAAAAAAABw0eqWSystKkbRLs6UvBtn%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADK2nuBNAiqFXKsY2FBYbOOZXQ3DCKzNCdsp%2FwNeUlJmWpCZDnGMsRXQ17HEnizEPXO5JtKWjOS%2FNnWvAK3qvklrQXs%3D&product=jira)**

- **Who installs.** A Jira site admin opens the link, picks the Jira site, reviews the permissions and installs. Loading the sample data and adding the Done gate also need Jira admin rights, so use an admin account for the whole tour.
- **No API key setup.** You don't need an Anthropic API key on your site. The Ghostline team manages it.
- **Jira access.** Ghostline reads and writes work items, reads users, stores its results in Forge storage, edits workflows (to add the Done gate) and creates projects (only when you load the sample data). It also reports personal data for Atlassian's account-closure process.
- **Sent to api.anthropic.com.** This is the only outside address the app can reach. It sends re-encoded before and after photos and close-up crops, the work item's summary, description and repair comment, and recent reviewer decisions and notes. Recurrence checks also send an earlier work item's after photo.
- **Optional Teamwork Graph.** The connector shares evidence text at workspace level. Turn it on only where that is fine.

[Privacy policy](legal/PRIVACY.md) · [Terms of use](legal/TERMS.md) · [Support](https://github.com/luvudeshi/ghostline/issues)

## 2. Try it in 5 minutes

1. In the Jira sidebar, open **Apps → Ghostline Audit**. (Jira also shows Ghostline's welcome page right after install, and a Jira admin can reach it from **Apps → Manage apps → Ghostline → Get started**. Its **Load sample data** button opens the same audit page.)
2. Select **Load sample data** in the page header. It opens the sample loader.
3. In the **Sample data** card, keep **Create a sample project** with the key `GHST`, and press **Load sample data**. It creates the GHST project with 24 work items (16 closed as Done, 8 open), all with photos, and turns the Done gate on for GHST. If some rows fail, select **Retry … unfinished**.
4. When the card reads **Sample data ready in GHST**, select **Close**. The **Getting started** guide is on the same page. It has five steps:
   - **Load sample data.** Done after step 3.
   - **Run the audit.** Select **Run audit**. It takes a minute or two (about 90 seconds for the 16 sample work items on a fresh site). The sample history includes reused after photos and a recurrence. Open a work item marked **Not fixed** and try **Side by side**, **Wipe** and **Ghost**.
   - **Verify a fix live.** Open one of the suggested work items. If it doesn't show the **Ghostline proof of fix** panel, select **View app actions** (the hexagon icon under its title), then **Ghostline proof of fix**. In that panel, either select **Capture after photo**, or select **Use the sample after photo**, check the line-up with the before photo and select **Verify with this photo**. If an after photo is already attached, select **Verify attached photo**. The verdict appears in under a minute.
   - **Turn on the Done gate.** Loading the sample data normally turns it on, and the step shows **Done**. If not, select **Add Done gate**. If the step lists manual steps instead, follow them, then select **Check again**.
   - **See the gate block a fake fix.** Select **Move to Done**. Ghostline tries to close an open sample whose fix isn't proven, and the guide shows Jira's refusal.

If you select **Hide the guide**, **Getting started** at the top of the Ghostline Audit page brings it back.

### Test script: one sample per verdict

Open each work item from the GHST project and verify it with **Use the sample after photo**, then **Verify with this photo**.

| Work item | Expected verdict | What you should see |
| --- | --- | --- |
| Water stain on ceiling above reception sofa | **Verified** | The panel shows the evidence and offers **Close as verified**, which moves the work item to Done. |
| Crack in wall next to meeting room 3.02 door | **Not fixed** | The crack is still visible. The panel explains why, and the Done gate blocks Done. |
| Crack in plaster by electrical cupboard E2 | **Needs review** | The after photo is unclear. The work item goes to **Ghostline Audit → Review queue**, where a reviewer selects **Approve fix** or **Reject fix**. Done stays blocked until a reviewer approves. |

Verdicts come from a model reading the photos (the sample photos are generated for the demo), so a borderline case can land on a neighbouring verdict. Reviews need the Administer Projects permission. The assignee and whoever took the after photo can't review their own fix unless they are a Jira admin. An after photo you capture or pick in the panel is yours. The sample after photo is not: it stands in for the sample technician's. Through the Fix Auditor agent or MCP (section 4) there is no admin exception: ask the agent to approve a fix whose after photo you took yourself and it answers "You can't review your own fix", then tells you to ask another reviewer. That is the rule working. Approve it on the Ghostline Audit page as a Jira admin, or ask the agent from a second account.

## 3. Optional: gate your own project

The Done gate is a workflow validator called **Ghostline proof-of-fix**. Use a Jira admin account and a workflow that only your test project uses. By default, Ghostline blocks Done in every project whose workflow has the rule. You can limit it to chosen projects under **Ghostline settings → Done gate**.

Before you add the rule to a workflow your team already uses, two things to know. Every open work item in that workflow then needs a verified after photo (or the exempt label) to reach Done. And photos attached before Ghostline was installed aren't read until someone opens the Ghostline panel on that work item. On a work item the sample loader didn't create, open the panel with **View app actions** (the hexagon icon under the title), then **Ghostline proof of fix**.

**Company-managed space**

1. Open the space, select **More actions** next to its name, then **Space settings**.
2. Open **Workflows** (in a service space, **Request management → Workflows**). Find the workflow used by your work type and select **Edit workflow**.
3. Check **Used in** to see which spaces share the workflow.
4. Select each transition that leads to **Done**. A transition shared by several statuses needs the rule only once. Check every way into Done, including a global **Any → Done**, **Resolve** or **Close** transition. Leave out transitions to closed statuses such as **Won't do** or **Duplicate**, or your team will need photos to close a duplicate.
5. Under **Rules → Validate details**, select **Add validate details rule**, choose **Ghostline proof-of-fix**, select **Select**, then select **Add**. It needs no configuration.
6. In a service space, keep **Customers can make this transition** cleared on that transition. Workflow rules don't run on customer transitions.
7. Select **Update workflow** and wait for Jira's confirmation.

**Team-managed space**

The space's admin can do this; it doesn't need a Jira admin. The rule goes in through the workflow diagram, so there is no separate *Validate details* page.

1. Open **Space settings → Work types** (in a service space, **Space settings → Request types**).
2. Pick the work type or request type, for example **Task**, and select **Edit workflow**.
3. In the diagram, select the transition into **Done**. In a new Kanban space it is the **Any** transition.
4. In the side panel, under **Rules → Validate details**, select **+**. In the dialog that opens, choose **Ghostline proof-of-fix** (it is also listed under **Marketplace rules → Ghostline**), then **Select**.
5. The next screen reads "This rule requires no configuration." Select **Add**.
6. Select **Update workflow**. The save dialog lists every work type that uses this workflow; select **Save** and wait for "Workflow updated".

**Check it works.** Create a test work item with no photos and move it to Done. If Jira shows a transition screen, select the **Done** resolution and submit it. Jira should refuse with:

`Ghostline: Done is blocked because there is no before photo yet. Attach a photo of the problem, then capture an after photo of the repair in the Ghostline panel.`

Reload the work item to confirm it kept its status. A transition dialog can show the Done status for a moment before Jira refuses the change.

### Run an audit on your own project

Open **Apps → Ghostline Audit**, pick your project under **Project**, choose a period (30 days, 90 days, 180 days or 1 year) and select **Run audit**. The audit checks work items closed as Done that have both a before and an after photo. Uncertain cases go to the **Review queue** tab.

### Optional seed script

To load your own photo fixtures instead of the built-in sample data, use `scripts/seed-demo.mjs`. Run it with `--dry-run` first. The [scripts README](../scripts/README.md) lists the environment variables and flags. Keep API tokens out of git.

## 4. Rovo agent and MCP

**Admin step (once per site).** In [Atlassian Administration](https://admin.atlassian.com/), make sure Rovo is on for the site. Then open **Apps → Sites →** your site **→ Connected apps → Ghostline → View app details → Details**. Scroll to **Tools**, select **Enable tools**, confirm **Enable**, and check that **Expose tools to MCP-compatible apps** shows **Enabled**.

**Rovo.** In Jira, open **Ask Rovo**, pick the **Fix Auditor** agent and choose a conversation starter, such as "What's waiting in the Ghostline review queue?". [ROVO_ACCEPTANCE.md](ROVO_ACCEPTANCE.md) lists 15 questions to ask it on the GHST sample, with the facts each answer must contain; `test/rovo.acceptance.test.js` checks those facts against the real Rovo actions on every `npm test` run. [rovo-transcripts.md](rovo-transcripts.md) is an early live run of the four starters on development 4.3.0, before the wording fixes for [#306](https://github.com/luvudeshi/ghostline/issues/306) and [#307](https://github.com/luvudeshi/ghostline/issues/307).

**MCP in Claude Code.**

```sh
claude mcp add --transport http ghostline https://mcp.atlassian.com/forge/48cba205-2753-4edb-90e6-8dad3a7321b4
```

Run `/mcp` in Claude Code, select `ghostline` and sign in with Atlassian for your site. Then ask for the latest audit of GHST, or call `get-audit-report` with `{"projectKey":"GHST"}`. Use the tool names the server returns. More prompts are in [BONUS_MCP.md](BONUS_MCP.md#setup-for-a-third-party-agent-claude-code).

## Troubleshooting

- **Can't find the panel, or the sidebar never gets past the before photo.** The **Ghostline** group in the work item's right-hand details is a summary. It doesn't start a check. The panel is **Ghostline proof of fix**. If a work item doesn't show it, select **View app actions** (the hexagon icon under the work item's title), then **Ghostline proof of fix**. If the icon isn't there, widen the browser window or look under **Apps**. Jira adds the panel to that work item, and the panel reads the before photo in about 10 seconds.
- **The panel says No before photo.** Check that an image is attached to the work item (a filename with "before" in it helps), then select **Refresh** in the Ghostline panel or reopen it. Opening the panel starts the check. If nobody opens the panel, Ghostline picks the photo up from Jira's attachment event. That took 8 to 11 seconds in our live checks, and Jira's events can lag up to 3 minutes.
- **Check the panel.** On any work item, the **Ghostline proof of fix** panel shows the current state: no before photo, waiting for an after photo, verifying, or the verdict with its reasons.
- **No verdict yet.** A check takes a little while. In our live checks, a work item with both photos that was moved to Done had its verdict 16 to 26 seconds later, and the comment, evidence card and label about 5 seconds after that. Select **Refresh** in the panel if it still shows the earlier state.
- **Run audit finds nothing.** Make sure the sample history finished loading, then wait a minute for Jira search to index the closed work items.
- **No camera.** Select **Upload a photo instead** in the panel.
- **Everything goes to review.** The AI connection is down or not set, or the monthly AI budget is used up (**Ghostline settings → Usage**). Check the **Setup checklist** on **Get started**, or ask on [Ghostline support](https://github.com/luvudeshi/ghostline/issues). Keep credentials and work item data out of public issues.
