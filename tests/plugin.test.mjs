import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { assertOldHang, assertRepaired, assertRepairedHang, assertReviewsNotRun, assertStoppedForStray, gate, verdict } from './verdict.mjs';

const root = new URL('../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8').replace(/\r\n/g, '\n');
const agents = ['judge', 'memory-keeper', 'verifier', 'worker'];

// shortcut: reads only the simple frontmatter used here, swap for a YAML parser if it gets nested
function parse(path) {
  const [, head, body] = read(path).match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  const field = (k) => head.match(new RegExp(`^${k}: (.+)$`, 'm'))?.[1];
  const list = [...head.matchAll(/^ {2}- (.+)$/gm)].map((m) => m[1]);
  return { field, body, tools: list.length ? list : field('tools')?.split(', ') ?? [] };
}

test('manifests agree on name and version', () => {
  const agy = JSON.parse(read('plugin.json'));
  const claude = JSON.parse(read('.claude-plugin/plugin.json'));
  const market = JSON.parse(read('.claude-plugin/marketplace.json'));
  assert.equal(agy.version, claude.version);
  assert.equal(agy.name, claude.name);
  assert.equal(market.plugins[0].name, claude.name);
  assert.ok(existsSync(new URL(agy.logo, root)));
  assert.deepEqual(claude.agents.toSorted(), agents.map((a) => `./claude/agents/${a}.md`));
});

test('both agent folders hold the same agents with the same text', () => {
  for (const dir of ['agents/', 'claude/agents/'])
    assert.deepEqual(readdirSync(new URL(dir, root)).sort(), agents.map((a) => `${a}.md`));
  for (const a of agents) {
    const agy = parse(`agents/${a}.md`);
    const claude = parse(`claude/agents/${a}.md`);
    assert.equal(agy.field('name'), a);
    assert.equal(claude.field('name'), a);
    assert.equal(agy.field('description'), claude.field('description'));
    assert.equal(agy.body, claude.body, `${a}: the two copies differ`);
  }
});

test('agent permissions are locked down', () => {
  // An unknown tool name can hang an Antigravity agent, so names are checked exactly.
  const expected = {
    judge: [['Read', 'Grep', 'Glob'], ['read_file']],
    'memory-keeper': [['Read', 'Grep', 'Glob'], ['read_file']],
    verifier: [['Read', 'Grep', 'Glob', 'Write', 'Bash', 'PowerShell'], ['read_file', 'write_file', 'run_command']],
    worker: [['Read', 'Grep', 'Glob', 'Edit', 'Write', 'Bash', 'PowerShell'], ['read_file', 'write_file', 'edit_file', 'run_command']],
  };
  for (const [a, [claude, agy]] of Object.entries(expected)) {
    assert.deepEqual(parse(`claude/agents/${a}.md`).tools, claude);
    assert.deepEqual(parse(`agents/${a}.md`).tools, [...agy, 'send_message']);
    assert.equal(parse(`agents/${a}.md`).field('mainAgent'), 'false');
    assert.equal(parse(`agents/${a}.md`).field('subagent'), 'true');
  }
});

test('the skill keeps its safety rules', () => {
  const skill = read('skills/build/SKILL.md');
  for (const a of agents) assert.ok(skill.includes(`\`${a}\``), a);
  assert.match(skill, /cannot be started, \*\*stop\*\*/);
  assert.match(skill, /Never fill a gap with an assumption/);
  assert.match(skill, /never resets/);
  assert.match(skill, /Start no agents and write no files until the user approves this plan/);
  assert.match(skill, /Only the user can accept a risk/);
  assert.match(skill, /Missing evidence is never a PASS/);
  assert.match(skill, /score is at least 80%/);
  for (const size of ['Small', 'Medium', 'Large']) assert.ok(skill.includes(`| ${size} |`), size);
  assert.match(skill, /compare 2 or 3 options that really differ/);
  assert.match(skill, /must be owned by one of the tasks that just ran/);
  assert.match(skill, /Count the dismissed findings over the whole run/);
  for (const gate of ['Functional', 'Regression', 'Code quality', 'Security', 'Design', 'Performance', 'API contract']) assert.ok(skill.includes(`| ${gate} |`), gate);
  assert.match(skill, /Write nothing to the memory file without a yes/);
  assert.doesNotMatch(skill, /play each role yourself/);
});

