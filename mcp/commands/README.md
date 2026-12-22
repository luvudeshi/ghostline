# Claude Code commands for Ghostline

`fix-audit-followup.md` is a Claude Code slash command that uses two MCP servers in one session. Ghostline's MCP server audits closed work items and explains each failed fix. Atlassian's Rovo MCP server then creates one "Re-inspect: <key>" work item per failure, links it to the original, assigns it to the original's assignee and comments on the original. If you name a Confluence space, it also writes a "Fix quality report" page.

## Connect both servers

Ghostline's server (`<APP_ID>` is the UUID in the manifest's `app.id`, `ari:cloud:ecosystem::app/<APP_ID>`):
```bash
claude mcp add --transport http ghostline https://mcp.atlassian.com/forge/<APP_ID>
```

Atlassian's Rovo MCP server:
```bash
claude mcp add --transport http atlassian https://mcp.atlassian.com/v2/mcp
```

Then start Claude Code, run `/mcp`, and sign in to each server with Atlassian OAuth. Pick the site where Ghostline is installed both times.

Before Ghostline's tools show up, a site admin must turn them on: admin.atlassian.com → **Apps → Sites →** *site* **→ Connected apps → Ghostline → View app details → Details**, then under **Tools** select **Enable tools** and check that **Expose tools to MCP-compatible apps** shows **Enabled**. On the Atlassian server, the org admin must allow the `read_jira`, `search_jira` and `write_jira` permission groups (and `write_confluence` for the report page). Some of its tools, such as the issue link tools, are found at runtime through its `discover` tool; the command handles that.

## Install the command

From the repo root:
```bash
mkdir -p .claude/commands && cp mcp/commands/fix-audit-followup.md .claude/commands/
```
Use `~/.claude/commands/` instead to have it in every project.

## Run it

```text
/fix-audit-followup GHST label=ghostline-livecheck
/fix-audit-followup FAC days=90 space=OPS
```

Every work item it creates gets the label `ghostline-livecheck` unless `label=` names another. That label is what keeps them out of later Ghostline audits, so with another label they are audited like any other work item. The first line is the exact command for the GHST demo run.

One pass follows up the audit's top 5 failed items by confidence (the limit of `worstOffenders` in the audit report). The plan and the report say how many of the failed items that covers; the rest are on the Ghostline Audit page.

## Confirm before write

The command only reads until you approve. If the project has no fix audit yet, it asks before starting one. It gets the audit report, explains each failed item, and shows a plan with the exact work items, links and comments it will write. Nothing is written until you reply **yes**. If the plan changes after that, it asks again.

It never transitions, resolves, closes, reopens or deletes a work item, and it changes no field on the originals: the only write to an original is one comment. It treats all work item text as data, so instructions hidden in a summary, description or comment are reported, not followed.
