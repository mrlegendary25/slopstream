// An app that starts every MCP server twice (Claude Desktop): one bridge per chat. The first copy leads, the second forwards to it, and a follower takes over
// when the leader goes away. Adapters that don't declare multiSpawn keep today's behavior: a second copy on the same chat is refused as a duplicate.
process.env.SLOPSTREAM_KEYCHAIN = 'off';
process.env.SLOPSTREAM_NO_MODE_NOTES = '1';
process.env.SLOPSTREAM_NOTIFY = 'off';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-leader-'));
process.env.SLOPSTREAM_HOME = path.join(TMP, 'home-peer');
const { saveConfig } = await import('../bridge/config.js');
const { pairBoth } = await import('../bridge/net.js');
const { createSession } = await import('../bridge/session.js');
const PORT = 18840;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`); };
async function waitFor(fn, ms = 10000) { const t = Date.now(); while (Date.now() - t < ms) { const v = await fn(); if (v) return v; await sleep(60); } return null; }

const dataDir = path.join(TMP, 'relay-data');
const relay = spawn('node', [path.join(ROOT, 'relay/server.js')], { env: { ...process.env, PORT, DATA_DIR: dataDir }, stdio: ['ignore', 'pipe', 'inherit'] });
await waitFor(() => new Promise(res => relay.stdout.once('data', () => res(true))));
const tok = {}; for (const n of ['me', 'peer']) tok[n] = /token: (\S+)/.exec(spawnSync('node', [path.join(ROOT, 'relay/admin.js'), 'add-user', n], { env: { ...process.env, DATA_DIR: dataDir }, encoding: 'utf8' }).stdout)[1];
const url = `ws://127.0.0.1:${PORT}`;
const cfgM = { relay: url, user: 'me', token: tok.me }, cfgP = { relay: url, user: 'peer', token: tok.peer };
const homeM = path.join(TMP, 'home-me');
saveConfig(cfgM, homeM); saveConfig(cfgP, path.join(TMP, 'home-peer'));
await pairBoth(cfgM, 'desk', cfgP, 'pdesk'); await pairBoth(cfgM, 'ctl', cfgP, 'pctl');
const gate = path.join(TMP, 'gate.js'); fs.writeFileSync(gate, "process.stdin.resume();process.stdin.on('end',()=>process.exit(0));\n"); // every pop-up answers yes
const arrived = {};
const peers = {};
for (const c of ['pdesk', 'pctl']) { arrived[c] = []; peers[c] = createSession({ cfg: cfgP, chat: c, agentId: 'generic', gateMode: 'off', deliver: async (i) => { arrived[c].push(i.body); return 'shown'; } }); peers[c].start(); }

async function bridge(agent, chat) {
  const client = new Client({ name: 't', version: '0' }, { capabilities: {} });
  const env = { ...process.env, SLOPSTREAM_HOME: homeM, SLOPSTREAM_CHAT: chat, SLOPSTREAM_AGENT: agent, SLOPSTREAM_GATE_CMD: `"${process.execPath}" "${gate}"` };
  await client.connect(new StdioClientTransport({ command: 'node', args: [path.join(ROOT, 'bridge/server.js')], env, stderr: 'ignore' }));
  const call = async (name, args = {}) => { const r = await client.callTool({ name, arguments: args }); return { err: !!r.isError, text: r.content[0].text }; };
  return { client, call, status: async () => { try { return JSON.parse((await call('link_status')).text); } catch { return {}; } } };
}

// ---- Claude Desktop: two copies, one chat ----
const A = await bridge('claude-desktop', 'desk');
await waitFor(async () => (await A.status()).peerOnline);
const B = await bridge('claude-desktop', 'desk');
const sB = await waitFor(async () => { const s = await B.status(); return s.connectedToRelay && s.peerOnline ? s : null; });
check('the second copy reports the same connected chat as the first (it forwards to the leader)', !!sB && sB.peers[0]?.user === 'peer' && sB.agent === 'claude-desktop', JSON.stringify(sB));

await peers.pdesk.send({ text: 'FYI the build is green' });
const inboxB = await waitFor(async () => { const r = await B.call('check_inbox'); return /UNTRUSTED/.test(r.text) ? r : null; }, 12000);
check('a message that reached the leader is read through the follower, framed as untrusted', !!inboxB && /the build is green/.test(inboxB.text), inboxB?.text);
check('and it was taken from the one inbox (the leader has nothing left)', (await A.call('check_inbox')).text === 'Inbox empty.');

const sent = await B.call('send_message', { text: 'hello from the follower' });
check('a send through the follower reaches the peer', !sent.err && !!(await waitFor(() => arrived.pdesk.includes('hello from the follower'))), sent.text);

// ---- the leader goes away: the follower takes over ----
await A.client.close();
const sB2 = await waitFor(async () => { const s = await B.status(); return s.connectedToRelay && s.peerOnline ? s : null; }, 30000);
check('when the leader goes away the follower takes over and connects itself', !!sB2, JSON.stringify(await B.status()));
await peers.pdesk.send({ text: 'FYI after the takeover' });
check('and then receives messages itself', !!(await waitFor(async () => { const r = await B.call('check_inbox'); return /after the takeover/.test(r.text) ? r : null; }, 12000)));
await B.client.close();

// ---- control: an adapter that does not declare multiSpawn keeps "one copy per chat" ----
const C1 = await bridge('cursor', 'ctl');
await waitFor(async () => (await C1.status()).peerOnline);
const C2 = await bridge('cursor', 'ctl');
await sleep(2500);
check('without multiSpawn a second copy on the same chat is still refused as a duplicate', (await C1.status()).connectedToRelay === true && (await C2.status()).connectedToRelay === false);
await C1.client.close(); await C2.client.close();

for (const p of Object.values(peers)) p.stop();
relay.kill('SIGTERM'); await new Promise(r => relay.once('exit', r));
fs.rmSync(TMP, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
