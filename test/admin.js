// admin.js: readable stats and account tables, from a running relay (--remote) and from a stopped relay's data folder. Run: node test/admin.js
process.env.SLOPSTREAM_KEYCHAIN = 'off';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ADMIN = path.join(ROOT, 'relay/admin.js');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-admin-'));
const DATA = path.join(TMP, 'data');
const PORT = 18797, URL_ = `http://127.0.0.1:${PORT}`;
const STATS = 'stats-secret-' + Math.random().toString(36).slice(2), ADM = 'admin-secret-' + Math.random().toString(36).slice(2);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`); };
const run = (args, env = {}) => { const r = spawnSync('node', [ADMIN, ...args], { env: { ...process.env, DATA_DIR: DATA, STATS_TOKEN: '', ADMIN_TOKEN: '', ...env }, encoding: 'utf8' }); return { code: r.status, out: r.stdout || '', err: r.stderr || '' }; };

const tok = {};
for (const u of ['olive', 'pablo']) { const r = run(['add-user', u]); tok[u] = /token: (\S+)/.exec(r.out)[1]; }

const relay = spawn('node', [path.join(ROOT, 'relay/server.js')], { env: { ...process.env, PORT, DATA_DIR: DATA, STATS_TOKEN: STATS, ADMIN_TOKEN: ADM }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise(res => relay.stdout.once('data', () => res(true)));
const ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
await new Promise(res => { ws.on('open', () => ws.send(JSON.stringify({ t: 'hello', v: 3, user: 'olive', token: tok.olive, clientVersion: '0.6.0' }))); ws.on('message', () => res(true)); });

const rs = run(['--remote', URL_, 'stats'], { STATS_TOKEN: STATS });
check('remote stats prints the summary and a versions table', rs.code === 0 && /WAL \d+ · new accounts \(7d\) \d+ · activated \d+ of \d+/.test(rs.out) && /Versions \(last 7 days\)/.test(rs.out) && /Daily/.test(rs.out), rs.out + rs.err);
const rj = run(['--remote', URL_, 'stats', '--json'], { STATS_TOKEN: STATS });
let rawStats; try { rawStats = JSON.parse(rj.out); } catch { /* checked below */ }
check('remote stats --json is the raw report', rawStats && 'wal' in rawStats && 'versions' in rawStats && Array.isArray(rawStats.days), rj.out);
const ra = run(['--remote', URL_, 'accounts'], { ADMIN_TOKEN: ADM });
check('remote accounts table lists both users', ra.code === 0 && /olive/.test(ra.out) && /pablo/.test(ra.out) && /USER\s+GITHUB\s+SIGNED UP\s+LAST SEEN/.test(ra.out) && /2 accounts/.test(ra.out), ra.out + ra.err);
const raj = run(['--remote', URL_, 'accounts', '--json', '--limit', '1'], { ADMIN_TOKEN: ADM });
check('remote accounts --json honors --limit', JSON.parse(raj.out).accounts.length === 1 && JSON.parse(raj.out).summary.total === 2, raj.out);

const bad = run(['--remote', URL_, 'accounts'], { ADMIN_TOKEN: 'wrong' });
check('wrong token → plain-language error, exit 1', bad.code === 1 && /rejected the token: check ADMIN_TOKEN/.test(bad.err), bad.err);
const dead = run(['--remote', 'http://127.0.0.1:1', 'stats'], { STATS_TOKEN: STATS });
check('unreachable relay → plain-language error, exit 1', dead.code === 1 && /could not reach http:\/\/127\.0\.0\.1:1/.test(dead.err), dead.err);
const none = run(['--remote', URL_, 'stats']);
check('missing token in the environment is a clear error', none.code === 1 && /set STATS_TOKEN in the environment/.test(none.err), none.err);
const all = [rs, rj, ra, raj, bad, dead, none].map(r => r.out + r.err).join('\n');
check('the token is never printed', !all.includes(STATS) && !all.includes(ADM) && !all.includes('wrong-secret'));

const running = run(['stats']);
check('local stats on a running relay says to use --remote', running.code === 1 && /--remote/.test(running.err), running.err);

ws.close(); relay.kill('SIGTERM'); await sleep(800);
const ls = run(['stats']);
check('local stats on a stopped relay\'s data folder (table and --json)', ls.code === 0 && /WAL/.test(ls.out) && 'wal' in JSON.parse(run(['stats', '--json']).out), ls.out + ls.err);
const la = run(['accounts']);
check('local accounts on a stopped relay\'s data folder', la.code === 0 && /olive/.test(la.out) && /pablo/.test(la.out) && JSON.parse(run(['accounts', '--json']).out).summary.total === 2, la.out + la.err);

fs.rmSync(TMP, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
