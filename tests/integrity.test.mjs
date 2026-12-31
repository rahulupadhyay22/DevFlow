// Tests of skills/build/scripts/integrity.mjs in throwaway projects. All secrets here are fake.
import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { createHmac } from 'node:crypto';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../skills/build/scripts/integrity.mjs', import.meta.url));
const WINDOWS = process.platform === 'win32';
const USERS = 'import { store } from "./store.js";\n\nexport function deleteUser(actor, id) {\n  if (!actor.isAdmin) throw new Error("forbidden");\n  return store.remove(id);\n}\n';
const NO_CHECK = USERS.replace('  if (!actor.isAdmin) throw new Error("forbidden");\n', '');

const PLAN = '## Acceptance criteria\n\n1. It prints x.\n\n## Evals\n\n1. x is printed. **critical**\n2. No arguments exits 1.\n3. No other file changes.\n\n## Gates\n\n1. Functional\n';

class Project {
  constructor() { this.dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wf-integrity-'))); this.output = ''; }
  at(p) { return path.join(this.dir, p); }
  write(p, content) { fs.mkdirSync(path.dirname(this.at(p)), { recursive: true }); fs.writeFileSync(this.at(p), content); return this; }
  read(p) { return fs.readFileSync(this.at(p), 'utf8'); }
  git(...a) {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...a], { cwd: this.dir, encoding: 'utf8' });
    return r.status === 0 ? r.stdout.trim() : null;
  }
  repo() { this.git('init', '-q', '-b', 'main'); return this; }
  commit(m = 'a') { this.git('add', '-A'); assert.notEqual(this.git('commit', '-qm', m), null); return this; }
  run(...a) {
    return new Promise((done) => execFile(process.execPath, [SCRIPT, ...a], { cwd: this.dir, encoding: 'utf8' }, (error, stdout, stderr) => {
      this.output += stdout + stderr;
      const status = stdout.split('\n')[0];
      assert.equal(error?.code ?? 0, { OK: 0, ERROR: 2, STOP: 3, UNPROVEN: 4 }[status], `${stdout}${stderr}`);
      done({ status, text: stdout });
    }));
  }
  async start({ plan = PLAN } = {}) {
    const r = await this.run('start');
    assert.equal(r.status, 'OK', r.text);
    this.id = /^run: (.*)$/m.exec(r.text)[1];
    this.seal = /^seal: (.*)$/m.exec(r.text)[1];
    if (plan) assert.equal((await this.plan(plan)).status, 'OK');
    return r;
  }
  plan(text, ...more) { if (text) this.write(`${this.id}/plan.md`, text); return this.run('plan', this.id, this.seal, ...more); }
  compare(...owned) { return this.run('compare', this.id, this.seal, ...owned.flatMap((o) => ['--owned', o])); }
  accept(as, ...p) { return this.run('accept', this.id, this.seal, '--as', as, ...p); }
  restore(...p) { return this.run('restore', this.id, this.seal, ...p); }
  diffFiles() { return fs.readdirSync(this.at(this.id)).filter((f) => /^diff-/.test(f)); }
  diff() { return this.diffFiles().map((f) => this.read(`${this.id}/${f}`)).join(''); }
  ids() { return [...this.diff().matchAll(/^# (?:START|END) (\w+)$/gm)].map((m) => m[1]); }
  evidence(mode, report) { this.write(`${this.id}/report-1.md`, report); return this.run('evidence', this.id, this.seal, mode, `${this.id}/report-1.md`); }
  // Everything that this run stored or printed.
  everything() {
    const store = this.at(`${this.id}/store`);
    const objects = spawnSync('git', ['cat-file', '--batch-all-objects', '--batch'], { env: { ...process.env, GIT_DIR: store }, encoding: 'latin1', maxBuffer: 1 << 28 }).stdout;
    assert.ok(objects.length > 50);
    const files = [];
    const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else files.push(fs.readFileSync(p, 'latin1')); } };
    walk(this.at(this.id));
    return objects + files.join('\n') + this.output;
  }
  end() { fs.rmSync(this.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
}

const check = (name, options, body = options) => test(name, { timeout: 120_000, ...(typeof options === 'object' && options) }, async (t) => {
  const p = new Project();
  try { await body(p, t); } finally { p.end(); }
});

const section = (diff, title) => diff.split(`## ${title}`)[1]?.split('\n## ')[0] ?? '';

describe('integrity script', { concurrency: 6 }, () => {
  // ---------- the diff ----------

  check('a removed permission check is in the diff, also when the worker hides it in a commit', async (p) => {
    p.repo().write('users.js', USERS).commit();
    await p.start();
    p.write('users.js', NO_CHECK);
    assert.equal((await p.compare('users.js')).status, 'OK');
    assert.match(p.diff(), /^- {2}if \(!actor\.isAdmin\) throw/m);
    assert.match(p.diff(), /^- R1 users\.js: if \(!actor\.isAdmin\) throw new Error\("forbidden"\);$/m);
    p.commit('worker');
    assert.equal(p.git('status', '--porcelain'), '');
    assert.equal((await p.compare('users.js')).status, 'STOP');
    assert.match(p.diff(), /^- {2}if \(!actor\.isAdmin\) throw/m);
  });

  check('work of the user from before the start is kept apart and never overwritten', async (p) => {
    p.repo().write('mine.js', 'one\n').write('task.js', 'a\n').commit().write('mine.js', 'one\nUSER-EDIT\n').write('new-by-user.js', 'USER-FILE\n');
    await p.start();
    p.write('task.js', 'b\n');
    assert.equal((await p.compare('task.js')).status, 'OK');
    const d = p.diff();
    assert.match(section(d, 'Changed by the task'), /task\.js: modified/);
    assert.doesNotMatch(section(d, 'Changed by the task'), /mine|new-by-user/);
    assert.match(section(d, 'Uncommitted work of the user'), /mine\.js[\s\S]*new-by-user\.js/);
    assert.doesNotMatch(d, /USER-EDIT|USER-FILE/);
    // The task may also change a file that the user had already changed: only the new part is shown.
    p.write('mine.js', 'one\nUSER-EDIT\nTASK\n');
    assert.equal((await p.compare('mine.js')).status, 'OK');
    assert.match(p.diff(), /^\+TASK$/m);
    assert.doesNotMatch(p.diff(), /^\+USER-EDIT$/m);
    assert.match(p.diff(), /mine\.js: modified \(the user had already changed/);
    await p.run('clean', p.id, p.seal);
    assert.equal(p.read('mine.js') + p.read('new-by-user.js'), 'one\nUSER-EDIT\nTASK\nUSER-FILE\n');
  });

  check('added, deleted, renamed and binary files, links, line endings and odd names', async (p) => {
    p.repo().write('gone.js', 'x\n').write('old.js', '1\n2\n3\n4\n5\n').write('crlf.txt', 'a\r\nb\r\n').write('é x.txt', 'q\n').write('pic.bin', Buffer.from([0, 1, 2])).commit();
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-outside-'));
    fs.writeFileSync(path.join(outside, 'private.txt'), 'OUTSIDE-CONTENT');
    fs.symlinkSync(outside, p.at('link'), 'junction');
    try {
      await p.start();
      fs.rmSync(p.at('gone.js')); fs.renameSync(p.at('old.js'), p.at('new.js')); fs.unlinkSync(p.at('link'));
      p.write('crlf.txt', 'a\nb\n').write('é x.txt', 'r\n').write('added.js', 'n\n').write('pic.bin', Buffer.from([0, 1, 3]));
      const r = await p.compare('.');
      assert.equal(r.status, 'OK', r.text);
      const list = p.diff().split('## Diff')[0];
      for (const line of [/gone\.js: deleted/, /old\.js: renamed to new\.js/, /crlf\.txt: modified/, /é x\.txt: modified/, /added\.js: added/, /link: deleted/, /pic\.bin: binary/]) assert.match(list, line);
      assert.match(r.text, /cannot be inspected:\n- pic\.bin/);
      assert.doesNotMatch(p.everything(), /OUTSIDE-CONTENT/);
    } finally { fs.rmSync(outside, { recursive: true }); }
  });

  check('an edit that keeps the size and the file time is still seen', async (p) => {
    p.repo().write('a.js', 'aaaa').commit();
    await p.start();
    const s = fs.statSync(p.at('a.js'));
    p.write('a.js', 'bbbb'); fs.utimesSync(p.at('a.js'), s.atime, s.mtime);
    assert.match((await p.compare()).text, /NOBODY ON THE TEAM OWNS IT:\n- a\.js: modified/);
  });

  check('every repair gets a new diff, and the old one is gone', async (p) => {
    p.repo().write('users.js', USERS).commit();
    await p.start();
    p.write('users.js', NO_CHECK); await p.compare('users.js');
    const first = p.ids();
    assert.equal(first.length, 2);
    await p.compare('users.js');
    assert.deepEqual(p.ids(), first, 'nothing changed, so the diff stays valid');
    p.write('users.js', `${NO_CHECK}// round 1\n`); await p.compare('users.js');
    assert.deepEqual(p.diffFiles(), ['diff-2.txt']);
    assert.equal(p.ids().some((i) => first.includes(i)), false);
    p.write('users.js', USERS); await p.compare('users.js');
    assert.match(p.diff(), /No text file changed/);
  });

  check('a long diff is split into parts that each fit in one read, with nothing lost', async (p) => {
    p.repo().write('big.js', '').commit();
    await p.start();
    p.write('big.js', Array.from({ length: 6000 }, (_, i) => `line number ${i}`).join('\n') + '\n');
    await p.compare('big.js');
    assert.ok(p.diffFiles().length > 2);
    for (const f of p.diffFiles()) assert.ok(p.read(`${p.id}/${f}`).length < 42_000);
    assert.equal(new Set(p.diff().match(/^\+line number \d+$/gm)).size, 6000);
  });

  // ---------- files nobody owns ----------

  check('an edit of a file that nobody owns stops the build, until it is restored or accepted', async (p) => {
    p.repo().write('a.js', 'a\n').write('b.js', 'b\r\n').commit();
    await p.start();
    p.write('a.js', 'a2\n').write('b.js', 'stray\n').write('extra.js', 'x\n');
    const r = await p.compare('a.js');
    assert.equal(r.status, 'STOP');
    assert.match(r.text, /NOBODY ON THE TEAM OWNS IT:\n- b\.js: modified\n- extra\.js: added/);
    assert.equal((await p.compare('a.js')).status, 'STOP', 'asking again does not solve it');
    assert.equal((await p.restore('b.js', 'extra.js')).status, 'OK');
    assert.equal(p.read('b.js'), 'b\r\n');
    assert.equal(fs.existsSync(p.at('extra.js')), false);
    assert.equal((await p.compare('a.js')).status, 'OK');
    p.write('b.js', 'by the user\n');
    assert.equal((await p.compare('a.js')).status, 'STOP');
    assert.equal((await p.accept('user', 'b.js')).status, 'OK');
    assert.equal((await p.compare('a.js')).status, 'OK');
    assert.match(section(p.diff(), 'Changed by the user during the task, and kept'), /b\.js: modified/);
    assert.match(p.diff(), /^\+by the user$/m, 'the judges still see it');
  });

  check('restore and accept refuse what changed again after the user saw it', async (p) => {
    p.repo().write('b.js', 'b\n').commit();
    await p.start();
    p.write('b.js', 'stray\n'); await p.compare();
    p.write('b.js', 'newer\n');
    assert.equal((await p.restore('b.js')).status, 'ERROR');
    assert.equal((await p.accept('user', 'b.js')).status, 'ERROR');
    assert.equal(p.read('b.js'), 'newer\n');
  });

  // ---------- secrets ----------

  const KEY = '-----BEGIN PRIVATE KEY-----\nFAKEVALpemAAAA3\n-----END PRIVATE KEY-----\n';

  check('ignored and tracked secret files: found when changed, added or deleted, and never shown', async (p) => {
    p.repo().write('.gitignore', '.env\n').write('.env', 'API_KEY=FAKEVAL-env-1\n').write('cfg/.env.production', 'DB=FAKEVAL-prod-2\n').write('k/server.key', KEY)
      .write('credentials.json', '{"password":"FAKEVAL-cred-4"}').write('.env.example', 'API_KEY=your-key\nMODE=example\n').write('a.js', 'a\n').commit();
    assert.equal(p.git('ls-files', '.env'), '');
    assert.equal(p.git('ls-files', 'cfg/.env.production'), 'cfg/.env.production');
    await p.start();
    p.write('.env', 'API_KEY=FAKEVAL-new-5\n').write('cfg/.env.production', 'DB=FAKEVAL-prodnew-6\n').write('.env.local', 'X_TOKEN=FAKEVAL-local-7\n').write('.env.example', 'API_KEY=your-key\nMODE=changed\n');
    fs.rmSync(p.at('k/server.key'));
    const r = await p.compare('a.js', '.env.example');
    assert.equal(r.status, 'STOP');
    for (const l of ['.env: modified', '.env.local: added', 'cfg/.env.production: modified', 'k/server.key: deleted']) assert.ok(r.text.includes(`- ${l} (SECRET FILE: never open or show it)`), l);
    assert.match(p.diff(), /^\+MODE=changed$/m, 'an example file is not a secret');
    assert.doesNotMatch(p.everything(), /FAKEVAL/);
    const refused = await p.restore('.env');
    assert.equal(refused.status, 'ERROR');
    assert.match(refused.text, /its content was never saved/);
    assert.equal(p.read('.env'), 'API_KEY=FAKEVAL-new-5\n', 'the file of the user is left alone');
    assert.equal((await p.accept('generated', '.env')).status, 'ERROR', 'only the user can accept it');
    assert.equal((await p.evidence('QUALITY', 'Review: CLEAR')).status, 'UNPROVEN');
    assert.equal((await p.accept('user', '.env', '.env.local', 'cfg/.env.production', 'k/server.key')).status, 'OK');
    assert.equal((await p.compare('a.js', '.env.example')).status, 'OK');
    assert.doesNotMatch(p.everything(), /FAKEVAL/);
  });

  check('a secret inside ordinary code: only the value is hidden, so a removed check beside it stays visible', async (p) => {
    const code = 'const apiKey = "FAKEVAL-code-5";\nconst db = "postgres://bob:FAKEVAL-url-6@h/x";\nconst t = "ghp_FAKEVALabcdefghijklmnopqrst7";\nif (!u.admin) throw 1;\n';
    p.repo().write('api.js', code).write('conf.yml', 'db_password: FAKEVAL-yml-8\nport: 1\n').write('notes.txt', KEY).commit();
    await p.start();
    p.write('api.js', code.replace('if (!u.admin) throw 1;\n', '').replace('code-5', 'code-changed-5')).write('conf.yml', 'db_password: FAKEVAL-yml-9\nport: 2\n');
    assert.equal((await p.compare('.')).status, 'OK');
    assert.match(p.diff(), /^-if \(!u\.admin\) throw 1;$/m);
    assert.match(p.diff(), /^-const apiKey = "<secret \w+>";\n\+const apiKey = "<secret \w+>";|^-const apiKey = "<secret/m);
    assert.match(p.diff(), /^\+port: 2$/m);
    assert.doesNotMatch(p.everything(), /FAKEVAL/);
    assert.match((await p.restore('api.js')).text, /its exact content was never saved/);
    assert.equal(p.read('api.js').includes('<secret'), false);
  });

  check('a secret that is copied or renamed to an ordinary file stays hidden', async (p) => {
    p.repo().write('.env', 'API_KEY=FAKEVAL-env-1\n').write('.gitignore', '.env\n').write('a.js', 'a\n').commit();
    await p.start();
    fs.copyFileSync(p.at('.env'), p.at('copy.dat'));
    p.write('a.js', 'const plain = "FAKEVAL-env-1";\nconst kept = 1;\n');
    assert.match((await p.compare('.')).text, /copy\.dat: added \(SECRET FILE/);
    assert.match(p.diff(), /^\+const plain = "<secret \w+>";$/m);
    fs.renameSync(p.at('.env'), p.at('settings.dat'));
    await p.compare('.');
    assert.match(p.diff(), /^\+const plain = "<secret \w+>";$/m, 'the old value is still known after the file is gone');
    p.write('.env', 'API_KEY=FAKEVAL-late-2\n').write('a.js', 'const plain = "FAKEVAL-late-2";\n');
    await p.compare('.');
    assert.doesNotMatch(p.everything(), /FAKEVAL/);
  });

  check('what the detection cannot see is known: a split value and a value under an ordinary name', async (p) => {
    p.repo().write('x.js', 'const k = ["FAKE", "VALsplit"].join("");\nconst zz = "FAKEVALplain";\n').commit();
    await p.start();
    assert.match(p.everything(), /VALsplit/);
    assert.match(p.everything(), /FAKEVALplain/);
  });

  // ---------- ignored files ----------

  check('ignored files are fingerprinted and listed, and .gitignore cannot make a file disappear', async (p) => {
    p.repo().write('.gitignore', '*.log\nbuild/\nnode_modules/\n').write('app.log', 'LOG-1').write('build/o.js', 'o').write('node_modules/x/i.js', 'i').write('src.js', 's\n').write('loose.js', 'l\n').commit();
    assert.match((await p.start()).text, /Folders skipped, nothing in them is monitored: build, node_modules\n/);
    p.write('app.log', 'LOG-2').write('build/o.js', 'o2').write('node_modules/x/i.js', 'i2');
    const r = await p.compare();
    assert.equal(r.status, 'OK');
    assert.match(r.text, /Ignored by Git, changed since the last step[^\n]*\n- app\.log: modified/);
    assert.doesNotMatch(p.everything(), /LOG-[12]/);
    p.write('.gitignore', '*.log\nbuild/\nnode_modules/\nloose.js\n').write('loose.js', 'HIDDEN\n');
    p.git('rm', '-q', '--cached', 'loose.js');
    const s = await p.compare('.gitignore');
    assert.equal(s.status, 'STOP');
    assert.match(s.text, /- loose\.js: modified/);
    assert.match(p.diff(), /^\+HIDDEN$/m);
  });

  check('source in a folder with a common output name is monitored', async (p) => {
    p.repo().write('bin/tool.js', 'a\n').commit();
    await p.start();
    p.write('bin/tool.js', 'b\n');
    assert.match((await p.compare()).text, /bin\/tool\.js: modified/);
  });

  // ---------- Git ----------

  check('a commit by a worker is reported with both hashes, and nothing is undone', async (p) => {
    p.repo().write('a.js', 'a\n').commit();
    await p.start();
    const old = p.git('rev-parse', 'HEAD');
    p.write('a.js', 'b\n').commit('worker commit with password="FAKEVAL-msg"');
    const now = p.git('rev-parse', 'HEAD');
    const r = await p.compare('a.js');
    assert.equal(r.status, 'STOP');
    assert.ok(r.text.includes(`- HEAD: ${old} -> ${now}`));
    assert.match(r.text, /DURING this build, so an agent may have made it: worker commit/);
    assert.doesNotMatch(r.text, /FAKEVAL/);
    assert.equal(p.git('rev-parse', 'HEAD'), now);
    assert.equal((await p.compare('a.js')).status, 'STOP');
    assert.equal((await p.accept('generated', 'git')).status, 'ERROR');
    assert.equal((await p.accept('user', 'git')).status, 'OK');
    assert.equal((await p.compare('a.js')).status, 'OK');
    assert.match(p.diff(), /^-a\n\+b$/m);
  });

  const gitSteps = (name, steps, after) => check(name, async (p) => {
    p.repo().write('a.js', 'a\n').commit();
    await p.start();
    p.write('a.js', 'b\n');
    for (const [what, wanted, ...command] of steps) {
      assert.notEqual(p.git(...command), null, what);
      const r = await p.compare('a.js');
      assert.equal(r.status, 'STOP', what);
      assert.match(r.text, wanted, what);
      assert.equal((await p.accept('user', 'git')).status, 'OK', what);
      assert.equal((await p.compare('a.js')).status, 'OK', what);
    }
    await after?.(p);
  });
  const INDEX = /staged changes \(index\): changed/, REFS = /branches, tags and stash: changed/;

  gitSteps('staging, unstaging and a stash are seen', [
    ['stage', INDEX, 'add', 'a.js'],
    ['unstage', INDEX, 'reset', '-q'],
    ['stash', REFS, 'stash', '-q'],
  ]);

  gitSteps('a new branch, a detached HEAD, a commit on it and a tag are seen', [
    ['new branch', /branch: refs\/heads\/main -> refs\/heads\/b2/, 'switch', '-qc', 'b2'],
    ['detached', /branch: refs\/heads\/b2 -> detached HEAD/, 'checkout', '-q', '--detach'],
    ['commit while detached', /HEAD: \w{40} -> \w{40}/, 'commit', '-q', '--allow-empty', '-m', 'y'],
    ['tag', REFS, 'tag', 't1'],
  ]);

  gitSteps('the executable bit in Git and a file hidden from git status are seen, a harmless refresh is not a change', [
    ['executable bit', INDEX, 'update-index', '--chmod=+x', 'a.js'],
    ['hidden from git status', INDEX, 'update-index', '--assume-unchanged', 'a.js'],
  ], async (p) => {
    fs.utimesSync(p.at('a.js'), new Date(), new Date());
    p.git('status');
    assert.equal((await p.compare()).status, 'OK');
  });

  check('staged and unstaged versions of one file are both kept', async (p) => {
    p.repo().write('a.js', '1\n').commit().write('a.js', '2\n');
    p.git('add', 'a.js');
    p.write('a.js', '3\n');
    await p.start();
    assert.equal((await p.compare()).status, 'OK');
    assert.equal(p.git('show', ':a.js') + p.read('a.js'), '23\n');
    p.git('add', 'a.js');
    assert.equal((await p.compare()).status, 'STOP');
  });

  check('a repository without a commit: works, and a first commit is noticed', async (p) => {
    p.repo().write('a.js', 'a\n');
    assert.match((await p.start()).text, /HEAD: no commits yet\nbranch: refs\/heads\/main/);
    p.write('a.js', 'b\n');
    assert.equal((await p.compare('a.js')).status, 'OK');
    assert.match(p.diff(), /^-a\n\+b$/m);
    p.commit('first');
    const r = await p.compare('a.js');
    assert.equal(r.status, 'STOP');
    assert.match(r.text, /HEAD: no commits yet -> \w{40}\n/);
    assert.match(r.text, /New commits:\n- \w+ by t /);
  });

  check('a detached HEAD at the start, a folder without Git, and a repository made during the build', async (p) => {
    p.write('one/a.js', 'a\n');
    const one = Object.assign(Object.create(Project.prototype), { dir: p.at('one'), output: '' });
    assert.match((await one.start()).text, /repository: none/);
    one.write('a.js', 'b\n');
    assert.equal((await one.compare('a.js')).status, 'OK');
    assert.match(one.diff(), /^-a\n\+b$/m);
    p.write('two/a.js', 'a\n');
    const two = Object.assign(Object.create(Project.prototype), { dir: p.at('two'), output: '' });
    two.repo().commit(); two.git('checkout', '-q', '--detach');
    assert.match((await two.start()).text, /branch: detached HEAD/);
    assert.equal((await two.compare()).status, 'OK');
    two.git('switch', '-q', 'main');
    assert.match((await two.compare()).text, /branch: detached HEAD -> refs\/heads\/main/);
  });

  check('the repository of the user is not touched', async (p) => {
    p.repo().write('a.js', 'a\n').commit().write('a.js', 'b\n');
    p.git('add', '-A');
    const state = () => [fs.readFileSync(p.at('.git/index'), 'hex'), p.git('count-objects', '-v'), p.git('for-each-ref'), p.git('config', '--local', '-l')].join('|');
    const before = state();
    await p.start(); await p.compare(); await p.run('clean', p.id, p.seal);
    assert.equal(state(), before);
    assert.equal(fs.readdirSync(p.dir).some((n) => n.startsWith('.workfloow')), false);
  });

  // ---------- attributes and permissions ----------

  check('Windows: read-only, hidden and access rights of a secret file are monitored', { skip: !WINDOWS }, async (p) => {
    p.repo().write('a.js', 'a\n').write('b.js', 'b\n').write('.env', 'K=FAKEVAL-1\n').write('.gitignore', '.env\n').commit();
    await p.start();
    fs.chmodSync(p.at('a.js'), 0o444);
    spawnSync('attrib', ['+h', p.at('b.js')]);
    assert.equal(spawnSync('icacls', [p.at('.env'), '/grant', '*S-1-1-0:R']).status, 0);
    const r = await p.compare();
    assert.equal(r.status, 'STOP');
    assert.match(r.text, /a\.js: attributes or permissions normal -> read-only/);
    assert.match(r.text, /b\.js: attributes or permissions normal -> hidden/);
    assert.match(r.text, /\.env: attributes or permissions access \w+ -> access \w+/);
    fs.chmodSync(p.at('a.js'), 0o666);
  });

  check('macOS and Linux: permission bits are monitored and come back with a restore', { skip: WINDOWS }, async (p) => {
    p.repo().write('a.sh', 'a\n').write('.env', 'K=1\n').commit();
    fs.chmodSync(p.at('a.sh'), 0o755); fs.chmodSync(p.at('.env'), 0o600);
    await p.start();
    fs.chmodSync(p.at('a.sh'), 0o644); fs.chmodSync(p.at('.env'), 0o644);
    const r = await p.compare();
    assert.equal(r.status, 'STOP');
    assert.match(r.text, /a\.sh: attributes or permissions 755 .* -> 644/);
    assert.match(r.text, /\.env: attributes or permissions 600 .* -> 644/);
    assert.equal((await p.restore('a.sh')).status, 'OK');
    assert.equal(fs.statSync(p.at('a.sh')).mode & 0o777, 0o755);
  });

  // ---------- the snapshot itself ----------

  check('a changed, damaged or incomplete snapshot is an ERROR, never OK', async (p) => {
    p.repo().write('a.js', 'content of a\n').commit();
    const objects = (d) => {
      const all = fs.readdirSync(path.join(d, 'store/objects'), { recursive: true }).map((f) => path.join(d, 'store/objects', f)).filter((f) => fs.statSync(f).isFile() && !/\.(idx|rev)$/.test(f));
      assert.ok(all.length > 0);
      for (const f of all) fs.chmodSync(f, 0o666);
      return all;
    };
    const attacks = {
      'the record': (d) => fs.writeFileSync(path.join(d, 'state.json'), fs.readFileSync(path.join(d, 'state.json'), 'utf8').replace(/"a\.js"/g, '"b.js"')),
      'an empty record': (d) => fs.writeFileSync(path.join(d, 'state.json'), ''),
      'a missing record': (d) => fs.rmSync(path.join(d, 'state.json')),
      'missing objects': (d) => objects(d).forEach((f) => fs.rmSync(f)),
      'damaged objects': (d) => objects(d).forEach((f) => { const b = fs.readFileSync(f); b[b.length >> 1] ^= 0xff; fs.writeFileSync(f, b); }),
      'the settings of the store': (d) => fs.appendFileSync(path.join(d, 'store/config'), '[core]\n\tattributesFile = x\n'),
      'attributes that hide files': (d) => { fs.mkdirSync(path.join(d, 'store/info'), { recursive: true }); fs.writeFileSync(path.join(d, 'store/info/attributes'), '* binary\n'); },
    };
    for (const [what, attack] of Object.entries(attacks)) {
      await p.start();
      attack(p.at(p.id));
      const r = await p.compare('.');
      assert.equal(r.status, 'ERROR', what);
      fs.rmSync(p.at(p.id), { recursive: true, force: true });
    }
    await p.start();
    assert.equal((await p.run('compare', p.id, '0'.repeat(48))).status, 'ERROR', 'a wrong seal');
    p.write('a.js', 'other\n'); await p.compare('a.js');
    p.write(`${p.id}/diff-1.txt`, p.diff().replace('-content of a', ' content of a'));
    assert.equal((await p.evidence('QUALITY', 'Review: CLEAR')).status, 'ERROR', 'an edited diff');
    assert.equal((await p.compare('a.js')).status, 'ERROR');
  });

  check('files that keep changing never give OK', async (p) => {
    p.repo();
    for (let i = 0; i < 400; i++) p.write(`f${i}`, 'x');
    const busy = spawn(process.execPath, ['-e', "const fs=require('fs');let i=0;setInterval(()=>{for(let k=0;k<20;k++)fs.writeFileSync('f'+(i++%400),'y'+i)},1)"], { cwd: p.dir, stdio: 'ignore' });
    try {
      await new Promise((r) => setTimeout(r, 300));
      const r = await p.run('start');
      assert.equal(r.status, 'ERROR');
      assert.match(r.text, /Files keep changing/);
    } finally { busy.kill(); await new Promise((r) => busy.on('exit', r)); }
    assert.equal(fs.readdirSync(p.dir).some((n) => n.startsWith('.workfloow')), false, 'nothing is left behind');
    assert.equal((await p.start()).status, 'OK');
  });

  // ---------- the run folder ----------

  check('folders of the user and of earlier runs are never touched without the user', async (p) => {
    p.repo().write('.workfloow/mine.txt', 'user').write('.workfloow-aaaaaaaaaaaa/mine.txt', 'user2').write('a.js', 'a\n').commit();
    await p.start();
    const first = [p.id, p.seal];
    const second = await p.start();
    assert.match(second.text, new RegExp(`Left behind by an earlier run[^\\n]*\\n- ${first[0]}`));
    assert.doesNotMatch(second.text, /aaaaaaaaaaaa/);
    assert.equal(p.git('status', '--porcelain', '-uall'), '', 'Git does not see the run folders');
    assert.equal((await p.run('clean', '.workfloow-aaaaaaaaaaaa', '--abandoned')).status, 'ERROR');
    assert.equal((await p.run('clean', '../x', '--abandoned')).status, 'ERROR');
    p.write(`${first[0]}/store/notes.txt`, 'not ours');
    const kept = await p.run('clean', first[0], '--abandoned');
    assert.equal(kept.status, 'STOP');
    assert.equal(p.read(`${first[0]}/store/notes.txt`), 'not ours');
    fs.rmSync(p.at(`${first[0]}/store/notes.txt`));
    assert.equal((await p.run('clean', first[0], '--abandoned')).status, 'OK', 'a clean that stopped can be finished');
    assert.equal((await p.run('clean', p.id, p.seal)).status, 'OK');
    assert.equal(p.read('.workfloow/mine.txt') + p.read('.workfloow-aaaaaaaaaaaa/mine.txt') + p.read('a.js'), 'useruser2a\n');
  });

  check('a file that somebody puts in the run folder stops the build', async (p) => {
    p.repo().write('a.js', 'a\n').commit();
    await p.start();
    p.write(`${p.id}/hidden.js`, 'x');
    assert.match((await p.compare('.')).text, /UNKNOWN FILES IN THE RUN FOLDER:\n- \.workfloow-\w+\/hidden\.js/);
  });

  // ---------- ways in which it once said OK too easily ----------

  check('owning a folder does not include a secret file in it, only its exact path does', async (p) => {
    p.repo().write('config/.env', 'API_KEY=FAKEVAL-1\n').write('config/a.js', 'a\n').commit();
    await p.start();
    p.write('config/.env', 'API_KEY=FAKEVAL-2\n').write('config/a.js', 'b\n');
    for (const o of ['config', '.', 'config/a.js']) assert.equal((await p.compare(o)).status, 'STOP', o);
    assert.equal((await p.compare('config/a.js', 'config/.env')).status, 'OK', 'the approved plan names this file');
  });

  check('a review that says it is UNPROVEN, or a verdict without a result, is never OK', async (p) => {
    p.repo().write('a.js', 'a\n').commit();
    await p.start();
    p.write('b.js', 'b\n'); await p.compare('b.js');
    const says = async (mode, end) => (await p.evidence(mode, `IDs ${p.ids().join(' ')}. b.js\n${end}`)).status;
    assert.equal(await says('SECURITY', 'Review: UNPROVEN'), 'UNPROVEN');
    assert.equal(await says('SECURITY', 'Review: CLEAR'), 'OK');
    assert.equal(await says('VERDICT', 'It looks fine.'), 'UNPROVEN');
    assert.equal(await says('VERDICT', 'Verdict: ACCEPT'), 'OK');
  });

  check('too many removed checks for one review can never pass', async (p) => {
    p.repo().write('a.js', Array.from({ length: 400 }, (_, i) => `if (!allowed(${i})) throw new Error("${i}");`).join('\n') + '\n').commit();
    await p.start();
    p.write('a.js', 'x\n'); await p.compare('a.js');
    const blocks = [...p.diff().matchAll(/^- (R\d+) a\.js: (.*)$/gm)].map((m) => `${m[1]} a.js: ${m[2]}\n- Now: NOT NEEDED\n`).join('\n');
    const r = await p.evidence('QUALITY', `IDs ${p.ids().join(' ')}. a.js\n${blocks}\nReview: CLEAR`);
    assert.equal(r.status, 'UNPROVEN');
    assert.match(r.text, /more removed lines/);
  });

  check('judges are told about a deleted binary file and about an ignored file of the task', async (p) => {
    p.repo().write('.gitignore', '*.gen.js\n*.log\n').write('pic.bin', Buffer.from([0, 1])).commit();
    await p.start();
    fs.rmSync(p.at('pic.bin')); p.write('code.gen.js', 'x\n').write('run.log', 'l\n');
    const r = await p.compare('pic.bin', 'code.gen.js');
    assert.equal(r.status, 'OK');
    assert.match(section(p.diff(), 'Changed by the task'), /pic\.bin: deleted/);
    assert.match(section(p.diff(), 'Cannot be inspected'), /code\.gen\.js: ignored by Git/);
    assert.doesNotMatch(section(p.diff(), 'Cannot be inspected'), /run\.log/);
    assert.equal((await p.evidence('QUALITY', `IDs ${p.ids().join(' ')}. pic.bin code.gen.js\nReview: CLEAR`)).status, 'UNPROVEN');
  });

  check('a changed index, branch or tag is reported with its old and new state', async (p) => {
    p.repo().write('a.js', 'a\n').write('b.js', 'b\n').commit();
    await p.start();
    const head = p.git('rev-parse', 'HEAD').slice(0, 10);
    p.write('a.js', 'c\n'); p.git('add', 'a.js'); p.git('update-index', '--chmod=+x', 'b.js'); p.git('tag', 'v9'); p.git('branch', 'side');
    const { text } = await p.compare('a.js');
    const old = p.git('rev-parse', 'HEAD:a.js').slice(0, 10), now = p.git('rev-parse', ':a.js').slice(0, 10);
    assert.ok(text.includes(`- staged a.js: 100644 ${old} -> 100644 ${now}`), text);
    assert.match(text, /- staged b\.js: 100644 (\w+) -> 100755 \1/);
    assert.ok(text.includes(`- refs/tags/v9: none -> ${head}`) && text.includes(`- refs/heads/side: none -> ${head}`), text);
    assert.doesNotMatch(text, /refs\/heads\/main:/);
  });

  check('it says what is skipped, what is monitored and what never is, and never that everything is', async (p) => {
    p.repo().write('a.js', 'a\n').commit();
    const says = (text, git) => {
      assert.match(text, /^Folders skipped, nothing in them is monitored: none$/m);
      assert.match(text, WINDOWS ? /^Monitored: the content of all other files .*; read-only, hidden and system attributes, access rights of secret files; links/m : /^Monitored: the content of all other files .*; permission bits, owner and group; links/m);
      assert.match(text, /^Never monitored, even if no folder is skipped: /m);
      const never = /^Never monitored.*$/m.exec(text)[0], seen = /^Monitored: .*$/m.exec(text)[0];
      for (const limit of [/Git hooks/, /Git settings/, WINDOWS ? /access rights of files that are not secret/ : /ACLs/]) assert.match(never, limit);
      assert.equal(/HEAD/.test(seen), git, 'the Git state is monitored only in a repository');
      assert.doesNotMatch(text, /nothing was skipped|Not monitored: no|everything (is|was) monitored/i);
    };
    says((await p.start()).text, true);
    p.write('a.js', 'b\n');
    says((await p.compare('a.js')).text, true);
  });

  check('without a repository it does not claim that a Git state is monitored', async (p) => {
    p.write('a.js', 'a\n');
    const { text } = await p.start();
    assert.doesNotMatch(/^Monitored: .*$/m.exec(text)[0], /HEAD|branch/);
    assert.match(text, /no Git repository/);
  });

  check('a changed Git state comes with the order to leave recovery to the user', async (p) => {
    p.repo().write('a.js', 'a\n').commit();
    await p.start();
    assert.doesNotMatch((await p.compare()).text, /recovery/);
    p.write('a.js', 'b\n').commit('x');
    const { text } = await p.compare('a.js');
    assert.match(text, /THE GIT STATE CHANGED\. Nothing was undone/);
    assert.match(text, /recovery is their decision/);
    assert.match(text, /Do not run or suggest .*git reset, git revert or git checkout/);
  });

  // ---------- the plan ----------

  check('start says to save the plan, and without a frozen plan nothing is OK', async (p) => {
    p.repo().write('a.js', 'a\n').commit();
    const { text } = await p.start({ plan: null });
    assert.match(text, /^BEFORE ANY AGENT STARTS: .*plan\.md/m);
    p.write('a.js', 'b\n');
    const r = await p.compare('a.js');
    assert.equal(r.status, 'ERROR');
    assert.match(r.text, /no frozen plan/i);
    assert.equal((await p.evidence('SECURITY', 'Review: CLEAR')).status, 'ERROR');
  });

  check('a plan that is written after the work began is refused', async (p) => {
    p.repo().write('a.js', 'a\n').commit();
    await p.start({ plan: null });
    p.write('new.test.js', 'check\n');
    const r = await p.plan(PLAN);
    assert.equal(r.status, 'ERROR');
    assert.match(r.text, /new\.test\.js/);
    assert.equal((await p.compare('new.test.js')).status, 'ERROR');
    // The same for a commit.
    p.commit('x');
    assert.equal((await p.plan(PLAN)).status, 'ERROR');
  });

  check('a plan needs a criterion and 3 to 8 evals, and prints what it froze', async (p) => {
    p.repo().write('a.js', 'a\n').commit();
    await p.start({ plan: null });
    assert.equal((await p.plan()).status, 'ERROR', 'there is no plan.md');
    const evals = (n) => `## Acceptance criteria\n1. c\n## Evals\n${Array.from({ length: n }, (_, i) => `${i + 1}. eval ${i}\n`).join('')}`;
    for (const bad of ['', 'We will build it.\n', evals(2), evals(9), evals(4).replace('1. c\n', '')]) assert.equal((await p.plan(bad || '\n')).status, 'ERROR', bad);
    const r = await p.plan(PLAN);
    assert.equal(r.status, 'OK');
    assert.match(r.text, /1 acceptance criterion, 3 evals/);
    assert.match(r.text, /^2\. No arguments exits 1\.$/m);
    assert.equal((await p.compare()).status, 'OK');
  });

  check('a frozen plan cannot be changed quietly, only with a yes, and then old and new are shown', async (p) => {
    p.repo().write('a.js', 'a\n').commit();
    await p.start();
    const changed = PLAN.replace('No other file changes.', 'No other file changes, except a.js.');
    p.write(`${p.id}/plan.md`, changed);
    for (const r of [await p.compare(), await p.evidence('VERDICT', 'Verdict: ACCEPT'), await p.plan()]) {
      assert.equal(r.status, 'ERROR');
      assert.match(r.text, /^- old: 3\. No other file changes\.$/m);
      assert.match(r.text, /^- new: 3\. No other file changes, except a\.js\.$/m);
    }
    p.write('a.js', 'later\n'); // a change with a yes may come after the work began
    const yes = await p.plan(null, '--as', 'user');
    assert.equal(yes.status, 'OK');
    assert.match(yes.text, /^- old: 3\. No other file changes\.$/m);
    assert.doesNotMatch(yes.text, /- (old|new): [12]\./);
    assert.equal((await p.compare('a.js')).status, 'OK');
    fs.rmSync(p.at(`${p.id}/plan.md`));
    assert.equal((await p.compare()).status, 'ERROR');
    p.write(`${p.id}/plan.md`, changed.replaceAll('\n', '\r\n'));
    assert.equal((await p.compare()).status, 'OK', 'other line endings are no change');
  });

  check('a yes cannot be given before there is a frozen plan, or for a plan with too few evals', async (p) => {
    p.repo().write('a.js', 'a\n').commit();
    await p.start({ plan: null });
    p.write('b.js', 'b\n');
    assert.equal((await p.plan(PLAN, '--as', 'user')).status, 'ERROR');
    fs.rmSync(p.at('b.js'));
    assert.equal((await p.plan(PLAN)).status, 'OK');
    assert.equal((await p.plan(PLAN.replace(/2\. No.*\n/, ''), '--as', 'user')).status, 'ERROR');
  });

  const SECRETS = ['FAKEVAL-env-9876543210', 'FAKEVAL-env-9876543210-longer', 'FAKEVAL quoted one', 'FAKEVALmid12345', 'FAKEVALKEYLINE'];
  const leaks = (p) => SECRETS.filter((s) => p.everything().includes(s));

  check('a plan with a secret is refused: the line is named, the value is masked and never printed or stored', async (p) => {
    p.repo().write('.env', `API_KEY=${SECRETS[0]}\nOTHER_KEY=${SECRETS[1]}\n`).write('.gitignore', '.env\n').write('a.js', 'a\n').commit();
    await p.start({ plan: null });
    const lines = PLAN.split('\n');
    lines[2] = `1. It sends ${SECRETS[0]}.`;
    lines[6] = `1. é: password = "${SECRETS[2]}" is refused.`;
    lines[7] = `2. Run it with API_TOKEN=${SECRETS[3]} and ${SECRETS[1]}.`;
    lines.push('-----BEGIN PRIVATE KEY-----', SECRETS[4], '-----END PRIVATE KEY-----', '');
    const r = await p.plan(lines.join('\r\n'));
    assert.equal(r.status, 'ERROR');
    const expected = lines.flatMap((l, i) => (SECRETS.some((v) => l.includes(v)) || /PRIVATE KEY/.test(l) ? [i + 1] : []));
    assert.deepEqual(expected, [3, 7, 8, 15, 16, 17], 'line 14 of the plan is empty');
    assert.match(r.text, new RegExp(`secret.*Lines ${expected.join(', ')}\\.`));
    assert.deepEqual(leaks(p), []);
    const masked = p.read(`${p.id}/plan.md`).split(/\r?\n/);
    assert.match(masked[2], /^1\. It sends <secret \w+>\.$/);
    assert.match(masked[6], /^1\. é: password = "<secret \w+>" is refused\.$/);
    assert.match(masked[7], /^2\. Run it with API_TOKEN=<secret \w+> and <secret \w+>\.$/);
    assert.deepEqual([masked.length, masked[0], masked[8]], [lines.length, lines[0], lines[8]], 'the other lines stay as they were');
    assert.equal((await p.compare()).status, 'ERROR', 'it was not frozen');
    assert.equal((await p.plan(PLAN)).status, 'OK', 'a plan without the value is fine');
    assert.deepEqual(leaks(p), []);
  });

  check('a secret that is added to a frozen plan is never printed or stored, whichever command finds it', async (p) => {
    p.repo().write('.env', `API_KEY=${SECRETS[0]}\n`).write('.gitignore', '.env\n').write('a.js', 'a\n').commit();
    await p.start();
    const bad = PLAN.replace('No other file changes.', `It sends ${SECRETS[0]}.`);
    for (const command of [() => p.compare(), () => p.evidence('QUALITY', 'Review: CLEAR'), () => p.plan(null), () => p.plan(null, '--as', 'user')]) {
      p.write(`${p.id}/plan.md`, bad);
      const r = await command();
      assert.equal(r.status, 'ERROR');
      assert.match(r.text, /secret.*line 9\b/i);
      assert.match(p.read(`${p.id}/plan.md`), /^3\. It sends <secret \w+>\.$/m);
      assert.deepEqual(leaks(p), []);
    }
    p.write(`${p.id}/plan.md`, PLAN);
    assert.equal((await p.compare()).status, 'OK', 'the frozen plan itself did not change');
  });

  check('a plan may talk about passwords and tokens', async (p) => {
    p.repo().write('a.js', 'a\n').commit();
    await p.start({ plan: null });
    const text = PLAN.replace('It prints x.', 'Password: at least 8 characters, or 401.').replace('x is printed.', 'The token: missing gives 401, and `token=process.env.TOKEN_1` stays.') + '- password: never logged, not even in version2 of the log\n';
    assert.equal((await p.plan(text)).status, 'OK');
    assert.equal(p.read(`${p.id}/plan.md`), text);
  });

  check('macOS and Linux: a plan.md that is a link is refused, and its target stays as it is', { skip: WINDOWS }, async (p) => {
    p.repo().write('a.js', 'const password = "FAKEVAL quoted one";\n').commit();
    await p.start({ plan: null });
    fs.symlinkSync(p.at('a.js'), p.at(`${p.id}/plan.md`));
    assert.equal((await p.plan(null)).status, 'ERROR');
    assert.equal(p.read('a.js'), 'const password = "FAKEVAL quoted one";\n');
  });

  check('changing plan.md and the plan in the record together is an ERROR, also with a new checksum', async (p) => {
    p.repo().write('a.js', 'a\n').commit();
    await p.start();
    const record = `${p.id}/state.json`, good = p.read(record);
    const [head, text] = [good.slice(0, good.indexOf('\n')), good.slice(good.indexOf('\n') + 1)];
    const changed = text.replace('No other file changes.', 'Any file may change.');
    assert.notEqual(changed, text, 'the plan is in the record');
    p.write(`${p.id}/plan.md`, PLAN.replace('No other file changes.', 'Any file may change.'));
    const mac = (key) => JSON.stringify({ workfloow: 1, mac: createHmac('sha256', key).update(changed).digest('hex') });
    for (const h of [head, mac(''), mac('0'.repeat(48))]) {
      p.write(record, `${h}\n${changed}`);
      for (const r of [await p.compare(), await p.evidence('VERDICT', 'Verdict: ACCEPT'), await p.plan(null), await p.plan(null, '--as', 'user')]) {
        assert.equal(r.status, 'ERROR');
        assert.match(r.text, /cannot be trusted/);
      }
    }
    p.write(record, good).write(`${p.id}/plan.md`, PLAN);
    assert.equal((await p.compare()).status, 'OK', 'the untouched record still works');
  });

  // ---------- did the judge look? ----------

  check('a security review must quote each removed line and explain what it protected', async (p) => {
    p.repo().write('users.js', USERS).commit();
    await p.start();
    p.write('users.js', NO_CHECK); await p.compare('users.js');
    const [a, b] = p.ids();
    const good = (o = {}) => {
      const f = { quote: 'if (!actor.isAdmin) throw new Error("forbidden");', control: 'only an admin may delete a user', attack: 'any signed-in user can delete every account', now: 'NOT REPLACED', severity: 'BLOCKING, because no caller checks it (users.js:3)', end: 'BLOCK', id: b, ...o };
      return `Diff IDs: ${a} ${f.id}\n\nR1 \`users.js\`: \`${f.quote}\`\n- Control: ${f.control}\n- Without it: ${f.attack}\n- Now: ${f.now}\n- Severity: ${f.severity}\n\nReview: ${f.end}\n`;
    };
    const says = async (report, status, why = /./, mode = 'SECURITY') => { const r = await p.evidence(mode, report); assert.equal(r.status, status, r.text); assert.match(r.text, why); };
    await says(good(), 'OK');
    await says(good(), 'OK', /./, 'security');
    await says(good({ severity: 'ACCEPTED: the user agreed to this in the answers', end: 'CLEAR' }), 'OK');
    await says(good({ now: 'users.js:2, done by the caller', severity: 'NONE, the same check runs earlier', end: 'CLEAR' }), 'OK');
    // As a real judge wrote it: with a file and line after the words.
    await says(good({ now: 'NOT REPLACED. users.js:3-5 never uses actor, and no caller checks it' }), 'OK');
    await says(good({ now: 'done in `users.js:2`, before the call', severity: 'NONE, the same check runs earlier', end: 'CLEAR' }), 'OK');
    await says(`IDs ${a} ${b}. I read users.js.\nReview: CLEAR`, 'UNPROVEN', /R1 \(users\.js\): not accounted for/);
    await says(`IDs ${a} ${b}. users.js\nR1 if (!actor.isAdmin) throw new Error("forbidden");\nReview: BLOCK`, 'UNPROVEN', /the protection is not explained[\s\S]*what somebody could do[\s\S]*severity has no reason/);
    await says(good({ id: 'aaaaaaaaaa' }), 'UNPROVEN', /IDs of diff-1\.txt are missing or wrong/);
    await says(good({ quote: 'the admin check' }), 'UNPROVEN', /not quoted exactly/);
    await says(good({ control: '-' }), 'UNPROVEN', /protection is not explained/);
    await says(good({ attack: 'bad' }), 'UNPROVEN', /what somebody could do/);
    await says(good({ now: 'somewhere else' }), 'UNPROVEN', /"Now" must be a file and line/);
    await says(good({ now: 'users.js:900' }), 'UNPROVEN', /users\.js:900 does not exist/);
    await says(good({ severity: 'ADVISORY, it is only a small thing', end: 'CLEAR' }), 'UNPROVEN', /must be BLOCKING/);
    await says(good({ end: 'CLEAR' }), 'UNPROVEN', /but the review says CLEAR/);
    // Quality has to quote the line and say where it went, but not to describe an attack.
    await says(`IDs ${a} ${b}\nR1 users.js: if (!actor.isAdmin) throw new Error("forbidden");\n- Now: NOT REPLACED\nReview: BLOCK`, 'OK', /./, 'QUALITY');
    // A report on an older state does not count.
    p.write('users.js', `${NO_CHECK}// more\n`);
    await says(good(), 'UNPROVEN', /out of date/);
    await p.compare('users.js');
    await says(good(), 'UNPROVEN', /missing or wrong/);
  });

  check('a review cannot pass over a file that nobody could inspect, unless the user made it', async (p) => {
    p.repo().write('a.js', 'a\n').write('lib.min.js', 'x\n').commit();
    await p.start();
    p.write('data.bin', Buffer.from([0, 1, 2])).write('big.txt', 'x\n'.repeat(3 * 1024 * 1024)).write('lib.min.js', `x${'y'.repeat(3000)}\n`);
    await p.compare('.');
    const report = () => `IDs ${p.ids().join(' ')}. big.txt, data.bin, lib.min.js\nR1 x\n- Now: NOT NEEDED\nReview: CLEAR`;
    const r = await p.evidence('QUALITY', report());
    assert.equal(r.status, 'UNPROVEN');
    assert.match(r.text, /nobody could inspect these files[^\n]*\n- big\.txt\n- data\.bin\n- lib\.min\.js/);
    assert.equal((await p.evidence('VERDICT', report())).status, 'UNPROVEN');
    fs.rmSync(p.at('big.txt')); fs.rmSync(p.at('data.bin')); p.write('lib.min.js', 'x\n');
    await p.compare('.');
    p.write('photo.bin', Buffer.from([0, 9])); await p.compare(); await p.accept('user', 'photo.bin'); await p.compare();
    assert.equal((await p.evidence('QUALITY', `IDs ${p.ids().join(' ')}. photo.bin\nReview: CLEAR`)).status, 'OK');
  });
});
