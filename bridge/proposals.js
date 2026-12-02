// Proposals: something two people agree on, with each agent allowed to draft and only the two HUMANS able to accept (decision A4, E15).
// `reduce` is a pure state machine so every legal and illegal step can be tested on its own. The store and the decision log are plain
// files in <home>/chats/, written by the bridge (the CLI hands decisions to the bridge through an outbox, see below).
//
//   status:   proposed | accepted_by:<user> | agreed | rejected | withdrawn
//   versions: every draft, each with its author, text and sha256; an older draft becomes `superseded` when a newer one arrives
//   agreed:   BOTH people accepted the SAME version (same hash). A new version clears earlier accepts.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { defaultHome } from './config.js';

export const hashText = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
export const TERMINAL = new Set(['agreed', 'rejected', 'withdrawn']);
export const titleOf = (text) => { const l = String(text).split('\n').find((x) => x.trim()) || ''; const t = l.trim().replace(/\s+/g, ' '); return t.length > 70 ? t.slice(0, 69) + '…' : t; };
export const replyCount = (p) => p.versions.length - 1;

const err = (error) => ({ ok: false, error });

// state: a proposal, or null before the first message. event: { type, by, ... }. Returns { ok: true, state } or { ok: false, error }.
export function reduce(state, event) {
  const { type, by } = event;
  if (type === 'propose') {
    if (state) return err('exists');
    if (!event.peer || event.peer === by) return err('bad_parties');
    const v = { n: 1, author: by, text: event.text, hash: hashText(event.text), at: event.at || 0 };
    const doc = event.doc && typeof event.doc.name === 'string' ? { name: event.doc.name, base: event.doc.base } : null; // an edit of a shared doc is a proposal about its next version
    return { ok: true, state: { id: event.id, me: event.me, parties: [by, event.peer], originator: by, title: doc ? `doc ${doc.name}: v${doc.base} → v${doc.base + 1}` : titleOf(event.text), status: 'proposed', versions: [v], accepts: {}, createdAt: event.at || 0, ...(doc ? { doc } : {}) } };
  }
  if (!state) return err('unknown');
  if (!state.parties.includes(by)) return err('not_a_party');
  if (TERMINAL.has(state.status)) return err(state.status === 'agreed' ? 'already_agreed' : `already_${state.status}`);
  const latest = state.versions[state.versions.length - 1];
  if (type === 'reply') {
    const v = { n: latest.n + 1, author: by, text: event.text, hash: hashText(event.text), at: event.at || 0 };
    const versions = state.versions.map((x) => ({ ...x, superseded: true })).concat(v);
    return { ok: true, state: { ...state, versions, accepts: {}, status: 'proposed', title: state.title } };
  }
  if (type === 'accept') {
    if (event.version !== latest.n || event.hash !== latest.hash) return err('stale_version'); // an old draft can't be accepted
    if (state.accepts[by]) return err('already_accepted');
    const accepts = { ...state.accepts, [by]: latest.hash };
    const both = state.parties.every((p) => accepts[p] === latest.hash);
    return { ok: true, state: { ...state, accepts, status: both ? 'agreed' : `accepted_by:${by}` } };
  }
  if (type === 'reject') return { ok: true, state: { ...state, status: 'rejected', accepts: {} } };
  if (type === 'withdraw') {
    if (by !== state.originator) return err('not_originator');
    return { ok: true, state: { ...state, status: 'withdrawn', accepts: {} } };
  }
  return err('unknown_event');
}

// ---- files ----
const SAFE = /^[a-zA-Z0-9._-]{1,40}$/;
const chatFile = (chat, ext, home) => path.join(home, 'chats', `${chat}.${ext}`);
function atomic(f, text) {
  fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
  const tmp = `${f}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, f);
}
export function loadProposals(chat, home = defaultHome()) {
  if (!SAFE.test(String(chat || ''))) return {};
  try { const p = JSON.parse(fs.readFileSync(chatFile(chat, 'proposals.json', home), 'utf8')); return p && typeof p === 'object' ? p : {}; } catch { return {}; }
}
export const saveProposals = (chat, all, home = defaultHome()) => { if (SAFE.test(String(chat || ''))) atomic(chatFile(chat, 'proposals.json', home), JSON.stringify(all)); };

// Applies one event to one stored proposal and saves it. Returns { ok, state, error }.
export function applyEvent(chat, id, event, home = defaultHome()) {
  const all = loadProposals(chat, home);
  const r = reduce(all[id] || null, event);
  if (r.ok) { all[id] = r.state; const keys = Object.keys(all); if (keys.length > 200) for (const k of keys.slice(0, keys.length - 200)) delete all[k]; saveProposals(chat, all, home); }
  return r;
}

// How many proposals need ME to accept: not finished, and I haven't accepted the latest version. (`me` is stored with each proposal,
// because the prompt hook that asks this has no login to read.)
export function waitingCount(chat, home = defaultHome()) {
  return Object.values(loadProposals(chat, home)).filter((p) => !TERMINAL.has(p.status) && p.me && !p.accepts[p.me]).length;
}

// ---- decision log ----
export function appendDecision(chat, p, home = defaultHome(), now = Date.now()) {
  const v = p.versions[p.versions.length - 1];
  try { fs.mkdirSync(path.dirname(chatFile(chat, 'x', home)), { recursive: true, mode: 0o700 }); fs.appendFileSync(chatFile(chat, 'decisions.jsonl', home), JSON.stringify({ at: now, id: p.id, title: p.title, text: v.text, hash: v.hash, by: p.parties }) + '\n', { mode: 0o600 }); } catch { /* best effort */ }
}
export function readDecisions(chat, home = defaultHome()) {
  try { return fs.readFileSync(chatFile(chat, 'decisions.jsonl', home), 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; }
}

// ---- outbox: how the CLI (a different process, run by the person) hands a decision to the running bridge ----
// <chat>.outbox.json = [ { rid, op: 'accept'|'reject'|'withdraw', id, version?, hash?, at, done?, ok?, error? } ]
export const readOutbox = (chat, home = defaultHome()) => { try { const o = JSON.parse(fs.readFileSync(chatFile(chat, 'outbox.json', home), 'utf8')); return Array.isArray(o) ? o : []; } catch { return []; } };
export function updateOutbox(chat, fn, home = defaultHome()) {
  const next = fn(readOutbox(chat, home)).slice(-50);
  atomic(chatFile(chat, 'outbox.json', home), JSON.stringify(next));
  return next;
}
