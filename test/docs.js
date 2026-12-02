// Phase 4a T8: shared documents. Every version is a proposal both humans accept; each side ends with the same text and the same fingerprint.
process.env.SLOPSTREAM_KEYCHAIN = 'off';
process.env.SLOPSTREAM_NO_MODE_NOTES = '1';
process.env.SLOPSTREAM_NOTIFY = 'off';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { makeRig, ROOT } from './collab-rig.js';
import { waitFor } from './helpers.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`); };
const rig = await makeRig({ port: 18836 });
const A = rig.session('ann', { gateObj: rig.gate('ann') }), B = rig.session('bob', { gateObj: rig.gate('bob') });
A.start(); B.start();
check('connected', !!(await rig.online(A, B)));
const { listDocs, readIndex, currentVersion } = await import('../bridge/docs.js');
const { loadProposals } = await import('../bridge/proposals.js');
// async: the sessions live in this process, and a blocking spawn would stop them from answering the CLI (the accept goes through the running bridge)
const cli = (who, args, { input = '' } = {}) => new Promise((resolve) => {
  const p = spawn('node', [path.join(ROOT, 'bridge/cli.js'), ...args], { cwd: who === 'ann' ? A.cwd : B.cwd, env: { ...process.env, SLOPSTREAM_HOME: rig.home[who], SLOPSTREAM_NO_UPDATE_CHECK: '1', SLOPSTREAM_ALLOW_NONINTERACTIVE: '1' }, stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '', stderr = ''; p.stdout.on('data', (d) => { stdout += d; }); p.stderr.on('data', (d) => { stderr += d; });
  p.on('close', (status) => resolve({ status, stdout, stderr })); p.stdin.end(input);
});
const idOf = (r) => /msg_id=([0-9a-f-]{36})/.exec(r.text)?.[1];
const V1 = '# API contract\n\nGET /v1/orders?cursor=...\n';
const V2 = '# API contract\n\nGET /v1/orders?cursor=...&limit=50\nErrors: 400 bad_cursor\n';

const r1 = await A.send({ kind: 'doc_edit', doc: 'api-contract', base_version: 0, doc_text: V1, text: 'First version of the API contract' });
await waitFor(() => B.items.length === 1);
const pid = idOf(r1);
check('an edit becomes a proposal on both sides, shown as untrusted with the doc text', !r1.isError && loadProposals('chatB', rig.home.bob)[pid]?.doc?.name === 'api-contract' && /shared doc "api-contract", v0 to v1/.test(B.items[0].propNote) && /│ .*GET \/v1\/orders/.test(B.items[0].body.split('\n').map((l) => '│ ' + l).join('\n')), JSON.stringify(B.items[0]));
check('...and nothing is a doc yet (v0 is empty)', currentVersion('chatB', 'ann', 'api-contract', rig.home.bob) === 0 && listDocs('chatB', rig.home.bob).length === 0);

// one side only stays pending
const a1 = await cli('ann', ['accept', pid.slice(0, 8), '--yes', '--chat', 'chatA']);
check('accepted by one side only stays pending, and is not a doc', a1.status === 0 && /Accepted/.test(a1.stdout) && listDocs('chatA', rig.home.ann).length === 0 && !!(await waitFor(() => loadProposals('chatB', rig.home.bob)[pid]?.status === 'accepted_by:ann')), a1.stdout + a1.stderr);
const b1 = await cli('bob', ['accept', pid.slice(0, 8), '--yes', '--chat', 'chatB']);
await waitFor(() => listDocs('chatA', rig.home.ann).length === 1 && listDocs('chatB', rig.home.bob).length === 1);
const da = listDocs('chatA', rig.home.ann)[0], db = listDocs('chatB', rig.home.bob)[0];
check('edit → both accept → v1 on both sides with the same chain fingerprint', b1.status === 0 && da?.version === 1 && db?.version === 1 && da.fingerprint === db.fingerprint && /^[0-9a-f]{4} [0-9a-f]{4}$/.test(da.fingerprint), JSON.stringify([da, db, b1.stdout, b1.stderr]));
check('...the stored chain is sha256(prev + hash) on both', readIndex('chatA', 'bob', 'api-contract', rig.home.ann).versions[0].chain === readIndex('chatB', 'ann', 'api-contract', rig.home.bob).versions[0].chain);
const va = (await cli('ann', ['doc', 'verify', 'api-contract', '--chat', 'chatA'])).stdout, vb = (await cli('bob', ['doc', 'verify', 'api-contract', '--chat', 'chatB'])).stdout;
check('doc verify prints the same fingerprint for both humans', va.includes(da.fingerprint) && vb.includes(da.fingerprint), va + vb);

// read_doc: agreed text, labelled agreed; a pending edit is not in it
const r2 = await B.send({ kind: 'doc_edit', doc: 'api-contract', base_version: 1, doc_text: V2, text: 'Add limit and the bad_cursor error' });
await waitFor(() => A.items.length === 1);
const rd = B.readDocTool({ name: 'api-contract' }).text;
check('read_doc returns agreed text labelled agreed; pending edits are not in it', /agreed by you and ann/.test(rd) && /GET \/v1\/orders\?cursor=\.\.\.\n/.test(rd) && !/bad_cursor/.test(rd) && !/│/.test(rd) && B.listDocsTool().text.includes('"version": 1'), rd);
const stale = await A.send({ kind: 'doc_edit', doc: 'api-contract', base_version: 0, doc_text: 'old', text: 'late edit' });
check('stale base_version refused locally, saying how to fix it', stale.isError && /doc 'api-contract' is at v1, read it again and resend your edit/.test(stale.text), stale.text);

// stale on the receiving side: ann forgets her copy, sends an edit against v0
fs.rmSync(path.join(rig.home.ann, 'chats', 'chatA.docs'), { recursive: true, force: true });
const n0 = B.items.length;
const forged = await A.send({ kind: 'doc_edit', doc: 'api-contract', base_version: 0, doc_text: 'from nowhere', text: 'edit against an old version' });
await waitFor(() => A.status().recentReceipts.some((r) => r.status === 'declined'));
check('stale base_version refused on the receiving side too (the sender is told "declined")', !forged.isError && B.items.length === n0 && !Object.values(loadProposals('chatB', rig.home.bob)).some((p) => /from nowhere/.test(p.versions.at(-1).text)));

// agreeing the pending v2 (the proposal made by bob) on both sides
const pid2 = idOf(r2);
await cli('bob', ['accept', pid2.slice(0, 8), '--yes', '--chat', 'chatB']);
// ann's local copy was removed above, so her side is at v0 now: the agreement is not applied there, and she is told
const aa = await cli('ann', ['accept', pid2.slice(0, 8), '--yes', '--chat', 'chatA']);
await waitFor(() => currentVersion('chatB', 'ann', 'api-contract', rig.home.bob) === 2);
check('both accepted: bob has v2; ann (whose copy was deleted) does not silently apply it to the wrong base', currentVersion('chatB', 'ann', 'api-contract', rig.home.bob) === 2 && currentVersion('chatA', 'bob', 'api-contract', rig.home.ann) === 0, aa.stdout + aa.stderr);

// export
const out = path.join(B.cwd, 'docs', 'api-contract.md');
const e1 = await cli('bob', ['doc', 'export', 'api-contract', 'docs/api-contract.md', '--chat', 'chatB']);
const e2 = await cli('bob', ['doc', 'export', 'api-contract', 'docs/api-contract.md', '--chat', 'chatB']);
const e3 = await cli('bob', ['doc', 'export', 'api-contract', 'docs/api-contract.md', '--force', '--yes', '--chat', 'chatB']);
const e4 = await cli('bob', ['doc', 'export', 'api-contract', '../escape.md', '--chat', 'chatB']);
const e5 = await cli('bob', ['doc', 'export', 'api-contract', '.claude/x.md', '--chat', 'chatB']);
check('export writes into the folder, refuses to overwrite without --force, and refuses paths outside or in agent config', e1.status === 0 && fs.readFileSync(out, 'utf8') === V2 && e2.status !== 0 && /--force/.test(e2.stderr) && e3.status === 0 && e4.status !== 0 && e5.status !== 0, [e1, e2, e3, e4, e5].map((x) => x.status + x.stderr).join('|'));
const dd = (await cli('bob', ['doc', 'api-contract', '--diff', '1..2', '--chat', 'chatB'])).stdout;
check('doc --diff shows what changed between versions', /\+ Errors: 400 bad_cursor/.test(dd) && /  # API contract/.test(dd), dd);

// decisions as a doc
const dec = B.readDocTool({ name: 'decisions' }).text;
check('decisions are readable as a doc', /Agreed: api-contract v1/.test(dec) && /Agreed: api-contract v2/.test(dec), dec);

// an old peer
const peer = A.state.peers[0]; const was = peer.caps; peer.caps = was.filter((c) => c !== 'doc1');
const old = await A.send({ kind: 'doc_edit', doc: 'other-doc', base_version: 0, doc_text: 'x', text: 'x' });
peer.caps = was;
check('peer without doc1 → refusal', old.isError && /older slopstream/.test(old.text) && /shared docs/.test(old.text), old.text);

await rig.stop();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
