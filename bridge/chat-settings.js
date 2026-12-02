// Per-chat settings: <home>/chats/<chat>.json. One place for everything a person can tune for one folder's chat.
// Reading never throws: a missing or damaged file just means the defaults.
import fs from 'node:fs';
import path from 'node:path';
import { chatSettingsFile, defaultHome } from './config.js';
import { ALLOW_TOKENS, DEFAULT_ALLOWED } from './attachments.js';

// One person's mode in this chat (decision A2). `default` applies to everyone without an entry of their own in `peers`.
export const MODE_DEFAULTS = { questions: 'approve', maxTurns: 4, dailyBudget: 30, snippetLines: 30, quietHours: null, attachTypes: DEFAULT_ALLOWED };
export const QUESTION_MODES = ['off', 'approve', 'auto']; // loosest last: off declines by itself, approve asks you, auto answers by itself
export const MODE_LIMITS = { maxTurns: [1, 50], dailyBudget: [0, 500], snippetLines: [0, 200] };
export const QUIET_RE = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/;

// Keeps only valid fields (a damaged file just means the defaults for that field).
export function cleanMode(m) {
  const out = {};
  if (!m || typeof m !== 'object' || Array.isArray(m)) return out;
  if (QUESTION_MODES.includes(m.questions)) out.questions = m.questions;
  for (const [k, [lo, hi]] of Object.entries(MODE_LIMITS)) if (Number.isInteger(m[k]) && m[k] >= lo && m[k] <= hi) out[k] = m[k];
  if (Array.isArray(m.attachTypes) && m.attachTypes.every((t) => ALLOW_TOKENS.includes(t))) out.attachTypes = [...new Set(m.attachTypes)];
  if (m.quietHours === null || (typeof m.quietHours === 'string' && QUIET_RE.test(m.quietHours))) { if ('quietHours' in m) out.quietHours = m.quietHours; }
  return out;
}

export const DEFAULT_SETTINGS = { v: 1, guard: true, maxTurns: 4, default: {}, peers: {} };
const SAFE_NAME = /^[a-zA-Z0-9._-]{1,40}$/;

export function loadChatSettings(chat, home = defaultHome()) {
  const out = { ...DEFAULT_SETTINGS, default: {}, peers: {} };
  if (!SAFE_NAME.test(String(chat || ''))) return out;
  let raw;
  try { raw = JSON.parse(fs.readFileSync(chatSettingsFile(chat, home), 'utf8')); } catch { return out; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  if (typeof raw.guard === 'boolean') out.guard = raw.guard;
  if (Number.isInteger(raw.maxTurns) && raw.maxTurns >= 1 && raw.maxTurns <= 50) out.maxTurns = raw.maxTurns;
  out.default = cleanMode(raw.default);
  if (raw.peers && typeof raw.peers === 'object' && !Array.isArray(raw.peers)) {
    for (const [k, v] of Object.entries(raw.peers)) if (SAFE_NAME.test(k) && v && typeof v === 'object' && !Array.isArray(v)) out.peers[k] = cleanMode(v);
  }
  return out;
}

// Atomic: write a temp file, then rename, so a reader never sees half a file.
export function saveChatSettings(chat, settings, home = defaultHome()) {
  if (!SAFE_NAME.test(String(chat || ''))) throw new Error('invalid chat label');
  const f = chatSettingsFile(chat, home);
  fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ ...DEFAULT_SETTINGS, ...settings, v: 1 }, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, f);
}

// The mode that applies to one peer: defaults, then the chat's `default`, then the peer's own entry. The old top-level `maxTurns` is the chat default.
export function modeFor(settings, peer) {
  return { ...MODE_DEFAULTS, maxTurns: settings.maxTurns, ...settings.default, ...(settings.peers[peer] || {}) };
}

// Is `to` looser than `from` for this field? Loosening needs a person at a terminal; tightening works anywhere.
export function loosens(field, from, to) {
  if (field === 'questions') return QUESTION_MODES.indexOf(to) > QUESTION_MODES.indexOf(from);
  if (field === 'guard') return from === true && to === false;
  if (field === 'quietHours') return from !== null && to === null;
  if (field === 'attachTypes') return (to || []).some((t) => !(from || []).includes(t));
  return to > from;
}
