// Verified invites (E6) and the checks the CLI does on a peer's keys. The design is in docs/encryption.md.
//   link:  the invite URL gets  #v1.<fingerprint of the inviter's identity key>.<128-bit secret s>.  Browsers never send a #fragment
//          to a server, so the relay never sees s. The inviter keeps s in <home>/invites/<code>.json until the invite is used or expires.
//   join:  checks the inviter's published key against the fingerprint (before pair_accept), and sends proof = HMAC(s, ...) that only
//          someone who saw the whole link can make. The inviter recomputes it before approving. Both sides are then authenticated
//          without anyone comparing numbers, provided the link itself travelled over a channel the relay doesn't control.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { defaultHome } from './config.js';
import { encode, decode, isB64u } from './crypto/b64u.js';
import { ikFingerprint, joinProof, verifyDeviceList } from './crypto/keys.js';
import { fetchDeviceList } from './keys-local.js';
import { pin as setPin, getPin, hostOf } from './peers.js';

const normCode = (c) => String(c || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const invitesDir = (home) => path.join(home, 'invites');
const inviteFile = (code, home) => path.join(invitesDir(home), `${normCode(code)}.json`);
const INVITE_KEEP_MS = 25 * 60 * 60 * 1000; // the relay's invites last 24 h

export function newInviteSecret() { return encode(crypto.randomBytes(16)); }
export const fragmentFor = (ikPub, s) => `v1.${ikFingerprint(ikPub)}.${s}`;

export function saveInviteSecret(code, s, home = defaultHome(), now = Date.now()) {
  fs.mkdirSync(invitesDir(home), { recursive: true, mode: 0o700 });
  fs.writeFileSync(inviteFile(code, home), JSON.stringify({ code: normCode(code), s, createdAt: now }), { mode: 0o600 });
}
export function loadInviteSecret(code, home = defaultHome()) {
  try { const r = JSON.parse(fs.readFileSync(inviteFile(code, home), 'utf8')); return isB64u(r.s, 16) ? r.s : null; } catch { return null; }
}
export const deleteInviteSecret = (code, home = defaultHome()) => { try { fs.rmSync(inviteFile(code, home), { force: true }); } catch { /* best effort */ } };
export function sweepInviteSecrets(home = defaultHome(), now = Date.now()) {
  try { for (const n of fs.readdirSync(invitesDir(home))) { const f = path.join(invitesDir(home), n); if (now - fs.statSync(f).mtimeMs > INVITE_KEEP_MS) fs.rmSync(f, { force: true }); } } catch { /* none */ }
}

// A join argument: a bare code, or the full link (with the #fragment when the inviter's slopstream made one).
export function parseInvite(input) {
  const out = { relay: null, code: '', fp: null, s: null, link: false };
  if (/^https?:\/\//.test(input)) {
    const u = new URL(input);
    out.link = true;
    out.relay = (u.protocol === 'https:' ? 'wss://' : 'ws://') + u.host;
    out.code = normCode(u.pathname.split('/j/')[1] || '');
    const m = /^#v1\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{22})$/.exec(u.hash);
    if (m && isB64u(m[2], 16)) { out.fp = m[1]; out.s = m[2]; }
  } else out.code = normCode(input);
  return out;
}

const sameProof = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

// The inviter's check before approving a joiner. Returns
//   { verified: true }                 the proof matched: the joiner holds the whole link
//   { verified: false, note }          no keys, no proof or a wrong proof: say so, and the person must type yes
//   { refuse: true, note }             the joiner's key contradicts a pin, or the list doesn't verify: don't approve
// Pins the joiner as a side effect (verified or tofu).
export async function verifyJoiner({ ws, cfg, requester, code, home = defaultHome() }) {
  const host = hostOf(cfg.relay), u = requester.user;
  let got = null;
  try { got = await fetchDeviceList(ws, u); } catch { /* treated as no keys */ }
  if (!got) return { verified: false, note: `Could not verify @${u}'s security key: they have not published one (an older slopstream, so messages with them won't be encrypted).` };
  const cur = getPin(host, u, home);
  const v = verifyDeviceList(got.list, got.sig, u, cur ? { ik: cur.ik, dlVersion: cur.dlVersion } : null);
  if (!v.ok) return { refuse: true, note: v.reason === 'key_changed' ? `@${u}'s security key is different from the one you pinned earlier. Nothing was approved.\n  → Run: slopstream verify ${u}` : `@${u}'s security key list did not verify (${v.reason}). Nothing was approved.` };
  const s = loadInviteSecret(code, home);
  const ok = !!(s && requester.proof && sameProof(joinProof(s, code, u, got.list.ik), requester.proof));
  setPin(host, u, { ik: got.list.ik, verified: ok, via: ok ? 'invite' : 'tofu', dlVersion: got.list.version }, home);
  if (ok) return { verified: true };
  return { verified: false, note: `⚠ Could not verify @${u}'s security key. Compare safety numbers after linking: slopstream verify ${u}` };
}
