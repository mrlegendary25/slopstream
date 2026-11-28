// Slopstream's keys and the things built from them. The design is in docs/encryption.md; every constant below is part of it.
//   Identity key (IK)  Ed25519, one per person. Signs the device list. Only the CLI loads it, never the bridge.
//   Device key (DK)    X25519, one per device. Used for message encryption (HPKE auth mode) and device linking.
import crypto from 'node:crypto';
import { encode, decode, isB64u } from './b64u.js';
import { canonical } from './canonical.js';
import { publicFromPrivate } from './hpke.js';

const sha256 = (...p) => crypto.createHash('sha256').update(Buffer.concat(p.map((x) => Buffer.from(x)))).digest();
const sha512 = (...p) => crypto.createHash('sha512').update(Buffer.concat(p.map((x) => Buffer.from(x)))).digest();
const utf8 = (s) => Buffer.from(s, 'utf8');

const PKCS8_ED = Buffer.from('302e020100300506032b657004220420', 'hex');
const SPKI_ED = Buffer.from('302a300506032b6570032100', 'hex');
const edPriv = (sk) => crypto.createPrivateKey({ key: Buffer.concat([PKCS8_ED, sk]), format: 'der', type: 'pkcs8' });
const edPub = (pk) => crypto.createPublicKey({ key: Buffer.concat([SPKI_ED, pk]), format: 'der', type: 'spki' });

export const ed25519 = {
  publicFromPrivate: (sk) => Buffer.from(crypto.createPublicKey(edPriv(Buffer.from(sk))).export({ format: 'der', type: 'spki' }).subarray(-32)),
  sign: (sk, msg) => crypto.sign(null, Buffer.from(msg), edPriv(Buffer.from(sk))),
  verify: (pk, msg, sig) => { try { return crypto.verify(null, Buffer.from(msg), edPub(Buffer.from(pk)), Buffer.from(sig)); } catch { return false; } },
};

// {priv, pub} as base64url of the 32 raw bytes.
export function generateIdentity() {
  const { privateKey } = crypto.generateKeyPairSync('ed25519');
  const sk = Buffer.from(privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(-32));
  return { priv: encode(sk), pub: encode(ed25519.publicFromPrivate(sk)) };
}
export function generateDevice() {
  const { privateKey } = crypto.generateKeyPairSync('x25519');
  const sk = Buffer.from(privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(-32));
  return { priv: encode(sk), pub: encode(publicFromPrivate(sk)) };
}
export const deviceFromPriv = (priv) => ({ priv, pub: encode(publicFromPrivate(decode(priv))) });
export const identityFromPriv = (priv) => ({ priv, pub: encode(ed25519.publicFromPrivate(decode(priv))) });

export const keyId = (pub) => encode(sha256(utf8('slopstream-key-v1'), decode(pub)).subarray(0, 12));
export const ikFingerprint = (ikPub) => encode(sha256(utf8('slopstream-ik-fp-v1'), decode(ikPub)).subarray(0, 16));

// ---- Signed device list (4.2) ----
const DL_PREFIX = 'slopstream-devlist-v1\n';
const NAME_RE = /^[a-zA-Z0-9._-]{1,40}$/;
const noControl = (s) => !/[\u0000-\u001f\u007f]/.test(s);

export const signDeviceList = (list, ikPriv) => encode(ed25519.sign(decode(ikPriv), utf8(DL_PREFIX + canonical(list))));

// Shape rules, shared by the relay and every client. Returns an error string or null.
export function deviceListShapeError(list) {
  if (!list || typeof list !== 'object' || list.v !== 1) return 'bad_shape';
  if (typeof list.user !== 'string' || !NAME_RE.test(list.user)) return 'bad_shape';
  if (!isB64u(list.ik, 32)) return 'bad_shape';
  if (!Number.isSafeInteger(list.version) || list.version < 1 || !Number.isSafeInteger(list.issuedAt)) return 'bad_shape';
  if (!Array.isArray(list.devices) || list.devices.length < 1 || list.devices.length > 20) return 'bad_shape';
  const seen = new Set();
  for (const d of list.devices) {
    if (!d || typeof d !== 'object' || !isB64u(d.pub, 32) || !Number.isSafeInteger(d.addedAt)) return 'bad_shape';
    if (typeof d.label !== 'string' || d.label.length > 60 || !noControl(d.label)) return 'bad_shape';
    if (d.relayDeviceId !== undefined && (typeof d.relayDeviceId !== 'string' || d.relayDeviceId.length > 64 || !noControl(d.relayDeviceId))) return 'bad_shape';
    if (d.keyId !== keyId(d.pub)) return 'keyid_mismatch';
    if (seen.has(d.keyId)) return 'bad_shape';
    seen.add(d.keyId);
  }
  return null;
}

// What a client does with a list it is about to rely on. `pin` is { ik, dlVersion } for a person we know, or null for a first sight.
// Returns { ok: true } (and raises pin.dlVersion), or { ok: false, reason }.
export function verifyDeviceList(list, sig, expectUser, pin = null) {
  const shape = deviceListShapeError(list);
  if (shape) return { ok: false, reason: shape };
  if (!isB64u(sig, 64) || !ed25519.verify(decode(list.ik), utf8(DL_PREFIX + canonical(list)), decode(sig))) return { ok: false, reason: 'bad_signature' };
  if (list.user !== expectUser) return { ok: false, reason: 'wrong_user' };
  if (pin) {
    if (pin.ik && list.ik !== pin.ik) return { ok: false, reason: 'key_changed' };
    if (Number.isFinite(pin.dlVersion) && list.version < pin.dlVersion) return { ok: false, reason: 'rollback' };
    pin.dlVersion = Math.max(pin.dlVersion || 0, list.version);
  }
  return { ok: true };
}

// ---- Safety number (4.5): the same 60 digits on both screens ----
function half(user, ikPub) {
  const ik = decode(ikPub);
  let h = sha512(utf8('slopstream-safety-v1'), ik, utf8(user));
  for (let i = 0; i < 5199; i++) h = sha512(h, ik);
  let digits = '';
  for (let c = 0; c < 6; c++) digits += String(Number(h.readUIntBE(c * 5, 5)) % 100000).padStart(5, '0');
  return digits;
}
export function safetyNumber(userA, ikA, userB, ikB) {
  const [first, second] = userA <= userB ? [[userA, ikA], [userB, ikB]] : [[userB, ikB], [userA, ikA]];
  const digits = half(...first) + half(...second);
  const groups = digits.match(/.{5}/g);
  return { digits, text: [groups.slice(0, 4), groups.slice(4, 8), groups.slice(8, 12)].map((g) => g.join(' ')).join('\n') };
}

// ---- Device linking code (4.7): 20 digits both screens show for a new device's key ----
export function deviceCode(pub) {
  const n = BigInt('0x' + sha256(utf8('slopstream-devlink-v1'), decode(pub)).toString('hex')) % 10n ** 20n;
  return String(n).padStart(20, '0').match(/.{4}/g).join(' ');
}

// ---- Verified invite proof (4.6): the joiner proves it saw the link's secret fragment ----
const normCode = (c) => String(c || '').toLowerCase().replace(/[^a-z0-9]/g, '');
export const joinProof = (s, code, user, ik) => encode(crypto.createHmac('sha256', decode(s)).update(`slopstream-join-v1\n${normCode(code)}\n${user}\n${ik}`).digest());
