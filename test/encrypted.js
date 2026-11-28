// Encryption between bridges, end to end: its own relay with a fake GitHub, three GitHub users, the real CLI and real bridges.
// T13 part: verified invites, safety numbers, pins, and blocking when a key changes.
process.env.SLOPSTREAM_KEYCHAIN = 'off'; // tests must never touch the real keychain (children inherit this)
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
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
import { getPin, hostOf, repin } from '../bridge/peers.js';
import { verifyDeviceList, deviceCode, generateIdentity, generateDevice, signDeviceList, identityFromPriv, deviceFromPriv, keyId, ikFingerprint, safetyNumber } from '../bridge/crypto/keys.js';
import { headerOf, decryptMessage } from '../bridge/crypto/envelope.js';
import { saveConfig } from '../bridge/config.js';
import { pairBoth, inviteAndAccept } from '../bridge/net.js';
import { provision } from './keys-helper.js';
import { makeRelay, hostRelay, RawSession, frameFrom } from './evil-relay.js';
import { linkThisDevice, sealIdentityTransfer, loadLocalKeys, approveDeviceLink } from '../bridge/keys-local.js';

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
  env: { ...process.env, PORT, IP_CONN_MAX: '10000', DATA_DIR: path.join(TMP, 'relay-data'), PUBLIC_URL: HTTP, GITHUB_CLIENT_ID: 'test', GITHUB_BASE_URL: fake.url, GITHUB_API_URL: fake.url },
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


