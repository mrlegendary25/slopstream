// HPKE (RFC 9180) on Node's built-in crypto, for exactly one suite:
//   KEM  DHKEM(X25519, HKDF-SHA256)  0x0020
//   KDF  HKDF-SHA256                 0x0001
//   AEAD ChaCha20-Poly1305           0x0003
// Modes: base (0x00, for the published test vectors) and auth (0x02, what slopstream uses: the sender's key is authenticated).
// Written step by step after the RFC so each intermediate value can be compared with the RFC's own test vectors (test/crypto.js).
import crypto from 'node:crypto';

const KEM_ID = 0x0020, KDF_ID = 0x0001, AEAD_ID = 0x0003;
const Nh = 32, Nk = 32, Nn = 12, Nsecret = 32, Npk = 32;
const MODE_BASE = 0x00, MODE_AUTH = 0x02;

const u16 = (n) => Buffer.from([(n >> 8) & 0xff, n & 0xff]);
const cat = (...p) => Buffer.concat(p.map((x) => Buffer.from(x)));
const utf8 = (s) => Buffer.from(s, 'utf8');

const SUITE_KEM = cat(utf8('KEM'), u16(KEM_ID));
const SUITE = cat(utf8('HPKE'), u16(KEM_ID), u16(KDF_ID), u16(AEAD_ID));
const V1 = utf8('HPKE-v1');

// ---- HKDF-SHA256, as two separate steps (HPKE needs Extract and Expand apart) ----
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();
export const hkdfExtract = (salt, ikm) => hmac(salt.length ? salt : Buffer.alloc(Nh), ikm);
export function hkdfExpand(prk, info, L) {
  if (L > 255 * Nh) throw new Error('hkdf: too long');
  const out = []; let t = Buffer.alloc(0);
  for (let i = 1; Buffer.concat(out).length < L; i++) { t = hmac(prk, cat(t, info, Buffer.from([i]))); out.push(t); }
  return Buffer.concat(out).subarray(0, L);
}
const labeledExtract = (suite, salt, label, ikm) => hkdfExtract(salt, cat(V1, suite, utf8(label), ikm));
const labeledExpand = (suite, prk, label, info, L) => hkdfExpand(prk, cat(u16(L), V1, suite, utf8(label), info), L);

// ---- X25519 keys: raw 32-byte values in and out ----
const PKCS8_X25519 = Buffer.from('302e020100300506032b656e04220420', 'hex');
const SPKI_X25519 = Buffer.from('302a300506032b656e032100', 'hex');
const privObj = (sk) => crypto.createPrivateKey({ key: cat(PKCS8_X25519, sk), format: 'der', type: 'pkcs8' });
const pubObj = (pk) => crypto.createPublicKey({ key: cat(SPKI_X25519, pk), format: 'der', type: 'spki' });
export const publicFromPrivate = (sk) => crypto.createPublicKey(privObj(sk)).export({ format: 'der', type: 'spki' }).subarray(-32);
export const generateKeyPair = () => {
  const { privateKey } = crypto.generateKeyPairSync('x25519');
  const sk = privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(-32);
  return { sk: Buffer.from(sk), pk: Buffer.from(publicFromPrivate(sk)) };
};

// RFC 9180 section 7.1.4: refuse a shared secret that is all zeros (a low-order public key).
function dh(sk, pk) {
  let out;
  try { out = crypto.diffieHellman({ privateKey: privObj(sk), publicKey: pubObj(pk) }); } catch { throw new Error('hpke: invalid DH input'); }
  if (out.every((b) => b === 0)) throw new Error('hpke: all-zero DH output');
  return out;
}

// DeriveKeyPair for DHKEM(X25519) (RFC 9180 section 7.1.3). Only the test vectors and key generation from a seed use it.
export function deriveKeyPair(ikm) {
  const prk = labeledExtract(SUITE_KEM, Buffer.alloc(0), 'dkp_prk', ikm);
  const sk = labeledExpand(SUITE_KEM, prk, 'sk', Buffer.alloc(0), 32);
  return { sk, pk: Buffer.from(publicFromPrivate(sk)) };
}

