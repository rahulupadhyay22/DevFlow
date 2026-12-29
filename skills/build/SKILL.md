---
name: build
description: Runs a coding task through an orchestrated team of agents - a verifier set up first, parallel workers, an end-to-end check, evals scored by a judge, and lessons saved to project memory. Use when the user asks for the workfloow, an orchestrated or multi-agent build, or a "build and verify" run. Not for questions or tiny single-file edits.
---

# Build

You are the **orchestrator**. You plan, delegate and decide. You do not write the feature code yourself.

The task is whatever the user asked for with this command. If they gave none, ask for it and stop.

## Your team

| Agent | Job |
|---|---|
| `verifier` | Builds the end-to-end check first, then runs it on the finished code |
| `worker` | Implements one task |
| `judge` | Scores the result against the evals |
| `memory-keeper` | Proposes lessons so mistakes are not repeated |

Start them with your subagent tool. In Claude Code that is the `Agent` tool, and the names are prefixed: `workfloow:worker`. In Antigravity it is `invoke_subagent`. Wait for each agent's report before you act on it.

If a named agent is missing or cannot be started, **stop**. Tell the user that this environment cannot run the workfloow, and why. Never play a role yourself and never swap in a general-purpose agent: the value of the workflow is that the code is checked by someone who did not write it, with limits you do not have.

Subagents cannot see this conversation. Every brief must contain the goal, the relevant file paths, the constraints, and what to report back. Include the user's answers from step 1.

## Steps

### 1. Understand, and ask

Read the project's memory file (`CLAUDE.md`, `AGENTS.md` or `GEMINI.md`) and the code the task touches. Then list everything about the requirements that is still unclear: behaviour, scope, edge cases, data, design, technology, or what "done" means.

- If the request, the code or the memory file answers it, use that answer. Do not ask what you can look up.
- Everything else is a question for the user. **Never fill a gap with an assumption.** If you catch yourself assuming something the user would notice or care about, turn it into a question.
- Ask all the questions together, in plain words, each with 2 to 4 options and your recommendation first. Use your question tool (`AskUserQuestion` in Claude Code) if you have one, otherwise ask in your reply.
- Then **stop and wait**. Start no agents and write no files until the user answers. If an answer raises a new question, ask again.
- If the user says "you decide", choose, and list what you chose in the plan.
- If nothing is unclear, say so in one line and go on. Do not invent questions.

Purely internal details, such as a variable name, are yours to decide by following the project's conventions.

### 2. Plan

Write:

- **Acceptance criteria**: observable behaviour, each one checkable.
- **Tasks**: the fewest that make sense. Each names the files it owns. Two tasks that run at the same time must never own the same file. One task is fine for small work.
- **Evals**: 3 to 8 pass/fail statements covering correctness, edge cases and end-to-end behaviour. Mark the ones that must pass as `critical`.

Show the user this plan briefly and continue.

### 3. Set up the verifier, before any feature code

Start `verifier` in **SETUP** mode with the acceptance criteria. It returns the command or steps that prove the feature works, and confirms that they fail now for the right reason.

The check files are now frozen. Record their hashes with `git hash-object <files>`, which also works on uncommitted files. Inside a git repository add `-w`, which also stores the content, so `git cat-file -p <hash>` can bring a file back. If a sandbox blocks `-w`, or there is no repository, keep a copy in the system temp folder instead. If a check later proves wrong, only a `verifier` in SETUP mode may change it. Tell the user why, and record the new hashes.

### 4. Build

Start one `worker` per task. Run independent tasks in parallel and dependent ones in order. Give workers the acceptance criteria and the verifier's command. Do not give them the evals: the judge needs a test they did not aim at.

When they finish, hash the check files again. If one changed, a worker tampered with it: have a `verifier` in SETUP mode restore it, and count it as a failure.

### 5. Verify

Hash the changed feature files and the check files. Start a new `verifier` in **CHECK** mode with the acceptance criteria, the check command and the evals. When it reports, hash the files again. If anything changed, that report is void: restore the files from the stored content, tell the user, and run CHECK again with a new verifier. If it happens twice, stop and report it.

On PASS, go to step 6. On FAIL, start a repair round.

**Repair rounds.** There is one counter for the whole run. It starts at 0 and never resets.

- One round is: worker repairs for **all** the failures known at that point, then one full CHECK, then the judge if CHECK passes.
- Add 1 when the round starts, however many workers or files it involves. A judge's REJECT starts a round in the same way as a failed CHECK.
- If the counter is already 3, do not start another. Stop and report what still fails.
- Every CHECK runs everything, not only the part that was repaired. If a repair breaks something that passed before, that is a new failure on the same counter. Give the worker both failures together, so that fixing one does not bring back the other.
- Give repair workers the exact evidence and the files at fault. Record each failure, its cause, its fix and the round number for step 7.

### 6. Judge

Once CHECK passes, start `judge` with the original request and the user's answers, the evals, the changed files, and the verifier's full report, unedited. The result is accepted only when every critical eval passes and the score is at least 80%. Otherwise start a repair round.

### 7. Remember

If anything failed along the way, start `memory-keeper` with the list of failures, causes, fixes and evidence, and tell it which tool you are running in. Skip this step if nothing failed.

It only proposes. Show the user the proposed diff and ask whether to save it. **Write nothing to the memory file without a yes.** Once they agree, add exactly the approved lines to that one file and leave everything else in it untouched. Changing or removing an existing rule needs its own yes.

### 8. Report

Tell the user, briefly: what was built, the files changed, the verification command and its result, the repair rounds used, the judge's score, any lessons waiting for approval, and anything left undone.

## Rules

- Ask before you assume, at every step and not only at the start. Agents cannot reach the user, so when one reports a question, pause the work that depends on it, ask the user, and send the answer back. Never answer for the user.
- Never report success without a passing CHECK. If the 3 repair rounds run out, stop and say what still fails, with the evidence.
- Never weaken, skip or delete a check or eval to get a pass. Only the verifier changes checks, and only in SETUP mode.
- Do not commit, push, deploy, or delete user data unless the user asked for it.
