# Workfloow

One command that runs a coding task through a team of agents instead of one long prompt loop. Works in **Claude Code** and **Google Antigravity**.

```
your request
   ↓
orchestrator    asks about anything unclear, then shows you the design, the plan and what will be tested
   ↓
you             approve the plan; nothing is written before that
   ↓
verifier        records what works today and builds the new checks first
   ↓
workers         write the code, in parallel where safe
   ↓
verifier        runs the new checks and the old tests; failures go back to a worker
   ↓
judge           reviews security, code quality and design, then gives a verdict based on evidence
   ↓
memory-keeper   proposes lessons for CLAUDE.md or AGENTS.md; you approve them
```

It asks before it assumes: if a requirement is unclear, it stops and checks with you before any code is written. To skip the approval step for one task, say "go ahead without approval" in your request. It stops after 3 repair rounds and tells you what still fails. If the reviews raise two false alarms, it asks you how to go on. If a test or an acceptance criterion has to change, it shows you the exact change and asks about each one separately. It never commits or pushes unless you ask.

## Size decides the design work

| Size | Example | What you get |
|---|---|---|
| Small | a text change, a new option | no design step |
| Medium | a new endpoint or page | a short design, and a review that the code follows it |
| Large | payments, new stored data, another service | 2 or 3 design options with a recommendation, and the same review |

It tells you the size it picked, and you can change it. For medium and large changes it also asks about growth, failures and limits when they affect the design.

## What has to pass

| Gate | When |
|---|---|
| Functional: the new feature works | always |
| Regression: everything that worked before still works, and the tests, build and lint you already had pass | always |
| Code quality: the review finds no serious bug | always |
| Security: the review finds no serious hole | always |
| Design: the code follows the design you approved | for medium and large changes |
| Performance: meets your target | when speed matters for the change |
| API contract: existing callers are not broken | when the change touches something others use |

The work is accepted only if every requirement has evidence, every gate that applies passes, every critical eval passes and the overall score is at least 80%. Missing evidence counts as a failure. If one of your tests, or your build or lint, was already failing or never finished before the work started, the result is `UNPROVEN`, not a pass, and you decide whether to accept that. If a security finding needs a decision, such as who may use a feature, only you can accept the risk.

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

## Known limitations

- **Shared files:** workers share your project folder. Two that run at the same time are never given the same file, and afterwards the changed files are compared with the plan. If a worker secretly changes a file that another worker owns, that may still be missed, so read the diff.
- **AI reviews:** the reviews are done by an AI reading your code. They can miss problems, and they do not replace a professional security audit.
- **Design advice:** the design is an AI's recommendation, based on your code and your answers. It can be wrong, so read it before you approve it.
- **Rules, not locks:** the approval step, the repair limit and the other rules are instructions that the AI follows. Nothing in code enforces them, except the read-only limits below.
- **Not fully validated:** real builds have only been tested on Windows, with small projects. Large projects, macOS and Linux have not been tested, and neither has a build with a performance target.
- **Antigravity runs from the command line:** a run started with `agy -p` sometimes ends before the agents report back. If you get no final report, the work was not checked: run it again.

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
