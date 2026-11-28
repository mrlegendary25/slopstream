// This device's keys: where they live and how they get published. The format and the design are in docs/encryption.md.
//   The identity key (IK) is loaded only by the CLI. The bridge never loads it: a tricked agent that could read the bridge's
//   memory must not be able to sign a device list.
//   The device key (DK) is loaded by the bridge, for message encryption.
import os from 'node:os';
import { loadSecret, saveSecret, defaultHome } from './config.js';
import { nextMsg } from './net.js';
import { generateIdentity, generateDevice, deviceFromPriv, identityFromPriv, keyId, signDeviceList, verifyDeviceList, deviceCode } from './crypto/keys.js';
import { sealAuth, openAuth } from './crypto/hpke.js';
import { canonical } from './crypto/canonical.js';
import { encode, decode } from './crypto/b64u.js';

export const deviceLabel = () => `${os.hostname()} (${process.platform})`.slice(0, 60).replace(/[\u0000-\u001f\u007f]/g, ' ');

// { ik: {priv, pub} | null, dk: {priv, pub, keyId} | null }. A secret that is stored but unreadable (locked keychain) reads as missing.
export function loadLocalKeys(cfg, home = defaultHome(), opts = {}) {
  const ikPriv = loadSecret(cfg, 'identityKey', home, opts);
  const dkPriv = loadSecret(cfg, 'deviceKey', home, opts);
  let ik = null, dk = null;
  try { if (ikPriv) ik = identityFromPriv(ikPriv); } catch { /* corrupt: treated as missing */ }
  try { if (dkPriv) { dk = deviceFromPriv(dkPriv); dk.keyId = keyId(dk.pub); } } catch { /* corrupt: treated as missing */ }
  return { ik, dk };
}
// What the bridge uses: the device key only.
export function loadDeviceKey(cfg, home = defaultHome(), opts = {}) {
  try { const dk = deviceFromPriv(loadSecret(cfg, 'deviceKey', home, opts)); dk.keyId = keyId(dk.pub); return dk; } catch { return null; }
}

export function saveLocalKeys(cfg, { ik, dk }, home = defaultHome(), opts = {}) {
  if (ik) saveSecret(cfg, 'identityKey', ik.priv, home, opts);
  if (dk) saveSecret(cfg, 'deviceKey', dk.priv, home, opts);
}

export async function fetchDeviceList(ws, user, code) {
  ws.send(JSON.stringify({ t: 'keys_get', user, ...(code ? { code } : {}) }));
  const m = await nextMsg(ws, ['keys'], 8000, (x) => x.user === user);
  return m.list ? { list: m.list, sig: m.sig } : null;
}

export function buildDeviceList({ user, ik, devices, version, now = Date.now() }) {
  const list = { v: 1, user, ik: ik.pub, version, issuedAt: now, devices };
  return { list, sig: signDeviceList(list, ik.priv) };
}
export const deviceEntry = (dk, label, relayDeviceId, now = Date.now()) =>
  ({ keyId: dk.keyId || keyId(dk.pub), pub: dk.pub, label, addedAt: now, ...(relayDeviceId ? { relayDeviceId } : {}) });

// Publishes a signed list. Resolves with the relay's reply (keys_published, or confirm_required for an identity change).
export async function publishDeviceList(ws, { list, sig }) {
  ws.send(JSON.stringify({ t: 'keys_publish', list, sig }));
  return nextMsg(ws, ['keys_published', 'confirm_required'], 10000);
}

