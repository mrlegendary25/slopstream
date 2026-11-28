// This device's keys: where they live and how they get published. The format and the design are in docs/encryption.md.
//   The identity key (IK) is loaded only by the CLI. The bridge never loads it: a tricked agent that could read the bridge's
//   memory must not be able to sign a device list.
//   The device key (DK) is loaded by the bridge, for message encryption.
import os from 'node:os';
import { loadSecret, saveSecret, defaultHome } from './config.js';
import { nextMsg } from './net.js';
import { generateIdentity, generateDevice, deviceFromPriv, identityFromPriv, keyId, signDeviceList, verifyDeviceList } from './crypto/keys.js';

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
    case 'needs_link': return 'This account already has security keys on another device, and this device has none yet.\n  → Linking another device comes in the next release of slopstream.';
    case 'revoked': return 'This device was removed from your signed device list, so it can no longer encrypt.\n  → Run slopstream login again on this device, or link it from another one.';
    case 'stale': return 'Your security keys were reset on another device, and this device still has the old ones.\n  → Run: slopstream doctor';
    case 'broken': return 'This device\'s security keys are incomplete or unreadable (a locked keychain?).\n  → Run: slopstream doctor';
    default: return null;
  }
}
