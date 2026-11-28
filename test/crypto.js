// Crypto primitives against the published test vectors (RFC 9180 A.2.1 and A.2.3, RFC 8032 tests 1-3), plus our own properties.
process.env.SLOPSTREAM_KEYCHAIN = 'off';
import fs from 'node:fs';
import crypto from 'node:crypto';
import * as hpke from '../bridge/crypto/hpke.js';
import * as b64 from '../bridge/crypto/b64u.js';
import { canonical } from '../bridge/crypto/canonical.js';
import * as K from '../bridge/crypto/keys.js';
import * as E from '../bridge/crypto/envelope.js';
import os from 'node:os';
import path from 'node:path';
import { saveSecret, loadSecret, deleteSecrets, keysFile } from '../bridge/config.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`); };
const hex = (s) => Buffer.from(s, 'hex');
const eq = (a, b) => Buffer.from(a).toString('hex') === (typeof b === 'string' ? b : Buffer.from(b).toString('hex'));
const V = JSON.parse(fs.readFileSync(new URL('./vectors/hpke-x25519-chacha.json', import.meta.url), 'utf8'));
const ED = JSON.parse(fs.readFileSync(new URL('./vectors/ed25519.json', import.meta.url), 'utf8'));

// ---- RFC 9180 ----
function runVector(name, v, auth) {
  const info = hex(v.info);
  const eph = hpke.deriveKeyPair(hex(v.ikmE)), rcpt = hpke.deriveKeyPair(hex(v.ikmR));
  const snd = auth ? hpke.deriveKeyPair(hex(v.ikmS)) : null;
  let bad = [];
  const want = (label, got, exp) => { if (!eq(got, exp)) bad.push(label); };
  want('skEm', eph.sk, v.skEm); want('pkEm', eph.pk, v.pkEm); want('skRm', rcpt.sk, v.skRm); want('pkRm', rcpt.pk, v.pkRm);
  if (auth) { want('skSm', snd.sk, v.skSm); want('pkSm', snd.pk, v.pkSm); }
  const encap = auth ? hpke.authEncap(rcpt.pk, snd.sk, eph) : hpke.encap(rcpt.pk, eph);
  want('enc', encap.enc, v.enc); want('shared_secret', encap.sharedSecret, v.shared_secret);
  const dec = auth ? hpke.authDecap(hex(v.enc), rcpt.sk, snd.pk) : hpke.decap(hex(v.enc), rcpt.sk);
  want('shared_secret (decap)', dec, v.shared_secret);
  const ks = hpke.keySchedule(v.mode, encap.sharedSecret, info);
  want('key_schedule_context', ks.keyScheduleContext, v.key_schedule_context); want('secret', ks.secret, v.secret);
  want('key', ks.key, v.key); want('base_nonce', ks.baseNonce, v.base_nonce); want('exporter_secret', ks.exporterSecret, v.exporter_secret);
  for (const e of v.encryptions) {
    const ct = hpke.seal(ks.key, ks.baseNonce, e.seq, hex(e.aad), hex(e.pt));
    want(`ct[seq ${e.seq}]`, ct, e.ct);
    try { if (!eq(hpke.open(ks.key, ks.baseNonce, e.seq, hex(e.aad), hex(e.ct)), e.pt)) bad.push(`open[seq ${e.seq}]`); } catch { bad.push(`open[seq ${e.seq}] threw`); }
  }
  for (const x of v.exports) want(`export(${x.context || 'empty'})`, hpke.exportSecret(ks.exporterSecret, hex(x.context), x.L), x.value);
  check(`HPKE RFC 9180 ${name}: every intermediate value, every ciphertext and every export match`, bad.length === 0 && v.encryptions.length === 6 && v.exports.length === 3, bad.join(', '));
  // and the one-shot API, with the injected ephemeral, reproduces the RFC's enc and first ciphertext
  const e0 = v.encryptions[0];
  const one = auth ? hpke.sealAuth({ pkR: rcpt.pk, skS: snd.sk, info, aad: hex(e0.aad), pt: hex(e0.pt), ephemeral: eph }) : hpke.sealBase({ pkR: rcpt.pk, info, aad: hex(e0.aad), pt: hex(e0.pt), ephemeral: eph });
  check(`HPKE ${name}: the one-shot seal reproduces the RFC's enc and first ciphertext`, eq(one.enc, v.enc) && eq(one.ct, e0.ct));
  const back = auth ? hpke.openAuth({ enc: one.enc, skR: rcpt.sk, pkS: snd.pk, info, aad: hex(e0.aad), ct: one.ct }) : hpke.openBase({ enc: one.enc, skR: rcpt.sk, info, aad: hex(e0.aad), ct: one.ct });
  check(`HPKE ${name}: the one-shot open recovers the RFC's plaintext`, eq(back, e0.pt));
}
runVector('A.2.1 base', V.base, false);
runVector('A.2.3 auth', V.auth, true);
check('the vectors really are the X25519 / HKDF-SHA256 / ChaCha20-Poly1305 suite', V.base.kem_id === 32 && V.base.kdf_id === 1 && V.base.aead_id === 3 && V.base.mode === 0 && V.auth.mode === 2);

