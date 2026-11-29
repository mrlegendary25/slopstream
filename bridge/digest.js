// What your agent did while you were away, and the small amount of state that autonomy needs. Plain files in <home>/chats/:
//   <chat>.digest.jsonl   one line per thing that happened: an automatic answer, a declined question, an escalation
//   <chat>.state.json     per-peer counts for today, recent questions (for the "asked twice" rule), when we last notified
// Several processes touch these (the bridge, the prompt hook, the CLI), so writes are read-merge-rename. Reading never throws.
import fs from 'node:fs';
import path from 'node:path';
import { defaultHome } from './config.js';

const SAFE = /^[a-zA-Z0-9._-]{1,40}$/;
const file = (chat, ext, home) => path.join(home, 'chats', `${chat}.${ext}`);
const ok = (chat) => SAFE.test(String(chat || ''));
const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

function atomic(f, text) {
  fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
  const tmp = `${f}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, f);
}

// ---- the digest ----
export function readDigest(chat, home = defaultHome()) {
  if (!ok(chat)) return [];
  try { return fs.readFileSync(file(chat, 'digest.jsonl', home), 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; }
}
export function appendDigest(chat, e, home = defaultHome()) {
  if (!ok(chat)) return;
  const entry = { at: e.at || Date.now(), peer: String(e.peer || '').slice(0, 40), kind: e.kind, q: clip(e.q, 120), a: clip(e.a, 200), thread: String(e.thread || '').slice(0, 100), ...(e.reason ? { reason: e.reason } : {}), seen: false };
  try { fs.mkdirSync(path.dirname(file(chat, 'x', home)), { recursive: true, mode: 0o700 }); fs.appendFileSync(file(chat, 'digest.jsonl', home), JSON.stringify(entry) + '\n', { mode: 0o600 }); } catch { /* the digest must never break delivery */ }
}
export const unseen = (chat, home = defaultHome()) => readDigest(chat, home).filter((e) => !e.seen);
export function markSeen(chat, home = defaultHome()) {
  if (!ok(chat)) return;
  const all = readDigest(chat, home);
  if (!all.some((e) => !e.seen)) return;
  const keep = all.map((e) => ({ ...e, seen: true })).slice(-200); // the file doesn't grow forever
  try { atomic(file(chat, 'digest.jsonl', home), keep.map((e) => JSON.stringify(e)).join('\n') + '\n'); } catch { /* best effort */ }
}

// "While you were working, your agent answered 4 questions from bob's agent: ..." (roadmap wording)
export function formatDigest(entries, { proposalsWaiting = 0 } = {}) {
  if (!entries.length && !proposalsWaiting) return '';
  const by = (kind) => entries.filter((e) => e.kind === kind);
  const lines = [];
  const peers = (list) => [...new Set(list.map((e) => e.peer))].map((p) => `${p}'s agent`).join(' and ');
  const answered = by('auto_answer'), denied = by('declined').filter((e) => e.reason === 'action_denied'), declined = by('declined').filter((e) => e.reason !== 'action_denied'), escalated = by('escalated');
  if (answered.length) {
    lines.push(`While you were working, your agent answered ${answered.length} question${answered.length > 1 ? 's' : ''} from ${peers(answered)}:`);
    for (const e of answered) lines.push(`  • ${e.peer} asked: "${e.q}" → "${e.a}"`);
    lines.push('Nothing was agreed.');
  }
  if (declined.length) lines.push(`Declined ${declined.length} question${declined.length > 1 ? 's' : ''} from ${peers(declined)} (questions are off for them).`);
  if (denied.length) lines.push(`You denied ${denied.length} action request${denied.length > 1 ? 's' : ''} from ${peers(denied)}. Nothing was done.`);
  for (const e of by('offer')) lines.push(e.a);
  if (escalated.length) lines.push(`${escalated.length} question${escalated.length > 1 ? 's' : ''} from ${peers(escalated)} could not be answered automatically and ${escalated.length > 1 ? 'were' : 'was'} shown to you.`);
  if (proposalsWaiting) lines.push(`${proposalsWaiting} proposal${proposalsWaiting > 1 ? 's are' : ' is'} waiting for you: slopstream proposals`);
  return lines.join('\n');
}

// ---- counters and recent questions ----
const today = (now) => new Date(now).toISOString().slice(0, 10);
const blank = (now) => ({ day: today(now), counts: {}, recent: {}, lastNotifyAt: 0, answers: {}, offered: {} });
export function readState(chat, home = defaultHome(), now = Date.now()) {
  const st = blank(now);
  if (!ok(chat)) return st;
  let raw; try { raw = JSON.parse(fs.readFileSync(file(chat, 'state.json', home), 'utf8')); } catch { return st; }
  if (!raw || typeof raw !== 'object') return st;
  if (Number.isFinite(raw.lastNotifyAt)) st.lastNotifyAt = raw.lastNotifyAt;
  if (raw.answers && typeof raw.answers === 'object') for (const [p, n] of Object.entries(raw.answers)) if (SAFE.test(p) && Number.isInteger(n) && n >= 0) st.answers[p] = n; // answers you let through, ever (the trust ramp)
  if (raw.offered && typeof raw.offered === 'object') for (const [p, v] of Object.entries(raw.offered)) if (SAFE.test(p) && v === true) st.offered[p] = true;
  if (raw.recent && typeof raw.recent === 'object') for (const [p, arr] of Object.entries(raw.recent)) if (SAFE.test(p) && Array.isArray(arr)) st.recent[p] = arr.filter((r) => r && typeof r.h === 'string' && Number.isFinite(r.at) && now - r.at < 3600000).slice(-50);
  if (raw.day === st.day && raw.counts && typeof raw.counts === 'object') for (const [p, n] of Object.entries(raw.counts)) if (SAFE.test(p) && Number.isInteger(n) && n >= 0) st.counts[p] = n;
  return st; // a new day starts the counts again
}
export function updateState(chat, fn, home = defaultHome(), now = Date.now()) {
  if (!ok(chat)) return;
  try { const st = readState(chat, home, now); fn(st); atomic(file(chat, 'state.json', home), JSON.stringify(st)); } catch { /* counters must never break delivery */ }
}