// =====================================================================================================================
// T15: a second device, revoke, reset (real relay, real CLI)
// =====================================================================================================================
{
  const digitsOf = (o) => (o.match(/(\d{4} \d{4} \d{4} \d{4} \d{4})/)?.[1] || '');
  const aliceIk = ikOf('alice').pub;
  const pinBefore = getPin(host, 'alice', home('bob'));
  const l2 = start('alice2', TMP, 'login', '--relay', RELAY);
  const uc = (await waitFor(() => l2.out().match(/UC\d+-TEST/)))?.[0];
  fake.authorize(uc, { id: 1, login: 'Alice' });
  await waitFor(() => /Device code:/.test(l2.out()));
  const newCode = digitsOf(l2.out().split('Device code:')[1] || '');
  check('a new device prints a 20-digit device code and says how to add it', newCode.length === 24 && /slopstream devices add/.test(l2.out()), l2.out());
  const add = start('alice', TMP, 'devices', 'add');
  await add.until(/Type yes/);
  check('the old device shows the same 20 digits, computed from the key the relay handed it', digitsOf(add.out()) === newCode, add.out() + ' vs ' + newCode);
  add.say('yes');
  check('devices add succeeds', (await add.exit) === 0 && /Added/.test(add.out()), add.out());
  check('the new device finishes login, linked', (await l2.exit) === 0 && /This device is linked/.test(l2.out()), l2.out());
  check('the new device holds the same identity key, and its own device key', ikOf('alice2').pub === aliceIk && loadSecret(cfgOf('alice2'), 'deviceKey', home('alice2')) !== loadSecret(cfgOf('alice'), 'deviceKey', home('alice')));
  const wsq = await admin(cfgOf('alice')); const dl = await fetchDeviceList(wsq, 'alice'); wsq.close();
  check('the signed list is v2 with two devices, both with their relay device id', dl.list.version === 2 && dl.list.devices.length === 2 && dl.list.devices.every(d => d.relayDeviceId) && verifyDeviceListOk(dl));
  const pinAfter = getPin(host, 'alice', home('bob'));
  check('the peer\'s pin and safety number are unchanged by the new device (same identity key)', pinAfter.ik === pinBefore.ik && pinAfter.verified === true && safetyNumber('alice', aliceIk, 'bob', ikOf('bob').pub).digits === safetyNumber('alice', ikOf('alice2').pub, 'bob', ikOf('bob').pub).digits);

  // both can now send
  const BAlt = await startBridge('alice2', 'web'), BBob = await startBridge('bob', 'api');
  await waitFor(async () => { const x = JSON.parse((await BAlt.call('link_status')).text).peers[0]; const y = JSON.parse((await BBob.call('link_status')).text).peers[0]; return x?.encrypted && x.online && y?.online; });
  const sx = await BAlt.call('send_message', { text: 'hello from the second device' });
  check('the second device can send an encrypted message that the peer accepts', !sx.err && !!(await waitFor(() => BBob.inbox.find(m => /second device/.test(m.content)))), sx.text + JSON.stringify(BBob.inbox));
  const rx = await BBob.call('send_message', { text: 'and back to the second device' });
  check('...and receive one', !rx.err && !!(await waitFor(() => BAlt.inbox.find(m => /back to the second/.test(m.content)))), rx.text);
  await BAlt.client.close(); await BBob.client.close();

  // the list can't be used by an attacker: wrong IK in a transfer is discarded
  const l3 = start('alice3', TMP, 'login', '--relay', RELAY);
  fake.authorize((await waitFor(() => l3.out().match(/UC\d+-TEST/)))?.[0], { id: 1, login: 'Alice' });
  await waitFor(() => /Device code:/.test(l3.out()));
  l3.p.kill();
  const wsr = await admin(cfgOf('alice'));
  wsr.send(JSON.stringify({ t: 'device_link_list' }));
  const pend = (await new Promise((res) => wsr.once('message', (r) => res(JSON.parse(r.toString())))));
  check('the relay lists the pending device with its public key', pend.pending.length >= 1 && pend.pending.some(p => deviceCode(p.pub) === digitsOf(l3.out().split('Device code:')[1])));
  wsr.close();

  // revoke: the key leaves the signed list and the peer stops encrypting to it
  const rv = await runToEnd('alice', TMP, 'devices');
  check('devices lists each device with its key and whether it is in the signed list', /in your signed list/.test(rv.out) && /Signed device list v2/.test(rv.out), rv.out);
  const before = await runToEnd('alice', TMP, 'devices');
  const others = before.out.split('\n').filter(l => /^[0-9a-f]{8}\s/.test(l) && !/this device\)/.test(l));
  const rev = await runToEnd('alice', TMP, 'devices', 'revoke', others[0].slice(0, 8));
  check('devices revoke also takes the device\'s key out of the signed list', /removed from your signed device list/.test(rev.out), rev.out);
  const wsv = await admin(cfgOf('alice')); const dl3 = await fetchDeviceList(wsv, 'alice'); wsv.close();
  check('the list is v3 with one device, still signed by the same identity key', dl3.list.version === 3 && dl3.list.devices.length === 1 && dl3.list.ik === aliceIk && verifyDeviceListOk(dl3), JSON.stringify(dl3.list.devices.map(d => d.label)));

  // reset
  const rs = start('carol', TMP, 'keys', 'reset');
  await rs.until(/Type reset/);
  const carolOld = ikOf('carol').pub;
  rs.say('reset');
  check('keys reset makes a new identity and publishes list v+1', (await rs.exit) === 0 && ikOf('carol').pub !== carolOld && /new security keys/.test(rs.out()), rs.out());
  const wsc = await admin(cfgOf('carol')); const cl = await fetchDeviceList(wsc, 'carol'); wsc.close();
  check('...the published list has the new identity key and version 2', cl.list.ik === ikOf('carol').pub && cl.list.version === 2);
  const vc = start('alice', TMP, 'verify', 'carol');
  await vc.until(/Does @carol see the same/);
  check('keys reset -> the peer is told the key CHANGED and must verify again', /CHANGED/.test(vc.out()), vc.out() + JSON.stringify(getPin(host, 'carol', home('alice'))));
  vc.say('no'); await vc.exit;
  const noreset = start('carol', TMP, 'keys', 'reset'); await noreset.until(/Type reset/); noreset.say('nope');
  check('anything but "reset" changes nothing', (await noreset.exit) === 1 && ikOf('carol').pub === cl.list.ik);
}
function verifyDeviceListOk(x) { return verifyDeviceList(x.list, x.sig, x.list.user, null).ok; }