// ---- RFC 8032 ----
{
  const bad = [];
  ED.tests.forEach((t, i) => {
    const sk = hex(t.secret), msg = hex(t.message);
    if (!eq(K.ed25519.publicFromPrivate(sk), t.public)) bad.push(`pub${i + 1}`);
    if (!eq(K.ed25519.sign(sk, msg), t.signature)) bad.push(`sig${i + 1}`);
    if (!K.ed25519.verify(hex(t.public), msg, hex(t.signature))) bad.push(`verify${i + 1}`);
    if (K.ed25519.verify(hex(t.public), Buffer.concat([msg, Buffer.from([1])]), hex(t.signature))) bad.push(`forged${i + 1}`);
  });
  check('Ed25519 RFC 8032 tests 1-3: public key, signature and verification match', ED.tests.length === 3 && bad.length === 0, bad.join());
}

// ---- round trip and tampering ----
const A = hpke.generateKeyPair(), B = hpke.generateKeyPair(), C = hpke.generateKeyPair();
const base = { pkR: B.pk, skS: A.sk, info: Buffer.from('slopstream-msg-v1'), aad: Buffer.from('header'), pt: Buffer.from('attack at dawn') };
const sealed = hpke.sealAuth(base);
const openArgs = { enc: sealed.enc, skR: B.sk, pkS: A.pk, info: base.info, aad: base.aad, ct: sealed.ct };
const fails = (over) => { try { hpke.openAuth({ ...openArgs, ...over }); return false; } catch { return true; } };
const flip = (b, i = 0) => { const c = Buffer.from(b); c[i] ^= 1; return c; };
check('round trip: seal then open returns the plaintext', eq(hpke.openAuth(openArgs), base.pt));
check('tampered ct fails', fails({ ct: flip(sealed.ct) }) && fails({ ct: flip(sealed.ct, sealed.ct.length - 1) }));
check('tampered aad fails', fails({ aad: Buffer.from('headeR') }));
check('tampered enc fails', fails({ enc: flip(sealed.enc) }));
check('wrong sender key (pkS) fails: auth mode really authenticates the sender', fails({ pkS: C.pk }));
check('wrong recipient key (skR) fails', fails({ skR: C.sk }));
check('wrong info fails', fails({ info: Buffer.from('other') }));
check('two seals of the same message differ (fresh ephemeral key each time)', !eq(hpke.sealAuth(base).ct, sealed.ct) && !eq(hpke.sealAuth(base).enc, sealed.enc));
check('a truncated ciphertext fails cleanly', fails({ ct: sealed.ct.subarray(0, 10) }));

// ---- all-zero DH output ----
{
  const zeroPk = Buffer.alloc(32);                      // u = 0, a low-order point: X25519 gives all zeros
  const lowOrder = Buffer.from('e0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b800', 'hex'); // another small-order point
  let n = 0;
  for (const pk of [zeroPk, lowOrder]) { try { hpke.sealAuth({ ...base, pkR: pk }); } catch (e) { if (/all-zero|invalid DH/.test(e.message)) n++; } }
  check('all-zero DH output is rejected (low-order public keys)', n === 2, String(n));
}
// injected ephemeral is only for the vectors; the message layer must never forward it (checked again where encrypt() exists, in test/encrypted.js)
check('hpke.sealAuth takes an ephemeral only as an explicit option, and random keys are used otherwise', hpke.sealAuth.toString().includes('ephemeral') && !hpke.generateKeyPair.toString().includes('ephemeral'));