// ---- DHKEM (section 4.1) ----
function extractAndExpand(dhOut, kemContext) {
  const prk = labeledExtract(SUITE_KEM, Buffer.alloc(0), 'eae_prk', dhOut);
  return labeledExpand(SUITE_KEM, prk, 'shared_secret', kemContext, Nsecret);
}
export function encap(pkR, ephemeral) {
  const { sk: skE, pk: pkE } = ephemeral || generateKeyPair();
  const shared = extractAndExpand(dh(skE, pkR), cat(pkE, pkR));
  return { sharedSecret: shared, enc: pkE };
}
export function decap(enc, skR) {
  const pkR = publicFromPrivate(skR);
  return extractAndExpand(dh(skR, enc), cat(enc, pkR));
}
export function authEncap(pkR, skS, ephemeral) {
  const { sk: skE, pk: pkE } = ephemeral || generateKeyPair();
  const pkS = publicFromPrivate(skS);
  const dhOut = cat(dh(skE, pkR), dh(skS, pkR));
  return { sharedSecret: extractAndExpand(dhOut, cat(pkE, pkR, pkS)), enc: pkE };
}
export function authDecap(enc, skR, pkS) {
  const pkR = publicFromPrivate(skR);
  const dhOut = cat(dh(skR, enc), dh(skR, pkS));
  return extractAndExpand(dhOut, cat(enc, pkR, pkS));
}

// ---- Key schedule (section 5.1), without a pre-shared key ----
export function keySchedule(mode, sharedSecret, info) {
  const pskIdHash = labeledExtract(SUITE, Buffer.alloc(0), 'psk_id_hash', Buffer.alloc(0));
  const infoHash = labeledExtract(SUITE, Buffer.alloc(0), 'info_hash', info);
  const context = cat(Buffer.from([mode]), pskIdHash, infoHash);
  const secret = labeledExtract(SUITE, sharedSecret, 'secret', Buffer.alloc(0));
  return {
    keyScheduleContext: context, secret,
    key: labeledExpand(SUITE, secret, 'key', context, Nk),
    baseNonce: labeledExpand(SUITE, secret, 'base_nonce', context, Nn),
    exporterSecret: labeledExpand(SUITE, secret, 'exp', context, Nh),
  };
}

// Secret export (section 5.3). Used only to check the RFC's exported values.
export const exportSecret = (exporterSecret, ctx, L) => labeledExpand(SUITE, exporterSecret, 'sec', Buffer.from(ctx), L);

// ---- Seal / Open (section 5.2) ----
const nonceFor = (baseNonce, seq) => {
  const n = Buffer.from(baseNonce); const s = Buffer.alloc(Nn); s.writeBigUInt64BE(BigInt(seq), Nn - 8);
  for (let i = 0; i < Nn; i++) n[i] ^= s[i];
  return n;
};
export function seal(key, baseNonce, seq, aad, pt) {
  const c = crypto.createCipheriv('chacha20-poly1305', key, nonceFor(baseNonce, seq), { authTagLength: 16 });
  c.setAAD(Buffer.from(aad));
  return Buffer.concat([c.update(pt), c.final(), c.getAuthTag()]);
}
export function open(key, baseNonce, seq, aad, ct) {
  if (ct.length < 16) throw new Error('hpke: ciphertext too short');
  const d = crypto.createDecipheriv('chacha20-poly1305', key, nonceFor(baseNonce, seq), { authTagLength: 16 });
  d.setAAD(Buffer.from(aad)); d.setAuthTag(ct.subarray(-16));
  return Buffer.concat([d.update(ct.subarray(0, -16)), d.final()]); // throws on any tampering
}

// ---- One message = one fresh context, sequence number 0 (this is all slopstream uses) ----
// `ephemeral` ({sk, pk}) exists ONLY so the RFC's test vectors can be reproduced; production code never passes it.
export function sealAuth({ pkR, skS, info, aad, pt, ephemeral }) {
  const { sharedSecret, enc } = authEncap(Buffer.from(pkR), Buffer.from(skS), ephemeral);
  const ks = keySchedule(MODE_AUTH, sharedSecret, Buffer.from(info));
  return { enc, ct: seal(ks.key, ks.baseNonce, 0, aad, Buffer.from(pt)) };
}
export function openAuth({ enc, skR, pkS, info, aad, ct }) {
  const sharedSecret = authDecap(Buffer.from(enc), Buffer.from(skR), Buffer.from(pkS));
  const ks = keySchedule(MODE_AUTH, sharedSecret, Buffer.from(info));
  return open(ks.key, ks.baseNonce, 0, aad, Buffer.from(ct));
}
export function sealBase({ pkR, info, aad, pt, ephemeral }) {
  const { sharedSecret, enc } = encap(Buffer.from(pkR), ephemeral);
  const ks = keySchedule(MODE_BASE, sharedSecret, Buffer.from(info));
  return { enc, ct: seal(ks.key, ks.baseNonce, 0, aad, Buffer.from(pt)) };
}
export function openBase({ enc, skR, info, aad, ct }) {
  const ks = keySchedule(MODE_BASE, decap(Buffer.from(enc), Buffer.from(skR)), Buffer.from(info));
  return open(ks.key, ks.baseNonce, 0, aad, Buffer.from(ct));
}

export const SUITE_IDS = { KEM_ID, KDF_ID, AEAD_ID, MODE_BASE, MODE_AUTH, Npk };