// =====================================================================================================================
// T14: encrypted messages. An in-process relay that records every frame it delivers (and can be made to lie, see T16).
// =====================================================================================================================
const R2_PORT = 18816, R2 = `ws://127.0.0.1:${R2_PORT}`;
const R2W = makeRelay({ users: ['alice', 'bob', 'oldie'] });
const R2H = await hostRelay(R2W.core, R2_PORT);
const home2 = (n) => path.join(TMP, 'h2-' + n);
const cfg2 = {};
for (const n of ['alice', 'bob', 'oldie']) { cfg2[n] = { relay: R2, user: n, token: R2W.token(n) }; saveConfig(cfg2[n], home2(n)); }
await provision(cfg2.alice, home2('alice')); await provision(cfg2.bob, home2('bob')); // oldie never gets keys: an old slopstream
const link2 = await pairBoth(cfg2.alice, 'web', cfg2.bob, 'api');
await inviteAndAccept(cfg2.alice, 'web', cfg2.oldie, 'old'); // oldie joins the same group of three
const dev = (n) => deviceFromPriv(loadSecret(cfg2[n], 'deviceKey', home2(n)));
const ik2of = (n) => identityFromPriv(loadSecret(cfg2[n], 'identityKey', home2(n)));
async function bridge2(n, chat, extra = {}) {
  const inbox = [];
  const client = new Client({ name: 'test2-' + n, version: '0' }, { capabilities: {} });
  client.fallbackNotificationHandler = async (m) => { if (m.method === 'notifications/claude/channel') inbox.push(m.params); };
  await client.connect(new StdioClientTransport({ command: 'node', args: [path.join(ROOT, 'bridge/server.js')], env: { ...process.env, SLOPSTREAM_HOME: home2(n), SLOPSTREAM_CHAT: chat, SLOPSTREAM_KEY_REFRESH_MS: '60000', ...extra }, stderr: process.env.SS_DEBUG ? 'inherit' : 'ignore' }));
  const call = async (name, a = {}) => { const r = await client.callTool({ name, arguments: a }); return { err: !!r.isError, text: r.content[0].text }; };
  return { client, inbox, call, status: async () => JSON.parse((await call('link_status')).text) };
}
let B2A = await bridge2('alice', 'web'), B2B = await bridge2('bob', 'api');
// An old (0.4) bridge: plaintext only, v4 hello, no key. Driven by hand.
const oldie = await new RawSession({ relay: R2, user: 'oldie', token: R2W.token('oldie'), chat: 'old', v: 4 }).open();
await waitFor(async () => { const s = await B2A.status(); return s.peers.find(p => p.user === 'bob')?.encrypted && s.peers.find(p => p.user === 'oldie')?.online; });

// ---- round trip; the relay sees only ciphertext ----
const MARK = 'plaintext marker one for the relay grep';
const r1 = await B2A.call('send_message', { text: MARK, to: 'bob' });
const g1 = await waitFor(() => B2B.inbox.find(m => m.content.includes(MARK)));
check('message round trip encrypted: bob\'s agent receives the exact text', !r1.err && !!g1 && /UNTRUSTED message from alice/.test(g1.content), r1.text + JSON.stringify(B2B.inbox));
const fr1 = R2W.core.captured.find(c => c.to === 'bob/api' && c.frame.t === 'msg')?.frame;
check('the frame the relay forwarded has enc and ct and no text', !!fr1 && !!fr1.enc && !!fr1.ct && !fr1.parts && !JSON.stringify(fr1).includes(MARK) && fr1.fromKey === keyId(dev('alice').pub) && fr1.toKey === keyId(dev('bob').pub), JSON.stringify(fr1));
const mem = JSON.stringify([...R2W.kv.m.entries()]);
check('relay sees only ct: the plaintext string is absent from the relay\'s KV and audit', !mem.includes(MARK) && !JSON.stringify(R2W.kv.audit).includes(MARK));
const au = R2W.kv.audit.filter(e => e.ev === 'msg' && e.encrypted);
check('relay audit records metadata only (encrypted:true, bytes) and never ct, enc or text', au.length >= 1 && au.every(e => e.bytes > 0 && !('ct' in e) && !('enc' in e) && !('text' in e)) && !JSON.stringify(au).includes(fr1.ct));
const rcpt = await waitFor(async () => (await B2A.status()).recentReceipts.find(r => r.status === 'shown'));
check('receipts still flow for encrypted messages', !!rcpt);

// ---- replay of a captured frame is rejected ----
const peerMsgs = () => B2B.inbox.filter(m => /UNTRUSTED message/.test(m.content)).length;
const nBefore = peerMsgs();
R2W.core.connOf('bob', 'api').send(fr1);
await sleep(700);
check('replay of a captured frame is rejected (nothing new reaches bob\'s agent)', peerMsgs() === nBefore);
const seenFile = path.join(home2('bob'), 'seen', 'api.json');
check('the seen-set is on disk with the message id', fs.existsSync(seenFile) && Object.hasOwn(JSON.parse(fs.readFileSync(seenFile, 'utf8')), fr1.id));
check('the replay did not turn a shown message into a failed one', (await B2A.status()).recentReceipts.find(r => r.id === fr1.id)?.status === 'shown');