// ---- b64u ----
check('b64u: encodes without padding and round trips', b64.encode(Buffer.from([251, 255, 254])) === '-__-' && eq(b64.decode('-__-'), 'fbfffe') && b64.encode(Buffer.from('a')) === 'YQ');
check('b64u: rejects padding, other alphabets, whitespace and non-canonical trailing bits', ['YQ==', 'a+b/', 'Y Q', 'YR', 'Y', 'é'].every((s) => { try { b64.decode(s); return false; } catch { return true; } }));
check('b64u.isB64u checks length', b64.isB64u('AAAA', 3) && !b64.isB64u('AAAA', 4));

// ---- canonical JSON ----
check('canonical: keys sorted, no whitespace, nested', canonical({ b: 1, a: { d: [1, 2], c: 'x' } }) === '{"a":{"c":"x","d":[1,2]},"b":1}');
check('canonical: key order does not matter', canonical({ a: 1, b: 2 }) === canonical({ b: 2, a: 1 }));
check('canonical: sorts by UTF-16 code units', canonical({ '😀': 1, '￿': 2, a: 3 }) === '{"a":3,"😀":1,"￿":2}');
check('canonical: strings escape like JSON.stringify', canonical({ s: 'a"b\n ' }) === JSON.stringify({ s: 'a"b\n ' }));
check('canonical: rejects floats, NaN, undefined, functions, bigint', [1.5, NaN, Infinity, undefined, () => 1, 1n, { a: undefined }, [undefined]].every((v) => { try { canonical(v); return false; } catch { return true; } }));
check('canonical: null, booleans, negative and zero integers', canonical([null, true, false, -5, 0]) === '[null,true,false,-5,0]');

// ---- keys ----
const IK = K.generateIdentity(), DK1 = K.generateDevice(), DK2 = K.generateDevice();
check('key sizes: b64u of 32 raw bytes (43 characters)', IK.priv.length === 43 && IK.pub.length === 43 && DK1.priv.length === 43 && DK1.pub.length === 43);
check('keyId is 16 characters and stable; fingerprint is 22', K.keyId(DK1.pub).length === 16 && K.keyId(DK1.pub) === K.keyId(DK1.pub) && K.keyId(DK1.pub) !== K.keyId(DK2.pub) && K.ikFingerprint(IK.pub).length === 22);
check('public keys derive from the private ones', K.deviceFromPriv(DK1.priv).pub === DK1.pub && K.identityFromPriv(IK.priv).pub === IK.pub);

const mkList = (over = {}) => ({ v: 1, user: 'alice', ik: IK.pub, version: 3, issuedAt: 1764300000000, devices: [{ keyId: K.keyId(DK1.pub), pub: DK1.pub, label: 'MacBook', addedAt: 1764300000000, relayDeviceId: 'abc' }], ...over });
const list = mkList(), sig = K.signDeviceList(list, IK.priv);
check('device list: valid list verifies', K.verifyDeviceList(list, sig, 'alice', null).ok === true);
check('device list: bad signature', K.verifyDeviceList(list, K.signDeviceList(mkList({ version: 4 }), IK.priv), 'alice').reason === 'bad_signature' && K.verifyDeviceList({ ...list, version: 9 }, sig, 'alice').reason === 'bad_signature');
check('device list: signed by someone else\'s identity key is bad_signature', K.verifyDeviceList(list, K.signDeviceList(list, K.generateIdentity().priv), 'alice').reason === 'bad_signature');
check('device list: wrong user', K.verifyDeviceList(list, sig, 'bob').reason === 'wrong_user');
{
  const bad = mkList({ devices: [{ ...list.devices[0], keyId: K.keyId(DK2.pub) }] });
  check('device list: keyId that does not match the key', K.verifyDeviceList(bad, K.signDeviceList(bad, IK.priv), 'alice').reason === 'keyid_mismatch');
  const shapes = [mkList({ v: 2 }), mkList({ devices: [] }), mkList({ devices: Array.from({ length: 21 }, (_, i) => ({ ...list.devices[0], keyId: K.keyId(K.generateDevice().pub) })) }), mkList({ devices: [{ ...list.devices[0], label: 'x'.repeat(61) }] }), mkList({ devices: [{ ...list.devices[0], label: 'a\nb' }] }), mkList({ ik: 'short' }), mkList({ version: 0 })];
  check('device list: bad shapes (version, empty, over 20, long or control-character label, bad key)', shapes.every((l) => { const r = K.verifyDeviceList(l, K.signDeviceList(l, IK.priv), 'alice'); return r.ok === false && ['bad_shape', 'keyid_mismatch'].includes(r.reason); }));
  const dup = mkList({ devices: [list.devices[0], list.devices[0]] });
  check('device list: duplicate keyId', K.verifyDeviceList(dup, K.signDeviceList(dup, IK.priv), 'alice').reason === 'bad_shape');
}
{
  const pin = { ik: IK.pub, dlVersion: 3 };
  check('device list: with a pin, same key and newer version passes and raises the pin', K.verifyDeviceList(mkList({ version: 5 }), K.signDeviceList(mkList({ version: 5 }), IK.priv), 'alice', pin).ok && pin.dlVersion === 5);
  const other = K.generateIdentity(); const l2 = mkList({ ik: other.pub });
  check('device list: key_changed when the identity key differs from the pin', K.verifyDeviceList(l2, K.signDeviceList(l2, other.priv), 'alice', { ik: IK.pub, dlVersion: 1 }).reason === 'key_changed');
  check('device list: rollback when the version is lower than the pin', K.verifyDeviceList(list, sig, 'alice', { ik: IK.pub, dlVersion: 4 }).reason === 'rollback');
  const fresh = { ik: null };
  check('device list: a first sight (no pin yet) records the version', K.verifyDeviceList(list, sig, 'alice', fresh).ok && fresh.dlVersion === 3);
}

