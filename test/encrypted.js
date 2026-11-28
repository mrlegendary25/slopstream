// Encryption between bridges, end to end: its own relay with a fake GitHub, three GitHub users, the real CLI and real bridges.
// T13 part: verified invites, safety numbers, pins, and blocking when a key changes.
process.env.SLOPSTREAM_KEYCHAIN = 'off'; // tests must never touch the real keychain (children inherit this)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { startFakeGitHub } from './fake-github.js';
import { loadConfig, loadSecret } from '../bridge/config.js';
import { admin } from '../bridge/net.js';
import { fetchDeviceList, publishDeviceList } from '../bridge/keys-local.js';
import { getPin, hostOf } from '../bridge/peers.js';
import { generateIdentity, signDeviceList, identityFromPriv, ikFingerprint, safetyNumber } from '../bridge/crypto/keys.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'bridge/cli.js');
const TMP = fs.mkdtempSync(path.join(process.env.TEST_TMP || os.tmpdir(), 'ss-enc-'));
const GH_PORT = 18815, PORT = 18813;
const RELAY = `ws://127.0.0.1:${PORT}`, HTTP = RELAY.replace(/^ws/, 'http');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`); };
async function waitFor(fn, ms = 15000) { const t = Date.now(); while (Date.now() - t < ms) { const v = await fn(); if (v) return v; await sleep(50); } return null; }

const fake = await startFakeGitHub(GH_PORT);
const relay = spawn('node', [path.join(ROOT, 'relay/server.js')], {
  env: { ...process.env, PORT, DATA_DIR: path.join(TMP, 'relay-data'), PUBLIC_URL: HTTP, GITHUB_CLIENT_ID: 'test', GITHUB_BASE_URL: fake.url, GITHUB_API_URL: fake.url },
  stdio: ['ignore', 'pipe', 'inherit'] });
await waitFor(() => new Promise(res => relay.stdout.once('data', () => res(true))));

const home = (n) => path.join(TMP, 'home-' + n);
const proj = (n) => { const d = path.join(TMP, 'proj-' + n); fs.mkdirSync(d, { recursive: true }); return d; };
const env = (n, extra = {}) => ({ ...process.env, SLOPSTREAM_HOME: home(n), SLOPSTREAM_RELAY: RELAY, SLOPSTREAM_NO_BROWSER: '1', SLOPSTREAM_ALLOW_NONINTERACTIVE: '1', SLOPSTREAM_NO_UPDATE_CHECK: '1', ...extra });
// A CLI process whose stdin we control: `say` answers a prompt, `until` waits for output.
function start(n, cwd, ...a) {
  const p = spawn('node', [CLI, ...a], { cwd, env: env(n), stdio: ['pipe', 'pipe', 'pipe'] });
  let out = ''; p.stdout.on('data', d => out += d); p.stderr.on('data', d => out += d);
  const exit = new Promise(res => p.on('exit', c => res(c)));
  return { p, out: () => out, exit, say: (l) => p.stdin.write(l + '\n'), until: (re, ms) => waitFor(() => out.match(re), ms) };
}
const runToEnd = async (n, cwd, ...a) => { const c = start(n, cwd, ...a); c.p.stdin.end(); const code = await c.exit; return { code, out: c.out() }; };
async function login(n, id, name) {
  const c = start(n, TMP, 'login', '--relay', RELAY);
  const uc = (await waitFor(() => c.out().match(/UC\d+-TEST/)))?.[0];
  if (uc) fake.authorize(uc, { id, login: name });
  c.p.stdin.end();
  return { code: await c.exit, out: c.out() };
}
const URL_RE = /https?:\/\/\S+\/j\/[a-z2-9]{5}-[a-z2-9]{5}(#\S+)?/;
const host = hostOf(RELAY);
const cfgOf = (n) => loadConfig(home(n));
const ikOf = (n) => identityFromPriv(loadSecret(cfgOf(n), 'identityKey', home(n)));

for (const [n, id, name] of [['alice', 1, 'Alice'], ['bob', 2, 'Bob'], ['carol', 3, 'Carol']]) {
  const r = await login(n, id, name);
  check(`${n} logs in and gets keys`, r.code === 0 && /Logged in as/.test(r.out) && !!ikOf(n).pub, r.out);
}

// ---- verified invite: link URL carries the fragment; join with the full URL pins the inviter as verified ----
const linkA = start('alice', proj('a1'), 'link', 'web');
const url = (await linkA.until(URL_RE))?.[0];
const frag = url?.split('#')[1];
check('link URL carries the fragment', /^v1\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{22}$/.test(frag || ''), linkA.out());
check('the fragment starts with the fingerprint of alice\'s identity key', frag?.split('.')[1] === ikFingerprint(ikOf('alice').pub));
check('link says to send the whole link, including the part after #', /including the part after #/.test(linkA.out()));
const invFiles = () => { try { return fs.readdirSync(path.join(home('alice'), 'invites')); } catch { return []; } };
check('the invite secret is kept locally (mode 0600) until the invite is used', invFiles().length === 1 && (process.platform === 'win32' || (fs.statSync(path.join(home('alice'), 'invites', invFiles()[0])).mode & 0o777) === 0o600));
const page = await fetch(url);
const pageHtml = await page.text();
check("join page has script-src 'none', no <script>, and tells people to copy the whole link", /script-src 'none'/.test(page.headers.get('content-security-policy') || '') && !/<script/i.test(pageHtml) && /everything after the <code>#<\/code>/.test(pageHtml));
check('the relay never sees the fragment: the invite JSON and page do not contain it', !JSON.stringify(await (await fetch(`${HTTP}/v1/invite/${url.split('/j/')[1].split('#')[0]}`)).json()).includes(frag.split('.')[2]) && !pageHtml.includes(frag.split('.')[2]));

const joinB = start('bob', proj('b1'), 'join', url, 'api', '--yes');
await linkA.until(/wants to link/);
await linkA.until(/Approve\? \[y\/N\]/);
linkA.say('y');
const [ca, cb] = await Promise.all([linkA.exit, joinB.exit]);
check('both sides link', ca === 0 && cb === 0 && /Linked!/.test(linkA.out()) && /Linked!/.test(joinB.out()), linkA.out() + joinB.out());
check('bob checked alice\'s key against the link', /matches the link/.test(joinB.out()), joinB.out());
check('the inviter saw no warning', !/Could not verify/.test(linkA.out()), linkA.out());
const pinAB = getPin(host, 'alice', home('bob')), pinBA = getPin(host, 'bob', home('alice'));
check('join with the full URL pins the inviter as verified (via invite)', pinAB?.verified === true && pinAB.via === 'invite' && pinAB.ik === ikOf('alice').pub, JSON.stringify(pinAB));
check('the inviter pins the joiner as verified after checking the proof', pinBA?.verified === true && pinBA.via === 'invite' && pinBA.ik === ikOf('bob').pub, JSON.stringify(pinBA));
check('the invite secret is deleted once used', invFiles().length === 0);

// ---- a fragment whose fingerprint doesn't match aborts before pair_accept ----
const linkC = start('carol', proj('c1'), 'link', 'mid');
const urlC = (await linkC.until(URL_RE))?.[0];
const evil = ikFingerprint(generateIdentity().pub);
const tampered = urlC.replace(/#v1\.[^.]+\./, `#v1.${evil}.`);
const bad = await runToEnd('alice', proj('a2'), 'join', tampered, 'x', '--yes');
check('join with a wrong fingerprint aborts and says so', bad.code === 1 && /doesn't match the link/.test(bad.out) && /Nothing was linked/.test(bad.out), bad.out);
const rq = await runToEnd('carol', TMP, 'requests');
check('...before pair_accept: the invite still has no request', /unused/.test(rq.out) && !/REQUEST from/.test(rq.out), rq.out);
check('...and nothing was written into the folder', !fs.existsSync(path.join(proj('a2'), '.mcp.json')));

// ---- a join without the proof needs a typed yes; a bare code pins tofu ----
const bareCode = urlC.split('/j/')[1].split('#')[0];
const joinBare = start('alice', proj('a3'), 'join', bareCode, 'bare', '--yes');
await linkC.until(/Could not verify @alice/);
check('inviter warns when the proof is missing', /slopstream verify alice/.test(linkC.out()), linkC.out());
await linkC.until(/Type yes to approve anyway/);
linkC.say('y');
check('a bare "y" does not approve an unverified joiner', !!(await linkC.until(/Denied\./)) , linkC.out());
const pinAC = getPin(host, 'alice', home('carol'));
check('the joiner is pinned tofu, unverified', pinAC?.verified === false && pinAC.via === 'tofu', JSON.stringify(pinAC));
await joinBare.exit; linkC.p.kill();
const pinCA = getPin(host, 'carol', home('alice'));
check('bare code join pins the inviter tofu, unverified', pinCA?.verified === false && pinCA.via === 'tofu', JSON.stringify(pinCA));
const linkC2 = start('carol', proj('c2'), 'link', 'mid2');
const urlC2 = (await linkC2.until(URL_RE))?.[0];
const joinBare2 = start('alice', proj('a4'), 'join', urlC2.split('#')[0], 'bare2', '--yes');
await linkC2.until(/Type yes to approve anyway/);
linkC2.say('yes');
const [c2, j2] = await Promise.all([linkC2.exit, joinBare2.exit]);
check('typing yes in full approves an unverified joiner', c2 === 0 && j2 === 0 && /Linked!/.test(linkC2.out()), linkC2.out() + joinBare2.out());

// ---- safety numbers match on both sides ----
{
  const va = start('alice', TMP, 'verify', 'bob'), vb = start('bob', TMP, 'verify', 'alice');
  await va.until(/Does @bob see the same/); await vb.until(/Does @alice see the same/);
  const digits = (o) => (o.match(/\n((?:\s+\d{5}(?: \d{5}){3}\n?){3})/)?.[1] || '').replace(/\D/g, '');
  const da = digits(va.out()), db = digits(vb.out());
  const want = safetyNumber('alice', ikOf('alice').pub, 'bob', ikOf('bob').pub).digits;
  check('safety numbers match on both sides, and match the spec computation', da.length === 60 && da === db && da === want, `${da} / ${db} / ${want}`);
  check('the number is shown as 12 groups of 5 on 3 lines', /\n  \d{5} \d{5} \d{5} \d{5}\n  \d{5} \d{5} \d{5} \d{5}\n  \d{5} \d{5} \d{5} \d{5}\n/.test(va.out()), va.out());
  va.say('nope');
  check('anything but yes verifies nothing', (await va.exit) === 1 && /Not verified/.test(va.out()));
  const before = getPin(host, 'bob', home('alice'));
  check('alice\'s pin of bob is unchanged by a refused verify', before.verified === true);
  vb.say('yes'); await vb.exit; va.p.kill();
}

// ---- a peer resets their keys: both directions blocked; `verify` re-pins and unblocks ----
async function startBridge(n, chat) {
  const inbox = [];
  const client = new Client({ name: 'test-' + n, version: '0' }, { capabilities: {} });
  client.fallbackNotificationHandler = async (m) => { if (m.method === 'notifications/claude/channel') inbox.push(m.params); };
  await client.connect(new StdioClientTransport({ command: 'node', args: [path.join(ROOT, 'bridge/server.js')], env: { ...env(n), SLOPSTREAM_CHAT: chat, SLOPSTREAM_KEY_REFRESH_MS: '700' }, stderr: 'ignore' }));
  const call = async (name, a = {}) => { const r = await client.callTool({ name, arguments: a }); return { err: !!r.isError, text: r.content[0].text }; };
  return { client, inbox, call };
}
const BA = await startBridge('alice', 'web'), BB = await startBridge('bob', 'api');
await waitFor(async () => JSON.parse((await BA.call('link_status')).text).peers[0]?.online);
const st0 = JSON.parse((await BA.call('link_status')).text).peers[0];
check('link_status shows the peer as encrypted-capable, verified, key not changed', st0.encrypted === true && st0.verified === true && st0.keyChanged === false, JSON.stringify(st0));
const s1 = await BA.call('send_message', { text: 'before the reset' });
check('before the reset a message goes through', !s1.err && !!(await waitFor(() => BB.inbox[0])), s1.text);
BB.inbox.length = 0;

const cfgB = cfgOf('bob');
const wsB = await admin(cfgB);
const old = await fetchDeviceList(wsB, 'bob');
const ik2 = generateIdentity();
const list2 = { ...old.list, ik: ik2.pub, version: old.list.version + 1, issuedAt: Date.now() };
await publishDeviceList(wsB, { list: list2, sig: signDeviceList(list2, ik2.priv) });
wsB.close();
const note = await waitFor(() => BA.inbox.find(m => /security key changed/.test(m.content)));
check('alice\'s user is told once that bob\'s key changed', !!note && /slopstream verify bob/.test(note.content) && note.meta.kind === 'security', JSON.stringify(BA.inbox));
check('exactly one notice', BA.inbox.filter(m => /security key changed/.test(m.content)).length === 1);
const s2 = await BA.call('send_message', { text: 'after the reset' });
check('send_message to the changed peer refuses, with the fix', s2.err && /Not sent: @bob's security key changed\. Nothing was sent\. Ask your user to run: slopstream verify bob/.test(s2.text), s2.text);
check('...and nothing reached bob', BB.inbox.length === 0);
const s3 = await BB.call('send_message', { text: 'bob to alice' });
await sleep(800);
check('inbound from the changed peer is dropped (alice sees nothing)', !s3.err && !BA.inbox.some(m => /bob to alice/.test(m.content)));
const recp = JSON.parse((await BB.call('link_status')).text).recentReceipts.find(r => r.status === 'failed');
check('...and bob\'s link_status shows his message could not be verified', recp?.detail === "alice's bridge could not verify your message", JSON.stringify(recp));
const stc = JSON.parse((await BA.call('link_status')).text).peers[0];
check('link_status shows keyChanged', stc.keyChanged === true && stc.verified === false && stc.encrypted === false, JSON.stringify(stc));

const vr = start('alice', TMP, 'verify', 'bob');
await vr.until(/Does @bob see the same/);
check('verify explains a changed key and shows the new number', /CHANGED/.test(vr.out()) && /stay stopped/.test(vr.out()) && vr.out().replace(/\D/g, '').includes(safetyNumber('alice', ikOf('alice').pub, 'bob', ik2.pub).digits), vr.out());
vr.say('yes'); await vr.exit;
const pinNew = getPin(host, 'bob', home('alice'));
check('yes re-pins the new key as verified and clears the warning', pinNew.ik === ik2.pub && pinNew.verified === true && !pinNew.changed, JSON.stringify(pinNew));
await sleep(5600); // a blocked peer is looked at again after a few seconds
const s4 = await BA.call('send_message', { text: 'after verify' });
check('after verify the next message goes through again', !s4.err && !!(await waitFor(() => BB.inbox[0])), s4.text);

await BA.client.close(); await BB.client.close();
linkA.p.kill(); relay.kill(); fake.close?.();
fs.rmSync(TMP, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
