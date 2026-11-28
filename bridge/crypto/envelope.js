// One message on the wire (design 4.3): HPKE auth mode, one fresh context per message, the header as authenticated data.
//   header  H = { v:1, id, linkId, contextId, sentAt, from:{user,chat,keyId}, to:{user,chat,keyId} }     aad = canonical(H)
//   payload     canonical({ v:1, text, meta:{hop,label} }) padded with 0x00 to a multiple of 256 bytes
// The receiver builds H from its OWN state plus what the relay forwarded, never from anything inside the ciphertext, so a relay
// that rewrites `from`, `to`, the chat or the link changes the aad and the message fails to open.
import { canonical } from './canonical.js';
import { sealAuth, openAuth } from './hpke.js';
import { encode, decode } from './b64u.js';

const INFO = Buffer.from('slopstream-msg-v1', 'utf8');
export const MAX_TEXT = 8000;
export const LABELS = ['auto', 'agent', 'human-approved'];
const PAD = 256;

const party = (p) => ({ user: String(p.user), chat: String(p.chat), keyId: String(p.keyId) });
// Picks exactly the header fields, so nothing extra can ride along into the authenticated data.
export const headerOf = ({ id, linkId, contextId, sentAt, from, to }) =>
  ({ v: 1, id: String(id), linkId: String(linkId), contextId: String(contextId), sentAt, from: party(from), to: party(to) });

const pad = (buf) => Buffer.concat([buf, Buffer.alloc((PAD - (buf.length % PAD)) % PAD)]);
const unpad = (buf) => { let n = buf.length; while (n > 0 && buf[n - 1] === 0) n--; return buf.subarray(0, n); };

// skS: our device private key; pkR: the recipient device's public key (both b64u). Returns { enc, ct } as b64u.
// There is deliberately no way to pass an ephemeral key in here: every message gets a fresh one from HPKE itself.
export function encryptMessage({ skS, pkR, header, text, meta }) {
  if (typeof text !== 'string' || text.length > MAX_TEXT) throw new Error('bad_payload');
  const pt = pad(Buffer.from(canonical({ v: 1, text, meta: { hop: meta.hop, label: meta.label } }), 'utf8'));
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
  try { p = JSON.parse(unpad(Buffer.from(pt)).toString('utf8')); } catch { throw new Error('bad_payload'); }
  if (!p || p.v !== 1 || typeof p.text !== 'string' || !p.text || p.text.length > MAX_TEXT) throw new Error('bad_payload');
  const m = p.meta;
  if (!m || !Number.isInteger(m.hop) || m.hop < 0 || m.hop > 1000 || !LABELS.includes(m.label)) throw new Error('bad_payload');
  return { text: p.text, meta: { hop: m.hop, label: m.label } };
}
export const REPLAY_WINDOW_MS = 10 * 60 * 1000;
