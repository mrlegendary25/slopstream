// Shared documents between two people (decision H7). A doc belongs to one pair; every new version is a proposal both humans accept (bridge/proposals.js).
//   <home>/chats/<chat>.docs/<peer>/<name>/v<n>.md   the agreed text of each version
//   <home>/chats/<chat>.docs/<peer>/<name>/index.json { name, peer, versions: [{ n, hash, chain, agreedAt, by }] }
// chain = sha256(previous chain + hash): one short fingerprint of the whole history that both people can read to each other.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { defaultHome } from './config.js';
import { hashText, readDecisions } from './proposals.js';

export const DOC_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const SAFE = /^[a-zA-Z0-9._-]{1,40}$/;
const root = (chat, home) => path.join(home, 'chats', `${chat}.docs`);
const dir = (chat, peer, name, home) => path.join(root(chat, home), peer, name);
export const chainOf = (prev, hash) => crypto.createHash('sha256').update(String(prev || '') + hash).digest('hex');
// The first 8 hex characters of the chain, in two groups of four.
export const fingerprint = (chain) => (chain ? `${chain.slice(0, 4)} ${chain.slice(4, 8)}` : '(empty)');
const ok = (chat, peer, name) => SAFE.test(String(chat)) && SAFE.test(String(peer)) && DOC_NAME.test(String(name));

export function readIndex(chat, peer, name, home = defaultHome()) {
  if (!ok(chat, peer, name)) return { name, peer, versions: [] };
  try { const j = JSON.parse(fs.readFileSync(path.join(dir(chat, peer, name, home), 'index.json'), 'utf8')); return j && Array.isArray(j.versions) ? j : { name, peer, versions: [] }; } catch { return { name, peer, versions: [] }; }
}
export const currentVersion = (chat, peer, name, home = defaultHome()) => readIndex(chat, peer, name, home).versions.length; // v0 is empty and implicit
export function readVersion(chat, peer, name, n, home = defaultHome()) {
  if (n === 0) return '';
  try { return fs.readFileSync(path.join(dir(chat, peer, name, home), `v${n}.md`), 'utf8'); } catch { return null; }
}
// Writes the next version (n = current + 1). Refuses when the doc moved on since the proposal was made.
export function writeVersion(chat, peer, name, { text, by, base, at = Date.now() }, home = defaultHome()) {
  if (!ok(chat, peer, name)) return { ok: false, error: 'bad_name' };
  const idx = readIndex(chat, peer, name, home);
  const cur = idx.versions.length;
  if (base !== undefined && base !== cur) return { ok: false, error: 'stale', current: cur };
  const hash = hashText(text), prev = idx.versions[cur - 1]?.chain || '';
  const v = { n: cur + 1, hash, chain: chainOf(prev, hash), agreedAt: at, by };
  const d = dir(chat, peer, name, home);
  fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(d, `v${v.n}.md`), text, { mode: 0o600 });
  const tmp = path.join(d, `index.json.${process.pid}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify({ name, peer, versions: [...idx.versions, v] }), { mode: 0o600 });
  fs.renameSync(tmp, path.join(d, 'index.json'));
  return { ok: true, version: v };
}
export function listDocs(chat, home = defaultHome()) {
  const out = [];
  let peers = []; try { peers = fs.readdirSync(root(chat, home)); } catch { /* none */ }
  for (const p of peers) {
    let names = []; try { names = fs.readdirSync(path.join(root(chat, home), p)); } catch { continue; }
    for (const n of names) {
      const idx = readIndex(chat, p, n, home), last = idx.versions[idx.versions.length - 1];
      if (last) out.push({ name: n, peer: p, version: last.n, fingerprint: fingerprint(last.chain), updatedAt: new Date(last.agreedAt).toISOString() });
    }
  }
  return out;
}
// The built-in read-only doc `decisions`: every agreed proposal, oldest first.
export function decisionsDoc(chat, home = defaultHome()) {
  const ds = readDecisions(chat, home);
  if (!ds.length) return { text: '(no decisions yet)', version: 0, updatedAt: null };
  return { text: ds.map((d) => `## ${d.title}\nAgreed ${new Date(d.at).toISOString().slice(0, 10)} by ${(d.by || []).join(' and ')}\n\n${d.text}`).join('\n\n---\n\n'), version: ds.length, updatedAt: new Date(ds[ds.length - 1].at).toISOString() };
}
// A small line diff, for `slopstream doc <name> --diff A..B`.
export function lineDiff(a, b) {
  const x = String(a).split('\n'), y = String(b).split('\n');
  const dp = Array.from({ length: x.length + 1 }, () => new Array(y.length + 1).fill(0));
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) dp[i][j] = x[i] === y[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out = []; let i = 0, j = 0;
  while (i < x.length && j < y.length) { if (x[i] === y[j]) { out.push('  ' + x[i]); i++; j++; } else if (dp[i + 1][j] >= dp[i][j + 1]) out.push('- ' + x[i++]); else out.push('+ ' + y[j++]); }
  while (i < x.length) out.push('- ' + x[i++]); while (j < y.length) out.push('+ ' + y[j++]);
  return out.join('\n');
}
