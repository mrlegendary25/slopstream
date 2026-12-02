// `slopstream demo --template <name>`: a scripted run of one workflow template on THIS machine. Two made-up people, a private relay that lives
// for the length of the run, real sessions (bridge/session.js) and a pop-up that is a script that always says yes. Nothing leaves the machine.
// It shows what each step looks like on both sides, including the steps that normally need a person: accept, apply.
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTemplate } from './templates.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 20000) { const t = Date.now(); while (Date.now() - t < ms) { const v = await fn(); if (v) return v; await sleep(60); } return null; }
const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });

const GOOD_DIFF = (file, from, to) => `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1,3 +1,3 @@\n line one\n-${from}\n+${to}\n line three\n`;

// The scripts. Each step is a function of the world `w`. `alice` and `bob` are the two people.
const SCRIPTS = {
  'api-negotiation': (w) => [
    () => w.say('Alice\'s agent asks Bob\'s agent a question about its code'),
    () => w.send('alice', { text: 'Which field do you use as the pagination cursor?', kind: 'question', thread_title: 'pagination' }),
    () => w.say('Bob\'s agent answers (Bob approves it in a pop-up)'),
    () => w.send('bob', { text: 'We use an opaque cursor string in the response field next_cursor.', kind: 'answer', thread_title: 'pagination' }),
    () => w.say('Alice\'s agent proposes the first version of the shared doc "api-contract"'),
    () => w.docEdit('alice', 'api-contract', 'Contract v1: GET /v1/orders?cursor=<next_cursor>&limit=50 returns { items, next_cursor }.\n', 'First version of the API contract'),
    () => w.say('Bob\'s agent proposes a change: a documented error'),
    () => w.docEdit('bob', 'api-contract', 'Contract v2: GET /v1/orders?cursor=<next_cursor>&limit=50 returns { items, next_cursor }.\nErrors: 400 bad_cursor when the cursor is expired.\n', 'Add the bad_cursor error'),
    () => w.showDoc('alice', 'api-contract'),
  ],
  'frontend-backend': (w) => [
    () => w.say('The backend side proposes the contract doc'),
    () => w.docEdit('alice', 'contract', '# Contract\nGET /v1/orders -> { items: Order[] }\nErrors: 401, 429\n', 'First version of the contract'),
    () => w.say('The frontend side needs a client change and sends it as a patch'),
    () => w.patch('bob', 'client.js', 'fetch("/v1/orders")', 'fetch("/v1/orders?limit=50")', 'Use limit=50 in the orders call'),
    () => w.say('Alice (a person) reviews the patch and applies it'),
    () => w.apply('alice'),
  ],
  review: (w) => [
    () => w.say('The reviewer\'s agent sends one review comment as a patch, in its own thread'),
    () => w.patch('bob', 'client.js', 'fetch("/v1/orders")', 'fetch("/v1/orders", { cache: "no-store" })', 'Do not cache the orders call', 'review: orders caching'),
    () => w.say('The author (a person) checks it and applies it'),
    () => w.apply('alice'),
    () => w.threads('alice'),
  ],
  'maintainer-contributor': (w) => [
    () => w.say('The maintainer hands off a scoped task'),
    () => w.handoff('alice', { title: 'Fix the pagination off-by-one', goal: 'The last page repeats one item. Fix it.', context: 'client.js builds the cursor.', done_when: 'the last page has no repeated item' }),
    () => w.say('The contributor sends the fix as a patch and reports the handoff done'),
    () => w.patch('bob', 'client.js', 'fetch("/v1/orders")', 'fetch("/v1/orders?after=" + cursor)', 'Fix the off-by-one in the cursor'),
    () => w.status('bob'),
    () => w.say('The maintainer (a person) applies the patch, and both people agree the decision'),
    () => w.apply('alice'),
    () => w.proposal('alice', 'Decision: we use cursor pagination everywhere, no offsets.'),
    () => w.showDecisions('alice'),
  ],
};