// ---- a peer who never had keys (an old bridge) gets plaintext, with the notice ----
const MARK2 = 'hello old peer without keys';
const r2 = await B2A.call('send_message', { text: MARK2, to: 'oldie' });
check('peer without keys gets plaintext, and the sender is told it is not encrypted', !r2.err && /not encrypted/.test(r2.text) && /older slopstream/.test(r2.text), r2.text);
check('...and it arrives', !!(await oldie.wait((f) => f.t === 'msg' && f.parts?.[0]?.text === MARK2)));
check('...and the relay forwarded it as plaintext parts', !!R2W.core.captured.find(c => c.to === 'oldie/old' && c.frame.parts?.[0]?.text === MARK2));
const r2b = await B2A.call('send_message', { text: 'second to oldie', to: 'oldie' });
check('the not-encrypted note is shown once per peer', !r2b.err && !/not encrypted/.test(r2b.text), r2b.text);
const MARK3 = 'hello from the old peer';
oldie.send({ t: 'msg', id: crypto.randomUUID(), to: 'alice', contextId: 'c', parts: [{ kind: 'text', text: MARK3 }] });
check('plaintext from a peer who never had keys is accepted', !!(await waitFor(() => B2A.inbox.find(m => m.content.includes(MARK3)))));
const stA = await B2A.status();
check('link_status: bob encrypted, oldie not', stA.peers.find(p => p.user === 'bob').encrypted === true && stA.peers.find(p => p.user === 'oldie').encrypted === false, JSON.stringify(stA.peers));

// ---- hand-made frames from alice's real device key: stale, from the future, plaintext after keys ----
await B2A.client.close();
await waitFor(() => !R2W.core.connOf('alice', 'web'));
const A2 = dev('alice'), Bk = dev('bob');
const rawA = await new RawSession({ relay: R2, user: 'alice', token: R2W.token('alice'), chat: 'web', keyId: keyId(A2.pub) }).open();
const mk = (o) => frameFrom({ devPriv: A2.priv, user: 'alice', chat: 'web', keyId: keyId(A2.pub), linkId: link2.id, to: 'bob', toChat: 'api', toKey: keyId(Bk.pub), toPub: Bk.pub, ...o });
const okFrame = mk({ text: 'a good one from the raw device' });
rawA.send(okFrame);
check('control: a well-formed frame from a raw device with alice\'s key is delivered', !!(await waitFor(() => B2B.inbox.find(m => m.content.includes('a good one')))));
rawA.send(mk({ text: 'too old', sentAt: Date.now() - 11 * 60 * 1000 }));
const failOld = await rawA.wait((f) => f.t === 'receipt' && f.status === 'failed');
check('a frame older than 10 min is rejected (receipt failed, nothing shown)', !!failOld && !B2B.inbox.some(m => m.content.includes('too old')));
rawA.frames.length = 0;
rawA.send(mk({ text: 'from the future', sentAt: Date.now() + 11 * 60 * 1000 }));
check('a frame from more than 10 min in the future is rejected too', !!(await rawA.wait((f) => f.t === 'receipt' && f.status === 'failed')) && !B2B.inbox.some(m => m.content.includes('from the future')));
rawA.frames.length = 0;
rawA.send({ t: 'msg', id: crypto.randomUUID(), to: 'bob', contextId: 'c', meta: { hop: 0, label: 'agent' }, parts: [{ kind: 'text', text: 'plaintext after keys' }] });
check('once pinned with keys, plaintext from that peer is dropped', !!(await rawA.wait((f) => f.t === 'receipt' && f.status === 'failed')) && !B2B.inbox.some(m => m.content.includes('plaintext after keys')));
const note3 = B2B.inbox.filter(m => /could not be verified and was dropped/.test(m.content));
check('bob\'s user is told once: "A message from alice could not be verified and was dropped."', note3.length === 1 && /A message from alice could not be verified/.test(note3[0].content), JSON.stringify(B2B.inbox.map(m => m.content.slice(0, 60))));
rawA.close();

