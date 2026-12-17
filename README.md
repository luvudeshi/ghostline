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

**Contributors and agents:** read [AGENTS.md](AGENTS.md) first.

**Privacy note:** Ghostline sends work item photos and text to the Anthropic API (`api.anthropic.com`) for vision analysis. Nothing else leaves Atlassian.