export async function runTemplateDemo({ name, out = (s) => console.log(s) }) {
  const t = loadTemplate(name); // throws "no template named" for a typo
  if (!SCRIPTS[name]) throw new Error(`there is no demo script for "${name}" yet`);
  process.env.SLOPSTREAM_KEYCHAIN = 'off'; process.env.SLOPSTREAM_NOTIFY = 'off'; process.env.SLOPSTREAM_NO_UPDATE_CHECK = '1';
  const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-demo-tpl-'));
  const { saveConfig } = await import('./config.js');
  const { pairBoth } = await import('./net.js');
  const { ensureKeys } = await import('./keys-local.js');
  const { admin } = await import('./net.js');
  const { createSession } = await import('./session.js');
  const { updateOutbox, readOutbox, loadProposals } = await import('./proposals.js');
  const { listDocs, fingerprint, decisionsDoc } = await import('./docs.js');
  const { parseDiff, summary, diffstat, loadPatches, readPatchText, repoTop, checkApply, runApply, updatePatch } = await import('./patch.js');
  const { listThreads } = await import('./threads.js');

  const port = await freePort();
  const relay = spawn('node', [path.join(ROOT, 'relay/server.js')], { env: { ...process.env, PORT: String(port), DATA_DIR: path.join(TMP, 'relay-data'), IP_CONN_MAX: '1000' }, stdio: ['ignore', 'pipe', 'ignore'] });
  const cleanup = () => { try { relay.kill('SIGKILL'); } catch { /* gone */ } try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* best effort */ } };
  process.once('exit', cleanup);
  const sessions = [];
  try {
    await new Promise((res, rej) => { relay.stdout.once('data', res); relay.once('error', rej); setTimeout(() => rej(new Error('the demo relay did not start')), 10000); });
    const url = `ws://127.0.0.1:${port}`;
    const who = ['alice', 'bob'], chats = { alice: 'demo-a', bob: 'demo-b' };
    const tok = {}, cfg = {}, home = {}, folder = {};
    for (const u of who) {
      tok[u] = /token: (\S+)/.exec(spawnSync('node', [path.join(ROOT, 'relay/admin.js'), 'add-user', u], { env: { ...process.env, DATA_DIR: path.join(TMP, 'relay-data') }, encoding: 'utf8' }).stdout)[1];
      cfg[u] = { relay: url, user: u, token: tok[u] }; home[u] = path.join(TMP, `home-${u}`); folder[u] = path.join(TMP, `folder-${u}`);
      fs.mkdirSync(folder[u], { recursive: true }); saveConfig(cfg[u], home[u]);
      fs.writeFileSync(path.join(folder[u], 'client.js'), 'line one\nfetch("/v1/orders")\nline three\n');
      spawnSync('git', ['init', '-q'], { cwd: folder[u] });
      spawnSync('git', ['-c', 'user.email=demo@example.com', '-c', 'user.name=demo', 'add', '-A'], { cwd: folder[u] });
      spawnSync('git', ['-c', 'user.email=demo@example.com', '-c', 'user.name=demo', 'commit', '-q', '-m', 'start'], { cwd: folder[u] });
    }
    await pairBoth(cfg.alice, chats.alice, cfg.bob, chats.bob);
    for (const u of who) { const ws = await admin(cfg[u]); try { await ensureKeys(cfg[u], ws, { home: home[u] }); } finally { ws.close(); } }
    const gate = path.join(TMP, 'yes.js'); fs.writeFileSync(gate, 'process.stdin.resume();process.stdin.on("end",()=>process.exit(0));'); // every pop-up in the demo says yes
    const shown = { alice: [], bob: [] };
    for (const u of who) {
      const s = createSession({ home: home[u], cfg: cfg[u], chat: chats[u], agentId: 'generic', gateMode: 'off', cwd: folder[u], env: { ...process.env, SLOPSTREAM_GATE_CMD: `"${process.execPath}" "${gate}"` }, deliver: async (i) => { shown[u].push(i); return 'shown'; } });
      sessions.push(s); s.start(); s.u = u;
    }
    const S = { alice: sessions[0], bob: sessions[1] };
    if (!(await until(() => S.alice.state.connected && S.bob.state.connected && S.alice.state.peers[0]?.online && S.bob.state.peers[0]?.online && S.alice.state.peers[0].keyId && S.bob.state.peers[0].keyId))) throw new Error('the two demo chats did not connect');

    const other = (u) => (u === 'alice' ? 'bob' : 'alice');
    const pad = (u) => (u === 'alice' ? 'Alice' : 'Bob');
    const w = {
      say: (m) => out(`\n▸ ${m}`),
      async send(u, args) {
        const n = shown[other(u)].length;
        const r = await S[u].send(args);
        out(`   ${pad(u)}'s agent → ${pad(other(u))}'s agent  [${args.kind || 'note'}] ${String(args.text || args.handoff?.title || '').split('\n')[0]}`);
        if (r.isError) throw new Error(r.text);
        await until(() => shown[other(u)].length > n);
        const item = shown[other(u)][n]; if (item) out(`   ${pad(other(u))}'s agent sees: [UNTRUSTED ${item.word}] │ ${String(item.body).split('\n')[0]}`);
        return r;
      },
      async accept(u, id) {
        const chat = chats[u], p = await until(() => loadProposals(chat, home[u])[id]); const latest = p.versions[p.versions.length - 1];
        const rid = crypto.randomUUID();
        updateOutbox(chat, (l) => [...l, { rid, op: 'accept', id, version: latest.n, hash: latest.hash, at: Date.now() }], home[u]);
        const res = await until(() => readOutbox(chat, home[u]).find((x) => x.rid === rid && x.done), 30000);
        if (!res?.ok) throw new Error(`${pad(u)}'s accept did not go through (${res?.error || 'timeout'})`);
        out(`   ${pad(u)} runs: slopstream accept ${id.slice(0, 8)}`);
      },
      async docEdit(u, doc, text, note) {
        const base = (listDocs(chats[u], home[u]).find((d) => d.name === doc)?.version) || 0;
        const r = await w.send(u, { kind: 'doc_edit', doc, base_version: base, doc_text: text, text: note });
        const id = /msg_id=([0-9a-f-]{36})/.exec(r.text)[1];
        await w.accept(u, id); await w.accept(other(u), id);
        const d = await until(() => { const a = listDocs(chats.alice, home.alice).find((x) => x.name === doc), b = listDocs(chats.bob, home.bob).find((x) => x.name === doc); return a && b && a.version === base + 1 && b.version === base + 1 ? { a, b } : null; });
        if (!d) throw new Error('the doc did not reach the same version on both sides');
        out(`   Agreed: ${doc} v${d.a.version}, fingerprint ${d.a.fingerprint} on both screens${d.a.fingerprint === d.b.fingerprint ? '' : ' (MISMATCH)'}`);
      },
      showDoc(u, doc) { const d = listDocs(chats[u], home[u]).find((x) => x.name === doc); out(`\n   ${pad(u)}'s agent reads the agreed doc with read_doc:\n${S[u].readDocTool({ name: doc }).text.split('\n').map((l) => '   │ ' + l).join('\n')}`); void d; },
      async patch(u, file, from, to, note, title) {
        const r = await w.send(u, { kind: 'patch', patch: GOOD_DIFF(file, from, to), text: note, ...(title ? { thread_title: title } : {}) });
        void r;
      },
      async apply(u) {
        const chat = chats[u], p = loadPatches(chat, home[u]).filter((x) => x.status === 'new').pop();
        if (!p) throw new Error('no patch to apply');
        const parsed = parseDiff(readPatchText(chat, p.id, home[u]));
        out(`   ${pad(u)} runs: slopstream apply ${p.id.slice(0, 8)}   (${summary(parsed)})\n${diffstat(parsed).split('\n').map((l) => '     ' + l).join('\n')}`);
        const top = repoTop(folder[u]); if (!top) { out('   (git is not installed here, so the apply step is skipped)'); return; }
        const file = path.join(home[u], 'chats', `${chat}.patches`, `${p.id}.diff`);
        const c = checkApply(file, top); if (!c.ok) throw new Error(c.out);
        const r = runApply(file, top); if (!r.ok) throw new Error(r.out);
        updatePatch(chat, p.id, { status: 'applied' }, home[u]);
        out(`   Applied. client.js now reads: ${fs.readFileSync(path.join(folder[u], 'client.js'), 'utf8').split('\n')[1]}`);
      },
      async handoff(u, h) {
        await w.send(u, { kind: 'handoff', handoff: h });
        out(`   ${pad(other(u))} sees the pop-up "Accept handoff / Decline" (the demo clicks Accept)`);
      },
      async status(u) {
        const h = JSON.parse(fs.readFileSync(path.join(home.alice, 'chats', `${chats.alice}.handoffs.json`), 'utf8'))[0];
        await w.send(u, { kind: 'status', text: 'Done. The patch above has the change.', handoff_id: h.id, done: true });
      },
      async proposal(u, text) {
        const r = await w.send(u, { kind: 'proposal', text });
        const id = /msg_id=([0-9a-f-]{36})/.exec(r.text)[1];
        await w.accept(u, id); await w.accept(other(u), id);
        await until(() => decisionsDoc(chats.alice, home.alice).version >= 1 && decisionsDoc(chats.bob, home.bob).version >= 1);
      },
      showDecisions(u) { out(`\n   ${pad(u)}'s agent reads the built-in doc "decisions":\n${S[u].readDocTool({ name: 'decisions' }).text.split('\n').map((l) => '   │ ' + l).join('\n')}`); },
      threads(u) { out(`\n   ${pad(u)} runs: slopstream threads`); for (const th of listThreads(chats[u], {}, home[u])) out(`     ${th.id.slice(0, 8)}  ${th.count} msg  │ ${th.title}`); },
    };
    out(`Demo: ${t.title}\n${t.description}\n(two made-up people on this machine, a private relay, every pop-up answered yes)`);
    for (const step of SCRIPTS[name](w)) await step();
    out('\nDemo finished. Nothing was left behind.');
    return 0;
  } finally {
    for (const s of sessions) { try { s.stop(); } catch { /* stopped */ } }
    cleanup();
  }
}
