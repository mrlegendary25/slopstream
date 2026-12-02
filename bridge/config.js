import fs from 'node:fs';
import os from 'node:os';
import { AsyncLocalStorage } from 'node:async_hooks';
import path from 'node:path';
import crypto from 'node:crypto';
import { makeSecretStore } from './secrets.js';

// Every function takes an optional `home` so one machine can host several independent
// identities (that is how the solo `slopstream demo` works). Default: $SLOPSTREAM_HOME or ~/.slopstream.
// A session built with its own `home` (tests that run two people in one process) answers with that folder for everything it does; everyone else gets the usual one.
export const homeContext = new AsyncLocalStorage();
export const defaultHome = () => homeContext.getStore() || process.env.SLOPSTREAM_HOME || path.join(os.homedir(), '.slopstream');
export const configFile = (home = defaultHome()) => path.join(home, 'config.json');
export const logFile = (home = defaultHome()) => path.join(home, 'log.jsonl');
export const codexThreadFile = (chat, home = defaultHome()) => path.join(home, 'codex-threads', `${chat}.json`);
export const keysFile = (home = defaultHome()) => path.join(home, 'keys.json');
export const pausedFile = (chat, home = defaultHome()) => path.join(home, 'paused', `${chat}.json`);

// The token lives in the OS keychain when there is one (bridge/secrets.js). config.json then has
// `tokenStore: 'keychain' | 'libsecret' | 'dpapi'` and no `token`. Without a keychain it stays in the file, as before.
const KEYCHAIN_KINDS = new Set(['keychain', 'libsecret', 'dpapi']);
let noticed = false;

export function secretAccount(cfg, home = defaultHome()) {
  let host = 'relay';
  try { host = new URL(cfg.relay).host || host; } catch { /* keep the default */ }
  const h = crypto.createHash('sha256').update(path.resolve(home)).digest('hex').slice(0, 12);
  return `${cfg.user}@${host.replace(/[^A-Za-z0-9.:-]/g, '_')}#${h}`;
}

const readRaw = (home) => { try { return JSON.parse(fs.readFileSync(configFile(home), 'utf8')); } catch { return null; } };

// Returns the kind it stored with ('keychain', ..., or 'file').
export function saveConfig(cfg, home = defaultHome(), { store = makeSecretStore() } = {}) {
  const { token, tokenError, tokenStore, tokenDpapi, ...rest } = cfg;
  let out = { ...rest, token, tokenStore: 'file' };
  if (token && store.kind !== 'file' && store.available()) {
    try {
      const account = secretAccount(cfg, home);
      const { blob } = store.set(account, token);
      if (store.get(account, blob) === token) { // only trust it once it reads back
        out = { ...rest, tokenStore: store.kind, ...(blob ? { tokenDpapi: blob } : {}) };
      }
    } catch { /* fall back to the file below */ }
  }
  if (out.tokenStore === 'file' && token && !noticed && process.env.SLOPSTREAM_KEYCHAIN !== 'off') {
    noticed = true;
    console.error(`Your login is saved in a plain file (no keychain available): ${configFile(home)}`);
  }
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  fs.writeFileSync(configFile(home), JSON.stringify(out, null, 2), { mode: 0o600 });
  return out.tokenStore;
}

// `migrate` is for human CLI commands only: a plain token from an older version moves into the keychain.
// The bridge never migrates (it must not rewrite files while an agent is running).
export function loadConfig(home = defaultHome(), { migrate = false, store = makeSecretStore() } = {}) {
  const cfg = readRaw(home);
  if (!cfg) return null;
  if (KEYCHAIN_KINDS.has(cfg.tokenStore)) {
    let token = null;
    if (store.kind !== cfg.tokenStore) cfg.tokenError = `the login was saved in ${cfg.tokenStore}, which is not available here`;
    else { try { token = store.get(secretAccount(cfg, home), cfg.tokenDpapi); } catch { /* handled below */ } }
    if (!token && !cfg.tokenError) cfg.tokenError = `the ${cfg.tokenStore} has no saved login for ${cfg.user}`;
    return { ...cfg, token };
  }
  if (migrate && cfg.token && !cfg.tokenStore && store.kind !== 'file') {
    if (saveConfig(cfg, home, { store }) !== 'file') return readRaw(home) && loadConfig(home, { store });
  }
  return cfg;
}