// Called by human CLI commands after they connect. Makes sure this device has keys that the relay knows about.
//   created        first device: made the keys and published the first list
//   ok             keys exist and this device is in the published list
//   needs_link     the account has keys, but not on this device (it is a new device: see `slopstream devices add`)
//   revoked        this device's key is no longer in the signed list
//   stale          this device holds an old identity (the keys were reset elsewhere)
//   unsupported    the relay is older than protocol 5
// The bridge never calls this.
export async function ensureKeys(cfg, ws, { home = defaultHome(), store, now = Date.now() } = {}) {
  if ((ws.welcome?.protocol || 0) < 5) return { status: 'unsupported' };
  const opts = store ? { store } : {};
  const local = loadLocalKeys(cfg, home, opts);
  const published = await fetchDeviceList(ws, cfg.user);
  if (!local.ik && !local.dk) {
    if (published) return { status: 'needs_link', published };
    const ik = generateIdentity(), dk = generateDevice();
    dk.keyId = keyId(dk.pub);
    saveLocalKeys(cfg, { ik, dk }, home, opts); // saved before publishing: if the publish fails, the next run publishes these same keys
    const signed = buildDeviceList({ user: cfg.user, ik, version: 1, now, devices: [deviceEntry(dk, deviceLabel(), cfg.deviceId, now)] });
    await publishDeviceList(ws, signed);
    return { status: 'created', ik, dk, ...signed };
  }
  if (!local.ik || !local.dk) {
    // Half a set (a locked keychain, a deleted item). Never invent a new identity over an existing one.
    return { status: published ? 'needs_link' : 'broken', published, partial: true };
  }
  if (!published) { // keys exist locally but the first publish never landed
    const signed = buildDeviceList({ user: cfg.user, ik: local.ik, version: 1, now, devices: [deviceEntry(local.dk, deviceLabel(), cfg.deviceId, now)] });
    await publishDeviceList(ws, signed);
    return { status: 'created', ...local, ...signed };
  }
  const v = verifyDeviceList(published.list, published.sig, cfg.user, null);
  if (!v.ok) return { status: 'broken', reason: v.reason, published };
  if (published.list.ik !== local.ik.pub) return { status: 'stale', ...local, published };
  if (!published.list.devices.some((d) => d.keyId === local.dk.keyId)) return { status: 'revoked', ...local, published };
  return { status: 'ok', ...local, published };
}

// The message a command prints when ensureKeys says it can't go on. null when everything is fine.
export function keysProblem(r) {
  switch (r.status) {
    case 'needs_link': return 'This account already has security keys on another device, and this device has none yet.\n  → Link this device from one that has them: slopstream devices add';
    case 'revoked': return 'This device was removed from your signed device list, so it can no longer encrypt.\n  → Run slopstream login again on this device, or link it from another one.';
    case 'stale': return 'Your security keys were reset on another device, and this device still has the old ones.\n  → Run: slopstream doctor';
    case 'broken': return 'This device\'s security keys are incomplete or unreadable (a locked keychain?).\n  → Run: slopstream doctor';
    default: return null;
  }
}

// ---- Linking a new device (design 4.7) ----
// The identity key travels from an old device to the new one inside an HPKE message (auth mode, old device key -> new device key).
// The relay carries it and can't read it. The person confirms by comparing 20 digits (deviceCode) on both screens, which is what
// stops a relay that swapped the new device's public key: the old device computes the digits from the key it was handed.
const TRANSFER_INFO = Buffer.from('slopstream-ik-transfer-v1', 'utf8');
const transferAad = ({ user, id, fromKey, toKey }) => Buffer.from(canonical({ user, id, fromKey, toKey }), 'utf8');

export function sealIdentityTransfer({ user, id, ik, dlVersion, fromDk, toPub }) {
  const header = { user, id, fromKey: fromDk.keyId || keyId(fromDk.pub), toKey: keyId(toPub) };
  const pt = Buffer.from(canonical({ ik: ik.priv, dlVersion }), 'utf8');
  const { enc, ct } = sealAuth({ pkR: decode(toPub), skS: decode(fromDk.priv), info: TRANSFER_INFO, aad: transferAad(header), pt });
  return { enc: encode(enc), ct: encode(ct), fromKey: header.fromKey };
}
// Throws on anything wrong. Returns { ik: {priv, pub}, dlVersion }.
export function openIdentityTransfer({ user, id, fromKey, enc, ct, dk, fromPub }) {
  const pt = openAuth({ enc: decode(enc), skR: decode(dk.priv), pkS: decode(fromPub), info: TRANSFER_INFO, aad: transferAad({ user, id, fromKey, toKey: keyId(dk.pub) }), ct: decode(ct) });
  const p = JSON.parse(Buffer.from(pt).toString('utf8'));
  if (typeof p.ik !== 'string' || !Number.isSafeInteger(p.dlVersion)) throw new Error('bad transfer');
  return { ik: identityFromPriv(p.ik), dlVersion: p.dlVersion };
}

