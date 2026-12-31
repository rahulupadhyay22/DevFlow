# Workfloow

One command that runs a coding task through a team of agents instead of one long prompt loop. Made for **Claude Code** and **Google Antigravity**. Real builds with Antigravity are **NOT TESTED** for v0.3.1.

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

It records your project before any agent starts, and compares it after every step. If a file that nobody was meant to touch changes, or a secret file such as `.env`, or someone makes a commit, it stops and asks you. It never undoes a commit and does not suggest a command for it: what happens next is your decision.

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
/plugin marketplace add rahulupadhyay22/DevFlow
```

```
/plugin install workfloow@workfloow
```

### Antigravity

In a terminal:

```
agy plugin install https://github.com/rahulupadhyay22/DevFlow
```

### What you need

Node.js and Git. Workfloow is tested on Node 22 and 24. The script refuses versions below 18, and 18 to 21 and 23 are not tested. Without Node or Git a build stops and says so. Your project does not have to be a Git repository. The first time, your tool may ask you to allow the `node` command that checks your project.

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

## How changes are checked

A small script, `skills/build/scripts/integrity.mjs`, does this. It needs no packages and sends nothing anywhere.

| What | How |
|---|---|
| Start | Before any agent starts, it records your files, your uncommitted work, the commit, the branches and what is staged |
| Plan | The plan, with its acceptance criteria and evals, is saved and frozen before any project file changes. Without that, or if `plan.md` was changed afterwards, nothing gets `OK`. A later change needs your yes, and the script then shows the old and the new lines. A plan with a secret in it is refused: the script names the line, and replaces the value in `plan.md` |
| Diff | After every step and every repair it makes a new diff from the start to now, so an edit that was committed is still in it. Your own earlier changes are listed apart |
| Reviews | The judges read that diff. Each has to copy its IDs, name every changed file and quote every important removed line. The security judge also has to say what the line protected, what somebody could do without it, where that is done now, and how serious it is. If anything is missing, or more than 150 important lines were removed at once, the review counts as `UNPROVEN` |
| Secret files | `.env`, `.env.*`, private keys and credentials are compared by fingerprint. Only the path and "added", "modified" or "deleted" are ever shown. No copy is kept, so Workfloow cannot bring one back |
| Secrets in code | The value is replaced by `<secret ...>`. The rest of the line stays visible |
| Ignored files | Compared by fingerprint, and listed. A change to a secret one stops the build. If a task makes an ignored file, no judge can see its content, so the reviews are `UNPROVEN` |
| Snapshot | It is checked before every use. If it was changed or damaged, or if files keep changing while it is made, the result is `ERROR`, never `OK` |

It works in a new folder in your project, such as `.workfloow-1a2b3c4d5e6f`, which Git ignores. It is removed at the end. If a build is cut off, the folder stays, and the next build asks before it removes it. A folder that Workfloow did not make is never touched.

**Speed**

Measured on Windows 11 (Intel i5-13420H, Node 24) with 20,000 small source files of about 3 KB, three rounds:

| | Time |
|---|---|
| First snapshot, at the start of a build | 11 to 13 seconds |
| Freezing the plan, once | about as long as a comparison |
| Each later comparison | 9 to 14 seconds |

A build makes several comparisons. Every file is read again each time, because file dates can be wrong. A project with only a few files took about 2 to 3 seconds each time.

**File attributes and permissions**

| | Monitored | Not monitored |
|---|---|---|
| Windows | read-only, hidden and system flags, links, the executable bit that Git records, access rights of secret files | access rights of other files, alternate data streams, encryption and other flags |
| macOS and Linux | permission bits, including executable, setuid and setgid, owner and group, links, the executable bit that Git records | ACLs, extended attributes, macOS file flags, SELinux labels |

Every report names the folders that were skipped, what is monitored and what never is. That no folder was skipped does not mean that everything is monitored.

**What it cannot promise**

- **Secrets:** they are found by file name and by known patterns. A secret that is split up, encoded, or stored under an ordinary name can end up in the diff or in the plan. The programs that agents run can also print one.
- **Binary and very large files** (over 5 MB, or with very long lines): it sees that they changed, but nobody can review them. The review is then `UNPROVEN`, and you decide.
- **Folders that are not searched:** `.git`, `node_modules`, virtual environments and tool caches, and build output such as `dist` or `build` if Git ignores it. The report names them. Changes to Git hooks and Git settings are not seen.
- **Ignored files over 64 MB** are compared by size and time only.
- **Who did it:** it sees what changed, not who changed it.
- **Exact quotes** prove that a judge had the diff, not that its opinion is right.

## Known limitations

- **Shared files:** workers share your project folder. Two that run at the same time are never given the same file, and afterwards every changed file is compared with the plan. If a worker secretly changes a file that another worker owns, that may still be missed, so read the diff.
- **AI reviews:** the reviews are done by an AI reading your code. They can miss problems, and they do not replace a professional security audit.
- **Design advice:** the design is an AI's recommendation, based on your code and your answers. It can be wrong, so read it before you approve it.
- **The plan in the chat:** if you say "go ahead" without approving the plan first, the AI should still show it, but it may not appear in the chat. In 29 test builds it never did. It is in `plan.md` in the run folder until the build ends. Leave out "go ahead" if you want to see and approve the plan first.
- **The frozen plan:** the main AI holds the seal, the key that protects the record, so the script cannot stop the main AI itself from changing the frozen plan or from saying that you approved it. It does notice when anybody without the seal, such as a worker, changes the plan or the record.
- **Rules, not locks:** the approval step, the repair limit and the other rules are instructions that the AI follows. Nothing in code enforces them, except the read-only limits below. The integrity script works the same way every time, within the limits above, but the AI has to run it and to respect what it says.
- **Not fully validated:** for v0.3.1, real builds have only been tested with Claude Code on Windows, with small projects. Real builds with Antigravity are **NOT TESTED**: only the plugin's format was checked there. Large projects, macOS and real builds on Linux have not been tested, and neither has a build with a performance target.
- **Antigravity runs from the command line:** a run started with `agy -p` sometimes ends before the agents report back. If you get no final report, the work was not checked: run it again.

## What each agent can do

| Agent | Read | Edit files | Run commands |
|---|---|---|---|
| worker | yes | yes | yes |
| verifier | yes | creates check files only | yes |
| judge | yes | no | no |
| memory-keeper | yes | no | no |

The judge and memory-keeper limits are enforced by the tool, not just requested. The verifier needs commands and file creation to do its job, so "check files only" is an instruction; the orchestrator compares file hashes and the whole project to catch a breach. In Antigravity, every agent can also use the MCP servers you have connected.

## Change it

Everything is plain Markdown, except the integrity script. The steps, gates, retry limit and pass mark are in `skills/build/SKILL.md`; each agent's role is in `agents/` (Antigravity) and `claude/agents/` (Claude Code). The two tools name their tools differently, so there are two copies: change the text in both. The tests fail if they differ.

To try local changes in Claude Code: `claude --plugin-dir .`

Before you release, run the tests:

- `node --test tests/plugin.test.mjs`: fast structure checks, also run by CI
- `node --test tests/integrity.test.mjs`: tests of the integrity script in temporary folders, also run by CI. They take a few minutes on Windows
- `node tests/live.mjs claude` or `node tests/live.mjs antigravity`: real builds in temporary folders, including sabotaged workers and reviewers, and code with known flaws. This uses your own account and tokens.

When you release a change, raise `version` in both `plugin.json` and `.claude-plugin/plugin.json`.

## License

MIT
