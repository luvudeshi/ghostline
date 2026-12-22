# Ghostline privacy policy

**Effective date: December 19, 2026**

**App operator:** Ghostline team (Codegeist 2026)

**Privacy and support contact:** [Ghostline support](https://github.com/luvudeshi/ghostline/issues)

Ghostline helps facilities and maintenance teams use photos to check whether a reported problem was repaired. This policy describes the data processed when Ghostline is installed on a Jira Cloud site, including its optional Atlassian Rovo and Teamwork Graph features.

## What we process and why

- **Jira work items and photos.** Ghostline reads before and after photo attachments, attachment identifiers and filenames, work item identifiers, project details, summary, description, status, labels, dates, and comments relevant to the repair. It selects the repair comment from unrestricted comments, excluding app-authored comments and restricted or internal notes. These inputs support baseline analysis, verification, the Done gate, and audits of completed work.
- **People and review decisions.** Ghostline reads the relevant Atlassian account identifiers for reporters, assignees, attachment uploaders, comment authors, reviewers, and administrators to match evidence to repairs, check review permissions, and record decisions. Audit records can store assignee display names or contractor labels. Review decisions and settings changes can store Atlassian account IDs, notes, decisions and dates. When someone captures an after photo in the Ghostline panel, the app stores that person's account ID with the photo's file name and the time, so that they can't review their own fix. Ghostline does not use account email addresses or avatars in its repair checks.
- **Photo metadata and fingerprints.** Where available, the app reads embedded capture times, time offsets, GPS coordinates and camera make/model. GPS is used to compare the distance between before and after photos. Camera make and model are read during parsing and dropped. The latest version stores the distance in metres and the location-check result in the work item, with no raw GPS coordinates or photo uploader account IDs written to new or rewritten Ghostline issue properties. Older properties can still contain precise latitude/longitude and account IDs until updated. Original Jira attachments can retain their embedded metadata. The camera stream stays in the browser, and only the captured photo is uploaded. The latest panel removes GPS metadata from both camera and file-picker uploads while preserving available capture time. Earlier versions could preserve GPS in file-picker uploads. Ghostline does not request the device's current location.
- **Results and operations.** The app processes defect descriptions, model-generated findings and confidence estimates, photo-check flags, reviewer decisions, audit history, and recurrence links. It also records application settings, job and upload state, and aggregated model usage, estimated cost and latency for the administrator's usage view.

The installing organization controls which work items, photos, and comments are used. When an image is attached to any work item on the site, Ghostline reads it as a possible before photo, whether or not that project's workflow has the Done gate. Photos and text may contain information about people, their workplaces or locations. Use only content that your organization is authorized to process.

## What leaves Atlassian

**Ghostline sends re-encoded before/after photos and close-up crops, relevant work-item text (summary, description and repair comment), model findings, and recent reviewer decisions and notes to the Anthropic API (api.anthropic.com) for repair verification.** Recurrence checks can also send an earlier work item's after photo with the current before photo and relevant summary and baseline details. Ghostline's configured backend egress is limited to that API.

Anthropic receives image dimensions and the image pixels as re-encoded JPEG data. The image encoder removes embedded EXIF metadata. GPS coordinates, capture-time fields, camera make/model, attachment identifiers, Atlassian account IDs and profile names are not included as separate request fields. The model can still see or infer personal information appearing in image pixels or work-item text, including names and locations. Jira mentions in descriptions or comments are rendered as display text, which may contain a person's name. The app's administrator connection test sends the selected model identifier and API authentication to Anthropic.

Anthropic processes this content under its commercial API agreement. Its own [Commercial Terms](https://www.anthropic.com/legal/commercial-terms), [commercial data retention guidance](https://privacy.claude.com/en/articles/7996866-how-long-do-you-store-my-organization-s-data), and [Privacy Policy](https://www.anthropic.com/legal/privacy) explain its practices. The Privacy Policy distinguishes its business offerings from individual services. The API workspace's configuration and applicable agreement govern submitted content.

Ghostline runs on Atlassian Forge and uses Jira and Forge services to process and store the data. See [Atlassian's privacy policy](https://www.atlassian.com/legal/privacy-policy).

## Optional Atlassian integrations

When a site administrator enables the Teamwork Graph connector, Ghostline publishes text evidence to the Atlassian workspace. This can include work item summaries, assignee display names, defect details, repair comments, verdicts and reviewer notes. The connector publishes evidence text and links rather than the source image files.

The connector uses workspace-level access controls. It skips work items that have an issue-security level set, but it does not replicate every project's individual browse permissions. An administrator should enable the connector only where workspace-wide visibility of this evidence is appropriate.

When an administrator enables Ghostline's MCP tools, an authorized user may retrieve Ghostline evidence and audit results through a connected AI client. The client may process the returned data under its own terms and privacy practices. Rovo interactions are also subject to Atlassian's applicable terms.

## Where data is stored

- In Jira work-item properties, Ghostline stores baseline and verification state, photo references, capture times, fingerprints, verdicts and reviewer decisions. The latest version removes raw coordinates and account IDs from newly written properties. Existing properties from older versions are minimized when rewritten.
- Ghostline also creates Jira evidence attachments, labels and comments, including links to related repairs.
- When a user confirms it in the work item panel, Ghostline creates one root-cause work item, as that user, in the same project. It copies the work item's summary, and the visit dates, how long each repair held and the technicians' repair comments from earlier work items in the same project, into the new work item. Nothing is copied from a work item that has an issue security level. Ghostline labels the new work item and links it to those work items.
- Forge-hosted key-value storage holds settings, administrator identifiers associated with settings changes, the account ID of whoever captured each after photo in the panel, photo fingerprints, recurrence links, job and upload records, the key of a root-cause work item that Jira did not link or label, and usage counters. It also stores small JPEG copies of the two defect-area crops from live verification (up to 384 pixels on the longest edge in the initial encoding), so users can see the image regions compared by the model.
- Forge SQL holds audit runs, work-item summaries, assignee names, evidence and reviewer decisions, including reviewer account IDs.
- Browser local storage remembers the selected audit project, whether the first-run guide was dismissed, the last sample work item the Done gate blocked during the first-run guide (its key, the gate message, its Ghostline status and when), whether the sample tour in the work item panel was hidden, and the last selected report space. It can be cleared in the browser.

Atlassian may retain platform logs and metrics and the Ghostline team may access operational diagnostics through the developer console for troubleshooting. Ghostline does not include a separate advertising or third-party tracking integration in its app code. We do not sell personal information or use it for advertising.

## Retention and deletion

Ghostline retains work-item verification data and audit history to provide those functions while the app remains installed. Across historical records, there is no general automatic expiration period. Upload retry records have a one-hour validity period and expired entries are pruned when the corresponding records are updated. When a Jira work item is deleted, the latest app attempts to remove its associated photo fingerprints, stored crops, job and upload records, records of who captured its after photos, kept root-cause work item key, review and audit rows, recurrence links and Teamwork Graph evidence. Cleanup steps can fail independently, so contact support if data remains. Older app versions did not have this cleanup handler.

For installations with the personal-data reporting permission, the latest version is designed to report retained reviewer, administrator and photo-capturer account IDs and associated timestamps to Atlassian approximately weekly. When Atlassian reports a closed account, the app removes those identifiers from review records, settings and calibration records while leaving the anonymous decisions, and deletes that account's photo-capture records. Installations without the permission cannot perform that reporting. This process does not automatically erase personal information in free text, assignee display names, Jira content or older issue properties. See [Atlassian's user privacy guidance](https://developer.atlassian.com/platform/forge/user-privacy-guidelines/).

After uninstalling, Atlassian applies its Forge-hosted data lifecycle. Retained app storage is initially soft-deleted, is unavailable to a replacement installation, and can be recovered only under Atlassian's eligibility and time limits. Atlassian currently specifies a 28-day storage retention period after uninstall and a 21-day recovery-request deadline. See [Forge-hosted storage lifecycle](https://developer.atlassian.com/platform/forge/storage-reference/hosted-storage-data-lifecycle/).

Uninstalling Ghostline does not automatically remove evidence attachments, comments, labels, links, root-cause work items or original attachments already written into Jira work items. Your Jira administrators manage this content according to their organization's retention arrangements. For an enabled Teamwork Graph connection, disconnecting the connector removes its associated graph objects under Atlassian's [connector lifecycle](https://developer.atlassian.com/platform/forge/manifest-reference/modules/teamwork-graph-connector/). Browser preferences can be cleared separately. Anthropic's data processing and retention are governed by the linked commercial terms and API guidance.

## Your rights and choices

Contact [Ghostline support](https://github.com/luvudeshi/ghostline/issues) to request access, correction or deletion of personal information processed by Ghostline, or to ask about its handling. GitHub issues are public. For a private request, open a brief issue asking for a private contact channel without including personal data, photos or confidential work-item details. Where appropriate, also contact the administrator of the Jira site because that organization controls the underlying work items. We will assess requests and coordinate with the appropriate administrator or provider as needed and as required by applicable law.

Authorized reviewers can approve or reject a Ghostline result. A verification may be incorrect, and a person's performance or a safety-critical decision should not depend solely on that result.

## Changes and contact

Changes to this policy will be published with an updated effective date. Questions about this policy, data handling or the app can be sent through [Ghostline support](https://github.com/luvudeshi/ghostline/issues).