// ---- safety number ----
{
  const IK2 = K.generateIdentity();
  const ab = K.safetyNumber('alice', IK.pub, 'bob', IK2.pub), ba = K.safetyNumber('bob', IK2.pub, 'alice', IK.pub);
  check('safety number is symmetric (same 60 digits from either side)', ab.digits === ba.digits && ab.text === ba.text && /^\d{60}$/.test(ab.digits) && ab.text.split('\n').length === 3 && ab.text.split('\n').every((l) => /^(\d{5} ){3}\d{5}$/.test(l)));
  check('safety number changes with either key', K.safetyNumber('alice', K.generateIdentity().pub, 'bob', IK2.pub).digits !== ab.digits && K.safetyNumber('alice', IK.pub, 'bob', K.generateIdentity().pub).digits !== ab.digits);
  check('safety number changes with either username', K.safetyNumber('alicf', IK.pub, 'bob', IK2.pub).digits !== ab.digits);
  check('safety number is deterministic', K.safetyNumber('alice', IK.pub, 'bob', IK2.pub).digits === ab.digits);
}
// ---- device code and join proof ----
check('device code: 20 digits in 5 groups, stable, and different for different keys', /^(\d{4} ){4}\d{4}$/.test(K.deviceCode(DK1.pub)) && K.deviceCode(DK1.pub) === K.deviceCode(DK1.pub) && K.deviceCode(DK1.pub) !== K.deviceCode(DK2.pub));
{
  const s = b64.encode(crypto.randomBytes(16));
  const p = K.joinProof(s, 'abcde-fghjk', 'bob', IK.pub);
  check('join proof: deterministic, code spelling does not matter, and bound to every input', p === K.joinProof(s, 'ABCDEFGHJK', 'bob', IK.pub) && p !== K.joinProof(s, 'abcde-fghjm', 'bob', IK.pub) && p !== K.joinProof(s, 'abcde-fghjk', 'bobby', IK.pub) && p !== K.joinProof(s, 'abcde-fghjk', 'bob', K.generateIdentity().pub) && p !== K.joinProof(b64.encode(crypto.randomBytes(16)), 'abcde-fghjk', 'bob', IK.pub) && b64.isB64u(p, 32));
}

// ---- named secrets (T12): keychain, file, and surviving a re-login ----
{
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-keys-'));
  const cfg = { relay: 'wss://r.test', user: 'alice', token: 'x' };
  const items = new Map();
  const fake = { kind: 'keychain', available: () => true, set: (a, v) => { items.set(a, v); return {}; }, get: (a) => items.get(a) ?? null, del: (a) => { items.delete(a); } };
  const dk = K.generateDevice();
  check('saveSecret uses the keychain when there is one, and keys.json holds no private key', saveSecret(cfg, 'deviceKey', dk.priv, home, { store: fake }) === 'keychain' && !fs.readFileSync(keysFile(home), 'utf8').includes(dk.priv) && [...items.keys()].every((k) => k.endsWith(':deviceKey')));
  check('loadSecret reads it back from the keychain', loadSecret(cfg, 'deviceKey', home, { store: fake }) === dk.priv);
  check('a different login (other user) does not see it', loadSecret({ ...cfg, user: 'bob' }, 'deviceKey', home, { store: fake }) === null);
  check('the keychain being unavailable reads as missing, not as an error', loadSecret(cfg, 'deviceKey', home, { store: { kind: 'file' } }) === null);
  const broken = { ...fake, set: () => { throw new Error('locked'); } };
  const ik = K.generateIdentity();
  check('a keychain that refuses falls back to the file', saveSecret(cfg, 'identityKey', ik.priv, home, { store: broken }) === 'file' && loadSecret(cfg, 'identityKey', home, { store: fake }) === ik.priv);
  deleteSecrets(cfg, home, { store: fake });
  check('deleteSecrets removes the keychain items and the file', items.size === 0 && !fs.existsSync(keysFile(home)));
  fs.rmSync(home, { recursive: true, force: true });
}

