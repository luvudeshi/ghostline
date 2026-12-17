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
claude mcp add --transport http ghostline https://mcp.atlassian.com/forge/<APP_ID>
```
Then run `/mcp` in Claude Code and sign in with Atlassian. A site admin must first enable the tools: **Admin → Apps → Sites → *site* → Connected apps → Ghostline → Tools**. The full steps are in [SKILL.md](SKILL.md).

## Try it
- "Is FAC-12 really fixed?"
- "Audit FAC for the last 6 months and tell me which vendor has the worst real fix rate."
- "What's waiting in the Ghostline review queue?"

## License
MIT. You may copy, modify and redistribute this skill.
