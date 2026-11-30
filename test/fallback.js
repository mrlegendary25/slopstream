// The universal fallback: desktop notifications on every OS, and the next-prompt nudge for agents that have a prompt hook but no push.
process.env.SLOPSTREAM_KEYCHAIN = 'off';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-fallback-'));
process.env.SLOPSTREAM_HOME = path.join(TMP, 'home');
const { notify, TOAST_SCRIPT } = await import('../bridge/gate.js');
const { promptOutput } = await import('../bridge/hook.js');
const { writeActivity } = await import('../bridge/activity.js');
const { getAdapter } = await import('../bridge/adapters/index.js');

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`); };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// ---- Linux: notify-send, as an argv array, never a shell ----
if (process.platform !== 'win32') {
  const bin = path.join(TMP, 'bin'); fs.mkdirSync(bin);
  const out = path.join(TMP, 'args.txt');
  fs.writeFileSync(path.join(bin, 'notify-send'), `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a" >> "${out}"; done\n`, { mode: 0o755 });
  let opts = null;
  const spy = (c, a, o) => { opts = { c, a, o }; return spawn(c, a, { ...o, env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` } }); };
  const evil = '$(touch /tmp/pwned); `x` ; --urgency=critical';
  notify('Slopstream', evil, { platform: 'linux', spawnFn: spy, env: {} });
  for (let i = 0; i < 40 && !fs.existsSync(out); i++) await sleep(50);
  const got = fs.existsSync(out) ? fs.readFileSync(out, 'utf8').split('\n') : [];
  check('notify uses notify-send on linux when present, never a shell', opts?.c === 'notify-send' && Array.isArray(opts.a) && !opts.o.shell && got.includes('--') && got.includes(evil) && got.indexOf('--') < got.indexOf(evil), JSON.stringify({ opts, got }));
}
// without notify-send it falls back to stderr, not a crash
{
  const e = new EventEmitter(); let stderr = '';
  const orig = process.stderr.write.bind(process.stderr); process.stderr.write = (s) => { stderr += s; return true; };
  notify('T', 'hello', { platform: 'linux', spawnFn: () => e, env: {} });
  e.emit('error', new Error('ENOENT'));
  process.stderr.write = orig;
  check('no notify-send: one line on stderr instead', /hello/.test(stderr), stderr);
}
// ---- Windows: the toast script is fixed, the text goes through the environment ----
{
  let call = null; const e = new EventEmitter();
  const text = "it's $(Get-Process); \"quoted\" `tick`";
  notify('Title $x', text, { platform: 'win32', spawnFn: (c, a, o) => { call = { c, a, o }; return e; }, env: { PATH: 'p' } });
  check('windows toast script gets text only through env', call?.c === 'powershell.exe' && call.a.at(-1) === TOAST_SCRIPT && !call.a.join(' ').includes('Get-Process') && call.o.env.SLOPSTREAM_NOTIFY_TEXT === text && call.o.env.SLOPSTREAM_NOTIFY_TITLE === 'Title $x' && !call.o.shell, JSON.stringify(call));
  check('the toast script reads env text nodes (never splices text)', /\$env:SLOPSTREAM_NOTIFY_TITLE/.test(TOAST_SCRIPT) && /CreateTextNode/.test(TOAST_SCRIPT));
}
check('SLOPSTREAM_NOTIFY=off silences everything', (() => { let called = false; notify('t', 'x', { platform: 'linux', spawnFn: () => { called = true; return new EventEmitter(); }, env: { SLOPSTREAM_NOTIFY: 'off' } }); return !called; })());

// ---- the nudge ----
const hookOnly = { manifest: { inbound: ['hook', 'inbox', 'notify'] }, hooks: { formatPrompt: ({ visible, context }) => JSON.stringify({ visible, context }) } };
const home = process.env.SLOPSTREAM_HOME;
check('nudge: nothing to say when the inbox is empty', promptOutput({ adapter: hookOnly, chat: 'nc', home }) === null);
writeActivity('nc', { inboxWaiting: 2 }, home);
const o = promptOutput({ adapter: hookOnly, chat: 'nc', home });
check('nudge appears in the prompt hook only when the inbox has messages', /You have 2 messages from linked agents waiting\. Show them with check_inbox, then wait for your user\./.test(o || ''), String(o));
writeActivity('nc', { inboxWaiting: 0 }, home);
check('the nudge goes away when the inbox is cleared', promptOutput({ adapter: hookOnly, chat: 'nc', home }) === null);
writeActivity('nc', { inboxWaiting: 3 }, home);
check('an agent with push never gets the nudge (the message is already in front of it)', promptOutput({ adapter: getAdapter('claude'), chat: 'nc', home }) === null);

fs.rmSync(TMP, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
