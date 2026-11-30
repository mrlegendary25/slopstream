#!/usr/bin/env node
// Relay admin: add users. Prints the token ONCE; only a hash is stored.
//   node relay/admin.js add-user himnish
//   node relay/admin.js list-users
//   node relay/admin.js remove-user himnish
//   node relay/admin.js suspend <user> [reason] | unsuspend <user> | reports   (add --remote <url> with ADMIN_TOKEN set to reach a running relay)
//   node relay/admin.js stats [--json] [--days N]       (daily counters, weekly active links and version counts; counts only)
//   node relay/admin.js accounts [--json] [--limit N]   (who uses the relay: one row per person)
//   For a running relay add --remote <url>, with STATS_TOKEN (stats) or ADMIN_TOKEN (accounts) in the environment, never on the command line.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const DATA = path.resolve(process.env.DATA_DIR || './data');
fs.mkdirSync(DATA, { recursive: true });
const f = path.join(DATA, 'users.json');
const read = () => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return {}; } };
const write = (v) => fs.writeFileSync(f, JSON.stringify(v, null, 2));
const argv = process.argv.slice(2);
const ri = argv.indexOf('--remote');
const REMOTE = ri >= 0 ? argv.splice(ri, 2)[1] : null; // a running relay's address; the token comes from ADMIN_TOKEN, never from argv
// --json, --days N and --limit N can appear anywhere after the command
const JSON_OUT = argv.includes('--json') && (argv.splice(argv.indexOf('--json'), 1), true);
const takeNum = (flag, d) => { const i = argv.indexOf(flag); if (i < 0) return d; const n = Number(argv.splice(i, 2)[1]); return Number.isFinite(n) && n > 0 ? Math.floor(n) : d; };
const DAYS = takeNum('--days', 14), LIMIT = takeNum('--limit', 500);
const [cmd, name, ...restArgs] = argv;

