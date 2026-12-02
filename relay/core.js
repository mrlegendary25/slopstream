// RelayCore: ALL protocol logic of the slopstream relay, platform-neutral.
// - authenticates users (token per user)
// - groups 2+ chats into one "link" (a shared group), approved by a human each time someone joins
// - delivers messages ONLY if the target's linked session is connected right now (no queueing)
// - rate limits, size caps, audit log
//
// Hosts (relay/server.js for Node, relay/cloudflare for Workers) only provide sockets, a KV store and a
// periodic sweep(). No ws, no fs, no timers in here, so the same code runs in both places.
// Wire format is A2A-shaped (contextId + parts[]) but this is NOT full A2A yet.

import { migrate } from './migrations.js';
import { ACCOUNT_IDLE_DAYS, REPORT_DAYS, DEVICE_IDLE_DAYS_DEFAULT } from './retention.js';
import crypto from 'node:crypto';
import { invitePage, gonePage, landingPage, confirmPage, messagePage } from './html.js';
// The relay verifies signed device lists with the same code the clients use (one definition of the format).
import { verifyDeviceList } from '../bridge/crypto/keys.js';
import { isB64u } from '../bridge/crypto/b64u.js';

export const PROTOCOL = 6;
const OLD_FRAME_MAX = 65536; // v5 and older connections, and everyone before they say hello
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'; // no i, l, o, 0, 1: hard to misread
const ZOMBIE_MS = 75000;
const AUTH_FAIL_MAX = 20;
// `meta` on a message: { hop, label }. Anything else (wrong type, extra keys, too big) is dropped and the message still goes through.
const META_LABELS = ['auto', 'agent', 'human-approved'];
function validMeta(m) {
  if (!m || typeof m !== 'object' || Array.isArray(m)) return null;
  const keys = Object.keys(m);
  if (keys.length !== 2 || !keys.includes('hop') || !keys.includes('label')) return null;
  if (!Number.isInteger(m.hop) || m.hop < 0 || m.hop > 1000 || !META_LABELS.includes(m.label)) return null;
  return JSON.stringify(m).length <= 512 ? { hop: m.hop, label: m.label } : null;
}
const RECEIPT_STATUSES = ['accepted', 'declined', 'shown', 'inbox', 'read', 'failed'];
// The joiner's proof that it saw the invite link's secret fragment (b64u HMAC, 43 chars). Anything else is dropped, never rejected.
const cleanProof = (p) => (typeof p === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(p) ? p : null);
const CONFIRM_MAX_OPEN = 5;
const MAX_DIRECTED_PER_DAY = 20;
const MAX_PENDING = 5;
const MAX_REPORTS_PER_DAY = 5;
const SESSION_MS = 15 * 60 * 1000;
const AUTH_FAIL_WINDOW_MS = 10 * 60 * 1000;
const ACCEPT_FAIL_MAX = 10;
const ACCEPT_FAIL_WINDOW_MS = 10 * 60 * 1000;
const NAME_RE = /^[a-zA-Z0-9._-]{1,40}$/;
const hashToken = (t) => crypto.createHash('sha256').update(t).digest('hex');
const json = (status, obj) => ({ status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }, body: JSON.stringify(obj) });
const html = (status, body, strict) => ({ status, body, headers: {
  'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
  'content-security-policy': strict ? strict.csp : "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src https://avatars.githubusercontent.com",
  ...(strict ? { 'x-frame-options': 'DENY' } : {}) } });
// Pages where a click changes something: nothing but styles, and never framed.
const STRICT = { csp: "default-src 'none'; style-src 'unsafe-inline'; img-src https://avatars.githubusercontent.com; form-action 'self'; frame-ancestors 'none'; base-uri 'none'" };
// The join page: styles and the inviter's avatar only. Never any script.
const JOIN_PAGE = { csp: "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src https://avatars.githubusercontent.com; frame-ancestors 'none'; base-uri 'none'" };
const key = (user, chat) => `${user} ${chat}`;
// numeric major.minor.patch compare; a missing or invalid version counts as 0.0.0. (bridge/crypto is the one exception: the relay and the clients must agree on the key formats.)
const verParts = (v) => { const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(v || '')); return m ? [+m[1], +m[2], +m[3]] : [0, 0, 0]; };
const verLess = (a, b) => { const x = verParts(a), y = verParts(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i]; return false; };
const normCode = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const displayCode = (c) => c.slice(0, 5) + '-' + c.slice(5);

const str = (v, d) => (v === undefined || v === null ? d : String(v).trim());
const num = (v, d) => (v === undefined || v === null || String(v).trim() === '' ? d : Number(v));

export function configFromEnv(env) {
  return {
    maxText: num(env.MAX_TEXT, 8000),
    maxPayloadBytes: num(env.MAX_PAYLOAD_BYTES, 256 * 1024), // plaintext bytes of one encrypted message from a v6 bridge (files, patches, docs travel in it)
    maxFrameBytes: num(env.MAX_FRAME_BYTES, 384 * 1024),     // largest websocket frame a v6 connection may send
    rateBytesMax: num(env.RATE_BYTES_MAX, 8 * 1024 * 1024),  // encrypted bytes per link per window
    rateMax: num(env.RATE_MAX, 30), // msgs per link per window
    rateWindowMs: num(env.RATE_WINDOW_MS, 10 * 60 * 1000),
    ipConnMax: num(env.IP_CONN_MAX, 30),               // websocket opens per IP per minute
    newAccountDays: num(env.NEW_ACCOUNT_DAYS, 7),
    ghMinAgeDays: num(env.GH_MIN_AGE_DAYS, 30),
    adminToken: str(env.ADMIN_TOKEN, ''),
    deviceIdleDays: num(env.DEVICE_IDLE_DAYS, DEVICE_IDLE_DAYS_DEFAULT),
    userRateMax: num(env.USER_RATE_MAX, 60), // msgs per USER across all their links per window
    maxGroupSize: num(env.MAX_GROUP_SIZE, 3), // how many chats can share one link
    publicUrl: str(env.PUBLIC_URL, '').replace(/\/+$/, ''),
    inviteTtlMs: num(env.INVITE_TTL_MS, 24 * 60 * 60 * 1000),
    githubClientId: str(env.GITHUB_CLIENT_ID, ''),
    githubBaseUrl: str(env.GITHUB_BASE_URL, 'https://github.com').replace(/\/+$/, ''),
    githubApiUrl: str(env.GITHUB_API_URL, 'https://api.github.com').replace(/\/+$/, ''),
    auditText: str(env.AUDIT_TEXT, '1') !== '0',
    maxOpenInvites: num(env.MAX_OPEN_INVITES, 20),
    maxDevices: num(env.MAX_DEVICES, 20),
    maxLinks: num(env.MAX_LINKS, 50),
    minClientVersion: str(env.MIN_CLIENT_VERSION, ''),
    statsToken: str(env.STATS_TOKEN, ''),
    githubClientSecret: str(env.GITHUB_CLIENT_SECRET, ''),
    requireE2E: ['1', 'true', 'on'].includes(str(env.REQUIRE_E2E, '').toLowerCase()), // refuse plaintext messages (the operator turns this on once most people are on 0.5)
    confirmLinks: str(env.CONFIRM_LINKS, 'auto'), // auto: on when GitHub login is fully configured; on: required; off: never
    confirmTtlMs: num(env.CONFIRM_TTL_MS, 10 * 60 * 1000),
  };
}

// ---- Privacy-safe daily counters (D6). Counts only: never a user name, a chat label, a link id or any message content. ----
const STAT_FIELDS = ['logins', 'accounts', 'invites', 'links', 'msgs', 'undelivered', 'activated'];
const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);

