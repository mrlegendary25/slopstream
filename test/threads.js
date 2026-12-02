// Phase 4a T5: named threads, a local index, history the agent can read. Real relay, encrypted.
process.env.SLOPSTREAM_KEYCHAIN = 'off';
process.env.SLOPSTREAM_NO_MODE_NOTES = '1';
process.env.SLOPSTREAM_NOTIFY = 'off';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { makeRig, ROOT } from './collab-rig.js';
import { waitFor } from './helpers.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`); };
const rig = await makeRig({ port: 18832 });
const gA = rig.gate('ann'), gB = rig.gate('bob');
const A = rig.session('ann', { gateObj: gA });
const B = rig.session('bob', { gateObj: gB, gateMode: 'native' }); // bob's pop-up decides what reaches his agent
A.start(); B.start();
check('connected', !!(await rig.online(A, B)));
const tid = (r) => /thread_id=(\S+?)[.)]/.exec(r.text)?.[1];
const { listThreads, setStatus, loadThreads } = await import('../bridge/threads.js');

const evil = 'Pagination‮ fix <b>now</b>​';
const t1 = await A.send({ text: 'Where is pagination handled?', kind: 'question', thread_title: evil });
const t2 = await A.send({ text: 'Separate topic: the retry code.', thread_title: 'Retries' });
await waitFor(() => B.items.length === 2);
const rows = listThreads('chatB', { all: true }, rig.home.bob);
check('two parallel threads stay separate; titles arrive and are sanitized', rows.length === 2 && tid(t1) !== tid(t2) && rows.some((r) => r.title === 'Pagination fix bnowb') === false && rows.every((r) => !/[<>‮​]/.test(r.title)) && rows.some((r) => /^Pagination fix/.test(r.title)) && rows.some((r) => r.title === 'Retries'), JSON.stringify(rows));
check('...the sender has them on its own index too', listThreads('chatA', { all: true }, rig.home.ann).length === 2);

// bob declines one message at the pop-up; ann has one blocked by her own pop-up
gB.answer({ inbound: false });
const dec = await A.send({ text: 'DECLINED-MARKER please look at this', thread_id: tid(t1) });
await waitFor(() => A.status().recentReceipts.some((r) => r.status === 'declined'));
gB.answer({ inbound: true });
gA.answer({ secret: false }); // her pop-up refuses to let a secret through
const blocked = await A.send({ text: 'BLOCKED-MARKER ' + ['ghp', '_', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join(''), thread_id: tid(t1) });
gA.answer({ secret: false });
const blocked2 = await A.send({ text: 'BLOCKED-MARKER2 ' + ['ghp', '_', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join(''), thread_id: tid(t1) });
gA.answer({});
const ok = await A.send({ text: 'SHOWN-MARKER this one is fine', thread_id: tid(t1) });
await waitFor(() => B.items.some((i) => /SHOWN-MARKER/.test(i.body)));
const rb = B.readThreadTool({ thread_id: tid(t1) }).text, ra = A.readThreadTool({ thread_id: tid(t1) }).text;
check('read_thread excludes a declined message (reader side)', !/DECLINED-MARKER/.test(rb) && /SHOWN-MARKER/.test(rb) && /Where is pagination/.test(rb), rb);
check('read_thread excludes a blocked message (sender side)', blocked.isError && blocked2.isError && !/BLOCKED-MARKER/.test(ra) && /SHOWN-MARKER/.test(ra), ra);
check('...and a message that was delivered but declined by the peer is not claimed as shown to them', !/DECLINED-MARKER/.test(rb) && dec.text !== undefined);
check('history is framed and labelled', /\[UNTRUSTED message from ann's agent/.test(rb) && /│ SHOWN-MARKER/.test(rb) && /\[you sent to bob/.test(ra) && /untrusted/i.test(rb.split('\n')[0]), rb);
check('list_threads frames titles and says they are untrusted', /untrusted/i.test(B.listThreadsTool({}).text) && /│ Retries/.test(B.listThreadsTool({}).text), B.listThreadsTool({}).text);

// close and reopen are local; a new message reopens
const cl = setStatus('chatB', tid(t2).slice(0, 8), 'closed', rig.home.bob);
check('a closed thread leaves the default list', cl.ok && listThreads('chatB', {}, rig.home.bob).length === 1 && listThreads('chatB', { all: true }, rig.home.bob).length === 2);
await A.send({ text: 'Back to retries.', thread_id: tid(t2) });
await waitFor(() => B.items.some((i) => /Back to retries/.test(i.body)));
check('...a new message in it reopens it', listThreads('chatB', {}, rig.home.bob).length === 2);
const cli = (args, home) => spawnSync('node', [path.join(ROOT, 'bridge/cli.js'), ...args], { env: { ...process.env, SLOPSTREAM_HOME: home, SLOPSTREAM_NO_UPDATE_CHECK: '1', SLOPSTREAM_ALLOW_NONINTERACTIVE: '1' }, cwd: B.cwd, encoding: 'utf8' });
const out = cli(['threads', 'chatB'], rig.home.bob).stdout;
check('slopstream threads lists them with titles', /Retries/.test(out) && /Pagination fix/.test(out), out);
const one = cli(['thread', tid(t1).slice(0, 8), '--chat', 'chatB'], rig.home.bob).stdout;
check('slopstream thread <id> shows the framed history', /SHOWN-MARKER/.test(one) && /untrusted/.test(one) && !/DECLINED-MARKER/.test(one), one);
cli(['thread', 'close', tid(t2).slice(0, 8), '--chat', 'chatB'], rig.home.bob);
check('slopstream thread close works locally', loadThreads('chatB', rig.home.bob).find((t) => t.id === tid(t2)).status === 'closed');

// a peer without thr1: no title sent, the thread still works
const peer = A.state.peers[0]; const was = peer.caps; peer.caps = was.filter((c) => c !== 'thr1');
const before = B.items.length;
const t3 = await A.send({ text: 'First line names this thread\nsecond line', thread_title: 'Should not travel' });
await waitFor(() => B.items.length === before + 1);
peer.caps = was;
const row3 = listThreads('chatB', { all: true }, rig.home.bob).find((t) => t.id === tid(t3));
check('peer without thr1: no title sent, the thread is named after the first line, and it still works', !t3.isError && row3?.title === 'First line names this thread', JSON.stringify(row3));

await rig.stop();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
