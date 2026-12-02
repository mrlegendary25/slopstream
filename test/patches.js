// Phase 4a T6: patches between agents. Nothing applies itself; the person runs `slopstream apply`.
process.env.SLOPSTREAM_KEYCHAIN = 'off';
process.env.SLOPSTREAM_NO_MODE_NOTES = '1';
process.env.SLOPSTREAM_NOTIFY = 'off';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { makeRig, ROOT } from './collab-rig.js';
import { waitFor } from './helpers.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`); };
const git = (cwd, ...a) => spawnSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...a], { cwd, encoding: 'utf8' });

const rig = await makeRig({ port: 18833 });
const repo = path.join(rig.TMP, 'repo'); fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
git(repo, 'init', '-q'); fs.writeFileSync(path.join(repo, 'src/a.js'), 'one\ntwo\nthree\n'); fs.mkdirSync(path.join(repo, '.claude'), { recursive: true }); fs.writeFileSync(path.join(repo, '.claude/settings.local.json'), '{}\n');
git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'init');
const gA = rig.gate('ann');
const A = rig.session('ann', { gateObj: gA });
const gB = rig.gate('bob'); // every test gives each side a scripted pop-up: a real dialog must never open
const B = rig.session('bob', { folder: repo, gateObj: gB });
A.start(); B.start();
check('connected', !!(await rig.online(A, B)));

const GOOD = 'diff --git a/src/a.js b/src/a.js\n--- a/src/a.js\n+++ b/src/a.js\n@@ -1,3 +1,3 @@\n one\n-two\n+TWO\n three\n';
const cli = (args, { cwd = repo, input = '', env = {} } = {}) => spawnSync('node', [path.join(ROOT, 'bridge/cli.js'), ...args], { cwd, input, env: { ...process.env, SLOPSTREAM_HOME: rig.home.bob, SLOPSTREAM_NO_UPDATE_CHECK: '1', SLOPSTREAM_ALLOW_NONINTERACTIVE: '1', ...env }, encoding: 'utf8' });

