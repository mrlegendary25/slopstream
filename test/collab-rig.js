// A small rig for the Phase 4a tests: a real relay, two users linked and holding encryption keys, and sessions (bridge/session.js) with a scripted pop-up.
// Every test file that uses it sets SLOPSTREAM_KEYCHAIN=off and SLOPSTREAM_HOME before importing this.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { waitFor } from './helpers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export { ROOT };

// evil: host the relay in this process (test/evil-relay.js) so a test can rewrite what it says, e.g. make it claim to be protocol 5.
export async function makeRig({ port, tmpPrefix = 'ss-collab-', relayEnv = {}, evil = false }) {
  const TMP = fs.mkdtempSync(path.join(os.tmpdir(), tmpPrefix));
  process.env.SLOPSTREAM_HOME = path.join(TMP, 'home');
  const { saveConfig } = await import('../bridge/config.js');
  const { pairBoth } = await import('../bridge/net.js');
  const { createSession } = await import('../bridge/session.js');
  const { provision } = await import('./keys-helper.js');
  const dataDir = path.join(TMP, 'relay-data');
  let relay = null, hosted = null, core = null;
  if (evil) {
    const { makeRelay, hostRelay } = await import('./evil-relay.js');
    const r = makeRelay({ users: ['ann', 'bob'], env: relayEnv });
    core = r.core; hosted = await hostRelay(core, port);
    relay = { kill() { hosted.close(); }, once(ev, fn) { if (ev === 'exit') setTimeout(fn, 50); } };
  } else {
    relay = spawn('node', [path.join(ROOT, 'relay/server.js')], { env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, RATE_MAX: '500', USER_RATE_MAX: '500', IP_CONN_MAX: '1000', ...relayEnv }, stdio: ['ignore', 'pipe', 'inherit'] });
    process.on('exit', () => { try { relay.kill('SIGKILL'); } catch { /* gone */ } }); // a crashed test must not leave its relay on the port
    await waitFor(() => new Promise((res) => relay.stdout.once('data', () => res(true))));
  }
  const url = `ws://127.0.0.1:${port}`;
  const tok = {};
  for (const n of ['ann', 'bob']) tok[n] = evil ? 'tok-' + n : /token: (\S+)/.exec(spawnSync('node', [path.join(ROOT, 'relay/admin.js'), 'add-user', n], { env: { ...process.env, DATA_DIR: dataDir }, encoding: 'utf8' }).stdout)[1];
  const cfg = { ann: { relay: url, user: 'ann', token: tok.ann }, bob: { relay: url, user: 'bob', token: tok.bob } };
  const home = { ann: path.join(TMP, 'home-ann'), bob: path.join(TMP, 'home-bob') }; // each person has their own data folder, as on two machines
  saveConfig(cfg.ann, home.ann); saveConfig(cfg.bob, home.bob);
  await pairBoth(cfg.ann, 'chatA', cfg.bob, 'chatB');
  await provision(cfg.ann, home.ann); await provision(cfg.bob, home.bob);

  // A pop-up that is a script: it logs what it was asked and answers from a control file. answers: { kind: true|false }, default approve.
  const gate = (name) => {
    const ctl = path.join(TMP, `${name}.ctl.json`), log = path.join(TMP, `${name}.log`), js = path.join(TMP, `${name}.gate.js`);
    fs.writeFileSync(ctl, JSON.stringify({ default: true, kinds: {} }));
    fs.writeFileSync(js, `const fs=require('fs');let d='';process.stdin.on('data',c=>d+=c);process.stdin.on('end',()=>{const r=JSON.parse(d);fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(r)+'\\n');const c=JSON.parse(fs.readFileSync(${JSON.stringify(ctl)},'utf8'));const a=r.kind in c.kinds?c.kinds[r.kind]:c.default;process.exit(a?0:1);});`);
    return {
      cmd: `"${process.execPath}" "${js}"`,
      asked: () => { try { return fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map(JSON.parse); } catch { return []; } },
      answer: (kinds, def = true) => fs.writeFileSync(ctl, JSON.stringify({ default: def, kinds })),
    };
  };
  const sessions = [];
  // deliver: what the "agent" receives. Returns the session plus the items it was shown.
  const session = (who, { folder, gateObj, gateMode = 'off', shownVia = 'shown', env = {} } = {}) => {
    const chat = who === 'ann' ? 'chatA' : 'chatB';
    const cwd = folder || path.join(TMP, `proj-${who}`);
    fs.mkdirSync(cwd, { recursive: true });
    const items = [];
    const s = createSession({ home: home[who], cfg: cfg[who], chat, agentId: 'generic', gateMode, cwd, env: { ...process.env, ...(gateObj ? { SLOPSTREAM_GATE_CMD: gateObj.cmd } : {}), ...env }, deliver: async (i) => { items.push(i); return shownVia; } });
    s.items = items; s.cwd = cwd; s.chatName = chat;
    sessions.push(s);
    return s;
  };
  const stop = async () => {
    for (const s of sessions) { try { s.stop(); } catch { /* stopped */ } }
    const exited = new Promise((r) => relay.once('exit', r));
    relay.kill('SIGTERM'); await exited;
    fs.rmSync(TMP, { recursive: true, force: true });
  };
  const online = (a, b) => waitFor(() => a.state.connected && b.state.connected && a.state.peers[0]?.online && b.state.peers[0]?.online && a.state.peers[0].keyId && b.state.peers[0].keyId, 15000);
  return { TMP, home, cfg, url, relay, core, gate, session, stop, online };
}
