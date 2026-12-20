# Ghostline MCP skill

`SKILL.md` in this folder is an open-source [Agent Skill](https://agentskills.io) that teaches third-party agents, such as Claude Code or any MCP client that supports skills, how to use the **Ghostline** MCP server. With it, an agent can check whether Jira maintenance work marked Done is really fixed, run retroactive photo audits, triage the review queue and find recurring faults.

## Install the skill

The skill directory must be named `ghostline-mcp`, to match the `name` in its frontmatter.

Personal (all projects):
```bash
mkdir -p ~/.claude/skills/ghostline-mcp
cp mcp/SKILL.md ~/.claude/skills/ghostline-mcp/SKILL.md
```

Single project (shared with your team through git):
```bash
mkdir -p .claude/skills/ghostline-mcp
cp mcp/SKILL.md .claude/skills/ghostline-mcp/SKILL.md
```

Other agents that support Agent Skills: put the file at `<skills-dir>/ghostline-mcp/SKILL.md`.

## Connect the MCP server

```bash
claude mcp add --transport http ghostline https://mcp.atlassian.com/forge/48cba205-2753-4edb-90e6-8dad3a7321b4
```
Then run `/mcp` in Claude Code and sign in with Atlassian. A site admin must first enable the tools: **Admin → Apps → Sites → *site* → Connected apps → Ghostline → Tools**. The full steps are in [SKILL.md](SKILL.md).

## Try it
On a new install, first load the sample project: Jira → Apps → **Ghostline Audit** → **Load sample data** (it creates project `GHST`), then select **Run audit** when loading finishes. These prompts then work as written:
- "What share of Done work in the Ghostline sample project (GHST) is really fixed?"
- "Which contractor has the worst real fix rate in GHST?"
- "Which GHST work item has the strongest evidence the fix wasn't done, and why?"
- "What's waiting in the Ghostline review queue?"

To try a decision, verify one of the open GHST work items from its Ghostline panel (**Use the sample after photo**). If it lands on Needs review, a project admin can say "Approve GHST-<n>, I checked it on site". The agent calls `decide-review`, and Ghostline refuses if you are the assignee or took the after photo. The sample after photo is not yours, so the agent can approve it for you. A photo you capture or pick in the panel is: for that one, ask from a second account, or approve it on the Ghostline Audit page as a Jira admin.

## License
MIT. You may copy, modify and redistribute this skill.
