# Ghostline in the Teamwork Graph

Ghostline publishes its proof-of-fix evidence into the **Teamwork Graph** with a Forge `graph:connector`. Each verified, failed or reviewed work item gets one **`atlassian:document`** object, **associated to its Jira work item**. Rovo Search, Rovo Chat, Rovo agents and anything else that reads the graph then see the evidence next to the ticket, without calling Ghostline.

A question like *"Is FAC-12 really fixed?"* or *"Which pump repairs in FAC failed photo verification?"* can be answered from graph context. The answer comes with the verdict, the three verification answers, the forensic flags and the reviewer's decision.

## What is connected

| | |
|---|---|
| Module | `graph:connector` → key `ghostline-evidence-connector`, name **Ghostline proof-of-fix evidence** (`manifest.yml`) |
| Object type | `atlassian:document` (category `DOCUMENT`, `text/plain`) |
| Object id | `ghostline-evidence-<jira issue id>`. It is an upsert: re-verifying or reviewing a work item replaces its document. |
| Association | `issueIdOrKeys: [<work item key>]`. The document shows up as context on the work item. |
| URL | `https://<site>/browse/<KEY>`. Opening the search result opens the work item, where the panel holds the photos. |
| Content | A plain-text evidence summary covering: outcome and gate effect, confidence, defect from the BEFORE photo, location, the 3 answers (same place? defect gone? matches the resolution comment?), the technician's comment, the model's reasons, forensic flags (reused photo, EXIF time, GPS), reviewer decision and note, recurrence links, the assignee, and the evidence attachment id. |
| Labels | `ghostline`, `proof-of-fix`, `ghostline-<status>` |
| Capabilities | `replicatesPermissions: false`, `syncFidelity: upsert`, `supportsIncrementalSync: true` |
| Permissions | `ATLASSIAN_WORKSPACE`. The connector docs require this for connectors that don't use end-user OAuth. Anyone in the workspace can find the evidence summary, but not the photos. The admin sees this before connecting. |
| Scopes | `read:object:jira`, `write:object:jira`, `delete:object:jira` |

### When documents are published

1. **Live verdicts.** After the verify job applies its Jira effects (comment, evidence PNG, labels), `src/jobs/effects.js` calls `publishEvidence()`. The call is best-effort: it is wrapped in try/catch and can never fail the job.
2. **Reviewer decisions.** Approve or reject in the review queue republishes the document with the override status and the reviewer's note (`src/resolvers/audit.js` → `applyReview`).
3. **Backfill on connect.** When an admin creates the connection, `onConnectionChange` (`CREATED`) stores the `connectionId` in KVS (`twg:connection`). It then publishes existing verdicts across all projects, using one JQL search (`ghostlineStatus in (...)` with the `ghostline` property inlined) and batched `setObjects` calls of up to 100. It stops after a 15 s budget.
4. **Backfill on demand.** The audit page footer shows a **Teamwork Graph** strip: connected or not, when evidence was last published, and the last error. Its **Publish FAC verdicts** button calls the `publishEvidenceToGraph` resolver for the selected project.

Before the connection exists, every publish is a silent no-op (`{ skipped: 'no-connection' }`). Ghostline works the same with or without the graph. When the connection is deleted (`DELETED`), Ghostline forgets the `connectionId`, and Atlassian removes the connection's objects itself.

### Code

| File | What |
|---|---|
| `src/graph/connector.js` | `onConnectionChange` lifecycle handler (`index.twgConnectionChange`) |
| `src/graph/publish.js` | `buildEvidenceObject()` / `buildEvidenceText()` (pure), `publishEvidence(issueKey, state)`, chunked `sendObjects()` with timeout |
| `src/graph/backfill.js` | `backfillEvidence({projectKey, budgetMs})`, `graphStatus()`, the resolver handlers |
| `src/graph/connection.js` | KVS state: `twg:connection`, `twg:stats` |
| `static/audit/src/components/TeamworkGraphStatus.jsx` | Audit page strip and publish button |
| `test/graph.test.js` | Object shape, text, chunking, no-connection, failure paths, lifecycle (25 tests) |

## How a site admin creates the connection

The app must be **deployed with the graph:connector module and installed (or upgraded) on the Jira site**. The new `object:jira` scopes need the upgrade consent: `forge install --upgrade` on dev sites, or accepting the update on the install link.

1. Go to **admin.atlassian.com**, then **Apps** → select the site → **Connected apps**.
2. Find **Ghostline** → **View app details** → **Connections** tab.
3. Under **Teamwork Graph connectors**, select **Connect** next to *Ghostline proof-of-fix evidence*. No form fields are needed. Give it a name, for example `Ghostline evidence`, and confirm.
4. Ghostline immediately publishes existing verdicts (up to about 15 s worth). In Jira, open **Apps → Ghostline Audit**. The footer strip should read **Teamwork Graph: connected**. Select **Publish FAC verdicts** to publish the rest of a project.

## What judges should see

1. In Ghostline Audit, the footer strip reads **Teamwork Graph: connected**, with a "last published … (FAC-x)" timestamp.
2. Verify a fix from the issue panel. When the verdict lands, the strip's "last published" moves to that work item.
3. In **Rovo Search**, search for `proof-of-fix evidence FAC` (or the defect, e.g. `oil leak pump`). The results include *"Proof-of-fix evidence FAC-12 Oil leak under pump 3: Verified fix"* from the **Ghostline proof-of-fix evidence** connector. Opening the result opens FAC-12.
4. In **Rovo Chat**, ask "Which FAC repairs failed Ghostline verification, and why?". Rovo answers from the graph documents: verdicts, reasons and flags such as *after_reused_from_other_issue*.
5. Approve an uncertain item in the review queue. The document updates to *"Fix approved by reviewer"* with the reviewer's note.

Graph indexing is asynchronous, so allow a minute or two before searching.

## Not done / notes

- **Consume side (reading the graph) is skipped.** `api.asUser().requestTeamworkGraph()` exists in the installed `@forge/api` 8.x. However, new apps may only use curated or persisted Cypher queries. A "work assigned to this user" query needs a saved query key plus per-object `read:graph:*` scopes, and we could not verify either offline. Missing scopes fail silently with empty results. We chose not to ship an unverifiable call. The by-assignee table keeps using JQL.
- **Icons** are inline SVG `data:` URIs because the repo is private and there's no public https host. If the admin screen doesn't render them, replace `icons.light/dark` with hosted https URLs. Nothing else depends on them.
- **No user mapping or `owners`.** Evidence is workspace-visible by design (see Permissions). A future version could add `auth.provider` and replicate Jira project permissions as `GROUP` principals.
