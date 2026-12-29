# Workfloow

One command that runs a coding task through a team of agents instead of one long prompt loop. Works in **Claude Code** and **Google Antigravity**.

```
your request
   ↓
orchestrator    asks about anything unclear, then shows you the plan and what will be tested
   ↓
you             approve the plan; nothing is written before that
   ↓
verifier        records what works today and builds the new checks first
   ↓
workers         write the code, in parallel where safe
   ↓
verifier        runs the new checks and the old tests; failures go back to a worker
   ↓
judge           reviews security and code quality, then gives a verdict based on evidence
   ↓
memory-keeper   proposes lessons for CLAUDE.md or AGENTS.md; you approve them
```

It asks before it assumes: if a requirement is unclear, it stops and checks with you before any code is written. To skip the approval step for one task, say "go ahead without approval" in your request. It stops after 3 repair rounds and tells you what still fails. If the reviews raise two false alarms, it asks you how to go on. It never commits or pushes unless you ask.

## What has to pass

| Gate | When |
|---|---|
| Functional: the new feature works | always |
| Regression: what worked before still works | always |
| Code quality: no input the code accepts breaks it | always |
| Security: no open door to data or abuse | always |
| Performance: meets your target | when speed matters for the change |
| API contract: existing callers are not broken | when the change touches something others use |

The work is accepted only if every requirement has evidence, every gate that applies passes, every critical eval passes and the overall score is at least 80%. Missing evidence counts as a failure. If a security finding needs a decision, such as who may use a feature, only you can accept the risk.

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
- The reviews are done by an AI reading your code. They catch real problems, but they are not a guarantee and do not replace a professional security audit.
- Workers share your project folder. Two that run at the same time never get the same file, and afterwards the changed files are compared with the plan. A worker that secretly changes a file another worker owns may not be noticed, so read the diff.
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

Everything is plain Markdown. The steps, gates, retry limit and pass mark are in `skills/build/SKILL.md`; each agent's role is in `agents/` (Antigravity) and `claude/agents/` (Claude Code). The two tools name their tools differently, so there are two copies: change the text in both. The tests fail if they differ.

To try local changes in Claude Code: `claude --plugin-dir .`

Before you release, run the tests:

- `node --test tests/plugin.test.mjs`: fast structure checks, also run by CI
- `node tests/live.mjs claude` or `node tests/live.mjs antigravity`: real builds in temporary folders, including sabotaged workers and reviewers, and code with known flaws. This uses your own account and tokens.

When you release a change, raise `version` in both `plugin.json` and `.claude-plugin/plugin.json`.

## License

MIT