// The new device's side. Resolves { status: 'linked', ik, dk } or throws with a reason; nothing is saved unless every check passes.
export async function linkThisDevice(cfg, ws, { home = defaultHome(), store, log = console.log, timeoutMs = 10 * 60 * 1000 } = {}) {
  const dk = generateDevice(); dk.keyId = keyId(dk.pub);
  ws.send(JSON.stringify({ t: 'device_link_request', pub: dk.pub, label: deviceLabel() }));
  const waiting = await nextMsg(ws, ['device_link_waiting'], 8000);
  log(`\nThis device needs to be added to your account's security keys.\nDevice code:  ${deviceCode(dk.pub)}\n\nOn a computer where you already use slopstream, run:  slopstream devices add\nand check that it shows the same 20 digits. (Waiting up to 10 minutes; Ctrl+C is fine, any slopstream command asks again.)`);
  const m = await nextMsg(ws, ['device_linked'], timeoutMs, (x) => x.id === waiting.id);
  const got = await fetchDeviceList(ws, cfg.user);
  const bad = (why) => { throw new Error(`The key transfer was discarded (${why}). Nothing was saved.`); };
  if (!got) bad('no signed device list');
  if (!verifyDeviceList(got.list, got.sig, cfg.user, null).ok) bad('the device list does not verify');
  const from = got.list.devices.find((d) => d.keyId === m.fromKey);
  if (!from) bad('it came from a device that is not in your signed list');
  if (!got.list.devices.some((d) => d.keyId === dk.keyId && d.pub === dk.pub)) bad('this device is not in your signed list');
  let t; try { t = openIdentityTransfer({ user: cfg.user, id: m.id, fromKey: m.fromKey, enc: m.enc, ct: m.ct, dk, fromPub: from.pub }); } catch { bad('it did not decrypt'); }
  if (t.ik.pub !== got.list.ik) bad('the identity key does not match your signed list');
  if (got.list.version < t.dlVersion) bad('the device list is older than the transfer');
  saveLocalKeys(cfg, { ik: t.ik, dk }, home, store ? { store } : {});
  return { status: 'linked', ik: t.ik, dk };
}

// The old device's side, for one pending request whose digits the person has already compared. Publishes list v+1 with the new
// device, then sends the identity key. Needs this device's identity key and device key.
export async function approveDeviceLink(cfg, ws, pending, { home = defaultHome(), store, now = Date.now() } = {}) {
  const local = loadLocalKeys(cfg, home, store ? { store } : {});
  if (!local.ik || !local.dk) throw new Error('This device has no identity key, so it cannot add another device.');
  const cur = await fetchDeviceList(ws, cfg.user);
  if (!cur || !verifyDeviceList(cur.list, cur.sig, cfg.user, null).ok || cur.list.ik !== local.ik.pub) throw new Error('Your signed device list does not match this device\'s identity key. Run: slopstream doctor');
  if (!cur.list.devices.some((d) => d.keyId === local.dk.keyId)) throw new Error('This device is not in your signed device list, so it cannot add others.');
  let devices = cur.list.devices;
  if (!devices.some((d) => d.keyId === keyId(pending.pub))) {
    if (devices.length >= 20) throw new Error('You already have 20 devices. Remove one first: slopstream devices revoke <id>');
    devices = [...devices, { keyId: keyId(pending.pub), pub: pending.pub, label: pending.label, addedAt: now, ...(pending.relayDeviceId ? { relayDeviceId: pending.relayDeviceId } : {}) }];
  }
  const version = cur.list.version + 1;
  const signed = buildDeviceList({ user: cfg.user, ik: local.ik, version, devices, now });
  const r = await publishDeviceList(ws, signed);
  if (r.t !== 'keys_published') throw new Error('The relay did not accept the new device list.');
  const sealed = sealIdentityTransfer({ user: cfg.user, id: pending.id, ik: local.ik, dlVersion: version, fromDk: local.dk, toPub: pending.pub });
  ws.send(JSON.stringify({ t: 'device_link_complete', id: pending.id, ...sealed }));
  return nextMsg(ws, ['device_link_done'], 8000);
}

// Takes a relay device out of the signed list (matched by relayDeviceId). Returns 'updated', 'absent' (nothing to remove),
// 'no_identity_key' (this device can't sign) or 'last_device'.
export async function removeFromDeviceList(cfg, ws, relayDeviceId, { home = defaultHome(), store, now = Date.now() } = {}) {
  const local = loadLocalKeys(cfg, home, store ? { store } : {});
  if (!local.ik) return 'no_identity_key';
  const cur = await fetchDeviceList(ws, cfg.user);
  if (!cur || cur.list.ik !== local.ik.pub) return 'absent';
  const devices = cur.list.devices.filter((d) => d.relayDeviceId !== relayDeviceId);
  if (devices.length === cur.list.devices.length) return 'absent';
  if (!devices.length) return 'last_device';
  await publishDeviceList(ws, buildDeviceList({ user: cfg.user, ik: local.ik, version: cur.list.version + 1, devices, now }));
  return 'updated';
}