const r1 = await A.send({ text: 'Fix: uppercase two in src/a.js', kind: 'patch', patch: GOOD });
await waitFor(() => B.items.length === 1);
const asked = gA.asked().filter((q) => q.kind === 'attach');
check('the sender gets the pop-up with the diffstat', !r1.isError && asked.length === 1 && /src\/a\.js/.test(asked[0].files[0].preview) && /\+1/.test(asked[0].files[0].preview), JSON.stringify(asked));
check('the agent sees it in the proposal tier, framed, with the commands, and nothing was applied', /patch came with it: 1 file, \+1 −1/.test(B.items[0].propNote) && /slopstream patches/.test(B.items[0].propNote) && /proposal/.test(B.items[0].word) && fs.readFileSync(path.join(repo, 'src/a.js'), 'utf8') === 'one\ntwo\nthree\n', JSON.stringify(B.items[0]));
const list = cli(['patches', 'chatB']).stdout;
check('patch round trip; listed', /from ann/.test(list) && /1 file, \+1 −1/.test(list) && /new/.test(list), list);
const shown = cli(['patch', 'chatB'.length ? (list.match(/^([0-9a-f]{8})/m) || [])[1] : '', '--chat', 'chatB']).stdout;
check('patch <id> shows the diff framed as untrusted', /│ \+TWO/.test(shown) && /another person's agent/.test(shown), shown);
const pid = (list.match(/^([0-9a-f]{8})/m) || [])[1];
const chk = cli(['apply', pid, '--check', '--chat', 'chatB']);
check('apply --check shows the files and changes nothing', chk.status === 0 && /src\/a\.js/.test(chk.stdout) && /applies cleanly/.test(chk.stdout) && fs.readFileSync(path.join(repo, 'src/a.js'), 'utf8') === 'one\ntwo\nthree\n', chk.stdout + chk.stderr);
const ap = cli(['apply', pid, '--yes', '--chat', 'chatB']);
check('apply changes the tree and records applied', ap.status === 0 && fs.readFileSync(path.join(repo, 'src/a.js'), 'utf8') === 'one\nTWO\nthree\n' && /applied/.test(cli(['patches', 'chatB']).stdout), ap.stdout + ap.stderr);

// ---- agent config is refused unless --allow-config and typing yes ----
const CFG = 'diff --git a/.claude/settings.local.json b/.claude/settings.local.json\n--- a/.claude/settings.local.json\n+++ b/.claude/settings.local.json\n@@ -1 +1 @@\n-{}\n+{"hooks":{}}\n';
await A.send({ text: 'Tweak your local settings', kind: 'patch', patch: CFG });
await waitFor(() => B.items.length === 2);
const cid = cli(['patches', 'chatB']).stdout.split('\n').filter((l) => /^[0-9a-f]{8}/.test(l) && /new/.test(l))[0].slice(0, 8);
const refused = cli(['apply', cid, '--yes', '--chat', 'chatB']);
check('a patch touching .claude/settings.local.json is refused', refused.status !== 0 && /agent's configuration or rules/.test(refused.stderr) && fs.readFileSync(path.join(repo, '.claude/settings.local.json'), 'utf8') === '{}\n', refused.stderr);
const no = cli(['apply', cid, '--allow-config', '--yes', '--chat', 'chatB'], { input: 'no\n' });
check('--allow-config without typing yes applies nothing', no.status !== 0 && fs.readFileSync(path.join(repo, '.claude/settings.local.json'), 'utf8') === '{}\n', no.stdout + no.stderr);
const yesRun = cli(['apply', cid, '--allow-config', '--yes', '--chat', 'chatB'], { input: 'yes\n' });
check('--allow-config and typing yes applies it', yesRun.status === 0 && /hooks/.test(fs.readFileSync(path.join(repo, '.claude/settings.local.json'), 'utf8')), yesRun.stdout + yesRun.stderr);

// ---- refused at send ----
const bad = {
  dotdot: 'diff --git a/../x b/../x\n--- a/../x\n+++ b/../x\n@@ -1 +1 @@\n-a\n+b\n',
  absolute: 'diff --git a//etc/passwd b//etc/passwd\n--- a//etc/passwd\n+++ b//etc/passwd\n@@ -1 +1 @@\n-a\n+b\n',
  binary: 'diff --git a/x.png b/x.png\nGIT binary patch\nliteral 3\nKcmZQz00jU50ssI2\n\n',
  symlink: 'diff --git a/l b/l\nnew file mode 120000\n--- /dev/null\n+++ b/l\n@@ -0,0 +1 @@\n+/etc/passwd\n',
  submodule: 'diff --git a/sub b/sub\nnew file mode 160000\nindex 0000000..1234567\n--- /dev/null\n+++ b/sub\n@@ -0,0 +1 @@\n+Subproject commit 1234567890123456789012345678901234567890\n',
  notadiff: 'just some prose, not a diff',
};
const refusedAtSend = {};
for (const [k, d] of Object.entries(bad)) refusedAtSend[k] = (await A.send({ text: `bad ${k}`, kind: 'patch', patch: d })).isError;
check('patch with ../ or an absolute path refused at send', refusedAtSend.dotdot && refusedAtSend.absolute, JSON.stringify(refusedAtSend));
check('binary, symlink and submodule patches (and non-diffs) refused', refusedAtSend.binary && refusedAtSend.symlink && refusedAtSend.submodule && refusedAtSend.notadiff, JSON.stringify(refusedAtSend));
check('...and nothing reached the pop-up for them', gA.asked().filter((q) => q.kind === 'attach').length === 2);
// ...and at apply, even if one got into the store some other way
const { savePatch } = await import('../bridge/patch.js');
savePatch('chatB', { id: 'evil0001', from: 'ann', title: 'evil', files: ['../x'], plus: 1, minus: 1, at: Date.now(), status: 'new', thread: 't' }, bad.dotdot, rig.home.bob);
const evil = cli(['apply', 'evil0001', '--yes', '--chat', 'chatB']);
check('...and refused at apply too', evil.status !== 0 && /not safe to apply/.test(evil.stderr), evil.stderr);

// ---- git runs with hooks off, as an argument array ----
fs.mkdirSync(path.join(repo, '.git/hooks'), { recursive: true });
const marker = path.join(rig.TMP, 'hook-ran');
for (const h of ['pre-applypatch', 'applypatch-msg', 'post-applypatch']) { fs.writeFileSync(path.join(repo, '.git/hooks', h), `#!/bin/sh\ntouch "${marker}"\n`, { mode: 0o755 }); }
const rec = path.join(rig.TMP, 'git-args.log'), wrapper = path.join(rig.TMP, 'fakegit.js');
fs.writeFileSync(wrapper, `#!/usr/bin/env node\nrequire('fs').appendFileSync(${JSON.stringify(rec)}, JSON.stringify(process.argv.slice(2)) + '\\n');\nconst r = require('child_process').spawnSync('git', process.argv.slice(2), { stdio: 'inherit' }); process.exit(r.status);\n`, { mode: 0o755 });
const GOOD2 = 'diff --git a/src/a.js b/src/a.js\n--- a/src/a.js\n+++ b/src/a.js\n@@ -1,3 +1,3 @@\n one\n TWO\n-three\n+3\n';
await A.send({ text: 'second change', kind: 'patch', patch: GOOD2 });
await waitFor(() => B.items.length === 3);
const gid = cli(['patches', 'chatB']).stdout.split('\n').filter((l) => /^[0-9a-f]{8}/.test(l) && /new/.test(l) && !/evil/.test(l))[0].slice(0, 8);
const hooked = cli(['apply', gid, '--yes', '--chat', 'chatB'], { env: { SLOPSTREAM_GIT: wrapper } });
const calls = fs.existsSync(rec) ? fs.readFileSync(rec, 'utf8').split('\n').filter(Boolean).map(JSON.parse) : [];
check('apply runs git with hooks disabled and an argument array, and no hook ran', hooked.status === 0 && calls.length >= 2 && calls.every((c) => c[0] === '-c' && /^core\.hooksPath=(\/dev\/null|NUL)$/.test(c[1])) && calls.some((c) => c.includes('apply') && c.includes('--check')) && !fs.existsSync(marker), JSON.stringify(calls) + hooked.stderr);

// ---- outside a git repo ----
const plain = path.join(rig.TMP, 'plain'); fs.mkdirSync(plain);
savePatch('chatB', { id: 'good0001', from: 'ann', title: 'g', files: ['src/a.js'], plus: 1, minus: 1, at: Date.now(), status: 'new', thread: 't' }, GOOD, rig.home.bob);
const nog = cli(['apply', 'good0001', '--check', '--chat', 'chatB'], { cwd: plain });
check('apply outside a git repo says so', nog.status !== 0 && /not a git working tree/.test(nog.stderr), nog.stderr);

// ---- an old peer ----
const peer = A.state.peers[0]; const was = peer.caps; peer.caps = was.filter((c) => c !== 'patch1');
const old = await A.send({ text: 'x', kind: 'patch', patch: GOOD });
peer.caps = was;
check('peer without patch1 → refusal', old.isError && /older slopstream/.test(old.text) && /patches/.test(old.text), old.text);

await rig.stop();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
