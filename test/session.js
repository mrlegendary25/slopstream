// The relay session core (bridge/session.js) works without MCP: two sessions against a real relay send, receive and acknowledge.
process.env.SLOPSTREAM_KEYCHAIN = 'off';
process.env.SLOPSTREAM_NO_MODE_NOTES = '1';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-session-'));
process.env.SLOPSTREAM_HOME = path.join(TMP, 'home'); // activity, digest and peer pins live here
const { createSession } = await import('../bridge/session.js');
const PORT = 18801;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`); };
async function waitFor(fn, ms = 8000) { const t = Date.now(); while (Date.now() - t < ms) { const v = await fn(); if (v) return v; await sleep(50); } return null; }

const dataDir = path.join(TMP, 'relay-data');
const relay = spawn('node', [path.join(ROOT, 'relay/server.js')], { env: { ...process.env, PORT, DATA_DIR: dataDir }, stdio: ['ignore', 'pipe', 'inherit'] });
await waitFor(() => new Promise(res => relay.stdout.once('data', () => res(true))));
const addUser = (n) => execFileSync('node', [path.join(ROOT, 'relay/admin.js'), 'add-user', n], { env: { ...process.env, DATA_DIR: dataDir }, encoding: 'utf8' }).match(/token: (\S+)/)[1];
const URL_ = `ws://127.0.0.1:${PORT}`;
const tok = { sam: addUser('sam'), tess: addUser('tess') };

// Link sam/chatS with tess/chatT over the protocol itself.
const adminWs = (user) => new Promise((resolve) => {
  const ws = new WebSocket(URL_); const msgs = [];
  ws.on('message', (d) => msgs.push(JSON.parse(d.toString())));
  ws.on('open', () => ws.send(JSON.stringify({ t: 'hello', v: 5, user, token: tok[user] })));
  waitFor(() => msgs.find(m => m.t === 'welcome')).then(() => resolve({ ws, msgs }));
});
const a = await adminWs('sam'), b = await adminWs('tess');
a.ws.send(JSON.stringify({ t: 'pair_create', chat: 'chatS' }));
const code = (await waitFor(() => a.msgs.find(m => m.t === 'pair_code')))?.code;
b.ws.send(JSON.stringify({ t: 'pair_accept', code, chat: 'chatT' }));
await waitFor(() => a.msgs.find(m => m.t === 'pair_request'));
a.ws.send(JSON.stringify({ t: 'pair_decision', code, ok: true }));
check('linked over the protocol', !!(await waitFor(() => b.msgs.find(m => m.t === 'paired'))));
a.ws.close(); b.ws.close();

const delivered = [];
const mk = (user, chat, deliver) => createSession({ cfg: { relay: URL_, user, token: tok[user], auth: 'token' }, chat, agentId: 'generic', gateMode: 'off', deliver });
const sam = mk('sam', 'chatS');
let failPush = false;
const tess = mk('tess', 'chatT', async (item) => { if (failPush) throw new Error('push broke'); delivered.push(item); return 'shown'; });
sam.start(); tess.start();
check('both sessions connect and see each other online', !!(await waitFor(() => sam.state.connected && tess.state.connected && sam.state.peers[0]?.online)));

const r = await sam.send({ text: 'hello from the session core' });
check('send returns the same result text send_message uses', !r.isError && /Delivered to tess's agent/.test(r.text), r.text);
check('receive goes through deliver, framed data intact', !!(await waitFor(() => delivered.length === 1)) && delivered[0].from === 'sam' && delivered[0].body === 'hello from the session core');
check('the sender sees the receipt', !!(await waitFor(() => sam.status().recentReceipts.some(x => x.status === 'shown'))), JSON.stringify(sam.status().recentReceipts));
check('status() reports peers and the inbox count', sam.status().peers[0].user === 'tess' && sam.status().inboxWaiting === 0);

failPush = true;
const r2 = await sam.send({ text: 'second message, push is broken' });
check('a push that fails falls through to the inbox (nothing is lost)', !r2.isError && !!(await waitFor(() => tess.state.inbox.length === 1)) && /second message/.test(tess.state.inbox[0].text));
check('the sender is told it landed in the inbox', !!(await waitFor(() => sam.status().recentReceipts.some(x => x.status === 'inbox'))), JSON.stringify(sam.status().recentReceipts));
const { readActivity } = await import('../bridge/activity.js');
check('the bridge records how many messages wait, for the prompt hook', readActivity('chatT').inboxWaiting === 1);
const taken = tess.takeInbox();
check('takeInbox returns it framed as untrusted and clears the count', /UNTRUSTED/.test(taken.text) && readActivity('chatT').inboxWaiting === 0 && tess.state.inbox.length === 0);
failPush = false;
const before = delivered.length;
const off = await sam.send({ text: 'x'.repeat(9000) });
check('oversized message is refused with a clear message', off.isError && /too long|too_long/i.test(off.text), off.text);
const sec = await sam.send({ text: 'my key is ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8' });
check('a secret is blocked and nothing is sent', sec.isError && /Not sent/.test(sec.text) && delivered.length === before, sec.text);

for (const s of [sam, tess]) s.state.ws?.terminate();
relay.kill('SIGTERM'); await new Promise(r => relay.once('exit', r)); // let it stop writing before its folder goes
fs.rmSync(TMP, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
