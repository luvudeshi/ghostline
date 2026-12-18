# Ghostline privacy policy

**Draft for team review — effective date: [publication date]**

**App operator:** [approved operator name], the Ghostline Codegeist 2026 team

**Privacy and support contact:** [team contact email]

Ghostline helps facilities and maintenance teams use photos to check whether a reported problem was repaired. This policy describes the data processed when Ghostline is installed on a Jira Cloud site, including its optional Atlassian Rovo and Teamwork Graph features.

## What we process and why

- **Jira work items and photos.** Ghostline reads before and after photo attachments, attachment identifiers and filenames, work item identifiers, project details, summary, description, status, labels, dates, and comments relevant to the repair. These support baseline analysis, verification, the Done gate, and audits of completed work.
- **People and review decisions.** Ghostline reads reporter, assignee, attachment uploader, comment author and signed-in user's Atlassian account information as needed to identify which photo or comment belongs to a repair, enforce review permissions, display audit results, and record reviewer decisions. Audit records can store assignee display names. Review decisions and settings changes can store Atlassian account IDs, notes, decisions and dates.
- **Photo metadata and fingerprints.** Where available, the app reads embedded capture times, time offsets, GPS coordinates and camera make/model. It uses photo metadata and perceptual image fingerprints to check whether the photos are consistent with the claimed repair, including potential reuse or recurrence. Photo references can retain capture time, location, uploader identifiers and fingerprints. Original attachments remain in Jira.
- **Results and operations.** The app processes defect descriptions, model-generated findings and confidence estimates, photo-check flags, reviewer decisions, audit history, and recurrence links. It also records application settings, job and upload state, and aggregated model usage, estimated cost and latency for the administrator's usage view.

The installing organization controls which work items, photos, and comments are used. Photos and text may contain information about people, their workplaces or locations. Use only content that your organization is authorized to process.

## What leaves Atlassian

**Ghostline sends re-encoded before/after photos and close-up crops, relevant work-item text (summary, description and repair comment), model findings, and recent reviewer decisions and notes to the Anthropic API (api.anthropic.com) for repair verification.** Ghostline's configured backend egress is limited to that API.

Anthropic receives image dimensions and the image pixels as re-encoded JPEG data. The app's separate GPS coordinates, captured-time fields, camera make/model, attachment identifiers, and Atlassian account IDs are not included as structured fields in the model prompts. The model can still see or infer personal information appearing in the image pixels or user-entered text, including names and locations.

Anthropic processes this content under its commercial API agreement. Its own [Commercial Terms](https://www.anthropic.com/legal/commercial-terms), [commercial data retention guidance](https://privacy.claude.com/en/articles/7996866-how-long-do-you-store-my-organization-s-data), and [Privacy Policy](https://www.anthropic.com/legal/privacy) explain its practices. The Privacy Policy distinguishes its business offerings from individual services. The API workspace's configuration and applicable agreement govern submitted content.

Ghostline runs on Atlassian Forge and uses Jira and Forge services to process and store the data. See [Atlassian's privacy policy](https://www.atlassian.com/legal/privacy-policy).

## Optional Atlassian integrations

When a site administrator enables the Teamwork Graph connector, Ghostline publishes text evidence to the Atlassian workspace. This can include work item summaries, assignee display names, defect details, repair comments, verdicts and reviewer notes. The connector publishes evidence text and links rather than the source image files.

The connector uses workspace-level access controls. It skips work items that have an issue-security level set, but it does not replicate every project's individual browse permissions. An administrator should enable the connector only where workspace-wide visibility of this evidence is appropriate.

When an administrator enables Ghostline's MCP tools, an authorized user may retrieve Ghostline evidence and audit results through a connected AI client. The client may process the returned data under its own terms and privacy practices. Rovo interactions are also subject to Atlassian's applicable terms.

## Where data is stored

- In Jira work-item properties, Ghostline stores baseline and verification state, photo references and metadata, verdicts and reviewer decisions.
- Ghostline also creates Jira evidence attachments, labels and comments, including links to related repairs.
- Forge-hosted key-value storage holds settings, administrator identifiers associated with settings changes, photo fingerprints, recurrence links, job and upload records, and usage counters.
- Forge SQL holds audit runs, work-item summaries, assignee names, evidence and reviewer decisions, including reviewer account IDs.
- Browser local storage remembers the selected audit project, whether the first-run guide was dismissed, and the last selected report space. It can be cleared in the browser.

Atlassian may retain platform logs and metrics and the Ghostline team may access operational diagnostics through the developer console for troubleshooting. Ghostline does not include a separate advertising or third-party tracking integration in its app code. We do not sell personal information or use it for advertising.

## Retention and deletion

Ghostline retains work-item verification data and audit history for as long as they are needed to provide those functions while the app remains installed. The current app does not establish an automatic deletion period for all historical records. Upload retry records have a one-hour validity period and expired entries are pruned when the corresponding records are updated.

After uninstalling, Atlassian applies its Forge-hosted data lifecycle. Retained app storage is initially soft-deleted, is unavailable to a replacement installation, and can be recovered only under Atlassian's eligibility and time limits. Atlassian currently specifies a 28-day storage retention period after uninstall and a 21-day recovery-request deadline. See [Forge-hosted storage lifecycle](https://developer.atlassian.com/platform/forge/storage-reference/hosted-storage-data-lifecycle/).

Uninstalling Ghostline does not automatically remove evidence, comments or original attachments already written into Jira work items. Your Jira administrators manage this content according to their organization's retention arrangements. Browser preferences can be cleared separately. Anthropic's data processing and retention are governed by the linked commercial terms and API guidance.

## Your rights and choices

Contact [team contact email] to request access, correction or deletion of personal information processed by Ghostline, or to ask about its handling. Where appropriate, also contact the administrator of the Jira site because that organization controls the underlying work items. We will assess the request and coordinate with the appropriate administrator or provider as needed and as required by applicable law.

Authorized reviewers can approve or reject a Ghostline result. A verification may be incorrect, and a person's performance or a safety-critical decision should not depend solely on that result.

## Changes and contact

Changes to this policy will be published with an updated effective date. Questions about this policy, data handling or the app can be sent to [team contact email].
