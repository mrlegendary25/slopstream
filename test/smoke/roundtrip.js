// Opt-in smoke test with a REAL agent and a real model: one message in, one message out, through a local relay. It costs money (or free-tier quota), so it never runs in
// `npm test`; it is started by hand or by the agent-smoke workflow. An agent whose key is missing is skipped, not failed.
//   node test/smoke/roundtrip.js --agent opencode|claude|cursor
// What it proves, per agent: the server starts, an incoming message passes the pop-up gate and reaches the agent's inbox tool, and a reply typed by the agent passes the gate and
// reaches the other side. (Claude Code gets its inbound by push, which a headless run can't show, so for Claude only the outgoing half is checked.)
// Cost: a handful of short model turns per agent (see test/smoke/README.md).
process.env.SLOPSTREAM_KEYCHAIN = 'off';
process.env.SLOPSTREAM_NO_MODE_NOTES = '1';
process.env.SLOPSTREAM_NOTIFY = 'off';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const agent = args[args.indexOf('--agent') + 1];
const SPEC = {
  opencode: { need: null, bin: 'opencode', cfg: (d) => ({ file: path.join(d, 'opencode.json'), env: (j) => j.mcp.servers.slopstream.environment }) },
  claude: { need: 'ANTHROPIC_API_KEY', bin: 'claude', cfg: (d) => ({ file: path.join(d, '.mcp.json'), env: (j) => j.mcpServers.slopstream.env }) },
  cursor: { need: 'CURSOR_API_KEY', bin: process.env.SLOPSTREAM_CURSOR_BIN || 'cursor-agent', cfg: (d) => ({ file: path.join(d, '.cursor', 'mcp.json'), env: (j) => j.mcpServers.slopstream.env }) },
};
const spec = SPEC[agent];
if (!spec) { console.error('usage: roundtrip.js --agent opencode|claude|cursor'); process.exit(2); }
if (spec.need && !process.env[spec.need]) { console.log(`SKIPPED ${agent}: ${spec.need} is not set`); process.exit(0); }
if (spawnSync(spec.bin, ['--version'], { encoding: 'utf8' }).status !== 0) { console.log(`SKIPPED ${agent}: ${spec.bin} is not installed`); process.exit(0); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 10000) { const t = Date.now(); while (Date.now() - t < ms) { const v = await fn(); if (v) return v; await sleep(80); } return null; }
let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${agent}: ${name}${cond ? '' : '  ' + extra}`); };

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), `ss-smoke-${agent}-`));
const homeM = path.join(TMP, 'home-me'), homeP = path.join(TMP, 'home-peer'), folder = path.join(TMP, 'folder'); fs.mkdirSync(folder);
process.env.SLOPSTREAM_HOME = homeP;
const { saveConfig } = await import('../../bridge/config.js');
const { pairBoth } = await import('../../bridge/net.js');
const { createSession } = await import('../../bridge/session.js');
const PORT = 18860 + Math.floor(Math.random() * 100);
const dataDir = path.join(TMP, 'relay-data');
const relay = spawn('node', [path.join(ROOT, 'relay/server.js')], { env: { ...process.env, PORT, DATA_DIR: dataDir, AUDIT_TEXT: '0' }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((r) => relay.stdout.once('data', r));
const tok = {}; for (const n of ['me', 'peer']) tok[n] = /token: (\S+)/.exec(spawnSync('node', [path.join(ROOT, 'relay/admin.js'), 'add-user', n], { env: { ...process.env, DATA_DIR: dataDir }, encoding: 'utf8' }).stdout)[1];
const url = `ws://127.0.0.1:${PORT}`;
const cfgM = { relay: url, user: 'me', token: tok.me }, cfgP = { relay: url, user: 'peer', token: tok.peer };
saveConfig(cfgM, homeM); saveConfig(cfgP, homeP);
await pairBoth(cfgM, 'smoke', cfgP, 'psmoke');
const arrived = [];
const peer = createSession({ cfg: cfgP, chat: 'psmoke', agentId: 'generic', gateMode: 'off', deliver: async (i) => { arrived.push(i.body); return 'shown'; } });
peer.start();

// A scripted approver that says yes and records every question, passed through the server's own settings (apps do not hand their environment on).
const gateLog = path.join(TMP, 'gate.log'), gate = path.join(TMP, 'gate.js');
fs.writeFileSync(gate, `const fs=require('fs');let s='';process.stdin.on('data',d=>s+=d);process.stdin.on('end',()=>{let k='?';try{k=JSON.parse(s).kind}catch{}fs.appendFileSync(${JSON.stringify(gateLog)},k+'\\n');process.exit(0)});\n`);
const init = spawnSync('node', [path.join(ROOT, 'bridge/cli.js'), 'init', 'smoke', '--agent', agent], { cwd: folder, env: { ...process.env, SLOPSTREAM_HOME: homeM, SLOPSTREAM_ALLOW_NONINTERACTIVE: '1', SLOPSTREAM_NO_UPDATE_CHECK: '1' }, encoding: 'utf8' });
check('init wrote the agent config', init.status === 0, init.stdout + init.stderr);
const { file, env: pick } = spec.cfg(folder);
const j = JSON.parse(fs.readFileSync(file, 'utf8')); Object.assign(pick(j), { SLOPSTREAM_GATE_CMD: `"${process.execPath}" "${gate}"`, SLOPSTREAM_NOTIFY: 'off' });
fs.writeFileSync(file, JSON.stringify(j, null, 2));

