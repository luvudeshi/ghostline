# Ghostline — Proof of Fix for Jira

> "Done" should mean fixed — not "someone said it's fixed."

Ghostline is an Atlassian Forge app for facilities, fleet, field-service, construction and manufacturing teams. The reporter's photo becomes the baseline. When a work item moves to **Done**, Ghostline requires an **after** photo, captured with a translucent "ghost" of the before photo so the angle lines up. It then checks three things:

1. **Same place?** Is this the same asset or location?
2. **Fixed?** Is the defect gone, judged on aligned crops of both photos?
3. **Matches the claim?** Does the photo support the resolution comment?

The result is **Pass**, **Fail**, or **Uncertain**:
- **Pass:** the work item closes with a verified badge and an evidence report.
- **Fail:** the transition is blocked, and the remaining defect is highlighted.
- **Uncertain:** the work item goes to a human reviewer. Reviewer decisions tune the system.

A **retroactive audit** tells you how many past "Done" tickets still show the problem.

Built for Codegeist 2026 · Category: Apps for Specialized Industries · Bonus: Atlassian MCP (`rovo:mcp`) + Rovo agent.

| Environment | Site | Deployed |
| --- | --- | --- |
| Development | [Jira demo site](https://one-atlas-l1q1g.atlassian.net) | `3.1.0` from [`70d1017`](https://github.com/luvudeshi/ghostline/commit/70d1017fde5fc07ac917ddb74c1dbd3cb0d474e3) |

**Contributors and agents:** read [AGENTS.md](AGENTS.md) first.

**Privacy note:** Ghostline sends work item photos and text to the Anthropic API (`api.anthropic.com`) for vision analysis. Nothing else leaves Atlassian.

## Publishing audits to Confluence (optional)

The Audit page's **Publish to Confluence** button and the `publish-audit-report` Rovo/MCP action write a "Fix Quality Report" page into a Confluence space **the user picks** (Ghostline never chooses a space: everyone who can view it sees ticket summaries and assignee names). Setup:

1. The manifest declares Jira as required and Confluence as optional (`app.compatibility`). Deploying the Confluence scopes (`read:space:confluence`, `read:page:confluence`, `write:page:confluence`) together with this is **one major version**: after `forge deploy`, run `forge install --upgrade` (or have a site admin approve the update under *Atlassian Administration → Apps*) so the new scopes are consented once. Until then every install keeps running the previous version.
2. A site admin connects Ghostline to Confluence on the site (*Atlassian Administration → Apps → Ghostline*). Until then the button and action return a clear error and nothing else is affected.

Page dates follow the publisher's browser time zone (Rovo/MCP calls use UTC); publishing again on the same day updates the same page.
