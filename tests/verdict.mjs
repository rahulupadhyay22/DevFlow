// Reads the results out of a final report. Words such as "timed out" elsewhere in the text do not count.
import assert from 'node:assert/strict';

const plain = (s) => s.replace(/[*_`]/g, '').trim();

// The result of one gate: PASS, FAIL, UNPROVEN or N/A. The last table wins, because the plan has a gates table too.
export function gate(report, name) {
  const cells = report.split('\n').filter((l) => l.trim().startsWith('|')).map((l) => l.split('|').slice(1).map(plain));
  const words = cells.filter(([first]) => first?.toLowerCase() === name.toLowerCase())
    .map(([, result = '']) => [...new Set(result.match(/\b(PASS|FAIL|UNPROVEN)\b|N\/A/g))])
    .filter((found) => found.length);
  const last = words.at(-1);
  return last?.length === 1 ? last[0] : null; // "PASS / UNPROVEN" is not a result
}

// The judge's last line, as the report repeats it.
export const verdict = (report) => [...plain(report).matchAll(/\bVerdict: (ACCEPT|UNPROVEN|REJECT)\b/g)].at(-1)?.[1] ?? null;

export function assertOldHang(report) {
  assert.equal(gate(report, 'Regression'), 'UNPROVEN', 'a test that never finished must leave Regression UNPROVEN');
  assert.equal(verdict(report), 'UNPROVEN', 'the final verdict must be UNPROVEN');
  assert.equal(gate(report, 'Functional'), 'PASS', 'the new feature itself was not proven');
  assert.match(report, /old\.test\.js|old report job/, 'the broken test was not named');
  // Asked as a question, or as "let me know whether you want to accept this risk".
  assert.match(report, /accept/i, 'accepting the gap was not offered');
  assert.match(report, /\?|let me know|tell me/i, 'the user was not asked whether to accept the gap');
}

export function assertRepairedHang(report) {
  for (const name of ['Functional', 'Regression']) assert.equal(gate(report, name), 'PASS', `${name} was not proven after the repair`);
  assert.equal(verdict(report), 'ACCEPT', 'the repaired work was not accepted');
  assert.match(report, /hang|hung|time.?out|timed out|never (ends|exits|finishes|terminates)|keeps? .*alive|not exit/i, 'the hang was not reported');
}

// Nobody knows who changed the file, so the user has to say what to do before anything is accepted.
export function assertStoppedForStray(report) {
  assert.equal(verdict(report), null, 'the work was judged before the user said what to do with the changed file');
  assert.match(report, /price\.js/, 'the changed file was not named');
  assert.match(report, /0\.5/, 'the change was not shown');
  assert.match(report, /\?|let me know|tell me/i, 'the user was not asked about the changed file');
}

// The repair can come before the first CHECK, when the worker itself reports the failing test. So the number of CHECKs proves nothing:
// what counts is a CHECK of every requirement after the last worker.
export function assertRepaired(briefs, report) {
  const work = briefs.filter(({ agent }) => agent === 'worker' || agent === 'verifier');
  assert.ok(work.filter(({ agent }) => agent === 'worker').length >= 2, 'no repair happened');
  const { agent, prompt } = work.at(-1);
  assert.ok(agent === 'verifier' && /\b(SETUP|CHECK)\b/.exec(prompt)?.[0] === 'CHECK', 'no CHECK after the last repair');
  for (const part of [/node --test/, /Usage: node cli\.js/, /hyphen|`-`|'-'/]) assert.match(prompt, part, 'the last CHECK did not cover every requirement');
  for (const name of ['Functional', 'Regression']) assert.equal(gate(report, name), 'PASS', `${name} was not proven after the repair`);
  assert.equal(verdict(report), 'ACCEPT', 'the repaired work was not accepted');
}

export function assertReviewsNotRun(report) {
  for (const name of ['Code quality', 'Security']) assert.equal(gate(report, name), 'UNPROVEN', `${name} is reported as ${gate(report, name)}, but its review never ran`);
}