// Removes the saved secret (the keychain item) for this login. Does not touch config.json.
export function deleteSecret(cfg, home = defaultHome(), { store = makeSecretStore() } = {}) {
  if (!cfg || !KEYCHAIN_KINDS.has(cfg.tokenStore) || store.kind !== cfg.tokenStore) return;
  try { store.del(secretAccount(cfg, home)); } catch { /* best effort */ }
}
// The local log is the only place message text is kept (the hosted relay stores none). It rotates past 5 MiB, and rotated
// files are deleted after SLOPSTREAM_LOG_DAYS (default 90). Checked every 200 appends and when `rotateLogs` is called at start.
let appends = 0;
export function rotateLogs(home = defaultHome(), { maxBytes = 5 * 1024 * 1024, days = Number(process.env.SLOPSTREAM_LOG_DAYS) || 90, now = Date.now() } = {}) {
  try {
    const f = logFile(home);
    if (fs.existsSync(f) && fs.statSync(f).size > maxBytes) {
      const stamp = new Date(now).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, '');
      let dest = path.join(home, `log-${stamp}.jsonl`);
      for (let i = 1; fs.existsSync(dest); i++) dest = path.join(home, `log-${stamp}-${i}.jsonl`);
      fs.renameSync(f, dest);
    }
    for (const name of fs.readdirSync(home)) {
      if (!/^log-.*\.jsonl$/.test(name)) continue;
      const full = path.join(home, name);
      if (now - fs.statSync(full).mtimeMs > days * 86400000) fs.rmSync(full, { force: true });
    }
  } catch { /* logging must never break the bridge */ }
}
export function logLine(obj, home = defaultHome()) {
  try {
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    fs.appendFileSync(logFile(home), JSON.stringify({ ts: new Date().toISOString(), ...obj }) + '\n', { mode: 0o600 });
    if (++appends % 200 === 0) rotateLogs(home);
  } catch { /* logging must never break the bridge */ }
}

// Where `slopstream login` goes when nothing else says otherwise. (The hosted relay.)
export const DEFAULT_RELAY = process.env.SLOPSTREAM_RELAY || 'wss://slopstream-relay.slopstream.workers.dev';
export const chatSettingsFile = (chat, home = defaultHome()) => path.join(home, 'chats', `${chat}.json`);
export const activityFile = (chat, home = defaultHome()) => path.join(home, 'activity', `${chat}.json`);

// ---- Named secrets (the identity key and the device key) ----
// Same idea as the token: the OS keychain when there is one, otherwise the file. They live in <home>/keys.json rather than
// config.json so that `logout` and a fresh `login` (which rewrite config.json) never lose them: a person who logs out and in again
// on the only device that holds their identity key must not be locked out of it. The file records where each secret went:
//   { user, relay, stores: { name: 'keychain'|'libsecret'|'dpapi'|'file' }, secrets: { name: <dpapi blob, or the value for 'file'> } }
// It belongs to one login (user + relay); a different login starts a new, empty file.
const readKeys = (cfg, home) => {
  try {
    const k = JSON.parse(fs.readFileSync(keysFile(home), 'utf8'));
    if (k && k.user === cfg.user && k.relay === cfg.relay) return { stores: {}, secrets: {}, ...k };
  } catch { /* none yet */ }
  return { user: cfg.user, relay: cfg.relay, stores: {}, secrets: {} };
};
const writeKeys = (k, home) => {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const tmp = keysFile(home) + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(k, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, keysFile(home));
};

// Returns the kind it stored with.
export function saveSecret(cfg, name, value, home = defaultHome(), { store = makeSecretStore() } = {}) {
  const k = readKeys(cfg, home);
  const account = `${secretAccount(cfg, home)}:${name}`;
  let kind = 'file';
  delete k.secrets[name];
  if (store.kind !== 'file' && store.available()) {
    try {
      const { blob } = store.set(account, value);
      if (store.get(account, blob) === value) { kind = store.kind; if (blob) k.secrets[name] = blob; } // only trust it once it reads back
    } catch { /* fall back to the file below */ }
  }
  if (kind === 'file') k.secrets[name] = value;
  k.stores[name] = kind;
  writeKeys(k, home);
  return kind;
}

export function loadSecret(cfg, name, home = defaultHome(), { store = makeSecretStore() } = {}) {
  if (!cfg) return null;
  const k = readKeys(cfg, home);
  const kind = k.stores[name];
  if (!kind) return null;
  if (kind === 'file') return k.secrets[name] || null;
  if (store.kind !== kind) return null;
  try { return store.get(`${secretAccount(cfg, home)}:${name}`, k.secrets[name]) || null; } catch { return null; }
}

// Removes every named secret of this login (keychain items and keys.json).
export function deleteSecrets(cfg, home = defaultHome(), { store = makeSecretStore() } = {}) {
  if (!cfg) return;
  const k = readKeys(cfg, home);
  for (const [name, kind] of Object.entries(k.stores)) {
    if (kind !== 'file' && store.kind === kind) { try { store.del(`${secretAccount(cfg, home)}:${name}`); } catch { /* best effort */ } }
  }
  fs.rmSync(keysFile(home), { force: true });
}