// ---- table output (no colors; plain padded columns) ----
function table(headers, rows) {
  const w = headers.map((h, i) => Math.max(h.length, ...rows.map(r => String(r[i]).length)));
  const line = (r) => r.map((c, i) => String(c).padEnd(w[i])).join('  ').trimEnd();
  return [line(headers), ...rows.map(line)].join('\n');
}
const dateOf = (ms) => (ms ? new Date(ms).toISOString().slice(0, 10) : '-');
function ago(ms, now = Date.now()) {
  if (!ms) return 'never';
  const s = Math.max(0, Math.floor((now - ms) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
function printStats(rep) {
  const a = rep.activation7d || {};
  console.log(`WAL ${rep.wal} · new accounts (7d) ${a.accounts || 0} · activated ${a.activated || 0} of ${a.accounts || 0}`);
  const v = (rep.versions || {}).last7d || [];
  console.log('\nVersions (last 7 days)');
  console.log(v.length ? table(['VERSION', 'PEOPLE', 'DEVICES'], v.map(x => [x.version, x.people, x.devices])) : '(none)');
  if ((rep.versions || {}).unknown7d) console.log(`unknown version: ${rep.versions.unknown7d} device(s) (not seen since the relay started recording versions)`);
  const days = [...(rep.days || [])].reverse().slice(0, DAYS);
  console.log(`\nDaily (last ${DAYS})`);
  console.log(days.length ? table(['DATE', 'LOGINS', 'ACCOUNTS', 'INVITES', 'LINKS', 'MSGS', 'UNDELIVERED', 'ACTIVATED', 'ACTIVELINKS'], days.map(d => [d.date, d.logins, d.accounts, d.invites, d.links, d.msgs, d.undelivered, d.activated, d.activeLinks])) : '(no data)');
}
function printAccounts(rep) {
  const s = rep.summary;
  console.log(`${s.total} accounts · active 7d ${s.active7d} · active 30d ${s.active30d} · suspended ${s.suspended}\n`);
  console.log(table(['USER', 'GITHUB', 'SIGNED UP', 'LAST SEEN', 'DEVICES', 'LINKS', 'FIRST MSG', 'VERSION'],
    rep.accounts.map(a => [a.user, a.github || '-', dateOf(a.createdAt), ago(a.lastSeenAt), a.devices, a.links, a.firstMessageAt ? 'yes' : 'no', (a.version || '-') + (a.suspended ? '  SUSPENDED' : '')])));
}

// Read-only reports (stats, accounts): from a running relay over HTTP (--remote), or from a stopped relay's data folder.
async function report(kind) {
  const envVar = kind === 'stats' ? 'STATS_TOKEN' : 'ADMIN_TOKEN';
  let rep;
  if (REMOTE) {
    const token = process.env[envVar];
    if (!token) { console.error(`set ${envVar} in the environment (not on the command line)`); process.exit(1); }
    const base = REMOTE.replace(/^ws/, 'http').replace(/\/+$/, '');
    let r;
    try { r = await fetch(`${base}/v1/${kind === 'stats' ? 'stats' : 'admin/accounts?limit=' + LIMIT}`, { headers: { authorization: `Bearer ${token}` } }); }
    catch { console.error(`could not reach ${base}`); process.exit(1); }
    if (r.status === 401) { console.error(`the relay rejected the token: check ${envVar}`); process.exit(1); }
    if (r.status === 404) { console.error(`this relay doesn't have ${envVar} set`); process.exit(1); }
    if (r.status !== 200) { console.error(`relay answered ${r.status}`); process.exit(1); }
    rep = await r.json();
  } else {
    stopIfRunning();
    const { FileKV } = await import('./kv-file.js');
    const core = await import('./core.js');
    const kv = new FileKV(DATA);
    rep = kind === 'stats' ? core.statsReport(kv) : core.accountsReport(kv, Date.now(), LIMIT);
  }
  if (JSON_OUT) console.log(JSON.stringify(rep, null, 2));
  else if (kind === 'stats') printStats(rep); else printAccounts(rep);
}

// suspend / unsuspend / reports. A running relay owns its data in memory, so reach it over HTTP (--remote); only edit files when it's stopped.
async function operator() {
  if (REMOTE) {
    const token = process.env.ADMIN_TOKEN;
    if (!token) { console.error('set ADMIN_TOKEN in the environment (not on the command line)'); process.exit(1); }
    const base = REMOTE.replace(/^ws/, 'http').replace(/\/+$/, '');
    const init = cmd === 'reports' ? { headers: { authorization: `Bearer ${token}` } }
      : { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ user: name, reason: restArgs.join(' ') }) };
    const r = await fetch(`${base}/v1/admin/${cmd === 'reports' ? 'reports' : cmd}`, init);
    console.log(r.status === 200 ? JSON.stringify(await r.json(), null, 2) : `relay answered ${r.status}`);
    return process.exit(r.status === 200 ? 0 : 1);
  }
  await operatorLocal();
}

// A running relay owns its data in memory: don't read or edit its files.
function stopIfRunning() {
  try {
    const pid = Number(JSON.parse(fs.readFileSync(path.join(DATA, 'relay.pid'), 'utf8')).pid);
    process.kill(pid, 0);
    console.error(`a relay is running on this data folder (pid ${pid}). Use: ${cmd === 'stats' ? 'STATS_TOKEN' : 'ADMIN_TOKEN'}=... node relay/admin.js --remote http://127.0.0.1:<port> ${cmd} ...`);
    process.exit(1);
  } catch { /* no running relay: safe to read or edit the files */ }
}

async function operatorLocal() {
  stopIfRunning();
  const { FileKV } = await import('./kv-file.js');
  const kv = new FileKV(DATA);
  if (cmd === 'reports') console.log(JSON.stringify(kv.list('report:').map(([, r]) => r), null, 2));
  else if (cmd === 'suspend') { kv.put('suspended:' + name, { at: Date.now(), reason: restArgs.join(' ').slice(0, 200) }); console.log(`suspended ${name}`); }
  else { kv.del('suspended:' + name); console.log(`unsuspended ${name}`); }
}

if (cmd === 'add-user') {
  if (!/^[a-zA-Z0-9._-]{1,40}$/.test(name || '')) { console.error('usage: add-user <name> (letters, digits, . _ -)'); process.exit(1); }
  const users = read();
  if (users[name]) { console.error(`user "${name}" already exists (remove it first to reissue a token)`); process.exit(1); }
  const token = crypto.randomBytes(24).toString('base64url');
  users[name] = crypto.createHash('sha256').update(token).digest('hex');
  write(users);
  console.log(`user: ${name}\ntoken: ${token}\n(share this token with ${name} privately; it will not be shown again)`);
} else if (cmd === 'list-users') {
  console.log(Object.keys(read()).join('\n') || '(none)');
} else if (cmd === 'remove-user') {
  const users = read(); delete users[name]; write(users); console.log(`removed ${name}`);
} else if (cmd === 'suspend' || cmd === 'unsuspend' || cmd === 'reports') {
  if (cmd !== 'reports' && !/^[a-zA-Z0-9._-]{1,40}$/.test(name || '')) { console.error(`usage: admin.js [--remote <url>] ${cmd} <user>${cmd === 'suspend' ? ' [reason]' : ''}`); process.exit(1); }
  await operator();
} else if (cmd === 'stats' || cmd === 'accounts') {
  await report(cmd);
} else {
  console.error('usage: admin.js add-user|list-users|remove-user [name]  |  suspend|unsuspend|reports  |  stats|accounts [--remote <url>] [--json]'); process.exit(1);
}
