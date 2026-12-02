// Threads are local (decision H8). A title travels in the first message; the index and the history live in your own files and the relay stores nothing.
//   <home>/chats/<chat>.threads.json   [{ id, title, peer, createdAt, lastAt, count, status: 'open' | 'closed' }]
//   history comes from log.jsonl: messages you sent that were delivered, and messages that were SHOWN to your agent (never declined, blocked or unverified ones).
import fs from 'node:fs';
import path from 'node:path';
import { defaultHome } from './config.js';
import { readLog } from './history.js';

const SAFE = /^[a-zA-Z0-9._-]{1,40}$/;
const file = (chat, home) => path.join(home, 'chats', `${chat}.threads.json`);
import { sanitize } from './inbound.js';
// A title is untrusted text when it comes from a peer: hidden characters removed, one line, short, and no angle brackets.
export const cleanTitle = (t, max = 80) => sanitize(String(t || '')).replace(/[\x00-\x1F\x7F]+/g, ' ').replace(/[<>\uFF1C\uFF1E]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
export const titleFromText = (text) => { const l = String(text || '').split('\n').find((x) => x.trim()) || ''; return cleanTitle(l, 60); };

export function loadThreads(chat, home = defaultHome()) {
  if (!SAFE.test(String(chat))) return [];
  try { const l = JSON.parse(fs.readFileSync(file(chat, home), 'utf8')); return Array.isArray(l) ? l.filter((t) => t && typeof t.id === 'string') : []; } catch { return []; }
}
function save(chat, list, home) {
  const f = file(chat, home);
  fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
  const tmp = `${f}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(list.slice(-300)), { mode: 0o600 });
  fs.renameSync(tmp, f);
}
// Called for every message sent or shown. `title` names a new thread; an existing thread keeps its name. A closed thread reopens when a message arrives in it.
export function touchThread(chat, { id, peer, title, at = Date.now(), reopen = false }, home = defaultHome()) {
  if (!SAFE.test(String(chat)) || !id) return null;
  const list = loadThreads(chat, home);
  let t = list.find((x) => x.id === id);
  if (!t) { t = { id, title: cleanTitle(title) || 'untitled', peer, createdAt: at, lastAt: at, count: 0, status: 'open' }; list.push(t); }
  t.count++; t.lastAt = at;
  if (reopen && t.status === 'closed') t.status = 'open';
  save(chat, list, home);
  return t;
}
export function setStatus(chat, idOrPrefix, status, home = defaultHome()) {
  const list = loadThreads(chat, home);
  const hits = list.filter((t) => t.id === idOrPrefix || t.id.startsWith(idOrPrefix));
  if (hits.length !== 1) return { ok: false, error: hits.length ? 'ambiguous' : 'unknown' };
  hits[0].status = status; save(chat, list, home);
  return { ok: true, thread: hits[0] };
}
export const findThread = (chat, idOrPrefix, home = defaultHome()) => { const hits = loadThreads(chat, home).filter((t) => t.id === idOrPrefix || t.id.startsWith(idOrPrefix)); return hits.length === 1 ? hits[0] : null; };
export const listThreads = (chat, { all = false } = {}, home = defaultHome()) => loadThreads(chat, home).filter((t) => all || t.status === 'open').sort((a, b) => b.lastAt - a.lastAt);

// Oldest first, at most `limit`. Each entry: { dir: 'out' | 'in', peer, ts, text, auto?, label?, files? }.
export function history(chat, threadId, { limit = 20 } = {}, home = defaultHome()) {
  const entries = readLog(home, { chat }).filter((e) => e.thread === threadId);
  const shown = new Set(entries.filter((e) => e.dir === 'in' && e.shown).map((e) => e.id));
  const out = [];
  for (const e of entries) {
    if (typeof e.text !== 'string' || !e.text) continue;
    if (e.dir === 'out') { if (e.delivered === true && !e.blocked) out.push({ dir: 'out', peer: e.to, ts: e.ts, text: e.text, ...(e.auto ? { auto: true } : {}) }); }
    else if (e.dir === 'in' && !e.blocked && !e.shown && shown.has(e.id)) out.push({ dir: 'in', peer: e.from, ts: e.ts, text: e.text, label: e.label, ...(e.files ? { files: e.files } : {}) });
  }
  return out.slice(-Math.min(Math.max(1, limit), 50));
}
