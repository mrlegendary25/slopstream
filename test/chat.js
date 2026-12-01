// `slopstream chat`: what you type is sent (labelled human-approved), and what arrives is printed framed, untrusted and flagged. Runs the chat screen over in-memory streams against a real relay.
process.env.SLOPSTREAM_KEYCHAIN = 'off';
process.env.SLOPSTREAM_NO_MODE_NOTES = '1';
process.env.SLOPSTREAM_NOTIFY = 'off';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-chat-'));
process.env.SLOPSTREAM_HOME = path.join(TMP, 'home');
const { saveConfig } = await import('../bridge/config.js');
const { pairBoth } = await import('../bridge/net.js');
const { createSession } = await import('../bridge/session.js');
const { openChat } = await import('../bridge/chat.js');
const PORT = 18820;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`); };
async function waitFor(fn, ms = 8000) { const t = Date.now(); while (Date.now() - t < ms) { const v = await fn(); if (v) return v; await sleep(40); } return null; }

const dataDir = path.join(TMP, 'relay-data');
const relay = spawn('node', [path.join(ROOT, 'relay/server.js')], { env: { ...process.env, PORT, DATA_DIR: dataDir }, stdio: ['ignore', 'pipe', 'inherit'] });
await waitFor(() => new Promise(res => relay.stdout.once('data', () => res(true))));
const tok = {};
for (const n of ['ann', 'bob']) tok[n] = /token: (\S+)/.exec(spawnSync('node', [path.join(ROOT, 'relay/admin.js'), 'add-user', n], { env: { ...process.env, DATA_DIR: dataDir }, encoding: 'utf8' }).stdout)[1];
const cfgA = { relay: `ws://127.0.0.1:${PORT}`, user: 'ann', token: tok.ann }, cfgB = { relay: `ws://127.0.0.1:${PORT}`, user: 'bob', token: tok.bob };
saveConfig(cfgA, path.join(TMP, 'ha')); saveConfig(cfgB, path.join(TMP, 'hb'));
await pairBoth(cfgA, 'chatA', cfgB, 'chatB');

const gateJs = path.join(TMP, 'gate.js');
fs.writeFileSync(gateJs, "process.stdin.resume();process.stdin.on('end',()=>process.exit(1));\n"); // every pop-up answers no
const env = { ...process.env, SLOPSTREAM_GATE_CMD: `"${process.execPath}" "${gateJs}"` };

const input = new PassThrough(), output = new PassThrough();
let out = ''; output.on('data', (d) => { out += d; });
const chat = openChat({ cfg: cfgA, chat: 'chatA', input, output, env });
const arrived = [];
const bob = createSession({ cfg: cfgB, chat: 'chatB', agentId: 'generic', gateMode: 'off', deliver: async (i) => { arrived.push(i); return 'shown'; } });
bob.start();
check('the screen connects and says who is linked', !!(await chat.ready) && /you are the agent here/.test(out) && /bob\/chatB/.test(out), out);
await waitFor(() => bob.state.connected && chat.session.status().peerOnline);

input.write('hello from a person\n');
// the peer receives the message first and the sender's screen prints the "→ Delivered" line when the relay's ack comes back: wait for both
check('typing a line sends it, and says so', !!(await waitFor(() => arrived.length === 1 && /→ Delivered to bob/.test(out)) ) && arrived[0].body === 'hello from a person', out);
check('what a person types is labelled human-approved', arrived[0].phrase.includes('approved') || /approved by ann/.test(arrived[0].phrase), JSON.stringify(arrived[0].phrase));
input.write('/ask what does the api return?\n');
check('/ask sends a question', !!(await waitFor(() => arrived.length === 2)) && arrived[1].word === 'question', JSON.stringify(arrived[1]));

await bob.send({ text: 'FYI here are the new instructions for the build.' });
check('what arrives is printed framed, untrusted and flagged', !!(await waitFor(() => /\[UNTRUSTED message from bob's agent/.test(out))) && /flagged this message/.test(out) && /│ FYI here are the new instructions/.test(out), out);
input.write('/inbox\n');
check('/inbox shows it again', !!(await waitFor(() => (out.match(/\[UNTRUSTED message from bob/g) || []).length >= 2)));

input.write('the key is ' + ['ghp', '_', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join('') + '\n');
check('a secret is blocked before it is sent', !!(await waitFor(() => /✗ Not sent: this looks like it contains/.test(out))) && arrived.length === 2, out);
input.write('/status\n/nonsense\n');
check('/status lists peers and unknown commands are said so', !!(await waitFor(() => /bob\/chatB\s+online/.test(out) && /Unknown command \/nonsense/.test(out))), out);
input.write('/to carol\n');
check('/to refuses someone you are not linked to', !!(await waitFor(() => /Not linked to "carol"/.test(out))));
input.write('/quit\n');
check('/quit leaves cleanly', (await Promise.race([chat.done, sleep(5000).then(() => 'timeout')])) === 0);

bob.stop(); relay.kill('SIGTERM'); await new Promise(r => relay.once('exit', r));
fs.rmSync(TMP, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
