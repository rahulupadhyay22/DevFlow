# Workfloow

One command that runs a coding task through a team of agents instead of one long prompt loop. Works in **Claude Code** and **Google Antigravity**.

```
your request
   ↓
orchestrator    asks you about anything unclear, then plans tasks, acceptance criteria and evals
   ↓
verifier        builds the end-to-end check first
   ↓
workers         write the code, in parallel where safe
   ↓
verifier        runs the check; failures go back to a worker
   ↓
judge           scores the result against the evals
   ↓
memory-keeper   proposes lessons for CLAUDE.md or AGENTS.md; you approve them
```

It asks before it assumes: if a requirement is unclear, it stops and checks with you before any code is written. It stops after 3 repair rounds and tells you what still fails. It never commits or pushes unless you ask.

## Install

### Claude Code

Run these inside Claude Code, one at a time:

```
/plugin marketplace add rahulupadhyay22/my-own-workflow
```

```
/plugin install workfloow@workfloow
```

### Antigravity

In a terminal:

```
agy plugin install https://github.com/rahulupadhyay22/my-own-workflow
```

## Use

Claude Code:

```
/workfloow:build add password reset by email
```

Antigravity:

```
/build add password reset by email
```

You can also ask in plain words: "use the workfloow to add password reset by email".

## Good to know

- It uses noticeably more tokens than a single prompt, because every agent works in its own context. Use it for real features, not one-line edits.
- It may add test files to your project. Review them like any other change. Lessons are saved only after you approve them.
- It needs a tool that can start subagents. If it cannot start its team, it stops instead of checking its own work.
- Agents run commands in your project, under your tool's normal permission prompts.

## What each agent can do

| Agent | Read | Edit files | Run commands |
|---|---|---|---|
| worker | yes | yes | yes |
| verifier | yes | creates check files only | yes |
| judge | yes | no | no |
| memory-keeper | yes | no | no |

The judge and memory-keeper limits are enforced by the tool, not just requested. The verifier needs commands and file creation to do its job, so "check files only" is an instruction; the orchestrator compares file hashes to catch a breach. In Antigravity, every agent can also use the MCP servers you have connected.

## Change it

Everything is plain Markdown. The steps, retry limit and pass mark are in `skills/build/SKILL.md`; each agent's role is in `agents/` (Antigravity) and `claude/agents/` (Claude Code). The two tools name their tools differently, so there are two copies: change the text in both. The tests fail if they differ.

To try local changes in Claude Code: `claude --plugin-dir .`

Before you release, run the tests:

- `node --test tests/plugin.test.mjs`: fast structure checks, also run by CI
- `node tests/live.mjs claude` or `node tests/live.mjs antigravity`: real builds in temporary folders, including a sabotaged worker to exercise the repair loop. This uses your own account and tokens.

When you release a change, raise `version` in both `plugin.json` and `.claude-plugin/plugin.json`.

## License

MIT