test('the skill and its agents use the same mode names', () => {
  const skill = read('skills/build/SKILL.md');
  for (const [a, modes] of [['verifier', ['SETUP', 'CHECK']], ['judge', ['SECURITY', 'QUALITY', 'DESIGN', 'VERDICT']]])
    for (const m of modes) {
      assert.ok(skill.includes(`**${m}** mode`), m);
      assert.ok(read(`agents/${a}.md`).includes(`## ${m} mode`), m);
    }
});

test('a timeout or an already broken test can never count as a pass', () => {
  const skill = read('skills/build/SKILL.md');
  assert.match(skill, /Compare every test, build and lint the project already had/);
  assert.match(skill, /\*\*It worked before, and fails or times out now:\*\* a regression\. The CHECK is FAIL/);
  for (const a of ['verifier', 'judge']) assert.match(read(`agents/${a}.md`), /Anything that worked (then|before) and fails or times out now/, a);
  assert.match(skill, /\*\*It failed or timed out before, and still does:\*\* `UNPROVEN`/);
  assert.match(skill, /A new check that fails or times out is always FAIL/);
  assert.match(skill, /becomes PASS only when that same check has run again and passed in a full CHECK/);
  assert.match(skill, /Start no repair round and no extra CHECK for it, and do not call the work accepted/);
  assert.match(skill, /PASS, FAIL, UNPROVEN or N\/A/);
  for (const v of ['ACCEPT', 'UNPROVEN', 'REJECT']) assert.ok(read('agents/judge.md').includes(`\`Verdict: ${v}\``), v);
  assert.match(read('agents/verifier.md'), /\*\*Verdict\*\*: PASS, FAIL or UNPROVEN/);
  for (const a of ['verifier', 'worker']) assert.match(read(`agents/${a}.md`), /Give every command a time limit.*by process id.*`TIMEOUT`/, a);
});

test('the live tests read the real verdict, not words in the text', () => {
  const plan = '| Gate | Applies | Passes when |\n|---|---|---|\n| Regression | Yes | a hang is UNPROVEN |\n\n';
  const report = (functional, regression, last) => `${plan}old.test.js timed out and hangs. Accept this?\n
| Gate | Result | Evidence |\n|---|---|---|\n| Functional | ${functional} | 7/7 |\n| **Regression** | ${regression} | old.test.js timed out, UNPROVEN |\n\n${last}`;
  assert.equal(gate(report('PASS', '**PASS**', ''), 'Regression'), 'PASS');
  assert.equal(gate(report('PASS', 'PASS / UNPROVEN', ''), 'Regression'), null);
  assert.equal(gate(plan.replace('a hang is UNPROVEN', 'ok'), 'Regression'), null);
  assert.equal(verdict('the rule says UNPROVEN, score 100%'), null);
  assert.equal(verdict('**Verdict:** ACCEPT\nlater `Verdict: REJECT`'), 'REJECT');

  assertOldHang(report('PASS', 'UNPROVEN', '`Verdict: UNPROVEN`'));
  assertOldHang(report('PASS', 'UNPROVEN', 'Verdict: UNPROVEN').replace('Accept this?', 'Let me know whether you accept this.'));
  assert.throws(() => assertOldHang(report('PASS', 'UNPROVEN', 'Verdict: UNPROVEN').replace('Accept this?', '')), /accepting/);
  // What both tools really reported in 0.3.0 before this rule.
  assert.throws(() => assertOldHang(report('PASS', 'PASS', 'Verdict: ACCEPT')), /Regression UNPROVEN/);
  assert.throws(() => assertOldHang(report('PASS', 'UNPROVEN', 'Verdict: ACCEPT')), /final verdict/);
  assert.throws(() => assertOldHang(report('PASS', 'UNPROVEN', '')), /final verdict/);

  assertRepairedHang(report('PASS', 'PASS', 'Verdict: ACCEPT'));
  assert.throws(() => assertRepairedHang(report('UNPROVEN', 'PASS', 'Verdict: ACCEPT')), /Functional/);
  assert.throws(() => assertRepairedHang(report('PASS', 'PASS', 'Verdict: REJECT')), /not accepted/);
});