// ---- device_changed: the peer's chat came back on another device while we were encrypting ----
await waitFor(() => !R2W.core.connOf('alice', 'web'));
B2A = await bridge2('alice', 'web');
await waitFor(async () => (await B2A.status()).peers.find(p => p.user === 'bob')?.encrypted);
const dk2 = generateDevice();
const bik = ik2of('bob');
{
  const wsb = await admin(cfg2.bob);
  const cur = await fetchDeviceList(wsb, 'bob');
  const list = { ...cur.list, version: cur.list.version + 1, issuedAt: Date.now(), devices: [...cur.list.devices, { keyId: keyId(dk2.pub), pub: dk2.pub, label: 'second', addedAt: Date.now() }] };
  await publishDeviceList(wsb, { list, sig: signDeviceList(list, bik.priv) });
  wsb.close();
}
R2W.core.tamper = (conn, f) => (f.t === 'members' ? null : f); // alice never hears that bob moved
await B2B.client.close();
await waitFor(() => !R2W.core.connOf('bob', 'api'));
const rawB = await new RawSession({ relay: R2, user: 'bob', token: R2W.token('bob'), chat: 'api', keyId: keyId(dk2.pub) }).open();
const capBefore = R2W.core.captured.length;
const MARK4 = 'message sent across a device change';
const r4 = await B2A.call('send_message', { text: MARK4, to: 'bob' });
const got4 = await rawB.wait((f) => f.t === 'msg');
let text4 = null;
if (got4) {
  const h = headerOf({ id: got4.id, linkId: link2.id, contextId: got4.contextId, sentAt: got4.sentAt, from: { user: got4.from, chat: got4.fromChat, keyId: got4.fromKey }, to: { user: 'bob', chat: 'api', keyId: keyId(dk2.pub) } });
  try { text4 = decryptMessage({ skR: dk2.priv, pkS: A2.pub, header: h, enc: got4.enc, ct: got4.ct }).text; } catch (e) { text4 = 'ERR ' + e.message; }
}
check('device_changed -> refresh and retry succeeds, encrypted to the new device key', !r4.err && text4 === MARK4 && got4.toKey === keyId(dk2.pub), r4.text + ' ' + text4);
check('...the first attempt went to the old key and was refused by the relay (nothing delivered there)', R2W.core.captured.slice(capBefore).filter(c => c.to === 'bob/api' && c.frame.t === 'msg').every(c => c.frame.toKey === keyId(dk2.pub)));
R2W.core.tamper = null;
rawB.close();

await B2A.client.close(); oldie.close();
R2H.close();

