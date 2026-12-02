// Phase 4a T4: files between two linked agents. Real relay, encrypted, scripted pop-ups.
process.env.SLOPSTREAM_KEYCHAIN = 'off';
process.env.SLOPSTREAM_NO_MODE_NOTES = '1';
process.env.SLOPSTREAM_NOTIFY = 'off';
import fs from 'node:fs';
import path from 'node:path';
import { makeRig } from './collab-rig.js';
import { sleep, waitFor } from './helpers.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`); };

const rig = await makeRig({ port: 18830 });
const annGate = rig.gate('ann2');
const A = rig.session('ann', { gateObj: annGate });
const bobGate = rig.gate('bob');
const B = rig.session('bob', { gateObj: bobGate });
A.start(); B.start();
check('both sides connect with keys', !!(await rig.online(A, B)));
check('link_status shows what the peer can receive', ['attachments', 'patches', 'handoffs', 'shared docs'].every((w) => A.status().peers[0].canReceive.includes(w)), JSON.stringify(A.status().peers[0]));

const put = (rel, body) => { const f = path.join(A.cwd, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); return f; };
put('src/orders.ts', 'export const a = 1;\nexport const b = 2;\n');
put('docs/api.md', '# API\nGET /v1/orders\n');
const r1 = await A.send({ text: 'here are the two files', kind: 'note', attachments: [{ path: 'src/orders.ts' }, { path: 'docs/api.md' }] });
check('two code files round trip encrypted; saved 0600 outside the project; wrapper lists paths', !r1.isError && !!(await waitFor(() => B.items.length === 1)) && /Attached \(untrusted, from ann's agent\):.*orders\.ts/.test(B.items[0].propNote) && /api\.md/.test(B.items[0].propNote), r1.text + JSON.stringify(B.items));
const saved = /Attached[^:]*: (\S+orders\.ts)/.exec(B.items[0]?.propNote || '')?.[1]?.replace(/^~/, process.env.HOME || '');
check('...the saved file is the real content, mode 0600, and not inside the project', !!saved && fs.readFileSync(saved, 'utf8').includes('export const b = 2') && (process.platform === 'win32' || (fs.statSync(saved).mode & 0o777) === 0o600) && !saved.startsWith(B.cwd), saved);
check('...small text files are also shown inline, framed (the body carries them)', /\[orders\.ts\]/.test(B.items[0].body) && /export const a = 1/.test(B.items[0].body));
const asked = annGate.asked().filter((q) => q.kind === 'attach');
check('the sender got an attach pop-up listing names, sizes and first lines', asked.length === 1 && asked[0].files.length === 2 && asked[0].files[0].name === 'orders.ts' && /export const a/.test(asked[0].files[0].preview), JSON.stringify(asked));

// ---- path rules and the deny list ----
fs.writeFileSync(path.join(A.cwd, 'outside.txt'), 'x'); const inner = path.join(A.cwd, 'sub'); fs.mkdirSync(inner, { recursive: true });
const outside = path.join(rig.TMP, 'secret-notes.txt'); fs.writeFileSync(outside, 'not in the project');
if (process.platform !== 'win32') fs.symlinkSync(outside, path.join(A.cwd, 'link.txt'));
const dotdot = await A.send({ text: 'x', attachments: [{ path: '../secret-notes.txt' }] });
const abs = await A.send({ text: 'x', attachments: [{ path: outside }] });
const sym = process.platform === 'win32' ? { isError: true, text: 'skipped' } : await A.send({ text: 'x', attachments: [{ path: 'link.txt' }] });
check('a path with .. or a symlink out of the folder is refused', dotdot.isError && abs.isError && sym.isError && /outside|\.\./.test(dotdot.text + abs.text + sym.text), dotdot.text + abs.text + sym.text);
put('.env', 'A=1'); put('id_ed25519', 'k'); put('.git/config', '[core]'); put('.mcp.json', '{}'); put('server.pem', 'x'); put('CLAUDE.md', 'rules');
const denied = [];
for (const f of ['.env', 'id_ed25519', '.git/config', '.mcp.json', 'server.pem', 'CLAUDE.md']) denied.push((await A.send({ text: 'x', attachments: [{ path: f }] })).isError);
check('deny list: .env, id_ed25519, .git/config, .mcp.json, *.pem, CLAUDE.md refused', denied.every(Boolean), JSON.stringify(denied));
check('...and nothing reached the pop-up for them', annGate.asked().filter((q) => q.kind === 'attach').length === 1);

// ---- the secret scan ----
put('config.json', JSON.stringify({ k: ['ghp', '_', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join('') }));
annGate.answer({ attach: false });
const sec = await A.send({ text: 'config', attachments: [{ path: 'config.json' }] });
const secAsk = annGate.asked().filter((q) => q.kind === 'attach').pop();
check('a file containing a fake key is blocked, and the pop-up says so, naming the file', sec.isError && /secret|token|key/i.test(sec.text) && /config\.json/.test(secAsk.what || ''), sec.text + JSON.stringify(secAsk));
const n0 = B.items.length;
annGate.answer({ attach: true });
const sec2 = await A.send({ text: 'config again', attachments: [{ path: 'config.json' }] });
check('...override in the pop-up sends it once', !sec2.isError && !!(await waitFor(() => B.items.length === n0 + 1)), sec2.text);

// ---- types ----
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)]);
fs.writeFileSync(path.join(A.cwd, 'pic.png'), png);
const imgOff = await A.send({ text: 'picture', attachments: [{ path: 'pic.png' }] });
check('image refused by default on the sending side', imgOff.isError && /image/.test(imgOff.text), imgOff.text);
const { loadChatSettings, saveChatSettings } = await import('../bridge/chat-settings.js');
saveChatSettings('chatA', { ...loadChatSettings('chatA', rig.home.ann), peers: { bob: { attachTypes: ['code', 'text', 'data', 'diff', 'image'] } } }, rig.home.ann);
const n1 = B.items.length;
await A.send({ text: 'picture', attachments: [{ path: 'pic.png' }] });
await waitFor(() => B.items.length === n1 + 1);
check('...the receiver also applies its own allowlist: the image is dropped with a note, the message is still shown', B.items.length === n1 + 1 && /pic\.png.*not accepted|not accepted.*pic\.png/.test(B.items[n1].propNote) && !/Attached[^\n]*pic\.png/.test(B.items[n1].propNote), JSON.stringify(B.items[n1]));
saveChatSettings('chatB', { ...loadChatSettings('chatB', rig.home.bob), peers: { ann: { attachTypes: ['code', 'text', 'data', 'diff', 'image'] } } }, rig.home.bob);
const n2 = B.items.length;
await A.send({ text: 'picture again', attachments: [{ path: 'pic.png' }] });
await waitFor(() => B.items.length === n2 + 1);
check('...and allowed on both sides after `mode attach image`', /Attached[^\n]*pic\.png/.test(B.items[n2]?.propNote || ''), JSON.stringify(B.items[n2]));
const fake = path.join(A.cwd, 'notes.md'); fs.writeFileSync(fake, Buffer.from([0x68, 0x00, 0x69, 0xff, 0xfe]));
check('a binary file renamed to .md is refused', (await A.send({ text: 'x', attachments: [{ path: 'notes.md' }] })).isError);