// OpenCode's free models each have a usage limit, so take the first one that still answers a one-word ping.
let freeModel = null;
function pickFreeModel() {
  if (process.env.OPENCODE_SMOKE_MODEL) return process.env.OPENCODE_SMOKE_MODEL;
  const models = spawnSync('opencode', ['models', '--standalone'], { encoding: 'utf8' }).stdout.split('\n').map((m) => m.trim()).filter((m) => /-free$/.test(m)); // --standalone: a private server, so a background service already on this machine cannot get in the way
  for (const m of models) {
    const r = spawnSync('opencode', ['run', '--standalone', '-m', m, 'Reply with the single word: ok'], { encoding: 'utf8', timeout: 90000 });
    if (r.status === 0 && !/limit reached|Error/i.test(`${r.stdout}${r.stderr}`)) return m;
  }
  return null;
}
const runAgent = (prompt, ms = 300000) => {
  if (agent === 'opencode') {
    freeModel = freeModel || pickFreeModel();
    if (!freeModel) return { stdout: '', stderr: 'no free OpenCode model with quota left; set OPENCODE_SMOKE_MODEL' };
    return spawnSync('opencode', ['run', '--standalone', '-m', freeModel, '--auto', prompt], { cwd: folder, encoding: 'utf8', timeout: ms });
  }
  if (agent === 'cursor') return spawnSync(spec.bin, ['-p', '--trust', '--force', prompt], { cwd: folder, encoding: 'utf8', timeout: ms });
  return spawnSync('claude', ['-p', '--max-turns', '8', '--settings', '{"enableAllProjectMcpServers":true}', '--allowedTools', 'mcp__slopstream__link_status', 'mcp__slopstream__send_message', prompt], { cwd: folder, encoding: 'utf8', timeout: ms });
};

let limitHit = false; // OpenCode's free models stop after a usage limit: that is a skip, not a failure
const limited = (r) => { const hit = /Free usage limit reached/i.test(`${r.stdout}${r.stderr}`); if (hit) limitHit = true; return hit; };
try {
  if (agent !== 'claude') {
    // inbound: the peer talks while the agent polls its inbox
    // as soon as the agent's bridge is online, and every few seconds after, so the message is waiting whenever the agent looks
    let stopTalking = false;
    const talk = (async () => {
      await waitFor(() => peer.status().peers.some((p) => p.online), 120000);
      for (let i = 1; i <= 12 && !stopTalking; i++) { await peer.send({ text: `FYI smoke message ${i}: the build is green` }); await sleep(3000); }
    })();
    const r = runAgent('Use only the slopstream MCP tools, no shell and no file edits. Make ONE tool call at a time and look at its result before the next: never write a loop and never batch calls in one script. Call check_inbox. If it says the inbox is empty, call link_status, then check_inbox again, one call each; repeat up to 15 rounds. As soon as a message arrives, print the message exactly as returned and stop.');
    stopTalking = true; await talk;
    const out = `${r.stdout}${r.stderr}`;
    if (limited(r)) throw new Error('limit');
    check('an incoming message passed the pop-up gate and reached the agent, framed as untrusted', /UNTRUSTED/.test(out) && /smoke message/.test(out) && fs.readFileSync(gateLog, 'utf8').includes('inbound'), out.slice(-400));
  }
  // outbound
  const r2 = runAgent('Use only the slopstream MCP tools. Call send_message with text: hello from the smoke test. Reply only with the tool\'s return text.');
  if (limited(r2)) throw new Error('limit');
  check('a reply passed the pop-up gate and reached the other side', !!(await waitFor(() => arrived.includes('hello from the smoke test'), 15000)) && fs.readFileSync(gateLog, 'utf8').includes('outbound'), `${r2.stdout}${r2.stderr}`.slice(-400));
} catch (e) {
  if (!limitHit) throw e;
} finally {
  peer.stop(); relay.kill('SIGTERM'); await new Promise((r) => relay.once('exit', r));
  fs.rmSync(TMP, { recursive: true, force: true });
}
if (limitHit) { console.log(`SKIPPED ${agent}: the free usage limit was reached (${pass} passed before that)`); process.exit(fail ? 1 : 0); }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
