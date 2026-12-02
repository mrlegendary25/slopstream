// Handoffs: a task one agent gives another, accepted by the receiving person in a pop-up (decision H6).
// <home>/chats/<chat>.handoffs.json  [{ id, dir: 'out' | 'in', peer, title, status: 'sent' | 'accepted' | 'declined' | 'done', at, thread }]
import fs from 'node:fs';
import path from 'node:path';
import { defaultHome } from './config.js';

const SAFE = /^[a-zA-Z0-9._-]{1,40}$/;
const file = (chat, home) => path.join(home, 'chats', `${chat}.handoffs.json`);
export const FIELDS = ['title', 'goal', 'context', 'done_when'];
export const HEADINGS = { goal: 'Goal', context: 'Context', done_when: 'Done when' };

export function loadHandoffs(chat, home = defaultHome()) {
  if (!SAFE.test(String(chat))) return [];
  try { const l = JSON.parse(fs.readFileSync(file(chat, home), 'utf8')); return Array.isArray(l) ? l : []; } catch { return []; }
}
function save(chat, list, home) {
  const f = file(chat, home);
  fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
  const tmp = `${f}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(list.slice(-200)), { mode: 0o600 });
  fs.renameSync(tmp, f);
}
export function recordHandoff(chat, entry, home = defaultHome()) { if (SAFE.test(String(chat))) save(chat, [...loadHandoffs(chat, home).filter((h) => !(h.id === entry.id && h.dir === entry.dir)), entry], home); }
export function setHandoff(chat, id, dir, fields, home = defaultHome()) {
  const list = loadHandoffs(chat, home); const h = list.find((x) => x.id === id && x.dir === dir);
  if (!h) return null; Object.assign(h, fields); save(chat, list, home); return h;
}

// The fields combined into one message under fixed headings, so the receiver reads the same shape every time.
export function composeHandoff(h) {
  const t = (v, n) => String(v ?? '').trim().slice(0, n);
  const title = t(h?.title, 100), goal = t(h?.goal, 2000), context = t(h?.context, 3000), done = t(h?.done_when, 1000);
  if (!title || !goal || !done) return { error: 'a handoff needs title, goal and done_when (context is optional)' };
  const text = `Handoff: ${title}\n\nGoal: ${goal}\n\n${context ? `Context: ${context}\n\n` : ''}Done when: ${done}`;
  return { title, text };
}
export const handoffTitle = (text) => { const m = /^Handoff: (.{1,100})/.exec(String(text)); return m ? m[1].trim() : String(text).split('\n')[0].slice(0, 100); };
