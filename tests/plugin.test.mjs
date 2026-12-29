import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';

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