// ---- message envelope (T14) ----
{
  const a = K.generateDevice(), b = K.generateDevice(), c = K.generateDevice();
  const H = () => E.headerOf({ id: 'm1', linkId: 'L1', contextId: 'm1', sentAt: 1000, from: { user: 'alice', chat: 'web', keyId: K.keyId(a.pub) }, to: { user: 'bob', chat: 'api', keyId: K.keyId(b.pub) } });
  const meta = { hop: 2, label: 'agent' };
  const m = E.encryptMessage({ skS: a.priv, pkR: b.pub, header: H(), text: 'hello', meta });
  const open = (o = {}) => E.decryptMessage({ skR: b.priv, pkS: a.pub, header: H(), ...m, ...o });
  const fails = (fn) => { try { fn(); return false; } catch (e) { return /decrypt_failed|bad_payload/.test(e.message); } };
  check('envelope round trip returns text and meta', JSON.stringify(open()) === JSON.stringify({ text: 'hello', meta }));
  check('ciphertext is padded to a 256-byte multiple (+16 tag), so short messages look alike', b64.decode(m.ct).length === 256 + 16 && b64.decode(E.encryptMessage({ skS: a.priv, pkR: b.pub, header: H(), text: 'x'.repeat(100), meta }).ct).length === 256 + 16);
  const m2 = E.encryptMessage({ skS: a.priv, pkR: b.pub, header: H(), text: 'hello', meta });
  check('a fresh ephemeral key every time: same input, different enc and ct; no way to inject one', m2.enc !== m.enc && m2.ct !== m.ct && E.encryptMessage.length <= 1 && !/ephemeral/.test(E.encryptMessage.toString()));
  const hv = (patch) => { const h = H(); return patch(h) || h; };
  check('any change to the header fails to open (id, linkId, contextId, sentAt, from.user, from.chat, from.keyId, to.user, to.chat, to.keyId)',
    [(h) => { h.id = 'm2'; }, (h) => { h.linkId = 'L2'; }, (h) => { h.contextId = 'z'; }, (h) => { h.sentAt = 1001; }, (h) => { h.from.user = 'carol'; }, (h) => { h.from.chat = 'x'; }, (h) => { h.from.keyId = K.keyId(c.pub); }, (h) => { h.to.user = 'dave'; }, (h) => { h.to.chat = 'x'; }, (h) => { h.to.keyId = K.keyId(c.pub); }]
      .every((p) => fails(() => open({ header: hv(p) }))));
  const flip = (s) => { const x = b64.decode(s); x[0] ^= 1; return b64.encode(x); };
  check('tampered ct, tampered enc, wrong sender key, wrong recipient key all fail', fails(() => open({ ct: flip(m.ct) })) && fails(() => open({ enc: flip(m.enc) })) && fails(() => open({ pkS: c.pub })) && fails(() => open({ skR: c.priv })));
  const badLabel = E.encryptMessage({ skS: a.priv, pkR: b.pub, header: H(), text: 'ok', meta: { hop: 0, label: 'root' } });
  let why = ''; try { open(badLabel); } catch (e) { why = e.message; }
  check('an invalid label authenticates but is refused as a bad payload', why === 'bad_payload', why);
  check('an oversize text is refused before encrypting', fails(() => E.encryptMessage({ skS: a.priv, pkR: b.pub, header: H(), text: 'x'.repeat(8001), meta })));
  check('headerOf takes exactly the header fields (extras cannot ride along)', Object.keys(E.headerOf({ id: 1, linkId: 2, contextId: 3, sentAt: 4, from: { user: 'a', chat: 'b', keyId: 'c', extra: 1 }, to: { user: 'a', chat: 'b', keyId: 'c' }, extra: 9 })).join() === 'v,id,linkId,contextId,sentAt,from,to');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