// ---- the receiver's checks, with a hand-made message ----
const { verifyIncoming, saveIncoming, sweepFiles } = await import('../bridge/attachments.js');
const crypto = await import('node:crypto');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const body = Buffer.from('hello world\n');
const att = (o = {}) => ({ name: 'a.txt', type: 'text', size: body.length, sha256: sha(body), data: body.toString('base64url'), ...o });
const v1 = verifyIncoming([att(), att({ name: 'b.txt', sha256: sha(Buffer.from('other')) }), att({ name: 'c.txt', size: 3 })]);
check('size and sha256 mismatch → file dropped, the good one kept, with notes', v1.ok.length === 1 && v1.dropped.length === 2 && v1.dropped.every((d) => /checksum|size/.test(d.why)), JSON.stringify(v1.dropped));
check('a dotfile or odd name from a peer is dropped', verifyIncoming([att({ name: '.hidden.txt' }), att({ name: 'a/../../b.txt' })]).ok.length === 0);
const dir1 = saveIncoming({ chat: 'chatB', msgId: 'dupmsg', files: [{ ...v1.ok[0] }, { ...v1.ok[0] }], home: rig.home.bob });
check('duplicate names get -1', dir1[1].name === 'a-1.txt');

// ---- sweeping ----
const HB = rig.home.bob;
const old = path.join(HB, 'files', 'chatB', 'oldmsg'); fs.mkdirSync(old, { recursive: true }); fs.writeFileSync(path.join(old, 'x.txt'), 'x');
const past = new Date(Date.now() - 9 * 86400000); fs.utimesSync(old, past, past);
sweepFiles(HB);
check('retention deletes files older than 7 days and keeps newer ones', !fs.existsSync(old) && fs.existsSync(path.join(HB, 'files', 'chatB', 'dupmsg')));

