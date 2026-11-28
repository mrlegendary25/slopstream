// A relay we can make lie, and a raw device that talks to it. Used by test/encrypted.js (T14 and T16).
//   EvilRelayCore   a normal RelayCore that records every frame it delivers and lets a test rewrite, drop or add frames per recipient.
//   RawSession      a hand-driven client: it connects as a user's chat with a device key we hold, so a test can send any frame it likes.
import http from 'node:http';
import crypto from 'node:crypto';
import WebSocket, { WebSocketServer } from 'ws';
import { RelayCore, configFromEnv } from '../relay/core.js';
import { MemKV } from '../relay/kv-mem.js';
import { headerOf, encryptMessage } from '../bridge/crypto/envelope.js';

export const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

export class EvilRelayCore extends RelayCore {
  constructor(opts) { super(opts); this.captured = []; this.tamper = null; }
  // Every frame the relay sends to anyone passes through here. `tamper(conn, frame)` may return a frame, an array of frames, or null to drop.
  openConn(conn, o) {
    const orig = conn.send.bind(conn);
    conn.send = (f) => {
      if (f && f.t === 'msg') this.captured.push({ to: `${conn.meta.user}/${conn.meta.chat}`, frame: JSON.parse(JSON.stringify(f)) });
      const r = this.tamper ? this.tamper(conn, f) : f;
      for (const x of r == null ? [] : Array.isArray(r) ? r : [r]) orig(x);
    };
    super.openConn(conn, o);
  }
}

export function makeRelay({ users, env = {} }) {
  const kv = new MemKV({ users: Object.fromEntries(users.map((u) => [u, sha('tok-' + u)])) });
  const core = new EvilRelayCore({ kv, config: configFromEnv({ RATE_MAX: '1000', USER_RATE_MAX: '1000', IP_CONN_MAX: '1000', ...env }) });
  return { kv, core, token: (u) => 'tok-' + u };
}

export async function hostRelay(core, port) {
  const server = http.createServer((req, res) => { res.writeHead(404); res.end(); });
  const wss = new WebSocketServer({ server, maxPayload: 64 * 1024 });
  wss.on('connection', (ws, req) => {
    const conn = { meta: {}, saveMeta() {}, send(o) { if (ws.readyState === 1) ws.send(JSON.stringify(o)); }, close(c, r) { try { ws.close(c, r); } catch { /* closing */ } }, lastActivity: () => Date.now() };
    ws.on('message', (raw) => core.onMessage(conn, raw.toString()));
    ws.on('close', () => core.onClose(conn));
    core.openConn(conn, { ip: req.socket.remoteAddress });
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  return { close: () => { for (const c of wss.clients) c.terminate(); server.close(); } };
}

export class RawSession {
  constructor({ relay, user, token, chat, keyId, v = 5 }) { Object.assign(this, { relay, user, token, chat, keyId, v }); this.frames = []; }
  async open() {
    this.ws = new WebSocket(this.relay);
    this.ws.on('message', (raw) => this.frames.push(JSON.parse(raw.toString())));
    await new Promise((res, rej) => { this.ws.once('open', res); this.ws.once('error', rej); });
    this.ws.send(JSON.stringify({ t: 'hello', v: this.v, clientVersion: '9.9.9', user: this.user, token: this.token, chat: this.chat, agent: 'raw', ...(this.keyId ? { keyId: this.keyId } : {}) }));
    this.welcome = await this.wait((f) => f.t === 'welcome' || f.t === 'error');
    if (this.welcome.t === 'error') throw new Error(this.welcome.code);
    return this;
  }
  send(o) { this.ws.send(JSON.stringify(o)); }
  async wait(pred, ms = 5000) { const t = Date.now(); while (Date.now() - t < ms) { const f = this.frames.find(pred); if (f) return f; await new Promise((r) => setTimeout(r, 25)); } return null; }
  close() { try { this.ws.close(); } catch { /* closing */ } }
}

// An honest encrypted frame, made by a device we hold the key of. Every field can be overridden to build a lie.
export function frameFrom({ devPriv, user, chat, keyId, linkId, to, toChat, toKey, toPub, id = crypto.randomUUID(), contextId, sentAt = Date.now(), text, meta = { hop: 0, label: 'agent' } }) {
  const header = headerOf({ id, linkId, contextId: contextId || id, sentAt, from: { user, chat, keyId }, to: { user: to, chat: toChat, keyId: toKey } });
  const { enc, ct } = encryptMessage({ skS: devPriv, pkR: toPub, header, text, meta });
  return { t: 'msg', id, to, toKey, contextId: contextId || id, sentAt, enc, ct };
}
