// One bridge per chat, even when an app starts several copies of the same MCP server.
//
// Claude Desktop starts every MCP server twice. The relay allows one connection per chat, so one copy connects and holds the inbox while the other, the one
// the chat may be talking to, is refused and sees an empty inbox. For an adapter that declares `multiSpawn`, the first copy becomes the LEADER: it owns the
// relay session and listens on a local socket. Every later copy is a FOLLOWER: it forwards each tool call to the leader and returns the answer. If the leader
// goes away, a follower takes over.
//
// The socket is reachable only by this user: a unix socket (mode 0600) in the OS temp folder, or a named pipe on Windows, and the leader also demands a random
// token that lives in the slopstream home folder (owner-only). Every safety check (the pop-up, the secret scan, the turn limit) still runs in the leader.
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

export const CALL_TIMEOUT_MS = 200000; // a pop-up can stay open for 120 s

const short = (home, chat) => crypto.createHash('sha256').update(path.resolve(home) + '\0' + chat).digest('hex').slice(0, 16);
export function endpoint(home, chat) {
  const id = short(home, chat);
  const sock = process.platform === 'win32' ? `\\\\.\\pipe\\slopstream-${id}` : path.join(os.tmpdir(), `slopstream-${typeof process.getuid === 'function' ? process.getuid() : 'u'}-${id}.sock`);
  return { sock, tokenFile: path.join(home, `leader-${id}.token`) };
}

// Newline-delimited JSON over a socket.
function lines(socket, onLine) {
  let buf = '';
  socket.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (l) { try { onLine(JSON.parse(l)); } catch { /* ignore a bad line */ } } } });
}

// Starts listening. Resolves a { close() } handle, or null if another leader already owns the endpoint.
export function serveLeader({ home, chat, handle }) {
  const { sock, tokenFile } = endpoint(home, chat);
  const token = crypto.randomBytes(24).toString('base64url');
  return new Promise((resolve) => {
    const server = net.createServer((c) => {
      let authed = false;
      c.on('error', () => {});
      lines(c, async (m) => {
        if (!authed) {
          if (m.hello === token) { authed = true; c.write(JSON.stringify({ ok: true }) + '\n'); } else c.destroy();
          return;
        }
        let out;
        try { out = await handle(String(m.tool), m.args || {}); } catch (e) { out = { text: `error: ${e.message}`, isError: true }; }
        try { c.write(JSON.stringify({ id: m.id, text: out.text, isError: !!out.isError }) + '\n'); } catch { /* the follower went away */ }
      });
    });
    const listen = (retry) => {
      server.once('error', (e) => {
        if (e.code === 'EADDRINUSE' && process.platform !== 'win32' && retry) { // a socket file with nobody behind it is stale: remove it and try once more
          const probe = net.connect(sock); probe.once('error', () => { try { fs.unlinkSync(sock); } catch { /* gone */ } listen(false); }); probe.once('connect', () => { probe.destroy(); resolve(null); });
        } else resolve(null);
      });
      server.listen(sock, () => {
        try { if (process.platform !== 'win32') fs.chmodSync(sock, 0o600); } catch { /* best effort */ }
        try { fs.mkdirSync(home, { recursive: true, mode: 0o700 }); fs.writeFileSync(tokenFile, token, { mode: 0o600 }); } catch { /* followers will not find a token and become leaders themselves */ }
        resolve({ close() { try { server.close(); } catch { /* closed */ } try { fs.unlinkSync(tokenFile); } catch { /* gone */ } if (process.platform !== 'win32') { try { fs.unlinkSync(sock); } catch { /* gone */ } } } });
      });
    };
    listen(true);
  });
}

// Connects to a running leader. Resolves { call(tool, args), onClose(fn), close() }, or null if there is none.
export function connectLeader({ home, chat }) {
  const { sock, tokenFile } = endpoint(home, chat);
  let token; try { token = fs.readFileSync(tokenFile, 'utf8').trim(); } catch { return Promise.resolve(null); }
  return new Promise((resolve) => {
    const c = net.connect(sock);
    const pending = new Map(); let seq = 0, closed = false; const closers = [];
    const fail = () => { resolve(null); try { c.destroy(); } catch { /* gone */ } };
    const t = setTimeout(fail, 3000);
    c.once('error', () => { clearTimeout(t); resolve(null); });
    c.once('connect', () => c.write(JSON.stringify({ hello: token }) + '\n'));
    let ready = false;
    lines(c, (m) => {
      if (!ready) { if (m.ok) { ready = true; clearTimeout(t); resolve(client); } return; }
      const p = pending.get(m.id); if (p) { pending.delete(m.id); clearTimeout(p.t); p.resolve({ text: m.text, isError: !!m.isError }); }
    });
    c.on('close', () => { closed = true; for (const [, p] of pending) { clearTimeout(p.t); p.resolve({ text: 'The slopstream bridge for this chat went away. Try again in a moment.', isError: true, gone: true }); } pending.clear(); for (const f of closers) f(); });
    const client = {
      call(tool, args) {
        if (closed) return Promise.resolve({ text: 'The slopstream bridge for this chat went away. Try again in a moment.', isError: true, gone: true });
        return new Promise((res) => { const id = ++seq; const timer = setTimeout(() => { pending.delete(id); res({ text: 'The slopstream bridge did not answer in time.', isError: true }); }, CALL_TIMEOUT_MS); pending.set(id, { resolve: res, t: timer }); c.write(JSON.stringify({ id, tool, args }) + '\n'); });
      },
      onClose(fn) { closers.push(fn); if (closed) fn(); },
      close() { try { c.destroy(); } catch { /* gone */ } },
    };
  });
}