// Weekly active links (WAL) = distinct links with at least one delivered message in the last 7 days.
// The per-day `active` arrays hold link ids inside the store, but the report only ever carries their counts.
export function statsReport(kv, now = Date.now()) {
  const days = kv.list('stats:').map(([k, v]) => [k.slice('stats:'.length), v]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const weekFrom = dayOf(now - 6 * 86400000);
  const wal = new Set();
  const act = { accounts: 0, activated: 0 };
  const out = days.map(([date, v]) => {
    if (date >= weekFrom) { for (const id of v.active || []) wal.add(id); act.accounts += v.accounts || 0; act.activated += v.activated || 0; }
    const row = { date };
    for (const f of STAT_FIELDS) row[f] = v[f] || 0;
    row.activeLinks = (v.active || []).length;
    return row;
  });
  return { days: out, wal: wal.size, activation7d: act, versions: versionCounts(kv, now) };
}

// Which slopstream versions the devices last connected with, computed at report time from `device:` records (nothing is stored in `stats:`).
// Output is counts only. Legacy token users have no device records, so they are not in these numbers.
function versionCounts(kv, now) {
  const windows = { last7d: 7, last30d: 30 };
  const res = {}; let unknown7d = 0;
  for (const [name, d] of Object.entries(windows)) {
    const by = new Map();
    for (const [, dev] of kv.list('device:')) {
      if (!(dev.lastSeenAt >= now - d * 86400000)) continue;
      if (!dev.clientVersion) { if (name === 'last7d') unknown7d++; continue; }
      let e = by.get(dev.clientVersion); if (!e) by.set(dev.clientVersion, e = { devices: 0, users: new Set() });
      e.devices++; e.users.add(dev.user);
    }
    res[name] = [...by].map(([version, e]) => ({ version, devices: e.devices, people: e.users.size }))
      .sort((a, b) => (verLess(a.version, b.version) ? 1 : verLess(b.version, a.version) ? -1 : 0));
  }
  return { ...res, unknown7d };
}

// Operator account list: one row per person. Shared by GET /v1/admin/accounts and `admin.js accounts` so the logic exists once.
// Built in one pass over device:, links, account: and users. Never carries device labels or ids, token hashes, chat labels, link ids, ghId or message content.
export function accountsReport(kv, now = Date.now(), limit = 500) {
  const lim = Math.min(Math.max(Math.floor(Number(limit)) || 500, 1), 2000);
  const devs = new Map(); // user -> { n, seen, version }
  for (const [, d] of kv.list('device:')) {
    const e = devs.get(d.user) || { n: 0, seen: 0, version: null };
    e.n++;
    if ((d.lastSeenAt || 0) >= e.seen) { e.seen = d.lastSeenAt || 0; e.version = d.clientVersion || null; }
    devs.set(d.user, e);
  }
  const linkCount = new Map();
  for (const l of kv.get('links') || []) for (const u of new Set(l.members.map(m => m.user))) linkCount.set(u, (linkCount.get(u) || 0) + 1);
  const suspended = new Set(kv.list('suspended:').map(([k]) => k.slice('suspended:'.length)));
  const rows = [];
  const seenNames = new Set();
  for (const [, a] of kv.list('account:')) {
    seenNames.add(a.name);
    const d = devs.get(a.name);
    const last = Math.max(a.lastActiveAt || 0, d ? d.seen : 0) || null;
    rows.push({ user: a.name, github: a.ghLogin || null, kind: 'github', createdAt: a.createdAt || null, lastSeenAt: last, devices: d ? d.n : 0, links: linkCount.get(a.name) || 0, firstMessageAt: a.firstMsgAt || null, version: d ? d.version : null, suspended: suspended.has(a.name) });
  }
  for (const name of Object.keys(kv.get('users') || {})) {
    if (seenNames.has(name)) continue;
    rows.push({ user: name, github: null, kind: 'token', createdAt: null, lastSeenAt: null, devices: 0, links: linkCount.get(name) || 0, firstMessageAt: null, version: null, suspended: suspended.has(name) });
  }
  rows.sort((x, y) => (y.lastSeenAt || -1) - (x.lastSeenAt || -1));
  const within = (r, days) => r.lastSeenAt !== null && r.lastSeenAt >= now - days * 86400000;
  const summary = { total: rows.length, active7d: rows.filter(r => within(r, 7)).length, active30d: rows.filter(r => within(r, 30)).length, suspended: rows.filter(r => r.suspended).length };
  return { summary, accounts: rows.slice(0, lim) };
}

export class RelayCore {
  constructor({ kv, config, fetchImpl = globalThis.fetch, now = () => Date.now() }) {
    this.kv = kv;
    this.config = config;
    this.fetch = (...a) => fetchImpl(...a); // not a bare method call: Workers throw "Illegal invocation" if fetch gets a foreign `this`
    this.now = now;
    // A "link" is a group of 2..maxGroupSize chats that have all agreed to be reachable from one another.
    // { id, members: [{user, chat}, ...], createdAt }
    if (config.confirmLinks === 'on' && !(config.githubClientId && config.githubClientSecret)) throw new Error('CONFIRM_LINKS=on needs GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET');
    migrate(kv); // before anything reads stored state
    this.links = kv.get('links') || [];
    this.conns = new Map();   // conn id -> conn
    this.online = new Map();  // "user chat" -> conn id (session connections only)
    this.rate = new Map();    // linkId -> [timestamps]
    this.rateBytes = new Map(); // linkId -> [[timestamp, bytes]]
    this.userRate = new Map(); // user -> [timestamps]
    this.ipOpens = new Map();  // ip -> [timestamps of websocket opens]
    this.lastRetentionSweep = 0;
    this.authFails = new Map();   // ip -> [timestamps of failed hellos]
    this.startsByIp = new Map();  // ip -> [timestamps of GitHub login starts]
    this.acceptFails = new Map(); // user -> [timestamps of bad pair_accept codes]
  }

  // ---- host-facing API ----
  openConn(conn, { ip = '' } = {}) {
    conn.meta = { id: crypto.randomUUID(), openedAt: this.now(), ip, authed: false };
    conn.saveMeta();
    if (ip) {
      const now = this.now();
      const opens = (this.ipOpens.get(ip) || []).filter(t => now - t < 60000);
      opens.push(now); this.ipOpens.set(ip, opens);
      if (opens.length > this.config.ipConnMax) return conn.close(4029, 'slow down'); // never registered, so nothing to clean up
    }
    this.conns.set(conn.meta.id, conn);
  }

  // A Durable Object can wake up holding sockets the core has never seen; rebuild our in-memory index from meta.
  restoreConn(conn) {
    const m = conn.meta;
    this.conns.set(m.id, conn);
    if (m.mode === 'session') this.online.set(key(m.user, m.chat), m.id);
  }

  onMessage(conn, raw) {
    if (!this.conns.has(conn.meta.id)) this.restoreConn(conn);
    if (raw.length > (conn.meta.authed && conn.meta.v >= 6 ? this.config.maxFrameBytes : OLD_FRAME_MAX)) return conn.close(1009, 'too big');
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m !== 'object') return;
    if (m.t === 'ping') return conn.send({ t: 'pong' });
    conn.meta.lastMsgAt = this.now(); // roughly right is enough, so no saveMeta per frame
    if (!conn.meta.authed) {
      if (m.t !== 'hello') return conn.close(4002, 'hello first');
      return this.handleHello(conn, m);
    }
    try { this.handle(conn, m); } catch (e) { conn.send({ t: 'error', code: 'internal', message: String(e.message || e) }); }
  }

  onClose(conn) {
    const meta = conn.meta;
    if (!meta || !this.conns.has(meta.id)) return;
    this.conns.delete(meta.id);
    if (meta.mode === 'session') {
      const k = key(meta.user, meta.chat);
      if (this.online.get(k) === meta.id) {
        this.online.delete(k);
        const link = this.findLink(meta.user, meta.chat);
        if (link) this.broadcastMembers(link);
        this.audit({ ev: 'offline', user: meta.user, chat: meta.chat });
      }
    }
  }

  sweep() {
    const now = this.now();
    for (const c of [...this.conns.values()]) {
      if (!c.meta.authed && now - c.meta.openedAt > 10000) c.close(4001, 'hello timeout');
    }
    for (const [ip, arr] of this.ipOpens) {
      const fresh = arr.filter(t => now - t < 60000);
      if (fresh.length) this.ipOpens.set(ip, fresh); else this.ipOpens.delete(ip);
    }
    for (const [u, arr] of this.userRate) {
      const fresh = arr.filter(t => now - t < this.config.rateWindowMs);
      if (fresh.length) this.userRate.set(u, fresh); else this.userRate.delete(u);
    }
    for (const [id, arr] of this.rate) {
      const fresh = arr.filter(t => now - t < this.config.rateWindowMs);
      if (fresh.length) this.rate.set(id, fresh); else this.rate.delete(id);
    }
    for (const [id, arr] of this.rateBytes) {
      const fresh = arr.filter(([t]) => now - t < this.config.rateWindowMs);
      if (fresh.length) this.rateBytes.set(id, fresh); else this.rateBytes.delete(id);
    }
    for (const [k, inv] of this.kv.list('invite:')) if (inv.exp < now) this.kv.del(k);
    for (const [k, d] of this.kv.list('devauth:')) if (d.exp < now) this.kv.del(k);
    for (const [k, o] of this.kv.list('oauth:')) if (o.exp < now) this.kv.del(k);
    for (const [k, d] of this.kv.list('devlink:')) if (d.exp < now) this.kv.del(k);
    this.retentionSweep(now);
    const statsKeep = dayOf(now - 90 * 86400000);
    for (const [k] of this.kv.list('stats:')) if (k.slice('stats:'.length) < statsKeep) this.kv.del(k);
    const keepFrom = new Date(now - 2 * 86400000).toISOString().slice(0, 10); // daily directed-invite counters live two days
    for (const [k] of this.kv.list('dirinv:')) if (k.split(':').pop() < keepFrom) this.kv.del(k);
    for (const [k, cf] of this.kv.list('confirm:')) {
      if (cf.exp >= now) continue;
      this.kv.del(k);
      this.audit({ ev: 'confirm_expired', user: cf.user });
      for (const c of this.adminConnsOf(cf.user)) c.send({ t: 'confirm_expired', id: cf.id, code: cf.action.code ? displayCode(cf.action.code) : '' });
    }
    for (const [ip, arr] of this.authFails) {
      const fresh = arr.filter(t => now - t < AUTH_FAIL_WINDOW_MS);
      if (fresh.length) this.authFails.set(ip, fresh); else this.authFails.delete(ip);
    }
    for (const [ip, arr] of this.startsByIp) {
      const fresh = arr.filter(t => now - t < 3600000);
      if (fresh.length) this.startsByIp.set(ip, fresh); else this.startsByIp.delete(ip);
    }
    for (const [u, arr] of this.acceptFails) {
      const fresh = arr.filter(t => now - t < ACCEPT_FAIL_WINDOW_MS);
      if (fresh.length) this.acceptFails.set(u, fresh); else this.acceptFails.delete(u);
    }
  }

  // True while there is state a sweep must eventually clean up (the Durable Object keeps its alarm running for it).
  hasPendingState() { return ['invite:', 'devauth:', 'confirm:', 'oauth:'].some(p => this.kv.list(p).length > 0); }

  async handleHttp(req) {
    const { method, path } = req;
    if (method === 'GET' && path === '/healthz') return json(200, { ok: true, protocol: PROTOCOL });
    if (method === 'GET' && path === '/v1/info') {
      const c = this.config;
      return json(200, { protocol: PROTOCOL, github: !!c.githubClientId, confirmLinks: this.confirmEnabled(), requireE2E: c.requireE2E, publicUrl: c.publicUrl, minClientVersion: c.minClientVersion, maxGroupSize: c.maxGroupSize, inviteTtlSec: c.inviteTtlMs / 1000, maxPayloadBytes: c.maxPayloadBytes });
    }
    if (method === 'GET' && path.startsWith('/v1/invite/')) {
      const inv = this.getInvite(decodeURIComponent(path.slice('/v1/invite/'.length)));
      if (!inv) return json(404, { status: 'not_found' });
      if (inv.requester) return json(200, { status: 'used' });
      return json(200, { status: 'open', inviter: inv.user, inviterGithub: this.githubOf(inv.user), chat: inv.chat, kind: inv.kind, expiresAt: inv.exp, ...(inv.forUser ? { for: inv.forUser } : {}) });
    }
    if (method === 'GET' && path.startsWith('/j/')) {
      let inv; try { inv = this.getInvite(decodeURIComponent(path.slice(3))); } catch { inv = undefined; }
      if (!inv || inv.requester) return html(404, gonePage());
      // No script at all (script-src 'none'): the link's #fragment carries the invite secret, and a page that can run code could read it.
      return html(200, invitePage({ inviter: inv.user, inviterGithub: this.githubOf(inv.user), code: displayCode(inv.code), expiresAt: inv.exp, forUser: inv.forUser || null }), JOIN_PAGE);
    }
    if (method === 'GET' && path === '/') return html(200, landingPage());
    if (path.startsWith('/c/') && (method === 'GET' || method === 'POST')) return this.confirmPageRoute(req);
    if (method === 'GET' && path === '/v1/auth/github/callback') return this.githubCallback(req);
    if (method === 'GET' && path === '/v1/stats') return this.statsRoute(req);
    if (path.startsWith('/v1/admin/')) return this.adminRoute(req);
    if (method === 'POST' && (path === '/v1/auth/github/start' || path === '/v1/auth/github/poll')) {
      let body = {};
      try { body = req.body ? JSON.parse(req.body) : {}; } catch { return json(400, { status: 'error', code: 'bad_json' }); }
      if (!body || typeof body !== 'object') body = {};
      return path.endsWith('/start') ? this.githubStart(req, body) : this.githubPoll(body);
    }
    return { status: 404, headers: { 'content-type': 'text/plain' }, body: 'not found' };
  }

  // ---- GitHub device flow. The RELAY talks to GitHub, so a GitHub token never reaches the CLI and can only
  // have been issued to OUR OAuth app (if the CLI sent us a token, one from some other app could be used to log in as that person).
  async ghForm(url, fields) {
    const r = await this.fetch(url, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields).toString(),
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) throw new Error('github http ' + r.status);
    return r.json();
  }

  async githubStart(req, body) {
    const c = this.config;
    if (!c.githubClientId) return json(404, { status: 'error', code: 'github_disabled' });
    const now = this.now();
    const starts = (this.startsByIp.get(req.ip || '') || []).filter(t => now - t < 3600000);
    if (starts.length >= 10) return json(429, { status: 'error', code: 'rate_limited' });
    starts.push(now); this.startsByIp.set(req.ip || '', starts);
    let gh;
    try { gh = await this.ghForm(`${c.githubBaseUrl}/login/device/code`, { client_id: c.githubClientId }); } catch { gh = null; }
    if (!gh || !gh.device_code) return json(502, { status: 'error', code: 'github_unavailable' });
    const pollId = crypto.randomBytes(16).toString('base64url');
    const interval = gh.interval || 5;
    const label = String(body.label || '').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 60) || 'unknown device';
    this.kv.put('devauth:' + pollId, { deviceCode: gh.device_code, interval, exp: now + gh.expires_in * 1000, nextPollAt: now + interval * 1000, label, inFlightAt: 0 });
    return json(200, { status: 'started', poll_id: pollId, user_code: gh.user_code, verification_uri: gh.verification_uri, expires_in: gh.expires_in, interval });
  }

  async githubPoll(body) {
    const c = this.config;
    if (!c.githubClientId) return json(404, { status: 'error', code: 'github_disabled' });
    const pollId = String(body.poll_id || '');
    const key = 'devauth:' + pollId;
    const d = pollId ? this.kv.get(key) : undefined;
    const now = this.now();
    if (!d || d.exp < now) { if (d) this.kv.del(key); return json(200, { status: 'expired' }); }
    // Never call GitHub more often than it allows, and never twice concurrently (two polls must not create two devices).
    if (now < d.nextPollAt || (d.inFlightAt && now - d.inFlightAt < 30000)) return json(200, { status: 'pending', interval: d.interval });
    d.inFlightAt = now; this.kv.put(key, d);
    const stillPending = (interval) => { d.interval = interval; d.nextPollAt = this.now() + interval * 1000; d.inFlightAt = 0; this.kv.put(key, d); return json(200, { status: 'pending', interval }); };
    let gh;
    try {
      gh = await this.ghForm(`${c.githubBaseUrl}/login/oauth/access_token`, {
        client_id: c.githubClientId, device_code: d.deviceCode, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' });
    } catch { gh = null; }
    if (!gh) { d.inFlightAt = 0; this.kv.put(key, d); return json(502, { status: 'error', code: 'github_unavailable' }); }
    if (gh.error === 'authorization_pending') return stillPending(d.interval);
    if (gh.error === 'slow_down') return stillPending(gh.interval || d.interval + 5);
    if (gh.error === 'expired_token') { this.kv.del(key); return json(200, { status: 'expired' }); }
    if (gh.error === 'access_denied') { this.kv.del(key); return json(200, { status: 'denied' }); }
    if (!gh.access_token) { d.inFlightAt = 0; this.kv.put(key, d); return json(502, { status: 'error', code: 'github_unavailable' }); }

    // The GitHub token is used once, right here, to learn who the person is. It is never stored or logged.
    let who;
    try {
      const r = await this.fetch(`${c.githubApiUrl}/user`, {
        headers: { authorization: `Bearer ${gh.access_token}`, accept: 'application/vnd.github+json', 'user-agent': 'slopstream-relay', 'x-github-api-version': '2022-11-28' },
        signal: AbortSignal.timeout(10000),
      });
      who = r.ok ? await r.json() : null;
    } catch { who = null; }
    if (!who || typeof who.id !== 'number' || !who.login) { d.inFlightAt = 0; this.kv.put(key, d); return json(502, { status: 'error', code: 'github_unavailable' }); }

    const ghCreated = Number.isFinite(Date.parse(who.created_at)) ? Date.parse(who.created_at) : null;
    let name = this.kv.get('gh:' + who.id);
    if (!name) {
      name = String(who.login).toLowerCase();
      const users = this.kv.get('users') || {};
      if (!NAME_RE.test(name) || this.kv.get('account:' + name) || Object.hasOwn(users, name)) {
        this.kv.del(key);
        return json(200, { status: 'error', code: 'name_taken', message: 'that username is already used on this relay' });
      }
      this.kv.put('account:' + name, { name, ghId: who.id, ghLogin: who.login, createdAt: now, lastActiveAt: now, ghCreatedAt: ghCreated });
      this.kv.put('gh:' + who.id, name);
      this.bump('accounts');
    } else {
      // The relay username never changes after creation (links reference it), even if the person renames on GitHub.
      const acc = this.kv.get('account:' + name);
      if (acc) { acc.ghLogin = who.login; acc.lastActiveAt = now; if (ghCreated) acc.ghCreatedAt = ghCreated; this.kv.put('account:' + name, acc); }
    }
    const mine = this.kv.list('device:').filter(([, dv]) => dv.user === name);
    if (mine.length >= c.maxDevices) {
      mine.sort((a, b) => a[1].lastSeenAt - b[1].lastSeenAt);
      for (const [k] of mine.slice(0, mine.length - c.maxDevices + 1)) this.kv.del(k);
    }
    const token = 'sst_' + crypto.randomBytes(32).toString('base64url');
    const deviceId = crypto.randomUUID();
    this.kv.put('device:' + hashToken(token), { id: deviceId, user: name, label: d.label, createdAt: now, lastSeenAt: now });
    this.kv.del(key);
    this.bump('logins');
    this.audit({ ev: 'login', user: name, deviceId });
    return json(200, { status: 'ok', user: name, token, device_id: deviceId });
  }

  // ---- Browser confirmation: a token alone must not be able to make a chat reachable by someone new. ----
  // The two actions that do that (pair_accept, pair_decision ok) are parked until the person clicks Approve in
  // THEIR browser, signed in to GitHub as themselves. A shell can read a token; it can't produce that session or that click.
  confirmEnabled() {
    const c = this.config;
    if (c.confirmLinks === 'off') return false;
    if (c.confirmLinks === 'on') return true;
    return !!(c.githubClientId && c.githubClientSecret);
  }
  // Applies to GitHub accounts only. Legacy admin-token users have no second identity to confirm with.
  needsConfirm(user) { return this.confirmEnabled() && !!this.kv.get('account:' + user); }

  parkConfirm(conn, action) {
    const user = conn.meta.user;
    const now = this.now();
    const open = this.kv.list('confirm:').filter(([, cf]) => cf.user === user && cf.exp >= now);
    if (open.length >= CONFIRM_MAX_OPEN) return conn.send({ t: 'error', code: 'too_many_confirms', message: 'you have too many requests waiting for approval in your browser' });
    const acc = this.kv.get('account:' + user);
    const id = crypto.randomBytes(24).toString('base64url');
    this.kv.put('confirm:' + id, { id, user, ghId: acc.ghId, action, csrf: crypto.randomBytes(24).toString('base64url'), createdAt: now, exp: now + this.config.confirmTtlMs });
    this.audit({ ev: 'confirm_required', user, action: action.t });
    conn.send({ t: 'confirm_required', id, url: `${this.config.publicUrl}/c/${id}`, action: action.t === 'accept' ? 'accept' : action.t === 'delete_account' ? 'delete' : action.t === 'reset_keys' ? 'reset_keys' : 'approve', code: action.code ? displayCode(normCode(action.code)) : '', expiresInSec: this.config.confirmTtlMs / 1000 });
  }

  getConfirm(id) {
    const cf = id ? this.kv.get('confirm:' + id) : undefined;
    if (!cf) return undefined;
    if (cf.exp < this.now()) return undefined; // sweep() sends the expiry notice and deletes it
    return cf;
  }

  webSecret() {
    let k = this.kv.get('websecret');
    if (!k) { k = crypto.randomBytes(32).toString('base64url'); this.kv.put('websecret', k); }
    return k;
  }
  signSession(payload) {
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return `${body}.${crypto.createHmac('sha256', this.webSecret()).update(body).digest('base64url')}`;
  }
  readSession(cookieHeader) {
    const m = /(?:^|;\s*)ss_web=([A-Za-z0-9_.-]+)/.exec(cookieHeader || '');
    if (!m) return null;
    const [body, mac] = m[1].split('.');
    if (!body || !mac) return null;
    const want = crypto.createHmac('sha256', this.webSecret()).update(body).digest('base64url');
    if (mac.length !== want.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(want))) return null;
    try {
      const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
      return p && p.exp > this.now() ? p : null;
    } catch { return null; }
  }

  async confirmPageRoute(req) {
    let id = ''; try { id = decodeURIComponent(req.path.slice(3)); } catch { /* not a valid id */ }
    const cf = this.getConfirm(id);
    if (!cf) return html(404, gonePage({ what: 'request' }), STRICT);
    const sess = this.readSession((req.headers || {}).cookie);
    const mine = sess && sess.u === cf.user && sess.gh === cf.ghId;

    if (req.method === 'GET') {
      if (!mine) {
        const c = this.config;
        const state = crypto.randomBytes(24).toString('base64url');
        this.kv.put('oauth:' + state, { confirmId: id, exp: this.now() + 10 * 60 * 1000 });
        const q = new URLSearchParams({ client_id: c.githubClientId, redirect_uri: `${c.publicUrl}/v1/auth/github/callback`, state, allow_signup: 'false' });
        return { status: 302, headers: { location: `${c.githubBaseUrl}/login/oauth/authorize?${q}`, 'cache-control': 'no-store' }, body: '' };
      }
      const view = this.confirmView(cf);
      if (!view) return html(410, messagePage('Request no longer valid', 'That invite is gone or was already used. Nothing was changed.'), STRICT);
      return html(200, confirmPage({ ...view, id, csrf: cf.csrf }), STRICT);
    }

    // POST: needs the signed-in browser session AND the page's own csrf token. Anything else leaves the request pending.
    const forbidden = () => html(403, messagePage('Not allowed', 'This request could not be verified. Nothing was changed. Open the link from your terminal again.'), STRICT);
    // Firefox and Safari send `Origin: null` for a same-site form post when the page says referrer-policy no-referrer, so
    // "null" can't be refused. The real defences are the SameSite cookie and the secret csrf token below; this is an extra check.
    const h = req.headers || {};
    if (h.origin && h.origin !== 'null' && this.config.publicUrl && h.origin !== new URL(this.config.publicUrl).origin) return forbidden();
    if (h['sec-fetch-site'] === 'cross-site') return forbidden();
    if (!mine) return forbidden();
    const form = new URLSearchParams(req.body || '');
    const given = Buffer.from(String(form.get('csrf') || '')), want = Buffer.from(cf.csrf);
    if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) return forbidden();
    const decision = form.get('decision');
    if (decision !== 'approve' && decision !== 'deny') return forbidden();

    this.kv.del('confirm:' + id); // single use
    const a = cf.action;
    const toUser = (o) => { for (const c of this.adminConnsOf(cf.user)) c.send(o); };
    const dcode = a.code ? displayCode(normCode(a.code)) : '';
    if (a.t === 'reset_keys') {
      if (decision === 'deny') { this.audit({ ev: 'confirm_denied', user: cf.user, action: a.t }); toUser({ t: 'confirm_declined', id, code: '' }); return html(200, messagePage('Keys not changed', 'Your security keys were not changed. You can close this tab.'), STRICT); }
      this.audit({ ev: 'confirm_ok', user: cf.user, action: a.t });
      const r = this.storeKeys(cf.user, a.list, a.sig, true);
      if (r.code) return html(200, messagePage('Could not change keys', `${r.message}. Nothing was changed.`), STRICT);
      toUser({ t: 'keys_published', version: r.version });
      return html(200, messagePage('Keys changed', 'Your security keys were replaced. Everyone you are linked with will see a key-change warning. You can close this tab.'), STRICT);
    }
    if (a.t === 'delete_account') {
      if (decision === 'deny') { this.audit({ ev: 'confirm_denied', user: cf.user, action: a.t }); toUser({ t: 'confirm_declined', id, code: '' }); return html(200, messagePage('Not deleted', 'Your account was not deleted. You can close this tab.'), STRICT); }
      this.audit({ ev: 'confirm_ok', user: cf.user, action: a.t });
      toUser({ t: 'account_deleted' });
      this.eraseAccount(cf.user, 'confirmed');
      return html(200, messagePage('Account deleted', 'Everything the relay held about you is gone. You can close this tab.'), STRICT);
    }
    if (decision === 'deny') {
      this.audit({ ev: 'confirm_denied', user: cf.user, action: a.t });
      if (a.t === 'accept') toUser({ t: 'confirm_declined', id, code: dcode });
      else this.doDecision(cf.user, a.code, false, toUser);
      return html(200, messagePage('Denied', 'Nothing was linked. You can close this tab.'), STRICT);
    }
    this.audit({ ev: 'confirm_ok', user: cf.user, action: a.t });
    const r = a.t === 'accept' ? this.doAccept(cf.user, a.code, a.chat, toUser, a.proof || null) : this.doDecision(cf.user, a.code, true, toUser);
    if (r && r.code) return html(200, messagePage('Could not link', `${r.message}. Nothing was changed.`), STRICT);
    return html(200, messagePage('Done', 'You can close this tab and go back to your terminal.'), STRICT);
  }

  // What the confirm page shows, from the live invite (the state may have changed while the request was parked).
  confirmView(cf) {
    if (cf.action.t === 'delete_account') return { action: 'delete', other: null, theirChat: '', myChat: '' };
    if (cf.action.t === 'reset_keys') return { action: 'reset_keys', other: null, theirChat: '', myChat: '' };
    const inv = this.getInvite(cf.action.code);
    if (!inv) return null;
    if (cf.action.t === 'accept') {
      if (inv.requester || inv.user === cf.user) return null;
      return { action: 'accept', other: { user: inv.user, github: this.githubOf(inv.user) }, theirChat: inv.chat, myChat: cf.action.chat };
    }
    if (inv.user !== cf.user || !inv.requester) return null;
    return { action: 'approve', other: { user: inv.requester.user, github: this.githubOf(inv.requester.user) }, theirChat: inv.requester.chat, myChat: inv.chat };
  }

  // Off unless STATS_TOKEN is set. A wrong token counts against the same per-IP limiter as a wrong login.
  // Operator routes (suspend, unsuspend, reports). Off (404) unless ADMIN_TOKEN is set. Same constant-time compare and per-IP limiter as /v1/stats.
  adminRoute(req) {
    const want = this.config.adminToken;
    if (!want) return { status: 404, headers: { 'content-type': 'text/plain' }, body: 'not found' };
    const now = this.now(), ip = req.ip || '';
    const fails = (this.authFails.get(ip) || []).filter(t => now - t < AUTH_FAIL_WINDOW_MS);
    this.authFails.set(ip, fails);
    if (ip && fails.length >= AUTH_FAIL_MAX) return json(429, { status: 'error', code: 'rate_limited' });
    const given = /^Bearer (.+)$/.exec((req.headers || {}).authorization || '')?.[1] || '';
    const a = crypto.createHash('sha256').update(given).digest(), b = crypto.createHash('sha256').update(want).digest();
    if (!crypto.timingSafeEqual(a, b)) { fails.push(now); return json(401, { status: 'error', code: 'auth' }); }
    const { method, path } = req;
    if (method === 'GET' && path === '/v1/admin/reports') {
      const reports = this.kv.list('report:').map(([, r]) => r).sort((x, y) => y.at - x.at).slice(0, 200);
      return json(200, { reports });
    }
    if (method === 'GET' && path === '/v1/admin/accounts') {
      const lim = new URLSearchParams(req.query || '').get('limit');
      return json(200, accountsReport(this.kv, now, lim === null ? 500 : lim));
    }
    if (method === 'POST' && (path === '/v1/admin/suspend' || path === '/v1/admin/unsuspend')) {
      let body = {}; try { body = JSON.parse(req.body || '{}'); } catch { return json(400, { status: 'error', code: 'bad_json' }); }
      const user = String(body.user || '');
      if (!NAME_RE.test(user)) return json(400, { status: 'error', code: 'bad_target' });
      if (path.endsWith('/suspend')) this.suspend(user, body.reason || ''); else { this.kv.del('suspended:' + user); this.audit({ ev: 'unsuspended', user }); }
      return json(200, { status: 'ok' });
    }
    return { status: 404, headers: { 'content-type': 'text/plain' }, body: 'not found' };
  }

  statsRoute(req) {
    const want = this.config.statsToken;
    if (!want) return { status: 404, headers: { 'content-type': 'text/plain' }, body: 'not found' };
    const now = this.now();
    const ip = req.ip || '';
    const fails = (this.authFails.get(ip) || []).filter(t => now - t < AUTH_FAIL_WINDOW_MS);
    this.authFails.set(ip, fails);
    if (ip && fails.length >= AUTH_FAIL_MAX) return json(429, { status: 'error', code: 'rate_limited' });
    const given = /^Bearer (.+)$/.exec((req.headers || {}).authorization || '')?.[1] || '';
    const a = crypto.createHash('sha256').update(given).digest(), b = crypto.createHash('sha256').update(want).digest();
    if (!crypto.timingSafeEqual(a, b)) { fails.push(now); return json(401, { status: 'error', code: 'auth' }); }
    return json(200, statsReport(this.kv, now));
  }

  async githubCallback(req) {
    const c = this.config;
    const q = new URLSearchParams(req.query || '');
    const st = String(q.get('state') || '');
    const o = st ? this.kv.get('oauth:' + st) : undefined;
    if (o) this.kv.del('oauth:' + st); // single use
    if (!o || o.exp < this.now()) return html(400, messagePage('Link expired', 'Open the link from your terminal again.'), STRICT);
    const cf = this.getConfirm(o.confirmId);
    if (!cf) return html(404, gonePage({ what: 'request' }), STRICT);
    let who = null;
    try {
      const tok = await this.ghForm(`${c.githubBaseUrl}/login/oauth/access_token`, {
        client_id: c.githubClientId, client_secret: c.githubClientSecret, code: String(q.get('code') || ''), redirect_uri: `${c.publicUrl}/v1/auth/github/callback` });
      if (tok && tok.access_token) {
        // Used once, right here, to learn who is at the keyboard. Never stored or logged.
        const r = await this.fetch(`${c.githubApiUrl}/user`, {
          headers: { authorization: `Bearer ${tok.access_token}`, accept: 'application/vnd.github+json', 'user-agent': 'slopstream-relay', 'x-github-api-version': '2022-11-28' },
          signal: AbortSignal.timeout(10000),
        });
        who = r.ok ? await r.json() : null;
      }
    } catch { who = null; }
    if (!who || typeof who.id !== 'number') return html(502, messagePage('GitHub is not answering', 'Try again in a minute: open the link from your terminal again.'), STRICT);
    if (who.id !== cf.ghId) {
      this.audit({ ev: 'confirm_wrong_account', user: cf.user });
      const expected = this.githubOf(cf.user) || cf.user;
      return html(403, messagePage('Wrong GitHub account', `You're signed in to GitHub as @${who.login}, but this request is for @${expected}. Nothing was changed.`), STRICT);
    }
    const exp = this.now() + SESSION_MS;
    const cookie = [`ss_web=${this.signSession({ u: cf.user, gh: cf.ghId, exp })}`, 'HttpOnly', 'SameSite=Lax', 'Path=/', `Max-Age=${SESSION_MS / 1000}`, ...(c.publicUrl.startsWith('https:') ? ['Secure'] : [])].join('; ');
    return { status: 302, headers: { location: `/c/${o.confirmId}`, 'set-cookie': cookie, 'cache-control': 'no-store' }, body: '' };
  }

  bump(field, n = 1) {
    const k = 'stats:' + dayOf(this.now());
    const d = this.kv.get(k) || {};
    d[field] = (d[field] || 0) + n;
    this.kv.put(k, d);
  }
  markActive(linkId) {
    const k = 'stats:' + dayOf(this.now());
    const d = this.kv.get(k) || {};
    d.active = d.active || [];
    if (!d.active.includes(linkId)) { d.active.push(linkId); this.kv.put(k, d); }
  }

  // ---- helpers ----
  audit(o) {
    if (o.ev === 'msg' && !this.config.auditText) { const { text, ...rest } = o; o = rest; }
    this.kv.appendAudit({ ts: new Date(this.now()).toISOString(), ...o });
  }
  newCode() {
    let c = '';
    for (let i = 0; i < 10; i++) c += ALPHABET[crypto.randomInt(ALPHABET.length)];
    return c;
  }
  // Returns the invite, or undefined if missing or expired (expired ones are deleted on the spot).
  getInvite(code) {
    const c = normCode(code);
    const inv = c ? this.kv.get('invite:' + c) : undefined;
    if (!inv) return undefined;
    if (inv.exp < this.now()) { this.kv.del('invite:' + c); return undefined; }
    if (this.kv.get('suspended:' + inv.user)) return undefined; // a suspended person's invites stop working
    return inv;
  }
  userInvites(user) { return this.kv.list('invite:').map(([, v]) => v).filter(v => v.user === user && v.exp >= this.now()); }
  adminConnsOf(user) { return [...this.conns.values()].filter(c => c.meta.authed && c.meta.mode === 'admin' && c.meta.user === user); }
  githubOf(user) { return this.kv.get('account:' + user)?.ghLogin || null; }
  // `forUser` makes a directed invite (only that person can use it). D7: the relay never says whether that user exists.
  makeInvite(conn, chat, groupId, forUser = null) {
    const user = conn.meta.user;
    const { maxOpenInvites, inviteTtlMs, publicUrl } = this.config;
    const nl = this.newAccountLimits(user);
    const openCap = nl ? Math.min(nl.invites, maxOpenInvites) : maxOpenInvites;
    if (this.userInvites(user).length >= openCap) {
      if (nl && openCap === nl.invites) conn.send({ t: 'error', code: 'new_account_limit', message: `new accounts can have at most ${nl.invites} open invites until ${nl.until}` });
      else conn.send({ t: 'error', code: 'too_many_invites', message: `you already have ${maxOpenInvites} open invites; cancel some first` });
      return;
    }
    let dayKey = null;
    if (forUser) {
      dayKey = `dirinv:${user}:${new Date(this.now()).toISOString().slice(0, 10)}`;
      if (nl && (this.kv.get(dayKey) || 0) >= nl.directed) { conn.send({ t: 'error', code: 'new_account_limit', message: `new accounts can send at most ${nl.directed} invites to named people a day, until ${nl.until}` }); return; }
      if ((this.kv.get(dayKey) || 0) >= MAX_DIRECTED_PER_DAY) { conn.send({ t: 'error', code: 'too_many_directed', message: `you can send at most ${MAX_DIRECTED_PER_DAY} invites to named people per day` }); return; }
    }
    const code = this.newCode();
    const createdAt = this.now();
    const inv = { code, kind: groupId ? 'group' : 'pair', user, chat, groupId: groupId || null, createdAt, exp: createdAt + inviteTtlMs, requester: null, ...(forUser ? { forUser } : {}) };
    this.kv.put('invite:' + code, inv);
    if (dayKey) this.kv.put(dayKey, (this.kv.get(dayKey) || 0) + 1);
    this.bump('invites');
    const url = `${publicUrl}/j/${displayCode(code)}`;
    conn.send({ t: 'pair_code', code: displayCode(code), url, expiresInSec: inviteTtlMs / 1000 });
    // If the named person has a terminal open, they see it at once. Same reply to the sender either way.
    if (forUser) for (const c of [...this.conns.values()]) if (c.meta.authed && c.meta.mode === 'admin' && c.meta.user.toLowerCase() === forUser && !this.isBlocked(c.meta.user, user)) c.send(this.incomingOf(inv));
    return inv;
  }
  incomingOf(inv) {
    return { t: 'invite_for_you', code: displayCode(inv.code), url: `${this.config.publicUrl}/j/${displayCode(inv.code)}`, from: { user: inv.user, github: this.githubOf(inv.user) }, chat: inv.chat, expiresAt: inv.exp };
  }
  connOf(user, chat) { const id = this.online.get(key(user, chat)); return id ? this.conns.get(id) : undefined; }
  findLink(user, chat) { return this.links.find(l => l.members.some(m => m.user === user && m.chat === chat)); }
  saveLinks() { this.kv.put('links', this.links); }
  otherMembers(link, user, chat) {
    return link.members
      .filter(m => !(m.user === user && m.chat === chat))
      .map(m => {
        const w = this.connOf(m.user, m.chat);
        return { user: m.user, chat: m.chat, online: !!w, agent: w ? w.meta.agent : null, keyId: w ? w.meta.keyId || null : null, caps: w ? w.meta.caps || [] : [] };
      });
  }
  // Push each currently-online member of `link` a fresh list of everyone else in it (membership or presence changed).
  broadcastMembers(link) {
    for (const m of link.members) {
      const w = this.connOf(m.user, m.chat);
      if (w) w.send({ t: 'members', members: this.otherMembers(link, m.user, m.chat) });
    }
  }
  // One person's total across every link, so many links can't multiply the per-link allowance.
  userRateOk(user) {
    const now = this.now();
    const arr = (this.userRate.get(user) || []).filter(t => now - t < this.config.rateWindowMs);
    if (arr.length >= this.config.userRateMax) { this.userRate.set(user, arr); return false; }
    arr.push(now); this.userRate.set(user, arr); return true;
  }
  // Encrypted bytes per link per window. The budget is spent only when the message passes the other checks, so a refused one costs nothing.
  bytesOk(linkId, n) {
    const now = this.now();
    const arr = (this.rateBytes.get(linkId) || []).filter(([t]) => now - t < this.config.rateWindowMs);
    const used = arr.reduce((a, [, b]) => a + b, 0);
    this.rateBytes.set(linkId, arr);
    if (used + n > this.config.rateBytesMax) return false;
    arr.push([now, n]);
    return true;
  }
  rateOk(linkId) {
    const now = this.now();
    const arr = (this.rate.get(linkId) || []).filter(t => now - t < this.config.rateWindowMs);
    if (arr.length >= this.config.rateMax) { this.rate.set(linkId, arr); return false; }
    arr.push(now); this.rate.set(linkId, arr); return true;
  }

  // ---- protocol ----
  handleHello(conn, m) {
    const meta = conn.meta;
    const now = this.now();
    // Per-IP limiter on failed logins, checked before looking at the token at all.
    const ipFails = (this.authFails.get(meta.ip) || []).filter(t => now - t < AUTH_FAIL_WINDOW_MS);
    this.authFails.set(meta.ip, ipFails);
    if (meta.ip && ipFails.length >= AUTH_FAIL_MAX) return conn.close(4029, 'slow down');
    const user = String(m.user || '');
    const token = String(m.token || '');
    const given = hashToken(token);
    const fail = () => {
      ipFails.push(now);
      this.audit({ ev: 'auth_fail', user });
      conn.send({ t: 'error', code: 'auth', message: 'bad user or token' });
      return conn.close(4003, 'auth');
    };
    if (token.startsWith('sst_')) {
      // Per-device token (GitHub login). Only its hash is stored, so a leaked relay database is not a leaked login.
      const dev = this.kv.get('device:' + given);
      if (!dev || (user && user !== dev.user)) return fail();
      meta.user = dev.user; meta.deviceId = dev.id;
      const cv = /^\d+\.\d+\.\d+/.test(String(m.clientVersion || '')) && String(m.clientVersion).length <= 20 ? String(m.clientVersion) : '0.0.0';
      if (now - dev.lastSeenAt > 3600000 || dev.clientVersion !== cv) { // throttled: one write an hour per device, plus one per upgrade
        dev.lastSeenAt = now; dev.clientVersion = cv; this.kv.put('device:' + given, dev);
        const acc = this.kv.get('account:' + dev.user); if (acc) { acc.lastActiveAt = now; this.kv.put('account:' + dev.user, acc); }
      }
    } else {
      const users = this.kv.get('users') || {}; // legacy admin-created users; re-read on every hello so `admin add-user` works without a restart
      const stored = Object.hasOwn(users, user) ? users[user] : undefined;
      const ok = stored && stored.length === given.length &&
        crypto.timingSafeEqual(Buffer.from(stored), Buffer.from(given));
      if (!ok) return fail();
      meta.user = user;
    }
    if (this.kv.get('suspended:' + meta.user)) { this.audit({ ev: 'suspended_hello', user: meta.user }); conn.send({ t: 'error', code: 'suspended', message: 'this account is suspended' }); return conn.close(4011, 'suspended'); }
    meta.authed = true;
    // Which kind of agent is behind this session (claude, codex, console...). Informational only.
    meta.agent = /^[a-z0-9_-]{1,20}$/.test(String(m.agent || '')) ? String(m.agent) : 'unknown';
    meta.v = Number(m.v) || 1;
    // What this bridge can do beyond the basics, forwarded to the people it is linked with. Anything malformed is dropped whole.
    meta.caps = Array.isArray(m.caps) && m.caps.length <= 16 && m.caps.every(c => typeof c === 'string' && /^[a-z0-9]{1,12}$/.test(c)) ? [...new Set(m.caps)] : [];
    meta.keyId = /^[A-Za-z0-9_-]{16}$/.test(String(m.keyId || '')) ? String(m.keyId) : null;
    meta.clientVersion = /^\d+\.\d+\.\d+/.test(String(m.clientVersion || '')) && String(m.clientVersion).length <= 20 ? String(m.clientVersion) : '0.0.0';
    const minV = this.config.minClientVersion;
    if (minV && verLess(meta.clientVersion, minV)) {
      conn.send({ t: 'error', code: 'upgrade_required', message: `this relay needs slopstream ${minV} or newer`, minVersion: minV });
      return conn.close(4010, 'upgrade required');
    }
    const welcomeBase = { t: 'welcome', user: meta.user, protocol: PROTOCOL, maxPayloadBytes: this.config.maxPayloadBytes };

    if (!m.chat) { meta.mode = 'admin'; conn.saveMeta(); return conn.send({ ...welcomeBase, mode: 'admin' }); }

    const chat = String(m.chat);
    if (!NAME_RE.test(chat)) { conn.send({ t: 'error', code: 'bad_chat', message: 'invalid chat label' }); return conn.close(4004, 'bad chat'); }
    const link = this.findLink(user, chat);
    if (!link) { conn.send({ t: 'error', code: 'not_linked', message: `chat "${chat}" has no link; pair it with the slopstream CLI` }); return conn.close(4005, 'not linked'); }
    const k = key(user, chat);
    if (this.online.has(k)) {
      // A half-dead socket (laptop slept, wifi changed) can hold the slot for minutes. If the old one has been silent for
      // longer than any live client would be (heartbeat is 25 s), the new connection takes over.
      const old = this.conns.get(this.online.get(k));
      if (old && now - old.lastActivity() > ZOMBIE_MS) { old.close(4008, 'replaced'); this.onClose(old); }
      else { conn.send({ t: 'error', code: 'duplicate', message: 'this chat is already connected elsewhere' }); return conn.close(4006, 'duplicate'); }
    }
    meta.mode = 'session'; meta.chat = chat; meta.linkId = link.id;
    conn.saveMeta();
    this.online.set(k, meta.id);
    conn.send({ ...welcomeBase, mode: 'session', link: { id: link.id }, members: this.otherMembers(link, user, chat) });
    this.broadcastMembers(link); // tell everyone else in the group this chat just came online
    this.audit({ ev: 'online', user, chat, linkId: link.id, clientVersion: meta.clientVersion });
  }

  handle(conn, m) {
    if (conn.meta.mode === 'admin') return this.handleAdmin(conn, m);
    if (conn.meta.mode === 'session') return this.handleSession(conn, m);
  }

  // ---- abuse controls ----
  // A GitHub account is "new" for NEW_ACCOUNT_DAYS after it joined the relay, or while the GitHub account itself is younger than
  // GH_MIN_AGE_DAYS. New accounts get lower limits. Legacy (admin-token) users and accounts with an unknown GitHub age are never limited.
  newAccountLimits(user) {
    const acc = this.kv.get('account:' + user);
    if (!acc) return null;
    const now = this.now(), c = this.config;
    const ends = [];
    if (now - acc.createdAt < c.newAccountDays * 86400000) ends.push(acc.createdAt + c.newAccountDays * 86400000);
    if (acc.ghCreatedAt && now - acc.ghCreatedAt < c.ghMinAgeDays * 86400000) ends.push(acc.ghCreatedAt + c.ghMinAgeDays * 86400000);
    if (!ends.length) return null;
    return { invites: 3, directed: 3, links: 5, pending: 2, until: new Date(Math.max(...ends)).toISOString().slice(0, 10) };
  }
  blocksOf(user) { return this.kv.get('block:' + user) || []; }
  isBlocked(a, b) { return this.blocksOf(a).includes(String(b).toLowerCase()) || this.blocksOf(b).includes(String(a).toLowerCase()); }

  // Leave one chat's link: a two-person link dissolves for both; a group keeps going for the rest. Returns false if there was no such link.
  leaveLink(user, chat) {
    const link = this.findLink(user, chat);
    if (!link) return false;
    const remaining = link.members.filter(x => !(x.user === user && x.chat === chat));
    if (remaining.length < 2) {
      this.links = this.links.filter(l => l.id !== link.id); this.saveLinks();
      for (const side of link.members) {
        const w = this.connOf(side.user, side.chat);
        if (w) { w.send({ t: 'unlinked' }); w.close(4007, 'unlinked'); }
      }
      this.audit({ ev: 'unlinked', linkId: link.id, by: user });
    } else {
      link.members = remaining; this.saveLinks();
      const w = this.connOf(user, chat); // the leaver's own SESSION, if any (this admin connection is separate)
      if (w) { w.send({ t: 'unlinked' }); w.close(4007, 'unlinked'); }
      this.broadcastMembers(link);
      this.audit({ ev: 'left_group', linkId: link.id, by: user });
    }
    return true;
  }

  // Things that age out on a schedule (see relay/retention.js). Cheap, but it lists several prefixes, so at most once an hour.
  retentionSweep(now) {
    if (now - this.lastRetentionSweep < 3600000) return;
    this.lastRetentionSweep = now;
    const idle = this.config.deviceIdleDays * 86400000;
    for (const [k, d] of this.kv.list('device:')) if (now - d.lastSeenAt > idle) this.kv.del(k);
    for (const [k, r] of this.kv.list('report:')) if (now - r.at > REPORT_DAYS * 86400000) this.kv.del(k);
    const haveDevices = new Set(this.kv.list('device:').map(([, d]) => d.user));
    const inLinks = new Set(this.links.flatMap(l => l.members.map(m => m.user)));
    for (const [, acc] of this.kv.list('account:')) {
      const last = Math.max(acc.lastActiveAt || 0, acc.createdAt || 0);
      if (!haveDevices.has(acc.name) && !inLinks.has(acc.name) && now - last > ACCOUNT_IDLE_DAYS * 86400000) this.eraseAccount(acc.name, 'idle');
    }
  }

  // Removes everything the relay holds about one person. Their messages were never stored, and the audit log ages out by itself.
  eraseAccount(user, why) {
    const acc = this.kv.get('account:' + user);
    for (const link of [...this.links]) for (const mine of link.members.filter(x => x.user === user)) this.leaveLink(user, mine.chat);
    for (const [k, inv] of this.kv.list('invite:')) {
      if (inv.user === user) this.kv.del(k);
      else if (inv.requester && inv.requester.user === user) { inv.requester = null; this.kv.put(k, inv); } // a request that can no longer be approved
    }
    for (const prefix of ['device:', 'confirm:', 'devlink:']) for (const [k, v] of this.kv.list(prefix)) if (v.user === user) this.kv.del(k);
    for (const prefix of [`dirinv:${user}:`, `repcount:${user}:`]) for (const [k] of this.kv.list(prefix)) this.kv.del(k);
    for (const k of ['block:' + user, 'keys:' + user, 'account:' + user]) this.kv.del(k);
    if (acc && acc.ghId !== undefined) this.kv.del('gh:' + acc.ghId);
    const users = this.kv.get('users') || {};
    if (Object.hasOwn(users, user)) { delete users[user]; this.kv.put('users', users); }
    this.audit({ ev: 'account_deleted', user, why });
    for (const c of [...this.conns.values()]) if (c.meta.user === user) c.close(4012, 'account deleted');
  }

  suspend(user, reason = '') {
    this.kv.put('suspended:' + user, { at: this.now(), reason: String(reason).slice(0, 200) });
    this.audit({ ev: 'suspended', user });
    for (const c of [...this.conns.values()]) if (c.meta.user === user) { c.send({ t: 'error', code: 'suspended', message: 'this account is suspended' }); c.close(4011, 'suspended'); }
  }

  // null: not directed. false: invalid (or yourself). Otherwise the lower-cased username. Usernames are stored lower-case.
  targetOf(conn, m) {
    if (m.for === undefined || m.for === null || m.for === '') return null;
    const t = String(m.for).replace(/^@/, '').toLowerCase();
    if (!NAME_RE.test(t) || t === conn.meta.user.toLowerCase()) return false;
    return t;
  }

  // ---- pairing steps. Called from the socket (no confirmation needed) and from the browser (after Approve). ----
  // `send` is where replies go: the one connection that asked, or all of the person's admin connections.
  // Returns { inv } when allowed, or { code, message } when not.
  checkAccept(user, code, chat) {
    const { maxGroupSize } = this.config;
    const bad = (c, message) => ({ code: c, message });
    if (!NAME_RE.test(chat)) return bad('bad_chat', 'invalid chat label');
    // Brute-force limiter: codes are ~49 bits, but nobody gets unlimited guesses.
    const now = this.now();
    const fails = (this.acceptFails.get(user) || []).filter(t => now - t < ACCEPT_FAIL_WINDOW_MS);
    this.acceptFails.set(user, fails);
    if (fails.length >= ACCEPT_FAIL_MAX) return bad('too_many_attempts', 'too many wrong codes; try again in a few minutes');
    const inv = this.getInvite(code);
    if (!inv) { fails.push(now); return bad('bad_code', 'unknown or expired code'); }
    if (this.isBlocked(user, inv.user)) { fails.push(now); return bad('bad_code', 'unknown or expired code'); } // exactly like a code that doesn't exist
    if (inv.user === user) return bad('same_user', 'cannot pair with yourself');
    if (inv.forUser && inv.forUser !== user.toLowerCase()) { fails.push(now); return bad('not_for_you', 'this invite is for someone else'); }
    if (this.findLink(user, chat)) return bad('already_linked', `chat "${chat}" is already linked`);
    if (inv.requester) return bad('busy', 'code already in use');
    const pending = this.kv.list('invite:').filter(([, v]) => v.requester && v.requester.user === user && v.exp >= now).length;
    const nl = this.newAccountLimits(user);
    if (nl && pending >= nl.pending) return bad('new_account_limit', `new accounts can have at most ${nl.pending} requests waiting for approval, until ${nl.until}`);
    if (pending >= MAX_PENDING) return bad('too_many_pending', `you already have ${MAX_PENDING} requests waiting for approval`);
    if (inv.groupId) {
      const group = this.links.find(l => l.id === inv.groupId);
      if (!group) return bad('gone', 'that group no longer exists');
      if (group.members.length >= maxGroupSize) return bad('group_full', `this group already has the maximum of ${maxGroupSize} chats`);
      if (group.members.some(x => x.user === user)) return bad('already_in_group', 'you already have a chat in this group');
    }
    return { inv };
  }
  doAccept(user, code, chat, send, proof = null) {
    const r = this.checkAccept(user, code, chat);
    if (r.code) { send({ t: 'error', code: r.code, message: r.message }); return r; }
    const { inv } = r;
    inv.requester = { user, chat, at: this.now(), ...(proof ? { proof } : {}) };
    this.kv.put('invite:' + inv.code, inv);
    const msg = { t: 'pair_request', code: displayCode(inv.code), from: { user, chat, github: this.githubOf(user) }, toChat: inv.chat, ...(proof ? { proof } : {}) };
    for (const c of this.adminConnsOf(inv.user)) c.send(msg); // the inviter's human must approve
    send({ t: 'pair_waiting', code: displayCode(inv.code), message: `waiting for ${inv.user} to approve` });
    this.audit({ ev: 'pair_request', from: user, fromChat: chat, to: inv.user, toChat: inv.chat });
    return {};
  }
  checkDecision(user, code) {
    const inv = this.getInvite(code);
    if (!inv || inv.user !== user || !inv.requester) return { code: 'bad_code', message: 'no such pending request' };
    return { inv };
  }
  doDecision(user, code, ok, send) {
    const { maxGroupSize } = this.config;
    const r = this.checkDecision(user, code);
    if (r.code) { send({ t: 'error', code: r.code, message: r.message }); return r; }
    const { inv } = r;
    this.kv.del('invite:' + inv.code); // single use, even when denied
    const dcode = displayCode(inv.code);
    const req = inv.requester;
    const toBoth = (o) => { for (const c of [...this.adminConnsOf(inv.user), ...this.adminConnsOf(req.user)]) c.send(o); };
    if (!ok) { toBoth({ t: 'pair_denied', code: dcode }); this.audit({ ev: 'pair_denied', user: inv.user }); return {}; }
    const fail = (c, message) => { toBoth({ t: 'error', code: c, message }); return { code: c, message }; };

    const countLinks = (u) => this.links.filter(l => l.members.some(x => x.user === u)).length;
    const limited = inv.groupId ? [req.user] : [inv.user, req.user];
    if (limited.some(u => countLinks(u) >= this.config.maxLinks)) return fail('too_many_links', 'a user is at the maximum number of links');
    for (const u of limited) { const nl2 = this.newAccountLimits(u); if (nl2 && countLinks(u) >= nl2.links) return fail('new_account_limit', `new accounts can have at most ${nl2.links} links, until ${nl2.until}`); }
    let link;
    if (inv.groupId) {
      link = this.links.find(l => l.id === inv.groupId);
      if (!link) return fail('gone', 'that group no longer exists');
      if (link.members.length >= maxGroupSize) return fail('group_full', 'group is now full');
      link.members.push({ user: req.user, chat: req.chat });
    } else {
      link = { id: crypto.randomUUID(), members: [{ user: inv.user, chat: inv.chat }, { user: req.user, chat: req.chat }], createdAt: new Date(this.now()).toISOString() };
      this.links.push(link);
      this.bump('links');
    }
    this.saveLinks();
    this.audit({ ev: inv.groupId ? 'member_added' : 'paired', linkId: link.id, by: user, added: { user: req.user, chat: req.chat } });
    for (const c of this.adminConnsOf(inv.user)) c.send({ t: 'paired', code: dcode, link: { id: link.id }, members: this.otherMembers(link, inv.user, inv.chat) });
    for (const c of this.adminConnsOf(req.user)) c.send({ t: 'paired', code: dcode, link: { id: link.id }, members: this.otherMembers(link, req.user, req.chat) });
    this.broadcastMembers(link); // refresh anyone else already online in the group
    return {};
  }

  handleAdmin(conn, m) {
    const user = conn.meta.user;
    const { maxGroupSize } = this.config;
    const err = (code, message) => conn.send({ t: 'error', code, message });
    switch (m.t) {
      case 'pair_create': {
        const chat = String(m.chat || '');
        if (!NAME_RE.test(chat)) return err('bad_chat', 'invalid chat label');
        if (this.findLink(user, chat)) return err('already_linked', `chat "${chat}" is already linked`);
        const forUser = this.targetOf(conn, m);
        if (forUser === false) return err('bad_target', 'that is not a valid username');
        if (!this.makeInvite(conn, chat, null, forUser)) return;
        return this.audit({ ev: 'pair_create', user, chat, directed: !!forUser });
      }
      case 'invite_create': {
        // Add a NEW chat to a group that already has at least one link, up to maxGroupSize.
        const chat = String(m.chat || '');
        if (!NAME_RE.test(chat)) return err('bad_chat', 'invalid chat label');
        const link = this.findLink(user, chat);
        if (!link) return err('not_linked', `chat "${chat}" is not linked yet; use pair-create first`);
        if (link.members.length >= maxGroupSize) return err('group_full', `this group already has the maximum of ${maxGroupSize} chats`);
        const forUser = this.targetOf(conn, m);
        if (forUser === false) return err('bad_target', 'that is not a valid username');
        if (!this.makeInvite(conn, chat, link.id, forUser)) return;
        return this.audit({ ev: 'invite_create', user, chat, linkId: link.id, directed: !!forUser });
      }
      case 'pair_accept': {
        const chat = String(m.chat || '');
        if (this.needsConfirm(user)) {
          if (conn.meta.v < 3) return err('upgrade_required', 'update slopstream to link chats');
          // Every existing check runs first, so a bad code fails here exactly as before; only a request that would succeed is parked.
          const r = this.checkAccept(user, m.code, chat);
          if (r.code) return err(r.code, r.message);
          return this.parkConfirm(conn, { t: 'accept', code: r.inv.code, chat, proof: cleanProof(m.proof) });
        }
        this.doAccept(user, m.code, chat, (o) => conn.send(o), cleanProof(m.proof));
        return;
      }
      case 'pair_decision': {
        if (m.ok && this.needsConfirm(user)) {
          if (conn.meta.v < 3) return err('upgrade_required', 'update slopstream to link chats');
          const r = this.checkDecision(user, m.code);
          if (r.code) return err(r.code, r.message);
          return this.parkConfirm(conn, { t: 'approve', code: r.inv.code, ok: true });
        }
        this.doDecision(user, m.code, !!m.ok, (o) => conn.send(o));
        return;
      }
      case 'device_link_request': {
        // A new device (logged in, but without the identity key) asks an existing one to add it. The relay only carries the request
        // and, later, the encrypted identity key; the person compares 20 digits on both screens, so a swapped `pub` is visible.
        const pub = String(m.pub || ''), label = String(m.label || '');
        if (!isB64u(pub, 32) || label.length > 60 || /[\u0000-\u001f\u007f]/.test(label)) return err('bad_message', 'invalid device link request');
        const now = this.now();
        const mine = this.kv.list('devlink:').filter(([, d]) => d.user === user && d.exp >= now);
        if (mine.length >= 3) return err('too_many_pending', 'you already have 3 devices waiting to be linked');
        const id = crypto.randomBytes(12).toString('base64url');
        this.kv.put('devlink:' + id, { id, user, pub, label: label || 'new device', deviceId: conn.meta.deviceId || null, connId: conn.meta.id, exp: now + 10 * 60 * 1000 });
        this.audit({ ev: 'device_link_requested', user });
        conn.send({ t: 'device_link_waiting', id });
        for (const c of this.adminConnsOf(user)) if (c !== conn) c.send({ t: 'device_link_pending', id, pub, label: label || 'new device', relayDeviceId: conn.meta.deviceId || null });
        return;
      }
      case 'device_link_list': {
        const now = this.now();
        const pending = this.kv.list('devlink:').map(([, d]) => d).filter(d => d.user === user && d.exp >= now)
          .map(d => ({ id: d.id, pub: d.pub, label: d.label, relayDeviceId: d.deviceId, expiresAt: d.exp }));
        return conn.send({ t: 'device_links', pending });
      }
      case 'device_link_complete': {
        const d = this.kv.get('devlink:' + String(m.id || ''));
        if (!d || d.user !== user || d.exp < this.now()) return err('not_found', 'that device link request is gone');
        if (!isB64u(m.enc, 32) || typeof m.ct !== 'string' || !/^[A-Za-z0-9_-]{1,2048}$/.test(m.ct) || !/^[A-Za-z0-9_-]{16}$/.test(String(m.fromKey || ''))) return err('bad_message', 'invalid device link answer');
        this.kv.del('devlink:' + d.id);
        const target = this.conns.get(d.connId);
        this.audit({ ev: 'device_linked', user });
        if (target && target.meta.authed) target.send({ t: 'device_linked', id: d.id, enc: m.enc, ct: m.ct, fromKey: m.fromKey });
        return conn.send({ t: 'device_link_done', id: d.id, delivered: !!target });
      }
      case 'keys_publish': return this.keysPublish(conn, m);
      case 'keys_get': return this.keysGet(conn, m);
      case 'device_list': {
        const devices = this.kv.list('device:').map(([, d]) => d).filter(d => d.user === user)
          .map(d => ({ id: d.id, label: d.label, createdAt: d.createdAt, lastSeenAt: d.lastSeenAt, current: d.id === conn.meta.deviceId }));
        return conn.send({ t: 'devices', devices });
      }
      case 'device_revoke': {
        const id = String(m.id || '');
        const entry = this.kv.list('device:').find(([, d]) => d.user === user && d.id === id);
        if (!entry) return err('not_found', 'no such device');
        this.kv.del(entry[0]);
        for (const c of [...this.conns.values()]) {
          if (c.meta.deviceId === id) { c.send({ t: 'error', code: 'auth', message: 'device revoked' }); c.close(4003, 'revoked'); }
        }
        this.audit({ ev: 'device_revoked', user, deviceId: id });
        return conn.send({ t: 'device_revoked', id });
      }
      case 'list_requests': {
        const invites = this.userInvites(user).map(v => ({
          code: displayCode(v.code), kind: v.kind, chat: v.chat, expiresAt: v.exp,
          requester: v.requester ? { user: v.requester.user, chat: v.requester.chat, github: this.githubOf(v.requester.user), ...(v.requester.proof ? { proof: v.requester.proof } : {}) } : null,
        }));
        const incoming = this.kv.list('invite:').map(([, v]) => v)
          .filter(v => v.forUser === user.toLowerCase() && !v.requester && v.exp >= this.now() && !this.isBlocked(user, v.user))
          .map(v => { const { t, ...rest } = this.incomingOf(v); return rest; });
        return conn.send({ t: 'requests', invites, incoming });
      }
      case 'invite_cancel': {
        const inv = this.getInvite(m.code);
        if (!inv || inv.user !== user) return err('bad_code', 'no such invite');
        this.kv.del('invite:' + inv.code);
        return conn.send({ t: 'invite_cancelled', code: displayCode(inv.code) });
      }
      case 'list_links': {
        // Presence of a link's members is visible to the people on that link, and nobody else.
        const mine = this.links.filter(l => l.members.some(x => x.user === user))
          .map(l => ({ id: l.id, createdAt: l.createdAt, members: l.members.map(x => ({ ...x, online: this.online.has(key(x.user, x.chat)) })) }));
        return conn.send({ t: 'links', links: mine });
      }
      case 'account_delete': {
        if (this.needsConfirm(user)) {
          if (conn.meta.v < 3) return err('upgrade_required', 'update slopstream to delete your account');
          return this.parkConfirm(conn, { t: 'delete_account' });
        }
        for (const c of this.adminConnsOf(user)) c.send({ t: 'account_deleted' });
        return this.eraseAccount(user, 'requested');
      }
      case 'my_activity': {
        // Your own events from the audit log, so you can see what the relay knows about you. Projected to a fixed few fields:
        // never message text (even where the operator logs it), and never another person's device ids or labels.
        const days = Math.min(30, Math.max(1, Math.floor(Number(m.sinceDays) || 7)));
        const mine = (e) => [e.user, e.from, e.to, e.by].includes(user);
        const events = this.kv.readAudit(this.now() - days * 86400000, mine, 500).map(e => ({
          ts: e.ts, ev: e.ev, ...(e.linkId ? { linkId: e.linkId } : {}),
          ...((e.from === user ? e.to : e.from) ? { peer: e.from === user ? e.to : e.from } : (e.added?.user ? { peer: e.added.user } : {})),
          ...(e.status ? { status: e.status } : {}),
        }));
        return conn.send({ t: 'activity', events });
      }
      case 'block': {
        // Stops a person from reaching you or being reachable by you: shared links end, and their invites and requests look like nothing.
        // Blocking a name nobody uses succeeds just the same, so it can't be used to find out who is here.
        const target = String(m.user || '').replace(/^@/, '').toLowerCase();
        if (!NAME_RE.test(target) || target === user.toLowerCase()) return err('bad_target', 'that is not a valid username');
        const list = this.blocksOf(user);
        if (!list.includes(target)) { if (list.length >= 200) return err('too_many_blocks', 'you have blocked too many people'); list.push(target); this.kv.put('block:' + user, list); }
        for (const link of [...this.links]) {
          if (!link.members.some(x => x.user === user) || !link.members.some(x => x.user.toLowerCase() === target)) continue;
          for (const mine of link.members.filter(x => x.user === user)) this.leaveLink(user, mine.chat);
        }
        this.audit({ ev: 'block', user });
        return conn.send({ t: 'blocked', user: target });
      }
      case 'unblock': {
        const target = String(m.user || '').replace(/^@/, '').toLowerCase();
        const list = this.blocksOf(user).filter(x => x !== target);
        if (list.length) this.kv.put('block:' + user, list); else this.kv.del('block:' + user);
        return conn.send({ t: 'unblocked', user: target });
      }
      case 'list_blocks': return conn.send({ t: 'blocks', users: this.blocksOf(user) });
      case 'report': {
        const target = String(m.user || '').replace(/^@/, '').toLowerCase();
        if (!NAME_RE.test(target)) return err('bad_target', 'that is not a valid username');
        const day = new Date(this.now()).toISOString().slice(0, 10);
        const ck = `repcount:${user}:${day}`;
        const n = this.kv.get(ck) || 0;
        if (n >= MAX_REPORTS_PER_DAY) return err('too_many_reports', `you can file at most ${MAX_REPORTS_PER_DAY} reports a day`);
        this.kv.put(ck, n + 1);
        // A name nobody uses is accepted and dropped, so reporting can't be used to find out who is here. Never stores message content.
        const known = this.kv.get('gh:' + target) || this.kv.get('account:' + target) || Object.keys(this.kv.get('users') || {}).some(u => u.toLowerCase() === target);
        if (known) {
          const id = crypto.randomBytes(8).toString('hex');
          const reason = String(m.reason || '').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 500);
          const shared = this.links.filter(l => l.members.some(x => x.user === user) && l.members.some(x => x.user.toLowerCase() === target)).length;
          this.kv.put('report:' + id, { id, by: user, user: target, reason, at: this.now(), sharedLinks: shared });
          this.audit({ ev: 'report', by: user, user: target });
        }
        return conn.send({ t: 'reported' });
      }
      case 'unlink': {
        // Leaving a group: if fewer than 2 chats would remain, the whole link is dissolved for everyone.
        const chat = String(m.chat || '');
        if (!this.leaveLink(user, chat)) return err('not_linked', 'no such link');
        return conn.send({ t: 'unlinked_ok', chat });
      }
    }
  }

  // ---- key directory (protocol 5). The relay stores signed device lists and checks every one; it can't forge one. ----
  // Returns { version } or { code, message }. `confirmed` is true when the person approved an identity change in their browser.
  storeKeys(user, list, sig, confirmed = false) {
    const v = verifyDeviceList(list, sig, user, null);
    if (!v.ok) return { code: 'bad_signature', message: `the device list was refused (${v.reason})` };
    const cur = this.kv.get('keys:' + user);
    if (cur && list.version <= cur.list.version) return { code: 'stale_version', message: 'a newer device list is already published' };
    if (list.devices.length > this.config.maxDevices) return { code: 'too_many_devices', message: `at most ${this.config.maxDevices} devices` };
    if (cur && cur.list.ik !== list.ik && !confirmed) return { reset: true };
    this.kv.put('keys:' + user, { list, sig, updatedAt: this.now() });
    this.audit({ ev: cur && cur.list.ik !== list.ik ? 'keys_reset' : 'keys_published', user, version: list.version });
    return { version: list.version };
  }
  keysPublish(conn, m) {
    if (conn.meta.mode !== 'admin') return;
    const user = conn.meta.user;
    const r = this.storeKeys(user, m.list, m.sig);
    if (r.reset) {
      // E8: a new identity key replaces the old one only after the person approves it in their browser.
      if (this.needsConfirm(user)) return this.parkConfirm(conn, { t: 'reset_keys', list: m.list, sig: m.sig });
      const r2 = this.storeKeys(user, m.list, m.sig, true);
      return conn.send({ t: 'keys_published', version: r2.version });
    }
    if (r.code) return conn.send({ t: 'error', code: r.code, message: r.message });
    conn.send({ t: 'keys_published', version: r.version });
  }
  // May `me` read `user`'s device list? Yes for yourself, a person you share a link with, a person with a pending invite
  // relation to you, or whoever holds one of their open invite codes. Everyone else gets the same answer as "no keys".
  mayReadKeys(me, user, code) {
    if (me === user) return true;
    if (this.links.some(l => l.members.some(x => x.user === me) && l.members.some(x => x.user === user))) return true;
    const now = this.now();
    for (const [, inv] of this.kv.list('invite:')) {
      if (inv.exp < now) continue;
      if (inv.user === user && (inv.requester?.user === me || inv.forUser === me.toLowerCase())) return true;
      if (inv.user === me && inv.requester?.user === user) return true;
    }
    if (code) { const inv = this.getInvite(code); if (inv && inv.user === user) return true; }
    return false;
  }
  keysGet(conn, m) {
    const user = String(m.user || '');
    const none = () => conn.send({ t: 'keys', user, list: null });
    if (!NAME_RE.test(user) || this.isBlocked(conn.meta.user, user) || !this.mayReadKeys(conn.meta.user, user, m.code)) return none();
    const k = this.kv.get('keys:' + user);
    if (!k) return none();
    conn.send({ t: 'keys', user, list: k.list, sig: k.sig });
  }

  handleSession(conn, m) {
    const { user, chat } = conn.meta;
    if (m.t === 'keys_get') return this.keysGet(conn, m);
    if (m.t === 'receipt') {
      // Tells the ORIGINAL SENDER what happened to their message: the receiving HUMAN let it through ('accepted') or refused it
      // ('declined'), then where it went ('shown' in the chat, waiting in the 'inbox', or 'read' by the agent).
      // Fixed vocabulary only; never carries free text. `to` names the original sender (required once a group has >2 members).
      const rlink = this.findLink(user, chat);
      if (!rlink || !RECEIPT_STATUSES.includes(m.status)) return;
      const others = this.otherMembers(rlink, user, chat);
      const target = m.to ? others.find(o => o.user === String(m.to)) : (others.length === 1 ? others[0] : null);
      if (!target) return;
      const rw = this.connOf(target.user, target.chat);
      this.audit({ ev: 'receipt', linkId: rlink.id, from: user, to: target.user, id: String(m.id || '').slice(0, 64), status: m.status });
      // A 0.2.x bridge treats every status that is not 'accepted' as 'declined', so it only gets the two it knows.
      if (rw && (m.status === 'failed' ? rw.meta.v >= 5 : (rw.meta.v >= 3 || m.status === 'accepted' || m.status === 'declined'))) rw.send({ t: 'receipt', id: String(m.id || '').slice(0, 64), from: user, status: m.status });
      return;
    }
    if (m.t !== 'msg') return;
    const link = this.findLink(user, chat);
    const nack = (reason) => conn.send({ t: 'ack', id: m.id, delivered: false, reason });
    if (!link) return nack('not_linked');
    // An encrypted message carries `enc` and `ct` instead of `parts`. The relay can't read it, so it only checks the envelope.
    const encrypted = m.enc !== undefined || m.ct !== undefined;
    let text = '';
    if (encrypted) {
      const maxCt = conn.meta.v >= 6 ? Math.ceil(this.config.maxPayloadBytes * 4 / 3) + 8192 : this.config.maxText * 4 + 4096;
      if (!isB64u(m.enc, 32) || typeof m.ct !== 'string' || !m.ct || m.ct.length > maxCt || !/^[A-Za-z0-9_-]+$/.test(m.ct)
        || !/^[A-Za-z0-9_-]{16}$/.test(String(m.toKey || '')) || !Number.isSafeInteger(m.sentAt) || typeof m.id !== 'string' || !m.id || m.id.length > 64) return nack('bad_message');
    } else {
      if (this.config.requireE2E) return nack('encryption_required');
      text = m.parts && m.parts[0] && m.parts[0].kind === 'text' ? String(m.parts[0].text) : '';
      if (!text) return nack('empty_or_non_text');
      if (text.length > this.config.maxText) return nack(`too_long (max ${this.config.maxText} chars)`);
    }
    if (!this.rateOk(link.id)) { this.audit({ ev: 'rate_limited', user, linkId: link.id }); return nack('rate_limited'); }
    if (!this.userRateOk(user)) { this.audit({ ev: 'rate_limited_user', user }); return nack('rate_limited_user'); }
    if (encrypted && !this.bytesOk(link.id, m.ct.length)) { this.audit({ ev: 'rate_limited_bytes', user, linkId: link.id }); return nack('rate_limited_bytes'); }

    const others = this.otherMembers(link, user, chat);
    let target;
    if (m.to) target = others.find(o => o.user === String(m.to));
    else if (others.length === 1) target = others[0];
    if (!target) return nack(others.length > 1 ? 'ambiguous_target' : 'unknown_recipient');

    const pw = this.connOf(target.user, target.chat);
    if (!pw) { this.bump('undelivered'); this.audit({ ev: 'undelivered_offline', from: user, to: target.user, linkId: link.id }); return nack('peer_offline'); }
    if (encrypted) {
      // Delivered only to the device key the sender encrypted for. If the peer's session now runs on another device, say so (and
      // hand over the fresh member list), so the sender can look up the new key and try again.
      if (m.ct.length > this.config.maxText * 4 + 4096 && pw.meta.v < 6) return nack('peer_too_old'); // a bigger frame than a v5 bridge accepts
      if (pw.meta.v < 5 || pw.meta.keyId !== m.toKey) return conn.send({ t: 'ack', id: m.id, delivered: false, reason: 'device_changed', members: this.otherMembers(link, user, chat) });
      pw.send({ t: 'msg', id: m.id, from: user, fromChat: chat, fromKey: conn.meta.keyId, fromAgent: conn.meta.agent, contextId: String(m.contextId || m.id), sentAt: m.sentAt, toKey: m.toKey, enc: m.enc, ct: m.ct });
      this.audit({ ev: 'msg', linkId: link.id, from: user, to: target.user, id: m.id, encrypted: true, bytes: m.ct.length });
    } else {
      const out = { t: 'msg', id: m.id, from: user, fromChat: chat, fromAgent: conn.meta.agent, contextId: String(m.contextId || m.id), parts: [{ kind: 'text', text }] };
      const meta = validMeta(m.meta);
      if (meta && pw.meta.v >= 4) out.meta = meta; // older bridges never see it
      pw.send(out);
      this.audit({ ev: 'msg', linkId: link.id, from: user, to: target.user, id: m.id, contextId: out.contextId, text, ...(meta ? { label: meta.label } : {}) });
    }
    conn.send({ t: 'ack', id: m.id, delivered: true, to: target.user });
    this.bump('msgs'); this.markActive(link.id);
    // Activation: a GitHub account's first delivered message, sent within 24 h of signing up.
    const acc = this.kv.get('account:' + user);
    if (acc && !acc.firstMsgAt) {
      acc.firstMsgAt = this.now(); this.kv.put('account:' + user, acc);
      if (acc.firstMsgAt - acc.createdAt <= 86400000) this.bump('activated');
    }
  }
}
