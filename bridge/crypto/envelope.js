// One message on the wire (design 4.3): HPKE auth mode, one fresh context per message, the header as authenticated data.
//   header  H = { v:1, id, linkId, contextId, sentAt, from:{user,chat,keyId}, to:{user,chat,keyId} }     aad = canonical(H)
//   payload     canonical({ v:1, text, meta:{hop,label}, kind?, ext?, att? }) padded with 0x00 to a multiple of 256 bytes
//               att = up to 8 files { name, type, size, sha256, data(b64u) } (protocol 6). The whole payload is at most MAX_PAYLOAD_BYTES.
// The receiver builds H from its OWN state plus what the relay forwarded, never from anything inside the ciphertext, so a relay
// that rewrites `from`, `to`, the chat or the link changes the aad and the message fails to open.
import { canonical } from './canonical.js';
import { sealAuth, openAuth } from './hpke.js';
import { encode, decode } from './b64u.js';

const INFO = Buffer.from('slopstream-msg-v1', 'utf8');
export const MAX_TEXT = 8000;
export const LABELS = ['auto', 'agent', 'human-approved'];
// What a message is (2C). The first seven are typed messages from an agent; accept, reject and withdraw are a person's decision on a
// proposal; kinds starting with _ are bridge-to-bridge notes (never shown to an agent).
export const AGENT_KINDS = ['question', 'answer', 'proposal', 'proposal_reply', 'status', 'note', 'action_request', 'patch', 'handoff', 'doc_edit'];
export const MAX_PAYLOAD_BYTES = 256 * 1024; // the relay's default MAX_PAYLOAD_BYTES: plaintext bytes of one payload
export const MAX_ATT = 8;
export const ATT_NAME = /^[A-Za-z0-9._ -]{1,100}$/;
export const CONTROL_KINDS = ['accept', 'reject', 'withdraw', '_mode'];
const ALL_KINDS = new Set([...AGENT_KINDS, ...CONTROL_KINDS]);
const validExt = (e) => e && typeof e === 'object' && !Array.isArray(e) && Object.keys(e).length <= 8
  && Object.entries(e).every(([k, v]) => /^[a-z_]{1,24}$/.test(k) && ((typeof v === 'string' && v.length <= 300) || Number.isSafeInteger(v)));
const PAD = 256;
const validAtt = (a) => Array.isArray(a) && a.length >= 1 && a.length <= MAX_ATT && a.every((f) => f && typeof f === 'object' && !Array.isArray(f)
  && Object.keys(f).length === 5 && typeof f.name === 'string' && f.name.length >= 1 && f.name.length <= 100 && typeof f.type === 'string' && /^[a-z]{1,12}$/.test(f.type)
  && Number.isSafeInteger(f.size) && f.size >= 0 && typeof f.sha256 === 'string' && /^[0-9a-f]{64}$/.test(f.sha256) && typeof f.data === 'string' && /^[A-Za-z0-9_-]*$/.test(f.data));

const party = (p) => ({ user: String(p.user), chat: String(p.chat), keyId: String(p.keyId) });
// Picks exactly the header fields, so nothing extra can ride along into the authenticated data.
export const headerOf = ({ id, linkId, contextId, sentAt, from, to }) =>
  ({ v: 1, id: String(id), linkId: String(linkId), contextId: String(contextId), sentAt, from: party(from), to: party(to) });

const pad = (buf) => Buffer.concat([buf, Buffer.alloc((PAD - (buf.length % PAD)) % PAD)]);
const unpad = (buf) => { let n = buf.length; while (n > 0 && buf[n - 1] === 0) n--; return buf.subarray(0, n); };

// skS: our device private key; pkR: the recipient device's public key (both b64u). Returns { enc, ct } as b64u.
// There is deliberately no way to pass an ephemeral key in here: every message gets a fresh one from HPKE itself.
export function encryptMessage({ skS, pkR, header, text, meta, kind, ext, att, maxPayload = MAX_PAYLOAD_BYTES }) {
  if (typeof text !== 'string' || text.length > MAX_TEXT) throw new Error('bad_payload');
  if (kind !== undefined && !ALL_KINDS.has(kind)) throw new Error('bad_payload');
  if (ext !== undefined && !validExt(ext)) throw new Error('bad_payload');
  if (att !== undefined && !validAtt(att)) throw new Error('bad_payload');
  const body = { v: 1, text, meta: { hop: meta.hop, label: meta.label }, ...(kind ? { kind } : {}), ...(ext && Object.keys(ext).length ? { ext } : {}), ...(att ? { att } : {}) };
  const raw = Buffer.from(canonical(body), 'utf8');
  if (raw.length > maxPayload) throw new Error('payload_too_big');
  const pt = pad(raw);
  const { enc, ct } = sealAuth({ pkR: decode(pkR), skS: decode(skS), info: INFO, aad: Buffer.from(canonical(header), 'utf8'), pt });
  return { enc: encode(enc), ct: encode(ct) };
}

// Throws 'decrypt_failed' when the message does not authenticate under the header and the sender's key, 'bad_payload' when what
// came out is not a payload we accept. Never returns anything the sender's verified key did not produce.
export function decryptMessage({ skR, pkS, header, enc, ct }) {
  let pt;
  try { pt = openAuth({ enc: decode(enc), skR: decode(skR), pkS: decode(pkS), info: INFO, aad: Buffer.from(canonical(header), 'utf8'), ct: decode(ct) }); }
  catch { throw new Error('decrypt_failed'); }
  let p;
  if (pt.length > MAX_PAYLOAD_BYTES * 2) throw new Error('bad_payload'); // far above anything a sender may build; the relay cap is the first line of defence
  try { p = JSON.parse(unpad(Buffer.from(pt)).toString('utf8')); } catch { throw new Error('bad_payload'); }
  if (!p || p.v !== 1 || typeof p.text !== 'string' || p.text.length > MAX_TEXT) throw new Error('bad_payload');
  if (p.kind !== undefined && !ALL_KINDS.has(p.kind)) throw new Error('bad_payload');
  if (!p.text && !(typeof p.kind === 'string' && p.kind.startsWith('_'))) throw new Error('bad_payload');
  if (p.ext !== undefined && !validExt(p.ext)) throw new Error('bad_payload');
  if (p.att !== undefined && !validAtt(p.att)) throw new Error('bad_payload');
  const m = p.meta;
  if (!m || !Number.isInteger(m.hop) || m.hop < 0 || m.hop > 1000 || !LABELS.includes(m.label)) throw new Error('bad_payload');
  return { text: p.text, meta: { hop: m.hop, label: m.label }, ...(p.kind ? { kind: p.kind } : {}), ...(p.ext ? { ext: p.ext } : {}), ...(p.att ? { att: p.att } : {}) };
}
export const REPLAY_WINDOW_MS = 10 * 60 * 1000;
