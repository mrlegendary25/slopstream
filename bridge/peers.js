// Pins: which identity key we believe belongs to each person, per relay. Lives in <home>/peers.json.
//   { "<relay host>": { "<user>": { ik, verified, via: 'invite'|'tofu'|'verify', pinnedAt, dlVersion, changed?: { ik, seenAt } } } }
// Several bridges (one per chat) and the CLI share this file, so every write re-reads it first and merges, and goes through a
// temp file + rename. The one rule that must never break: a pinned `ik` is never overwritten by what the relay says. A different
// key is recorded as `changed` and the person decides (`slopstream verify`).
import fs from 'node:fs';
import path from 'node:path';
import { defaultHome } from './config.js';

export const peersFile = (home = defaultHome()) => path.join(home, 'peers.json');
export const hostOf = (relay) => { try { return new URL(relay).host; } catch { return String(relay); } };

function read(home) {
  try { const p = JSON.parse(fs.readFileSync(peersFile(home), 'utf8')); return p && typeof p === 'object' ? p : {}; } catch { return {}; }
}
function write(all, home) {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const tmp = `${peersFile(home)}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(all, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, peersFile(home));
}
// Re-reads, lets `fn` change this person's entry, and writes. `fn` gets the current entry (or undefined) and returns the new one.
function update(host, user, home, fn) {
  const all = read(home);
  all[host] = all[host] || {};
  const next = fn(all[host][user]);
  if (next === undefined) return all[host][user];
  all[host][user] = next;
  write(all, home);
  return next;
}

export const getPin = (host, user, home = defaultHome()) => read(home)[host]?.[user] || null;
export const listPins = (host, home = defaultHome()) => read(home)[host] || {};

// First sight or a later look at someone's identity key. Never replaces a different key: that becomes `changed`.
// Returns { pin, changed: boolean }.
export function pin(host, user, { ik, verified = false, via = 'tofu', dlVersion = 0 }, home = defaultHome(), now = Date.now()) {
  let changed = false;
  const out = update(host, user, home, (cur) => {
    if (!cur) return { ik, verified: !!verified, via, pinnedAt: now, dlVersion };
    if (cur.ik !== ik) { changed = true; return { ...cur, changed: { ik, seenAt: now } }; }
    const { changed: _drop, ...rest } = cur; // the same key again clears an old warning
    return { ...rest, verified: cur.verified || !!verified, via: cur.verified ? cur.via : (verified ? via : cur.via), dlVersion: Math.max(cur.dlVersion || 0, dlVersion) };
  });
  return { pin: out, changed };
}

export const markVerified = (host, user, home = defaultHome()) =>
  update(host, user, home, (cur) => (cur ? { ...cur, verified: true, via: 'verify' } : undefined));

export const recordChange = (host, user, ik, home = defaultHome(), now = Date.now()) =>
  update(host, user, home, (cur) => (cur && cur.ik !== ik ? { ...cur, changed: { ik, seenAt: now } } : undefined));

// The person looked at the new safety number and said yes: this is the one that counts now.
export const repin = (host, user, { ik, dlVersion = 0 }, home = defaultHome(), now = Date.now()) =>
  update(host, user, home, () => ({ ik, verified: true, via: 'verify', pinnedAt: now, dlVersion }));

export const raiseVersion = (host, user, dlVersion, home = defaultHome()) =>
  update(host, user, home, (cur) => (cur && (cur.dlVersion || 0) < dlVersion ? { ...cur, dlVersion } : undefined));