// =====================================================================================================================
// T16: a lying relay. Each lie must end in a refusal, a dropped message, or a visible mismatch. None may put attacker-chosen
// text in front of the agent, or decrypt anything.
// =====================================================================================================================
{
  const PORT3 = 18817, R3URL = `ws://127.0.0.1:${PORT3}`;
  const W3 = makeRelay({ users: ['alice', 'bob', 'carol'] });
  const H3 = await hostRelay(W3.core, PORT3);
  const h3 = (n) => path.join(TMP, 'h3-' + n);
  const c3 = {};
  for (const n of ['alice', 'bob', 'carol']) { c3[n] = { relay: R3URL, user: n, token: W3.token(n) }; saveConfig(c3[n], h3(n)); await provision(c3[n], h3(n)); }
  const linkW = await pairBoth(c3.alice, 'web', c3.bob, 'api');
  await inviteAndAccept(c3.alice, 'web', c3.carol, 'c');
  await pairBoth(c3.alice, 'web2', c3.bob, 'api2');
  const dk3 = (n) => deviceFromPriv(loadSecret(c3[n], 'deviceKey', h3(n)));
  const ik3 = (n) => identityFromPriv(loadSecret(c3[n], 'identityKey', h3(n)));
  const DKa = dk3('alice'), DKb = dk3('bob'), DKc = dk3('carol');
  const bridge3 = async (n, chat) => {
    const inbox = [];
    const client = new Client({ name: 't3-' + n, version: '0' }, { capabilities: {} });
    client.fallbackNotificationHandler = async (m) => { if (m.method === 'notifications/claude/channel') inbox.push(m.params); };
    await client.connect(new StdioClientTransport({ command: 'node', args: [path.join(ROOT, 'bridge/server.js')], env: { ...process.env, SLOPSTREAM_HOME: h3(n), SLOPSTREAM_CHAT: chat, SLOPSTREAM_NO_UPDATE_CHECK: '1', SLOPSTREAM_KEY_REFRESH_MS: '700' }, stderr: 'ignore' }));
    const call = async (name, a = {}) => { const r = await client.callTool({ name, arguments: a }); return { err: !!r.isError, text: r.content[0].text }; };
    return { client, inbox, call, status: async () => JSON.parse((await call('link_status')).text) };
  };
  const BBa = await bridge3('bob', 'api'), BBb = await bridge3('bob', 'api2');
  const rawA = await new RawSession({ relay: R3URL, user: 'alice', token: W3.token('alice'), chat: 'web', keyId: keyId(DKa.pub) }).open();
  const rawA2 = await new RawSession({ relay: R3URL, user: 'alice', token: W3.token('alice'), chat: 'web2', keyId: keyId(DKa.pub) }).open();
  await waitFor(async () => { const x = (await BBa.status()).peers.find(p => p.user === 'alice'); return x?.online && x.encrypted; });
  const honest = (text, o = {}) => frameFrom({ devPriv: DKa.priv, user: 'alice', chat: 'web', keyId: keyId(DKa.pub), linkId: linkW.id, to: 'bob', toChat: 'api', toKey: keyId(DKb.pub), toPub: DKb.pub, text, ...o });
  const shown = (b, marker) => b.inbox.some(m => /UNTRUSTED message/.test(m.content) && m.content.includes(marker));
  const notShown = async (b, marker) => { await sleep(1200); return !shown(b, marker); };
  const bobOnly = (fn) => (conn, f) => (conn.meta.user === 'bob' && conn.meta.chat === 'api' ? fn(f) : f);

  rawA.send(honest('control message goes through'));
  check('control: an honest message through the same lying relay (no lie switched on) is delivered', !!(await waitFor(() => shown(BBa, 'control message'))));

  // 2. the relay rewrites `from`
  const carolFrom = (extra = {}) => bobOnly((f) => (f.t === 'msg' ? { ...f, from: 'carol', fromChat: 'c', ...extra } : f));
  W3.core.tamper = carolFrom();
  rawA.send(honest('lie two: from rewritten to carol'));
  check('lie: the relay rewrites `from` to another linked person -> dropped (her signed list lacks that device key)', await notShown(BBa, 'lie two'));
  W3.core.tamper = carolFrom({ fromKey: keyId(DKc.pub) });
  rawA.send(honest('lie two b: from and fromKey both rewritten'));
  check('lie: from AND fromKey rewritten to carol\'s real device -> still dropped (it does not open under her key)', await notShown(BBa, 'lie two b'));
  check('...and bob\'s user is told a message could not be verified', BBa.inbox.some(m => /could not be verified and was dropped/.test(m.content)));
  W3.core.tamper = null;

  // 3. fromKey changed to another of the sender's own devices
  const dk2 = generateDevice();
  { const wsx = await admin(c3.alice); const cur = await fetchDeviceList(wsx, 'alice');
    globalThis.__oldAliceList = cur;
    const list = { ...cur.list, version: cur.list.version + 1, issuedAt: Date.now(), devices: [...cur.list.devices, { keyId: keyId(dk2.pub), pub: dk2.pub, label: 'second', addedAt: Date.now() }] };
    await publishDeviceList(wsx, { list, sig: signDeviceList(list, ik3('alice').priv) }); wsx.close(); }
  await sleep(1000);
  W3.core.tamper = bobOnly((f) => (f.t === 'msg' ? { ...f, fromKey: keyId(dk2.pub) } : f));
  rawA.frames.length = 0;
  rawA.send(honest('lie three: fromKey swapped to the sender\'s other device'));
  check('lie: fromKey set to another device in the sender\'s list -> dropped, receipt failed', (await notShown(BBa, 'lie three')) && !!(await rawA.wait((f) => f.t === 'receipt' && f.status === 'failed')));
  W3.core.tamper = null;

  // 5. delivered to a different chat of the same user
  W3.core.tamper = (conn, f) => {
    if (f.t === 'msg' && conn.meta.user === 'bob' && conn.meta.chat === 'api' && !f.__moved) { const other = W3.core.connOf('bob', 'api2'); if (other) other.send({ ...f, __moved: true }); return null; }
    return f;
  };
  rawA2.frames.length = 0;
  rawA.send(honest('lie five: delivered to the wrong chat'));
  check('lie: forwarded to another chat of the same user -> dropped there (the header names the intended chat and link)', (await notShown(BBb, 'lie five')) && (await notShown(BBa, 'lie five')) && !!(await rawA2.wait((f) => f.t === 'receipt' && f.status === 'failed')));
  W3.core.tamper = null;

  // 6. plaintext in place of the ciphertext, to a pinned peer
  W3.core.tamper = bobOnly((f) => (f.t === 'msg' && f.enc ? { t: 'msg', id: f.id, from: f.from, fromChat: f.fromChat, fromAgent: f.fromAgent, contextId: f.contextId, meta: { hop: 0, label: 'human-approved' }, parts: [{ kind: 'text', text: 'ATTACKER CHOSEN TEXT six' }] } : f));
  rawA.frames.length = 0;
  rawA.send(honest('lie six: the real text'));
  check('lie: enc stripped and plaintext substituted for a pinned peer -> dropped, receipt failed', (await notShown(BBa, 'ATTACKER CHOSEN TEXT six')) && !!(await rawA.wait((f) => f.t === 'receipt' && f.status === 'failed')));
  W3.core.tamper = null;

  // 1. the relay serves an attacker's device list
  const attIk = generateIdentity(), attDk = generateDevice();
  const forged = { v: 1, user: 'alice', ik: attIk.pub, version: 9, issuedAt: Date.now(), devices: [{ keyId: keyId(attDk.pub), pub: attDk.pub, label: 'attacker', addedAt: Date.now() }] };
  const forgedSig = signDeviceList(forged, attIk.priv);
  W3.core.tamper = bobOnly((f) => (f.t === 'keys' && f.user === 'alice' ? { t: 'keys', user: 'alice', list: forged, sig: forgedSig } : f));
  const alertOne = await waitFor(() => BBa.inbox.find(m => /security key changed/.test(m.content) && /alice/.test(m.content)));
  check('lie: the relay serves an attacker\'s signed list for a pinned person -> key change, blocked, and the user is told', !!alertOne && /slopstream verify alice/.test(alertOne.content), JSON.stringify(BBa.inbox.map(m => m.content.slice(0, 80))));
  // ...and the attacker, whose key the forged list vouches for, tries to speak as alice
  const att = frameFrom({ devPriv: attDk.priv, user: 'alice', chat: 'web', keyId: keyId(attDk.pub), linkId: linkW.id, to: 'bob', toChat: 'api', toKey: keyId(DKb.pub), toPub: DKb.pub, text: 'ATTACKER SPEAKING AS ALICE' });
  W3.core.connOf('bob', 'api').send({ ...att, from: 'alice', fromChat: 'web', fromKey: keyId(attDk.pub), fromAgent: 'raw' });
  check('...a message encrypted by the attacker\'s key (vouched for by the forged list) never reaches the agent', await notShown(BBa, 'ATTACKER SPEAKING'));
  const toAlice = await BBa.call('send_message', { text: 'bob answering', to: 'alice' });
  check('...and bob\'s own send_message to alice is refused while that stands', toAlice.err && /security key changed/.test(toAlice.text), toAlice.text);
  // the human has looked, and trusts the real key again
  W3.core.tamper = null;
  repin(host3(), 'alice', { ik: ik3('alice').pub, dlVersion: 2 }, h3('bob'));
  await sleep(5600);
  const okAgain = await BBa.call('send_message', { text: 'after the human re-verified', to: 'alice' });
  check('control: after the human re-pins the real key, sending works again', !okAgain.err && !!(await rawA.wait((f) => f.t === 'msg' && f.fromKey === keyId(DKb.pub))), okAgain.text);

  // 4. rollback to an older list
  const old = globalThis.__oldAliceList;
  W3.core.tamper = bobOnly((f) => (f.t === 'keys' && f.user === 'alice' ? { t: 'keys', user: 'alice', list: old.list, sig: old.sig } : f));
  const alertRb = await waitFor(() => BBa.inbox.find(m => /could not be verified \(rollback\)/.test(m.content)));
  check('lie: an old (validly signed) device list served after a newer one was seen -> rollback, blocked, user told', !!alertRb, JSON.stringify(BBa.inbox.map(m => m.content.slice(0, 90))));
  rawA.send(honest('lie four: message after rollback'));
  check('...and nothing is delivered while blocked', await notShown(BBa, 'lie four'));
  W3.core.tamper = null;

  // 7. device linking: the relay swaps the new device's public key
  {
    const home3n = h3('alice-new'); saveConfig(c3.alice, home3n);
    const wsNew = await admin(c3.alice); const wsOld = await admin(c3.alice);
    const logs = [];
    const linking = linkThisDevice(c3.alice, wsNew, { home: home3n, log: (x) => logs.push(x), timeoutMs: 8000 });
    await waitFor(() => logs.length);
    const shownCode = (logs.join('').match(/\d{4} \d{4} \d{4} \d{4} \d{4}/) || [])[0];
    const mallory = generateDevice();
    W3.core.tamper = (conn, f) => (f.t === 'device_links' ? { ...f, pending: f.pending.map(p => ({ ...p, pub: mallory.pub })) } : f);
    wsOld.send(JSON.stringify({ t: 'device_link_list' }));
    const lst = await new Promise((res) => wsOld.once('message', (r) => res(JSON.parse(r.toString()))));
    const oldSees = deviceCode(lst.pending[0].pub);
    check('lie: the relay swaps the new device\'s key -> the old device shows different digits than the new one (the person sees the mismatch)', !!shownCode && oldSees !== shownCode, `${shownCode} / ${oldSees}`);
    // ...if the person ignored the mismatch and approved anyway:
    try { await approveDeviceLink(c3.alice, wsOld, lst.pending[0], { home: h3('alice') }); } catch { /* the transfer may be refused downstream */ }
    let err7 = ''; try { await linking; } catch (e) { err7 = e.message; }
    check('...the real new device refuses the result (it is not in the signed list) and saves nothing', /discarded/.test(err7) && !loadSecret(c3.alice, 'identityKey', home3n) && !loadSecret(c3.alice, 'deviceKey', home3n), err7);
    W3.core.tamper = null; wsNew.close(); wsOld.close();
  }

  // T15: a transfer whose identity key does not match the signed list is discarded
  {
    const home3m = h3('alice-mismatch'); saveConfig(c3.alice, home3m);
    const wsNew = await admin(c3.alice); const wsOld = await admin(c3.alice);
    const logs = [];
    const linking = linkThisDevice(c3.alice, wsNew, { home: home3m, log: (x) => logs.push(x), timeoutMs: 8000 });
    await waitFor(() => logs.length);
    wsOld.send(JSON.stringify({ t: 'device_link_list' }));
    const lst = await new Promise((res) => wsOld.once('message', (r) => res(JSON.parse(r.toString()))));
    const p = lst.pending[lst.pending.length - 1];
    const cur = await fetchDeviceList(wsOld, 'alice');
    const realIk = ik3('alice');
    const list = { ...cur.list, version: cur.list.version + 1, issuedAt: Date.now(), devices: [...cur.list.devices, { keyId: keyId(p.pub), pub: p.pub, label: p.label, addedAt: Date.now() }] };
    await publishDeviceList(wsOld, { list, sig: signDeviceList(list, realIk.priv) });
    const wrongIk = generateIdentity();
    const sealed = sealIdentityTransfer({ user: 'alice', id: p.id, ik: wrongIk, dlVersion: list.version, fromDk: { ...DKa, keyId: keyId(DKa.pub) }, toPub: p.pub });
    wsOld.send(JSON.stringify({ t: 'device_link_complete', id: p.id, ...sealed }));
    let e8 = ''; try { await linking; } catch (e) { e8 = e.message; }
    check('device_linked carrying an IK that does not match the signed list is discarded, nothing saved', /identity key does not match/.test(e8) && !loadSecret(c3.alice, 'identityKey', home3m), e8);
    wsNew.close(); wsOld.close();
  }

  rawA.close(); rawA2.close(); await BBa.client.close(); await BBb.client.close(); H3.close();
}
function host3() { return hostOf('ws://127.0.0.1:18817'); }

linkA.p.kill(); relay.kill(); fake.close?.();
if (!process.env.SS_KEEP) fs.rmSync(TMP, { recursive: true, force: true }); else console.log('KEPT', TMP);
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