// ---- no pop-up available ----
const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
{
  const { makeGate } = await import('../bridge/gate.js');
  Object.defineProperty(process, 'platform', { value: 'linux' });
  const g = makeGate({ mode: 'off', cmd: '' });
  const v = await g.confirmAttach({ peer: 'bob', text: 'x', files: [{ name: 'a.txt', size: 1 }] });
  Object.defineProperty(process, 'platform', realPlatform);
  check('Linux without a gate command → attachments refused with the reason', v.approved === false && v.via === 'unavailable' && /no way to ask/.test(v.reason), JSON.stringify(v));
}

// ---- the log ----
const logText = fs.readFileSync(path.join(rig.home.ann, 'log.jsonl'), 'utf8') + fs.readFileSync(path.join(HB, 'log.jsonl'), 'utf8');
check('log has names, sizes, types and hashes, never file content', /"name":"orders\.ts"/.test(logText) && /"sha256"/.test(logText) && !logText.includes('export const b = 2') && !logText.includes('GET /v1/orders'));

// ---- an old peer ----
const stale = A.state.peers[0]; const was = stale.caps; stale.caps = [];
const nope = await A.send({ text: 'x', attachments: [{ path: 'src/orders.ts' }] });
stale.caps = was;
check('peer without att1 → clear refusal, nothing sent', nope.isError && /older slopstream/.test(nope.text) && /attachments/.test(nope.text), nope.text);

await rig.stop();

// ---- a 0.9 bridge on an older relay: the new features are off, with one notice ----
{
  const old = await makeRig({ port: 18831, evil: true, tmpPrefix: 'ss-collab-v5-' });
  old.core.tamper = (conn, f) => (f && f.t === 'welcome' ? { ...f, protocol: 5, maxPayloadBytes: undefined } : f && f.t === 'members' ? { ...f, members: f.members.map(({ caps, ...m }) => m) } : f); // what a v5 relay says
  const notices = []; const origErr = console.error; console.error = (...a) => { notices.push(a.join(' ')); };
  const o1 = old.session('ann', {}), o2 = old.session('bob', {});
  o1.start(); o2.start();
  await waitFor(() => o1.state.connected && o1.state.peers[0]?.online && o1.state.peers[0]?.keyId, 15000);
  put0(o1);
  const r = await o1.send({ text: 'x', attachments: [{ path: 'a.txt' }] });
  const r2 = await o1.send({ text: 'x', kind: 'handoff', handoff: { title: 't', goal: 'g', done_when: 'd' } });
  check('a 0.9 bridge on a v5 relay disables the new features with a plain message', r.isError && /relay is older/.test(r.text) && r2.isError && /relay is older/.test(r2.text), r.text + r2.text);
  check('...and a plain message still goes through', !(await o1.send({ text: 'plain note' })).isError && !!(await waitFor(() => o2.items.length === 1)));
  check('...and link_status lists nothing the peer can receive', o1.status().peers[0].canReceive.length === 0);
  console.error = origErr;
  check('...each bridge says so once, in words (attachments, patches, handoffs and shared docs are off)', notices.filter((n) => /This relay is older, so attachments, patches, handoffs and shared docs are off/.test(n)).length === 2, notices.filter((n) => /relay is older/.test(n)).join('|'));
  await old.stop();
  function put0(sess) { fs.writeFileSync(path.join(sess.cwd, 'a.txt'), 'hi'); }
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