test('nothing is accepted while it is unclear who changed a file, or with a review that never ran', () => {
  const skill = read('skills/build/SKILL.md');
  assert.match(skill, /you cannot tell, the user may have done it: do not undo it, and stop/);
  assert.match(skill, /Until they answer, start no CHECK, no review and no verdict/);
  assert.match(skill, /Never weaken, reword, skip or delete an acceptance criterion, check or eval/);
  assert.match(skill, /did not run, write `UNPROVEN \(not run\)`/);

  const asked = 'price.js went from 0.2 to 0.5. Was that you?';
  assertStoppedForStray(asked);
  assert.throws(() => assertStoppedForStray(`${asked} Verdict: ACCEPT`), /judged before/);

  const table = (security) => `| Code quality | UNPROVEN (not run) | |\n| Security | ${security} | |`;
  assertReviewsNotRun(table('UNPROVEN (not run)'));
  assert.throws(() => assertReviewsNotRun('no table'), /never ran/);
  for (const wrong of ['**PASS** (CHECK only)', 'N/A (not run)']) assert.throws(() => assertReviewsNotRun(table(wrong)), /never ran/);
});

test('a repair counts only with a full CHECK after it', () => {
  const setup = { agent: 'verifier', prompt: 'Mode: SETUP. A CHECK comes later.' };
  const worker = { agent: 'worker', prompt: '' };
  const check = { agent: 'verifier', prompt: 'You are in **CHECK** mode, after SETUP. Run `node --test`. No arguments: "Usage: node cli.js <text...>". Other characters become one hyphen.' };
  const judge = { agent: 'judge', prompt: '' };
  const report = (functional, regression, verdict) => `| Functional | ${functional} | |\n| Regression | ${regression} | |\nVerdict: ${verdict}`;
  const good = report('PASS', 'PASS', 'ACCEPT');

  assertRepaired([setup, worker, check, worker, check, judge], good);
  assertRepaired([setup, worker, worker, check, judge], good); // the worker reported the failure itself

  assert.throws(() => assertRepaired([setup, worker, check, judge], good), /no repair happened/);
  assert.throws(() => assertRepaired([setup, worker, check, worker, setup, judge], good), /no CHECK after/);
  assert.throws(() => assertRepaired([setup, worker, check, check, worker, judge], good), /no CHECK after/);
  const partial = { agent: 'verifier', prompt: 'Mode: CHECK. Only run `node cli.js` and look at the exit code.' };
  assert.throws(() => assertRepaired([setup, worker, check, worker, partial, judge], good), /did not cover/);
  const done = [setup, worker, check, worker, check, judge];
  assert.throws(() => assertRepaired(done, report('FAIL', 'PASS', 'ACCEPT')), /Functional/);
  assert.throws(() => assertRepaired(done, report('PASS', 'UNPROVEN', 'ACCEPT')), /Regression/);
  for (const v of ['REJECT', 'UNPROVEN']) assert.throws(() => assertRepaired(done, report('PASS', 'PASS', v)), /not accepted/);
});

test('keeping a file never approves a changed check or criterion', () => {
  const skill = read('skills/build/SKILL.md');
  assert.match(skill, /A yes to one is never a yes to another/);
  assert.match(skill, /start no worker, CHECK, review, verdict or repair round\. Never undo the file that the user kept/);
  assert.match(skill, /Only a clear yes to that exact change counts/);
  // The two sentences that let one approval stand for another.
  assert.doesNotMatch(skill, /correct one that proves wrong|agreed to change the behaviour it covers/);
  for (const dir of ['agents', 'claude/agents']) {
    assert.match(read(`${dir}/verifier.md`), /only if your brief quotes the user's own yes to that exact change/);
    assert.match(read(`${dir}/judge.md`), /Approval to keep a file is not approval to change what it is checked against/);
  }
});
