// Unit tests for RelayCore: no network, no files. Run: node test/core.js
process.env.SLOPSTREAM_KEYCHAIN = 'off'; // tests must never touch the real keychain (children inherit this)
import crypto from 'node:crypto';
import { RelayCore, configFromEnv, statsReport } from '../relay/core.js';
import { MemKV } from '../relay/kv-mem.js';
import { generateIdentity, generateDevice, keyId, signDeviceList } from '../bridge/crypto/keys.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { if (cond) { pass++; console.log('PASS ', name); } else { fail++; console.log('FAIL ', name, extra); } };

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
class FakeConn {
  constructor() { this.meta = {}; this.sent = []; this.closed = null; }
  saveMeta() {}
  send(o) { this.sent.push(o); }
  close(c, r) { this.closed = { c, r }; }
  lastActivity() { return Date.now(); }
}
const last = (conn, type) => [...conn.sent].reverse().find(m => m.t === type);

let clock = 1_000_000;
const kv = new MemKV({ users: { alice: sha('ta'), bob: sha('tb') } });
const core = new RelayCore({ kv, config: configFromEnv({}), now: () => clock });
const open = () => { const c = new FakeConn(); core.openConn(c); return c; };
const say = (c, o) => core.onMessage(c, JSON.stringify(o));
const hello = (user, token, chat) => { const c = open(); say(c, { t: 'hello', user, token, ...(chat ? { chat } : {}) }); return c; };

const bad = hello('alice', 'nope');
check('bad token -> error auth', last(bad, 'error')?.code === 'auth');
check('bad token -> close 4003', bad.closed?.c === 4003);

const pre = open(); say(pre, { t: 'ping' });
check('ping before hello -> pong', !!last(pre, 'pong'));

const a = hello('alice', 'ta');
check('admin hello -> welcome admin', last(a, 'welcome')?.mode === 'admin');
const b = hello('bob', 'tb');

say(a, { t: 'pair_create', chat: 'web' });
const code = last(a, 'pair_code')?.code;
say(b, { t: 'pair_accept', code, chat: 'api' });
check('requester gets pair_waiting', !!last(b, 'pair_waiting'));
check('inviter gets pair_request', last(a, 'pair_request')?.from.user === 'bob');
say(a, { t: 'pair_decision', code, ok: true });
check('paired on both sides', !!last(a, 'paired') && !!last(b, 'paired'));
check('one link stored', kv.get('links').length === 1);

const sa = hello('alice', 'ta', 'web');
check('session hello -> welcome session', last(sa, 'welcome')?.mode === 'session');
const sb = hello('bob', 'tb', 'api');
say(sa, { t: 'msg', id: 'm1', parts: [{ kind: 'text', text: 'hi' }] });
check('message delivered to peer', last(sb, 'msg')?.parts[0].text === 'hi');
check('sender gets ack delivered', last(sa, 'ack')?.delivered === true);

const stale = open();
clock += 11_000;
core.sweep();
check('sweep closes unauthenticated conn older than 10s', stale.closed?.c === 4001);

const res = await core.handleHttp({ method: 'GET', path: '/healthz', body: '', ip: '' });
check('GET /healthz -> 200', res.status === 200 && JSON.parse(res.body).ok === true);


// ---- T2: persistent invites ----
const newKv = () => new MemKV({ users: { alice: sha('ta'), bob: sha('tb'), carol: sha('tc') } });
function world(env = {}, kv2 = newKv()) {
  const c2 = new RelayCore({ kv: kv2, config: configFromEnv(env), now: () => clock });
  const op = () => { const c = new FakeConn(); c2.openConn(c); return c; };
  const hi = (u, t) => { const c = op(); c2.onMessage(c, JSON.stringify({ t: 'hello', user: u, token: t })); return c; };
  const sy = (c, o) => c2.onMessage(c, JSON.stringify(o));
  return { core: c2, kv: kv2, hi, sy, op };
}
{
  const w = world();
  const a1 = w.hi('alice', 'ta'); const b1 = w.hi('bob', 'tb');
  w.sy(a1, { t: 'pair_create', chat: 'web' });
  const pc = last(a1, 'pair_code');
  check('pair_code has dashed code, url and 24h expiry', /^[a-z2-9]{5}-[a-z2-9]{5}$/.test(pc.code) && pc.url.endsWith('/j/' + pc.code) && pc.expiresInSec === 86400);
  w.core.onClose(a1); // creator closes the terminal
  check('invite survives the creator closing', !!w.kv.get('invite:' + pc.code.replace('-', '')));
  w.sy(b1, { t: 'pair_accept', code: pc.code.toUpperCase(), chat: 'api' });
  check('upper-case code with dash is accepted (normalization)', !!last(b1, 'pair_waiting'));
  const a2 = w.hi('alice', 'ta');
  check('new admin conn receives nothing automatically', !last(a2, 'pair_request'));
  w.sy(a2, { t: 'list_requests' });
  const lr = last(a2, 'requests').invites[0];
  check('list_requests shows the request', lr.requester?.user === 'bob' && lr.requester.github === null && lr.code === pc.code);
  w.sy(a2, { t: 'pair_decision', code: pc.code, ok: true });
  check('decision from a different conn links both', !!last(a2, 'paired') && !!last(b1, 'paired') && w.kv.get('links').length === 1);
  check('invite consumed after approval', !w.kv.get('invite:' + pc.code.replace('-', '')));
}
{
  const w = world();
  const a = w.hi('alice', 'ta'); const b = w.hi('bob', 'tb');
  w.sy(a, { t: 'pair_create', chat: 'web' }); const code = last(a, 'pair_code').code;
  w.sy(b, { t: 'pair_accept', code, chat: 'api' });
  w.sy(a, { t: 'pair_decision', code, ok: false });
  check('deny notifies both sides', !!last(a, 'pair_denied') && !!last(b, 'pair_denied'));
  w.sy(b, { t: 'pair_accept', code, chat: 'api' });
  check('deny consumes the invite', last(b, 'error')?.code === 'bad_code');
  w.sy(b, { t: 'invite_cancel', code }); // not even real any more
  w.sy(a, { t: 'pair_create', chat: 'web' }); const c2 = last(a, 'pair_code').code;
  w.sy(b, { t: 'invite_cancel', code: c2 });
  check('invite_cancel by a non-owner -> bad_code', last(b, 'error')?.code === 'bad_code');
  w.sy(a, { t: 'invite_cancel', code: c2 });
  check('invite_cancel by the owner works', last(a, 'invite_cancelled')?.code === c2 && !w.kv.get('invite:' + c2.replace('-', '')));
}
{
  const w = world();
  const a = w.hi('alice', 'ta');
  w.sy(a, { t: 'pair_create', chat: 'web' }); const code = last(a, 'pair_code').code;
  clock += 86_400_001;
  const b = w.hi('bob', 'tb');
  w.sy(b, { t: 'pair_accept', code, chat: 'api' });
  check('expired invite -> bad_code', last(b, 'error')?.code === 'bad_code');
  w.sy(a, { t: 'pair_create', chat: 'web' }); const c2 = last(a, 'pair_code').code;
  clock += 86_400_001;
  w.core.sweep();
  check('sweep deletes expired invites', w.kv.list('invite:').length === 0);
}
{
  const w = world();
  const b = w.hi('bob', 'tb');
  for (let i = 0; i < 10; i++) w.sy(b, { t: 'pair_accept', code: 'aaaaa-aaaaa', chat: 'api' });
  w.sy(b, { t: 'pair_accept', code: 'aaaaa-aaaaa', chat: 'api' });
  check('10 bad codes -> too_many_attempts', last(b, 'error')?.code === 'too_many_attempts');
}
{
  const w = world({ MAX_OPEN_INVITES: '2' });
  const a = w.hi('alice', 'ta');
  for (let i = 0; i < 3; i++) w.sy(a, { t: 'pair_create', chat: 'c' + i });
  check('MAX_OPEN_INVITES enforced', last(a, 'error')?.code === 'too_many_invites' && w.kv.list('invite:').length === 2);
}

// ---- T3: device tokens + GitHub device flow (fake fetch, no network) ----
{
  // Scripted GitHub: `ghState` decides what the access_token endpoint answers.
  let ghState = 'pending'; let calls = 0; let ghInterval = null; const ghUser = { id: 11, login: 'Dana' };
  const fakeFetch = async (url, init = {}) => {
    calls++;
    const ok = (o) => ({ ok: true, status: 200, json: async () => o });
    if (url.endsWith('/login/device/code')) return ok({ device_code: 'dc', user_code: 'UC-1', verification_uri: 'https://github.com/login/device', expires_in: 900, interval: 5 });
    if (url.endsWith('/login/oauth/access_token')) {
      if (ghState === 'pending') return ok({ error: 'authorization_pending' });
      if (ghState === 'slow') return ok({ error: 'slow_down', interval: ghInterval });
      if (ghState === 'denied') return ok({ error: 'access_denied' });
      return ok({ access_token: 'gho-x' });
    }
    if (url.endsWith('/user')) return ok(ghUser);
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const mk = (env = {}, kv2) => {
    const k = kv2 || new MemKV({ users: { alice: sha('ta') } });
    const c2 = new RelayCore({ kv: k, config: configFromEnv({ PUBLIC_URL: 'https://r.test', GITHUB_CLIENT_ID: 'cid', ...env }), fetchImpl: fakeFetch, now: () => clock });
    return { core: c2, kv: k, op: (ip = '1.1.1.1') => { const c = new FakeConn(); c2.openConn(c, { ip }); return c; } };
  };
  const post = (w, path, body, ip = '9.9.9.9') => w.core.handleHttp({ method: 'POST', path, body: JSON.stringify(body), ip }).then(r => ({ ...r, j: JSON.parse(r.body) }));
  const get = (w, path) => w.core.handleHttp({ method: 'GET', path, body: '', ip: '' }).then(r => ({ ...r, j: JSON.parse(r.body) }));
  const helloOn = (w, user, token, ip) => { const c = w.op(ip); w.core.onMessage(c, JSON.stringify({ t: 'hello', user, token })); return c; };

  const w = mk();
  const info = await get(w, '/v1/info');
  check('/v1/info with client id', info.j.github === true && info.j.publicUrl === 'https://r.test' && info.j.protocol === 6 && info.j.minClientVersion === '');
  check('/v1/info without client id', (await get(mk({ GITHUB_CLIENT_ID: '' }), '/v1/info')).j.github === false);
  check('start without client id -> 404', (await post(mk({ GITHUB_CLIENT_ID: '' }), '/v1/auth/github/start', {})).status === 404);

  const st = (await post(w, '/v1/auth/github/start', { label: 'my\x07 laptop' })).j;
  check('start returns poll id + user code', st.status === 'started' && st.user_code === 'UC-1' && !!st.poll_id);
  const before = calls;
  check('poll too early -> pending without calling GitHub', (await post(w, '/v1/auth/github/poll', { poll_id: st.poll_id })).j.status === 'pending' && calls === before);
  clock += 6000;
  check('poll when GitHub says pending -> pending', (await post(w, '/v1/auth/github/poll', { poll_id: st.poll_id })).j.status === 'pending');
  ghState = 'slow'; ghInterval = 12; clock += 6000;
  const slow = (await post(w, '/v1/auth/github/poll', { poll_id: st.poll_id })).j;
  check('slow_down raises the interval', slow.status === 'pending' && slow.interval === 12);
  ghState = 'ok'; clock += 13000;
  const ok1 = (await post(w, '/v1/auth/github/poll', { poll_id: st.poll_id })).j;
  check('success returns user + sst_ token', ok1.status === 'ok' && ok1.user === 'dana' && ok1.token.startsWith('sst_'));
  check('account, gh index and device stored', !!w.kv.get('account:dana') && w.kv.get('gh:11') === 'dana' && w.kv.list('device:').length === 1);
  check('device label sanitized', w.kv.list('device:')[0][1].label === 'my laptop');
  check('no GitHub token stored anywhere', !JSON.stringify([...w.kv.m]).includes('gho-x'));
  const s1 = helloOn(w, 'dana', ok1.token);
  check('device token authenticates a hello', last(s1, 'welcome')?.user === 'dana' && last(s1, 'welcome')?.protocol === 6);
  const s1b = helloOn(w, '', ok1.token);
  check('device token works without a user field', last(s1b, 'welcome')?.user === 'dana');
  const mismatch = helloOn(w, 'alice', ok1.token);
  check('sst_ token with mismatched user -> auth fail', last(mismatch, 'error')?.code === 'auth' && mismatch.closed?.c === 4003);

  // a second login by the same GitHub id -> same username, second device
  const st2 = (await post(w, '/v1/auth/github/start', {})).j;
  clock += 6000;
  ghUser.login = 'DanaRenamed';
  const ok2 = (await post(w, '/v1/auth/github/poll', { poll_id: st2.poll_id })).j;
  check('second login: same username, second device', ok2.user === 'dana' && ok2.token !== ok1.token && w.kv.list('device:').length === 2);
  check('ghLogin refreshed but name unchanged', w.kv.get('account:dana').ghLogin === 'DanaRenamed');

  // revoke closes the live conn and kills the token
  const adm = helloOn(w, 'dana', ok2.token);
  const live = helloOn(w, 'dana', ok1.token);
  w.core.onMessage(adm, JSON.stringify({ t: 'device_list' }));
  const devs = last(adm, 'devices').devices;
  check('device_list marks the current device', devs.length === 2 && devs.filter(d => d.current).length === 1);
  const victim = devs.find(d => !d.current);
  w.core.onMessage(adm, JSON.stringify({ t: 'device_revoke', id: victim.id }));
  check('device_revoke replies', last(adm, 'device_revoked')?.id === victim.id);
  check('revoked device conn closed with 4003', live.closed?.c === 4003);
  check('revoked token no longer works', last(helloOn(w, 'dana', ok1.token), 'error')?.code === 'auth');
  w.core.onMessage(adm, JSON.stringify({ t: 'device_revoke', id: 'nope' }));
  check('revoking a device you do not own -> not_found', last(adm, 'error')?.code === 'not_found');

  // denied, name_taken
  ghState = 'denied';
  const st3 = (await post(w, '/v1/auth/github/start', {})).j; clock += 6000;
  check('access_denied -> denied', (await post(w, '/v1/auth/github/poll', { poll_id: st3.poll_id })).j.status === 'denied');
  ghState = 'ok'; ghUser.id = 12; ghUser.login = 'Alice';
  const st4 = (await post(w, '/v1/auth/github/start', {})).j; clock += 6000;
  const taken = (await post(w, '/v1/auth/github/poll', { poll_id: st4.poll_id })).j;
  check('GitHub login colliding with a legacy user -> name_taken', taken.status === 'error' && taken.code === 'name_taken');
  check('expired / unknown poll id -> expired', (await post(w, '/v1/auth/github/poll', { poll_id: 'zzz' })).j.status === 'expired');
  const bj = await w.core.handleHttp({ method: 'POST', path: '/v1/auth/github/start', body: '{nope', ip: '1' });
  check('bad JSON -> 400', bj.status === 400);

  // per-IP auth failure limiter
  const w2 = mk();
  for (let i = 0; i < 20; i++) helloOn(w2, 'alice', 'wrong', '7.7.7.7');
  const blocked = helloOn(w2, 'alice', 'ta', '7.7.7.7');
  check('20 auth failures from one IP -> 4029', blocked.closed?.c === 4029);
  check('other IPs unaffected', last(helloOn(w2, 'alice', 'ta', '8.8.8.8'), 'welcome')?.user === 'alice');
}

{
  const w = world();
  check('hasPendingState false when empty', w.core.hasPendingState() === false);
  const a = w.hi('alice', 'ta'); w.sy(a, { t: 'pair_create', chat: 'web' });
  check('hasPendingState true with an open invite', w.core.hasPendingState() === true);
}

// ---- AUDIT_TEXT=0 keeps message text out of the audit log ----
{
  const w = world({ AUDIT_TEXT: '0' });
  const a = w.hi('alice', 'ta'); const b = w.hi('bob', 'tb');
  w.sy(a, { t: 'pair_create', chat: 'web' }); const code = last(a, 'pair_code').code;
  w.sy(b, { t: 'pair_accept', code, chat: 'api' }); w.sy(a, { t: 'pair_decision', code, ok: true });
  const sa = w.hi('alice', 'ta'); w.core.onClose(sa); // keep helper symmetrical; real sessions below
  const mk = (u, t, ch) => { const c = w.op(); w.core.onMessage(c, JSON.stringify({ t: 'hello', user: u, token: t, chat: ch })); return c; };
  const s1 = mk('alice', 'ta', 'web'); mk('bob', 'tb', 'api');
  w.sy(s1, { t: 'msg', id: 'x1', parts: [{ kind: 'text', text: 'SECRET-TEXT' }] });
  const rec = w.kv.audit.find(r => r.ev === 'msg');
  check('AUDIT_TEXT=0: msg audit record exists without text', !!rec && !('text' in rec) && !JSON.stringify(w.kv.audit).includes('SECRET-TEXT'));
}

// ---- T5: zombie takeover ----
{
  const w = world();
  const a = w.hi('alice', 'ta'); const b = w.hi('bob', 'tb');
  w.sy(a, { t: 'pair_create', chat: 'web' }); const code = last(a, 'pair_code').code;
  w.sy(b, { t: 'pair_accept', code, chat: 'api' }); w.sy(a, { t: 'pair_decision', code, ok: true });
  const sess = (u, t) => { const c = w.op(); c.lastActivity = () => c.activity ?? clock; w.core.onMessage(c, JSON.stringify({ t: 'hello', v: 2, user: u, token: t, chat: u === 'alice' ? 'web' : 'api' })); return c; };
  const s1 = sess('alice', 'ta');
  check('session hello with v:2 is accepted', last(s1, 'welcome')?.mode === 'session' && s1.meta.v === 2);
  const s2 = sess('alice', 'ta');
  check('live duplicate session is refused', last(s2, 'error')?.code === 'duplicate' && s2.closed?.c === 4006);
  s1.activity = clock - 80000; // silent for 80 s: a zombie
  const s3 = sess('alice', 'ta');
  check('zombie session is replaced (old closed 4008)', s1.closed?.c === 4008 && last(s3, 'welcome')?.mode === 'session');
}

// ---- T5: browser confirmation (core level) ----
{
  const cfgOn = (env = {}) => configFromEnv({ PUBLIC_URL: 'https://r.test', GITHUB_CLIENT_ID: 'cid', GITHUB_CLIENT_SECRET: 'sec', CONFIRM_TTL_MS: '60000', ...env });
  const kv5 = new MemKV({ users: { alice: sha('ta') } });
  // two GitHub accounts, each with a device token
  for (const [n, id, tok] of [['dana', 7, 'sst_dana'], ['eli', 8, 'sst_eli']]) {
    kv5.put('account:' + n, { name: n, ghId: id, ghLogin: n }); kv5.put('gh:' + id, n);
    kv5.put('device:' + sha(tok), { id: 'dev-' + n, user: n, label: 'x', createdAt: 0, lastSeenAt: clock });
  }
  const core5 = new RelayCore({ kv: kv5, config: cfgOn(), now: () => clock });
  const adm = (u, t, v = 3) => { const c = new FakeConn(); core5.openConn(c, { ip: '2.2.2.2' }); core5.onMessage(c, JSON.stringify({ t: 'hello', v, user: u, token: t })); return c; };
  const sy5 = (c, o) => core5.onMessage(c, JSON.stringify(o));
  check('needsConfirm is false for legacy users, true for GitHub accounts', core5.needsConfirm('alice') === false && core5.needsConfirm('dana') === true);
  check('needsConfirm is false when CONFIRM_LINKS=off', new RelayCore({ kv: kv5, config: cfgOn({ CONFIRM_LINKS: 'off' }), now: () => clock }).needsConfirm('dana') === false);
  check('auto without a secret leaves confirmation off', new RelayCore({ kv: new MemKV(), config: configFromEnv({ GITHUB_CLIENT_ID: 'cid' }) }).confirmEnabled() === false);
  let threw = '';
  try { new RelayCore({ kv: new MemKV(), config: configFromEnv({ CONFIRM_LINKS: 'on', GITHUB_CLIENT_ID: 'cid' }) }); } catch (e) { threw = e.message; }
  check('CONFIRM_LINKS=on without a secret throws', /GITHUB_CLIENT_SECRET/.test(threw), threw);

  const d1 = adm('dana', 'sst_dana'); const e1 = adm('eli', 'sst_eli');
  sy5(d1, { t: 'pair_create', chat: 'web' }); const code5 = last(d1, 'pair_code').code;
  sy5(e1, { t: 'pair_accept', code: code5, chat: 'api' });
  const cr = last(e1, 'confirm_required');
  check('pair_accept on a GitHub account is parked', !!cr && !last(e1, 'pair_waiting') && cr.expiresInSec === 60 && cr.url.startsWith('https://r.test/c/'));
  check('bad code still fails immediately (no confirm)', (() => { const x = adm('eli', 'sst_eli'); sy5(x, { t: 'pair_accept', code: 'zzzzz-zzzzz', chat: 'q' }); return last(x, 'error')?.code === 'bad_code' && !last(x, 'confirm_required'); })());
  check('a parked confirm lists as pending state (keeps the DO alarm alive)', core5.hasPendingState());
  clock += 61000; core5.sweep();
  check('expired confirm is swept and confirm_expired is sent', last(e1, 'confirm_expired')?.id === cr.id && kv5.list('confirm:').length === 0);
  check('...and the invite was never touched', kv5.get('invite:' + code5.replace('-', '')).requester === null);

  const r1 = await core5.handleHttp({ method: 'GET', path: '/c/' + cr.id, query: '', headers: {}, body: '', ip: '' });
  check('expired confirm page is 404', r1.status === 404);
  const forged = core5.signSession({ u: 'eli', gh: 8, exp: clock + 1e6 });
  check('a valid session cookie is accepted, a tampered one is not', core5.readSession('ss_web=' + forged)?.u === 'eli' && core5.readSession('ss_web=' + forged.slice(0, -2) + 'AA') === null);
  check('an expired session cookie is rejected', core5.readSession('ss_web=' + core5.signSession({ u: 'eli', gh: 8, exp: clock - 1 })) === null);
  for (let i = 0; i < 5; i++) { sy5(d1, { t: 'pair_create', chat: 'c' + i }); }
  const codes5 = d1.sent.filter(m => m.t === 'pair_code').slice(-5).map(m => m.code);
  const e2 = adm('eli', 'sst_eli');
  for (let i = 0; i < 6; i++) sy5(e2, { t: 'pair_accept', code: codes5[i % 5], chat: 'x' + i });
  check('at most 5 open confirms per user (too_many_confirms)', e2.sent.filter(m => m.t === 'confirm_required').length === 5 && last(e2, 'error')?.code === 'too_many_confirms', JSON.stringify(e2.sent.map(m => m.t + ':' + (m.code || ''))));
  for (const [k] of kv5.list('confirm:')) kv5.del(k);
  {
    // POST /c/<id> as a signed-in browser would send it, with various Origin headers
    const mkConfirm = () => { const d = adm('dana', 'sst_dana'), e = adm('eli', 'sst_eli'); sy5(d, { t: 'pair_create', chat: 'o' + Math.random().toString(36).slice(2, 7) }); const c = last(d, 'pair_code').code; sy5(e, { t: 'pair_accept', code: c, chat: 'q' + Math.random().toString(36).slice(2, 7) }); return last(e, 'confirm_required'); };
    const cookie = 'ss_web=' + core5.signSession({ u: 'eli', gh: 8, exp: clock + 1e6 });
    const tryPost = async (headers) => { const k = mkConfirm(); const cf = kv5.get('confirm:' + k.id); return (await core5.handleHttp({ method: 'POST', path: '/c/' + k.id, headers: { cookie, ...headers }, body: `csrf=${cf.csrf}&decision=deny`, ip: '' })).status; };
    check('confirm POST with Origin: null (Firefox/Safari) is accepted', await tryPost({ origin: 'null' }) === 200);
    check('confirm POST with the relay origin is accepted', await tryPost({ origin: 'https://r.test' }) === 200);
    check('confirm POST from another origin is refused', await tryPost({ origin: 'https://evil.test' }) === 403);
    check('confirm POST marked cross-site is refused', await tryPost({ 'sec-fetch-site': 'cross-site' }) === 403);
  }
}

// ---- T6: directed invites ----
{
  const kv6 = new MemKV({ users: { alice: sha('ta'), bob: sha('tb'), Carol: sha('tc') } });
  const core6 = new RelayCore({ kv: kv6, config: configFromEnv({ PUBLIC_URL: 'https://r.test', MAX_OPEN_INVITES: '100' }), now: () => clock });
  const adm6 = (u, t, ip = '3.3.3.3') => { const c = new FakeConn(); core6.openConn(c, { ip }); core6.onMessage(c, JSON.stringify({ t: 'hello', v: 3, user: u, token: t })); return c; };
  const sy6 = (c, o) => core6.onMessage(c, JSON.stringify(o));
  const al = adm6('alice', 'ta'); const bo = adm6('bob', 'tb'); const ca = adm6('Carol', 'tc');
  sy6(al, { t: 'pair_create', chat: 'web', for: '@Bob' });
  const dc = last(al, 'pair_code');
  check('directed invite: the named user (with or without @, any case) gets invite_for_you at once', last(bo, 'invite_for_you')?.code === dc.code && last(bo, 'invite_for_you')?.from.user === 'alice' && !last(ca, 'invite_for_you'));
  sy6(ca, { t: 'pair_accept', code: dc.code, chat: 'x' });
  check('directed invite: only the named user can accept (others get not_for_you)', last(ca, 'error')?.code === 'not_for_you' && !last(ca, 'pair_waiting'));
  check('wrong user gets not_for_you and it counts toward the limiter', (() => {
    const evil = adm6('Carol', 'tc', '4.4.4.4');
    for (let i = 0; i < 10; i++) sy6(evil, { t: 'pair_accept', code: dc.code, chat: 'x' + i });
    return last(evil, 'error')?.code === 'too_many_attempts';
  })());
  const ghost = (() => { sy6(al, { t: 'pair_create', chat: 'web2', for: 'nobody-here' }); return last(al, 'pair_code'); })();
  const real = (() => { sy6(al, { t: 'pair_create', chat: 'web3', for: 'bob' }); return last(al, 'pair_code'); })();
  check('directed invite to a nonexistent user gets the same reply as to a real one', Object.keys(ghost).sort().join() === Object.keys(real).sort().join() && /^[a-z2-9]{5}-[a-z2-9]{5}$/.test(ghost.code) && !al.sent.some(m => m.t === 'error' && m.code === 'bad_target'));
  sy6(bo, { t: 'list_requests' });
  const rq = last(bo, 'requests');
  check('incoming invites listed for the target', rq.incoming.length === 2 && rq.incoming.every(i => i.from.user === 'alice' && i.url.startsWith('https://r.test/j/')) && rq.incoming.some(i => i.code === dc.code));
  sy6(al, { t: 'list_requests' });
  check('the sender does not see their own invites as incoming', last(al, 'requests').incoming.length === 0);
  sy6(al, { t: 'pair_create', chat: 'self', for: 'alice' });
  check('inviting yourself -> bad_target', last(al, 'error')?.code === 'bad_target');
  sy6(al, { t: 'pair_create', chat: 'bad', for: 'no spaces allowed' });
  check('an invalid username -> bad_target', last(al, 'error')?.code === 'bad_target');
  const inf = await core6.handleHttp({ method: 'GET', path: '/v1/invite/' + dc.code, body: '', ip: '' });
  const pg = await core6.handleHttp({ method: 'GET', path: '/j/' + dc.code, body: '', ip: '' });
  check('invite JSON and join page say who it is for', JSON.parse(inf.body).for === 'bob' && /This invite is for @bob/.test(pg.body));
  sy6(bo, { t: 'pair_accept', code: dc.code, chat: 'api' });
  check('the named user can accept', !!last(bo, 'pair_waiting'));
  sy6(bo, { t: 'list_requests' });
  check('a used directed invite is no longer "incoming"', !last(bo, 'requests').incoming.some(i => i.code === dc.code));
  // limit
  const fresh = adm6('alice', 'ta', '6.6.6.6');
  let n = 0; for (let i = 0; i < 25; i++) { sy6(fresh, { t: 'pair_create', chat: 'lim' + i, for: 'bob' }); if (fresh.sent.filter(m => m.t === 'pair_code').length > n) n++; }
  check('21st directed invite in a day -> too_many_directed', last(fresh, 'error')?.code === 'too_many_directed' && n === 17, `${n}`); // 3 were already sent today: 17 more fit, the next is refused
  check('the daily counter is swept after two days', (() => { clock += 3 * 86400000; core6.sweep(); return kv6.list('dirinv:').length === 0; })());
  clock -= 3 * 86400000;
}

// ---- T7: receipt statuses ----
{
  const kv7 = new MemKV({ users: { alice: sha('ta'), bob: sha('tb') } });
  const core7 = new RelayCore({ kv: kv7, config: configFromEnv({}), now: () => clock });
  kv7.put('links', [{ id: 'L1', members: [{ user: 'alice', chat: 'web' }, { user: 'bob', chat: 'api' }], createdAt: 'x' }]);
  core7.links = kv7.get('links');
  const sess7 = (u, t, chat, v) => { const c = new FakeConn(); core7.openConn(c, { ip: '7.7.7.7' }); core7.onMessage(c, JSON.stringify({ t: 'hello', v, user: u, token: t, chat })); return c; };
  const bobS = sess7('bob', 'tb', 'api', 3);
  const aliceOld = sess7('alice', 'ta', 'web', 2);
  for (const status of ['accepted', 'shown', 'inbox', 'read']) core7.onMessage(bobS, JSON.stringify({ t: 'receipt', id: 'm1', status, to: 'alice' }));
  core7.onMessage(bobS, JSON.stringify({ t: 'receipt', id: 'm1', status: 'bogus', to: 'alice' }));
  const got = aliceOld.sent.filter(m => m.t === 'receipt').map(m => m.status);
  check('v2 sender never receives shown/inbox/read (only accepted)', got.join() === 'accepted', got.join());
  core7.onMessage(bobS, JSON.stringify({ t: 'receipt', id: 'm2', status: 'declined', to: 'alice' }));
  check('v2 sender still gets declined', aliceOld.sent.filter(m => m.t === 'receipt').map(m => m.status).join() === 'accepted,declined');
  aliceOld.close(4000); core7.onClose(aliceOld);
  const aliceNew = sess7('alice', 'ta', 'web', 3);
  for (const status of ['accepted', 'inbox', 'shown', 'read']) core7.onMessage(bobS, JSON.stringify({ t: 'receipt', id: 'm3', status, to: 'alice' }));
  check('v3 sender receives every status in order', aliceNew.sent.filter(m => m.t === 'receipt').map(m => m.status).join() === 'accepted,inbox,shown,read');
}

// ---- T10: counters and /v1/stats ----
{
  const T0 = Date.UTC(2026, 5, 10, 12, 0, 0);
  let t = T0;
  const kv10 = new MemKV({ users: { legacy1: sha('l1'), legacy2: sha('l2') } });
  const mkAcc = (n, id, tok, createdAt) => { kv10.put('account:' + n, { name: n, ghId: id, ghLogin: n, createdAt }); kv10.put('gh:' + id, n); kv10.put('device:' + sha(tok), { id: 'dev-' + n, user: n, label: 'x', createdAt, lastSeenAt: createdAt }); };
  mkAcc('zoe', 1, 'sst_zoe', T0 - 3600000);            // signed up 1 h ago
  mkAcc('yan', 2, 'sst_yan', T0 - 3 * 86400000);        // signed up 3 days ago
  mkAcc('xia', 3, 'sst_xia', T0 - 3600000);
  kv10.put('links', [
    { id: 'LINK-A-secret', members: [{ user: 'zoe', chat: 'zoechat' }, { user: 'yan', chat: 'yanchat' }], createdAt: 'x' },
    { id: 'LINK-B-secret', members: [{ user: 'xia', chat: 'xiachat' }, { user: 'yan', chat: 'yanchat2' }], createdAt: 'x' },
  ]);
  const core10 = new RelayCore({ kv: kv10, config: configFromEnv({ STATS_TOKEN: 'sekrit' }), now: () => t });
  const sess = (u, tok, chat) => { const c = new FakeConn(); core10.openConn(c, { ip: '10.0.0.1' }); core10.onMessage(c, JSON.stringify({ t: 'hello', v: 3, user: u, token: tok, chat })); return c; };
  const say10 = (c, o) => core10.onMessage(c, JSON.stringify(o));
  const zoe = sess('zoe', 'sst_zoe', 'zoechat'), yan = sess('yan', 'sst_yan', 'yanchat'), xia = sess('xia', 'sst_xia', 'xiachat'), yan2 = sess('yan', 'sst_yan', 'yanchat2');
  const today = () => kv10.get('stats:' + new Date(t).toISOString().slice(0, 10));

  say10(zoe, { t: 'msg', id: 'a1', parts: [{ kind: 'text', text: 'hi' }] });
  say10(zoe, { t: 'msg', id: 'a2', parts: [{ kind: 'text', text: 'hi again' }] });
  check('delivered message counts msgs and marks the link active', today().msgs === 2 && today().active.length === 1 && today().active[0] === 'LINK-A-secret');
  check('activation counted once per account, only within 24 h', today().activated === 1 && kv10.get('account:zoe').firstMsgAt === T0);
  say10(yan, { t: 'msg', id: 'b1', parts: [{ kind: 'text', text: 'late' }] }); // yan signed up 3 days ago
  check('a first message after 24 h is not an activation', today().activated === 1 && !!kv10.get('account:yan').firstMsgAt);
  say10(xia, { t: 'msg', id: 'c1', parts: [{ kind: 'text', text: 'second link' }] });
  check('a second link is activated and counted separately', today().activated === 2 && today().active.length === 2);
  yan2.close(4000); core10.onClose(yan2);
  say10(xia, { t: 'msg', id: 'c2', parts: [{ kind: 'text', text: 'nobody home' }] });
  check('peer_offline counts undelivered (and not msgs)', today().undelivered === 1 && today().msgs === 4);

  // earlier days: the same link on several days, plus an old link
  kv10.put('stats:2026-06-08', { msgs: 40, active: ['LINK-A-secret', 'LINK-OLD-secret'], accounts: 2, activated: 1 });
  kv10.put('stats:2026-06-09', { msgs: 40, active: ['LINK-A-secret'] });
  kv10.put('stats:2026-05-20', { msgs: 9, active: ['LINK-ANCIENT-secret'] });
  const rep = statsReport(kv10, t);
  check('wal counts distinct links over 7 days, not messages', rep.wal === 3 && rep.days.find(d => d.date === '2026-06-08').activeLinks === 2, JSON.stringify(rep));
  check('activation7d sums accounts and activated over 7 days', rep.activation7d.activated === 3 && rep.activation7d.accounts === 2, JSON.stringify(rep.activation7d));
  const flat = JSON.stringify(rep);
  check('report contains no user names, chat labels or link ids', !/zoe|yan|xia|legacy|chat|LINK-|secret|sst_/i.test(flat.replace(/activation|activated|activeLinks/g, '')), flat);

  const get10 = (headers, ip = '9.9.9.9') => core10.handleHttp({ method: 'GET', path: '/v1/stats', headers, body: '', ip });
  const off = new RelayCore({ kv: new MemKV(), config: configFromEnv({}), now: () => t });
  check('/v1/stats is 404 without STATS_TOKEN', (await off.handleHttp({ method: 'GET', path: '/v1/stats', headers: { authorization: 'Bearer x' }, body: '', ip: '' })).status === 404);
  check('/v1/stats is 401 with no or a wrong token', (await get10({})).status === 401 && (await get10({ authorization: 'Bearer nope' })).status === 401);
  const good = await get10({ authorization: 'Bearer sekrit' });
  check('/v1/stats is 200 with the right token and returns the report', good.status === 200 && JSON.parse(good.body).wal === 3);
  let last429 = 0; for (let i = 0; i < 30; i++) last429 = (await get10({ authorization: 'Bearer wrong' }, '8.8.8.8')).status;
  check('wrong stats tokens are rate limited per IP', last429 === 429);

  t += 100 * 86400000; core10.sweep();
  check('stats older than 90 days are swept', kv10.list('stats:').length === 0 || kv10.list('stats:').every(([k]) => k.slice(6) >= new Date(t - 90 * 86400000).toISOString().slice(0, 10)));
  check('...including the ancient one', !kv10.get('stats:2026-05-20'));
}

// ---- Phase 2a T1: message meta ----
{
  const kvm = new MemKV({ users: { alice: sha('ta'), bob: sha('tb'), carl: sha('tc') } });
  const corem = new RelayCore({ kv: kvm, config: configFromEnv({}), now: () => clock });
  kvm.put('links', [{ id: 'M1', members: [{ user: 'alice', chat: 'web' }, { user: 'bob', chat: 'api' }], createdAt: 'x' }, { id: 'M2', members: [{ user: 'alice', chat: 'w2' }, { user: 'carl', chat: 'c' }], createdAt: 'x' }]);
  corem.links = kvm.get('links');
  const sm = (u, t, chat, v) => { const c = new FakeConn(); corem.openConn(c, { ip: '1.2.3.4' }); corem.onMessage(c, JSON.stringify({ t: 'hello', v, user: u, token: t, chat })); return c; };
  const a = sm('alice', 'ta', 'web', 4), a2 = sm('alice', 'ta', 'w2', 4), b = sm('bob', 'tb', 'api', 4), cv3 = sm('carl', 'tc', 'c', 3);
  const send = (c, id, meta) => corem.onMessage(c, JSON.stringify({ t: 'msg', id, parts: [{ kind: 'text', text: 'hi' }], ...(meta === undefined ? {} : { meta }) }));
  send(a, 'm1', { hop: 2, label: 'agent' });
  check('meta is forwarded to v4 recipients', last(b, 'msg')?.meta?.hop === 2 && last(b, 'msg')?.meta?.label === 'agent');
  send(a2, 'm2', { hop: 2, label: 'agent' });
  check('meta is not forwarded to v3 recipients', last(cv3, 'msg') && !('meta' in last(cv3, 'msg')));
  for (const [i, bad] of [{ hop: 1, label: 'robot' }, { hop: 1.5, label: 'agent' }, { hop: -1, label: 'agent' }, { hop: 1, label: 'agent', extra: 1 }, 'str', [1], { hop: 1 }].entries()) {
    send(a, 'bad' + i, bad);
    check(`invalid meta is dropped, message still delivered (${i})`, last(b, 'msg')?.id === 'bad' + i && !('meta' in last(b, 'msg')));
  }
  send(a, 'big', { hop: 1, label: 'agent', pad: 'x'.repeat(600) });
  check('oversized meta is dropped', last(b, 'msg')?.id === 'big' && !('meta' in last(b, 'msg')));
  check('audit records the label but not the hop', kvm.audit.find(r => r.id === 'm1').label === 'agent' && !('hop' in kvm.audit.find(r => r.id === 'm1')));
}

// ---- Phase 2a T3: per-user rate limit ----
{
  const kvu = new MemKV({ users: { alice: sha('ta'), bob: sha('tb'), carl: sha('tc') } });
  const coreu = new RelayCore({ kv: kvu, config: configFromEnv({ RATE_MAX: '100', USER_RATE_MAX: '5' }), now: () => clock });
  kvu.put('links', [{ id: 'U1', members: [{ user: 'alice', chat: 'x' }, { user: 'bob', chat: 'b' }], createdAt: 'x' }, { id: 'U2', members: [{ user: 'alice', chat: 'y' }, { user: 'carl', chat: 'c' }], createdAt: 'x' }]);
  coreu.links = kvu.get('links');
  const su = (u, t, chat) => { const c = new FakeConn(); coreu.openConn(c, { ip: '3.4.5.6' }); coreu.onMessage(c, JSON.stringify({ t: 'hello', v: 4, user: u, token: t, chat })); return c; };
  const ax = su('alice', 'ta', 'x'), ay = su('alice', 'ta', 'y'); su('bob', 'tb', 'b'); su('carl', 'tc', 'c');
  let acks = [];
  for (let i = 0; i < 8; i++) { const c = i % 2 ? ay : ax; coreu.onMessage(c, JSON.stringify({ t: 'msg', id: 'u' + i, parts: [{ kind: 'text', text: 'hi' }] })); acks.push(last(c, 'ack')); }
  check('per-user rate limit across two links', acks.filter(a => a.delivered).length === 5 && acks[5].reason === 'rate_limited_user', JSON.stringify(acks.map(a => a.reason || 'ok')));
}

// ---- Phase 2a T6: abuse controls ----
{
  const DAY = 86400000;
  const T = Date.UTC(2026, 10, 1);
  const kvA = new MemKV({ users: { alice: sha('ta'), bob: sha('tb'), carol: sha('tc') } });
  const mkAcc = (n, id, createdAt, ghCreatedAt) => { kvA.put('account:' + n, { name: n, ghId: id, ghLogin: n, createdAt, ghCreatedAt }); kvA.put('gh:' + id, n); kvA.put('device:' + sha('sst_' + n), { id: 'dev-' + n, user: n, label: 'x', createdAt, lastSeenAt: T }); };
  mkAcc('newbie', 1, T - DAY, null);              // joined yesterday
  mkAcc('younggh', 2, T - 100 * DAY, T - 3 * DAY); // old on the relay, GitHub account 3 days old
  mkAcc('oldie', 3, T - 100 * DAY, T - 900 * DAY);
  const coreA = new RelayCore({ kv: kvA, config: configFromEnv({ PUBLIC_URL: 'https://r.test', IP_CONN_MAX: '3', MAX_OPEN_INVITES: '20', ADMIN_TOKEN: 'adm1n' }), now: () => T });
  let ipn = 0;
  const adm = (u, t) => { const c = new FakeConn(); coreA.openConn(c, { ip: '10.9.' + (ipn++) + '.1' }); coreA.onMessage(c, JSON.stringify({ t: 'hello', v: 4, user: u, token: t })); return c; };
  const say = (c, o) => coreA.onMessage(c, JSON.stringify(o));
  const errOf = (c) => last(c, 'error')?.code;

  // IP connection limit
  const ipConns = Array.from({ length: 5 }, () => { const c = new FakeConn(); coreA.openConn(c, { ip: '77.7.7.7' }); return c; });
  check('IP connection limit: the 4th open in a minute from one address is closed (4029)', ipConns.slice(0, 3).every(c => !c.closed) && ipConns[3].closed?.c === 4029 && ipConns[4].closed?.c === 4029);
  const other = new FakeConn(); coreA.openConn(other, { ip: '77.7.7.8' });
  check('...and another address is not affected', !other.closed);

  // new accounts
  const nb = adm('newbie', 'sst_newbie');
  for (let i = 0; i < 3; i++) say(nb, { t: 'pair_create', chat: 'n' + i });
  check('new account: 3 open invites are fine', nb.sent.filter(m => m.t === 'pair_code').length === 3);
  say(nb, { t: 'pair_create', chat: 'n3' });
  check('new GitHub account gets lower invite limits (and the error says when it lifts)', errOf(nb) === 'new_account_limit' && /until 2026-11-07/.test(last(nb, 'error').message), JSON.stringify(last(nb, 'error')));
  const yg = adm('younggh', 'sst_younggh');
  for (let i = 0; i < 3; i++) say(yg, { t: 'pair_create', chat: 'y' + i });
  say(yg, { t: 'pair_create', chat: 'y3' });
  check('an old relay account on a young GitHub account is limited too', errOf(yg) === 'new_account_limit' && /until 2026-11-28/.test(last(yg, 'error').message), JSON.stringify(last(yg, 'error')));
  const od = adm('oldie', 'sst_oldie');
  for (let i = 0; i < 10; i++) say(od, { t: 'pair_create', chat: 'o' + i });
  check('old account is not limited', od.sent.filter(m => m.t === 'pair_code').length === 10 && !errOf(od));
  const nb2 = adm('newbie', 'sst_newbie');
  for (let i = 0; i < 4; i++) say(nb2, { t: 'pair_create', chat: 'd' + i, for: 'someone' });
  check('new account: directed invites capped (3 a day) too', errOf(nb2) === 'new_account_limit' || nb2.sent.filter(m => m.t === 'pair_code').length <= 3);
  const legacy = adm('alice', 'ta');
  for (let i = 0; i < 6; i++) say(legacy, { t: 'pair_create', chat: 'l' + i });
  check('legacy (admin-token) users are never treated as new', legacy.sent.filter(m => m.t === 'pair_code').length === 6);

  // pending cap
  const mkInv = (code, owner, chat) => kvA.put('invite:' + code, { code, kind: 'pair', user: owner, chat, groupId: null, createdAt: T, exp: T + DAY, requester: null });
  for (let i = 0; i < 6; i++) mkInv('pend' + i + 'abcde', 'carol', 'cp' + i);
  const od2 = adm('oldie', 'sst_oldie');
  for (let i = 0; i < 6; i++) say(od2, { t: 'pair_accept', code: 'pend' + i + 'abcde', chat: 'op' + i });
  check('pending cap: a 6th request waiting for approval is refused (too_many_pending)', od2.sent.filter(m => m.t === 'pair_waiting').length === 5 && errOf(od2) === 'too_many_pending', JSON.stringify(od2.sent.map(m => m.t + (m.code ? ':' + m.code : ''))));
  for (let i = 0; i < 3; i++) mkInv('newp' + i + 'abcde', 'carol', 'cq' + i);
  const nb3 = adm('newbie', 'sst_newbie');
  for (let i = 0; i < 3; i++) say(nb3, { t: 'pair_accept', code: 'newp' + i + 'abcde', chat: 'np' + i });
  check('new account: only 2 requests may wait for approval', nb3.sent.filter(m => m.t === 'pair_waiting').length === 2 && errOf(nb3) === 'new_account_limit');

  // block
  const kvB = new MemKV({ users: { alice: sha('ta'), bob: sha('tb'), carol: sha('tc') } });
  const coreB = new RelayCore({ kv: kvB, config: configFromEnv({ PUBLIC_URL: 'https://r.test', IP_CONN_MAX: '1000' }), now: () => T });
  const ab = (u, t, chat) => { const c = new FakeConn(); coreB.openConn(c, { ip: '5.5.5.5' }); coreB.onMessage(c, JSON.stringify({ t: 'hello', v: 4, user: u, token: t, ...(chat ? { chat } : {}) })); return c; };
  const sb = (c, o) => coreB.onMessage(c, JSON.stringify(o));
  kvB.put('links', [{ id: 'B1', members: [{ user: 'alice', chat: 'a' }, { user: 'bob', chat: 'b' }], createdAt: 'x' }, { id: 'B2', members: [{ user: 'alice', chat: 'a2' }, { user: 'carol', chat: 'c' }], createdAt: 'x' }]);
  coreB.links = kvB.get('links');
  const aAdm = ab('alice', 'ta'), bAdm = ab('bob', 'tb'), cAdm = ab('carol', 'tc');
  const bSess = ab('bob', 'tb', 'b');
  sb(aAdm, { t: 'block', user: '@Bob' });
  check('block dissolves shared links', last(aAdm, 'blocked')?.user === 'bob' && coreB.links.length === 1 && coreB.links[0].id === 'B2' && last(bSess, 'unlinked'));
  check('...and leaves other links alone', coreB.links[0].members.length === 2);
  sb(bAdm, { t: 'pair_create', chat: 'bx', for: 'alice' });
  check('a blocked person can still make a directed invite (same reply)...', !!last(bAdm, 'pair_code'));
  sb(aAdm, { t: 'list_requests' });
  check('...but it never shows up for the person who blocked them', last(aAdm, 'requests').incoming.length === 0 && !last(aAdm, 'invite_for_you'));
  const bCode = last(bAdm, 'pair_code').code;
  sb(aAdm, { t: 'pair_accept', code: bCode, chat: 'za' });
  check("block: my pair_accept on their invite looks like a bad code", errOf(aAdm) === 'bad_code');
  sb(aAdm, { t: 'pair_create', chat: 'mine' }); const aCode = last(aAdm, 'pair_code').code;
  sb(bAdm, { t: 'pair_accept', code: aCode, chat: 'zb' });
  check("blocked user's pair_accept looks like a bad code", errOf(bAdm) === 'bad_code' && !last(bAdm, 'pair_waiting'));
  sb(aAdm, { t: 'block', user: 'nobody-here' });
  check('block of an unknown user succeeds', !!last(aAdm, 'blocked'));
  sb(aAdm, { t: 'list_blocks' });
  check('list_blocks lists them', last(aAdm, 'blocks').users.join() === 'bob,nobody-here');
  sb(aAdm, { t: 'unblock', user: 'bob' });
  sb(bAdm, { t: 'pair_accept', code: aCode, chat: 'zb' });
  check('unblock restores it', !!last(bAdm, 'pair_waiting'));
  sb(aAdm, { t: 'block', user: 'alice' });
  check('you cannot block yourself', errOf(aAdm) === 'bad_target');

  // report
  sb(aAdm, { t: 'report', user: 'carol', reason: 'spam\u0007 ' + 'x'.repeat(800) });
  const rep = coreB.kv.list('report:')[0]?.[1];
  check('report stored without content: reason capped, controls stripped, shared links counted', !!last(aAdm, 'reported') && rep.by === 'alice' && rep.user === 'carol' && rep.reason.length === 500 && !/[\u0000-\u001f]/.test(rep.reason) && rep.sharedLinks === 1 && !('text' in rep));
  sb(aAdm, { t: 'report', user: 'ghost-user', reason: 'x' });
  check('reporting an unknown user succeeds silently and stores nothing', !!last(aAdm, 'reported') && coreB.kv.list('report:').length === 1);
  for (let i = 0; i < 4; i++) sb(aAdm, { t: 'report', user: 'carol', reason: 'again' + i });
  sb(aAdm, { t: 'report', user: 'carol', reason: 'one too many' });
  check('6th report in a day is refused (too_many_reports)', errOf(aAdm) === 'too_many_reports');

  // suspend
  const cSess = ab('carol', 'tc', 'c');
  sb(cAdm, { t: 'pair_create', chat: 'cs' }); const cCode = last(cAdm, 'pair_code').code;
  coreB.suspend('carol', 'abuse');
  check('suspend closes live connections (4011)', cSess.closed?.c === 4011 && cAdm.closed?.c === 4011);
  const again = ab('carol', 'tc');
  check("suspended user can't connect", last(again, 'error')?.code === 'suspended' && again.closed?.c === 4011 && !last(again, 'welcome'));
  sb(bAdm, { t: 'pair_accept', code: cCode, chat: 'zc' });
  check("a suspended user's open invites stop working", errOf(bAdm) === 'bad_code');
  coreB.kv.del('suspended:carol');
  check('unsuspend restores', !!last(ab('carol', 'tc'), 'welcome'));

  // admin routes
  const req = (method, path, headers = {}, body = '') => coreB.handleHttp({ method, path, headers, body, ip: '9.9.9.9' });
  check('admin routes 404 without ADMIN_TOKEN', (await req('GET', '/v1/admin/reports', { authorization: 'Bearer x' })).status === 404);
  const reqA = (method, path, headers = {}, body = '') => coreA.handleHttp({ method, path, headers, body, ip: '9.9.9.9' });
  check('admin routes 401 with a wrong token', (await reqA('GET', '/v1/admin/reports', { authorization: 'Bearer nope' })).status === 401 && (await reqA('GET', '/v1/admin/reports')).status === 401);
  const good = { authorization: 'Bearer adm1n' };
  check('admin routes 200 with the right token', (await reqA('GET', '/v1/admin/reports', good)).status === 200);
  const sus = await reqA('POST', '/v1/admin/suspend', good, JSON.stringify({ user: 'alice', reason: 'test' }));
  check('POST /v1/admin/suspend suspends, unsuspend lifts', sus.status === 200 && !!kvA.get('suspended:alice') && (await reqA('POST', '/v1/admin/unsuspend', good, JSON.stringify({ user: 'alice' }))).status === 200 && !kvA.get('suspended:alice'));
  check('admin suspend rejects a bad username', (await reqA('POST', '/v1/admin/suspend', good, JSON.stringify({ user: '../x' }))).status === 400);
}

// ---- Phase 2a T7: my_activity ----
{
  const kvH = new MemKV({ users: { alice: sha('ta'), bob: sha('tb'), carl: sha('tc') } });
  const coreH = new RelayCore({ kv: kvH, config: configFromEnv({ AUDIT_TEXT: '1', IP_CONN_MAX: '1000' }), now: () => clock });
  const day = 86400000;
  const put = (o, ago = 0) => kvH.appendAudit({ ts: new Date(clock - ago).toISOString(), ...o });
  put({ ev: 'msg', from: 'alice', to: 'bob', linkId: 'L1', id: 'm1', text: 'SECRET-TEXT-1' });
  put({ ev: 'msg', from: 'bob', to: 'alice', linkId: 'L1', id: 'm2', text: 'SECRET-TEXT-2' });
  put({ ev: 'msg', from: 'bob', to: 'carl', linkId: 'L2', id: 'm3', text: 'not about alice' });
  put({ ev: 'receipt', from: 'bob', to: 'alice', status: 'read', linkId: 'L1', deviceId: 'dev-bob-secret' });
  put({ ev: 'paired', by: 'alice', linkId: 'L3', added: { user: 'carl', chat: 'x' } });
  put({ ev: 'login', user: 'alice', deviceId: 'my-device' });
  put({ ev: 'msg', from: 'alice', to: 'bob', linkId: 'L1', id: 'old', text: 'ancient' }, 40 * day);
  const c = new FakeConn(); coreH.openConn(c, { ip: '4.4.4.4' }); coreH.onMessage(c, JSON.stringify({ t: 'hello', v: 4, user: 'alice', token: 'ta' }));
  coreH.onMessage(c, JSON.stringify({ t: 'my_activity', sinceDays: 30 }));
  const ev = last(c, 'activity').events;
  const flat = JSON.stringify(ev);
  check('my_activity returns only my events', ev.length === 5 && !/not about alice/.test(flat) && ev.every(e => e.ts && e.ev));
  check('my_activity never returns text or device ids, even when the operator logs text', !/SECRET-TEXT|dev-bob|my-device|ancient/.test(flat) && ev.every(e => Object.keys(e).every(k => ['ts', 'ev', 'linkId', 'peer', 'status'].includes(k))), flat);
  check('my_activity names the other person and the receipt status', ev.some(e => e.ev === 'receipt' && e.peer === 'bob' && e.status === 'read') && ev.some(e => e.ev === 'paired' && e.peer === 'carl'));
  coreH.onMessage(c, JSON.stringify({ t: 'my_activity', sinceDays: 99999 }));
  check('my_activity caps the period at 30 days', !/ancient/.test(JSON.stringify(last(c, 'activity').events)) && last(c, 'activity').events.length === 5);
  coreH.onMessage(c, JSON.stringify({ t: 'my_activity', sinceDays: 1 }));
  check('my_activity respects a shorter period', last(c, 'activity').events.length === 5);
}

// ---- Phase 2a T8: retention sweeps and account deletion ----
{
  const DAY = 86400000;
  let t = Date.UTC(2026, 10, 1);
  const kvR = new MemKV({ users: { legacy: sha('tl') } });
  const mk = (n, id, extra = {}) => { kvR.put('account:' + n, { name: n, ghId: id, ghLogin: n, createdAt: t, lastActiveAt: t, ghCreatedAt: null, ...extra }); kvR.put('gh:' + id, n); };
  const dev = (n, tok, lastSeenAt = t) => kvR.put('device:' + sha(tok), { id: 'dev-' + n, user: n, label: 'x', createdAt: t, lastSeenAt });
  mk('idler', 1); dev('idler', 'sst_idler', t);             // device will go idle
  mk('gone', 2);                                              // no devices, no links, will be abandoned
  mk('busy', 3); dev('busy', 'sst_busy', t);
  mk('delme', 4); dev('delme', 'sst_delme', t);
  mk('friend', 5); dev('friend', 'sst_friend', t);
  const coreR = new RelayCore({ kv: kvR, config: configFromEnv({ PUBLIC_URL: 'https://r.test', IP_CONN_MAX: '1000' }), now: () => t });
  kvR.put('links', [{ id: 'R1', members: [{ user: 'delme', chat: 'a' }, { user: 'friend', chat: 'b' }], createdAt: 'x' }, { id: 'R2', members: [{ user: 'busy', chat: 'a' }, { user: 'friend', chat: 'c' }], createdAt: 'x' }]);
  coreR.links = kvR.get('links');
  kvR.put('report:old', { id: 'old', by: 'busy', user: 'idler', reason: 'x', at: t - 200 * DAY, sharedLinks: 0 });
  t += 200 * DAY;
  kvR.put('report:new', { id: 'new', by: 'busy', user: 'idler', reason: 'x', at: t - 10 * DAY, sharedLinks: 0 });
  // device idle for 200 days, report is 210 days old; "busy" and "friend" keep using theirs
  dev('busy', 'sst_busy', t - DAY); dev('friend', 'sst_friend', t - DAY); dev('delme', 'sst_delme', t - DAY);
  coreR.sweep();
  check('idle device swept', !kvR.get('device:' + sha('sst_idler')) && !!kvR.get('device:' + sha('sst_busy')));
  check('old report swept, recent one kept', !kvR.get('report:old') && !!kvR.get('report:new'));
  check('an account with no devices, links or activity for under a year is kept', !!kvR.get('account:gone') && !!kvR.get('account:idler'));
  t += 200 * DAY; // now 400 days since "gone" was active
  dev('busy', 'sst_busy', t - DAY); dev('friend', 'sst_friend', t - DAY); dev('delme', 'sst_delme', t - DAY);
  coreR.lastRetentionSweep = 0; coreR.sweep();
  check('abandoned account swept (with its gh: pointer)', !kvR.get('account:gone') && !kvR.get('gh:2') && !kvR.get('account:idler') );
  check('accounts with a device or a link are kept', !!kvR.get('account:busy') && !!kvR.get('account:friend'));

  // account deletion, on a relay with browser confirmation
  const coreC = new RelayCore({ kv: kvR, config: configFromEnv({ PUBLIC_URL: 'https://r.test', GITHUB_CLIENT_ID: 'c', GITHUB_CLIENT_SECRET: 's', IP_CONN_MAX: '1000' }), now: () => t });
  const hi = (u, tok, v = 4) => { const c = new FakeConn(); coreC.openConn(c, { ip: '2.2.2.2' }); coreC.onMessage(c, JSON.stringify({ t: 'hello', v, user: u, token: tok })); return c; };
  const sayC = (c, o) => coreC.onMessage(c, JSON.stringify(o));
  const del = hi('delme', 'sst_delme'); const fr = hi('friend', 'sst_friend');
  sayC(del, { t: 'pair_create', chat: 'a' }); sayC(del, { t: 'block', user: 'someone' });
  sayC(del, { t: 'account_delete' });
  const cr = last(del, 'confirm_required');
  check('account_delete needs browser confirmation', !!cr && cr.action === 'delete' && !!kvR.get('account:delme') && !last(del, 'account_deleted'));
  const page = await coreC.handleHttp({ method: 'GET', path: '/c/' + cr.id, headers: { cookie: 'ss_web=' + coreC.signSession({ u: 'delme', gh: 4, exp: t + 1e6 }) }, body: '', ip: '' });
  check('the confirm page says what deleting does', page.status === 200 && /Delete your Slopstream account/.test(page.body) && /can't be undone/.test(page.body));
  const csrf = kvR.get('confirm:' + cr.id).csrf;
  const done = await coreC.handleHttp({ method: 'POST', path: '/c/' + cr.id, headers: { cookie: 'ss_web=' + coreC.signSession({ u: 'delme', gh: 4, exp: t + 1e6 }) }, body: `csrf=${csrf}&decision=approve`, ip: '' });
  const left = [...kvR.m.keys()].filter(k => /delme|^gh:4$/.test(k) || (k.startsWith('device:') && kvR.get(k).user === 'delme'));
  check('...and after the click it removes everything', done.status === 200 && left.length === 0 && !coreC.links.some(l => l.members.some(m => m.user === 'delme')) && !!last(del, 'account_deleted'), left.join());
  check('...closing their connections, and ending their links for the friend', del.closed?.c === 4012 && coreC.links.length === 1 && coreC.links[0].id === 'R2');
  check('...and the audit log records it with the name only', kvR.audit.some(e => e.ev === 'account_deleted' && e.user === 'delme') && !JSON.stringify(kvR.audit.filter(e => e.ev === 'account_deleted')).includes('token'));
  // denying keeps the account
  sayC(fr, { t: 'account_delete' }); const cr2 = last(fr, 'confirm_required');
  const csrf2 = kvR.get('confirm:' + cr2.id).csrf;
  await coreC.handleHttp({ method: 'POST', path: '/c/' + cr2.id, headers: { cookie: 'ss_web=' + coreC.signSession({ u: 'friend', gh: 5, exp: t + 1e6 }) }, body: `csrf=${csrf2}&decision=deny`, ip: '' });
  check('cancelling in the browser keeps the account', !!kvR.get('account:friend') && !!last(fr, 'confirm_declined'));
  // legacy user: no second identity, so no confirmation
  const leg = hi('legacy', 'tl');
  sayC(leg, { t: 'account_delete' });
  check('account_delete for a legacy user works without confirmation', !!last(leg, 'account_deleted') && !(kvR.get('users') || {}).legacy && leg.closed?.c === 4012);
}

// ---- T2: client version gate ----
{
  const mkv = (env) => { const k = new MemKV({ users: { alice: sha('ta') } }); const c2 = new RelayCore({ kv: k, config: configFromEnv({ ...env }), now: () => clock }); return { c2, k }; };
  const hi = (c2, extra) => { const c = new FakeConn(); c2.openConn(c, { ip: '5.5.5.5' }); c2.onMessage(c, JSON.stringify({ t: 'hello', v: 3, user: 'alice', token: 'ta', ...extra })); return c; };
  const g = mkv({ MIN_CLIENT_VERSION: '0.3.0' });
  const old = hi(g.c2, { clientVersion: '0.2.1' });
  check('hello with clientVersion below MIN_CLIENT_VERSION -> upgrade_required + 4010', last(old, 'error')?.code === 'upgrade_required' && last(old, 'error')?.minVersion === '0.3.0' && old.closed?.c === 4010 && !last(old, 'welcome'));
  check('hello without clientVersion is refused when a minimum is set', hi(g.c2, {}).closed?.c === 4010);
  check('hello at the minimum is accepted', last(hi(g.c2, { clientVersion: '0.3.0' }), 'welcome')?.mode === 'admin');
  check('0.10.0 is newer than 0.9.0 (numeric compare)', last(hi(mkv({ MIN_CLIENT_VERSION: '0.9.0' }).c2, { clientVersion: '0.10.0' }), 'welcome') !== undefined);
  const free = mkv({});
  check('hello without clientVersion is allowed when no minimum is set', last(hi(free.c2, {}), 'welcome')?.mode === 'admin');
  const infoOf = async (c2) => JSON.parse((await c2.handleHttp({ method: 'GET', path: '/v1/info', body: '', ip: '' })).body);
  const gi = await infoOf(g.c2);
  check('/v1/info reports protocol 6, minClientVersion and requireE2E', gi.protocol === 6 && gi.minClientVersion === '0.3.0' && gi.requireE2E === false);
}

// ---- T12: key directory (protocol 5) ----
{
  const t = clock;
  const mkList = (user, ik, version, devs, extra = {}) => {
    const list = { v: 1, user, ik: ik.pub, version, issuedAt: t, devices: devs.map((d, i) => ({ keyId: keyId(d.pub), pub: d.pub, label: 'dev' + i, addedAt: t })), ...extra };
    return { list, sig: signDeviceList(list, ik.priv) };
  };
  const mk = (env = {}) => {
    const k = new MemKV({ users: { alice: sha('ta'), bob: sha('tb'), carol: sha('tc') } });
    const c2 = new RelayCore({ kv: k, config: configFromEnv({ IP_CONN_MAX: '1000', ...env }), now: () => clock });
    const hi = (u, tok, chat, extra = {}) => { const c = new FakeConn(); c2.openConn(c, { ip: '3.3.3.3' }); c2.onMessage(c, JSON.stringify({ t: 'hello', v: 5, user: u, token: tok, ...(chat ? { chat } : {}), ...extra })); return c; };
    const sy = (c, o) => c2.onMessage(c, JSON.stringify(o));
    return { c2, k, hi, sy };
  };
  const W = mk();
  const ikA = generateIdentity(), dkA = generateDevice(), dkA2 = generateDevice();
  const a = W.hi('alice', 'ta');
  const v1 = mkList('alice', ikA, 1, [dkA]);
  W.sy(a, { t: 'keys_publish', ...v1 });
  check('keys_publish accepts a valid list', last(a, 'keys_published')?.version === 1 && W.k.get('keys:alice').list.version === 1);
  const bad = { ...v1, sig: v1.sig.replace(/^./, v1.sig[0] === 'A' ? 'B' : 'A') };
  W.sy(a, { t: 'keys_publish', list: { ...v1.list, version: 2 }, sig: bad.sig });
  check('keys_publish rejects a bad signature', last(a, 'error')?.code === 'bad_signature');
  const other = mkList('bob', ikA, 2, [dkA]);
  W.sy(a, { t: 'keys_publish', ...other });
  check('keys_publish rejects a list for another user', last(a, 'error')?.code === 'bad_signature' && W.k.get('keys:alice').list.version === 1);
  W.sy(a, { t: 'keys_publish', ...v1 });
  check('keys_publish rejects a stale version', last(a, 'error')?.code === 'stale_version');
  const many = Array.from({ length: 21 }, () => generateDevice());
  W.sy(a, { t: 'keys_publish', ...mkList('alice', ikA, 5, many) });
  check('keys_publish rejects more than 20 devices', ['too_many_devices', 'bad_signature'].includes(last(a, 'error')?.code) && W.k.get('keys:alice').list.version === 1);
  const small = mk({ MAX_DEVICES: '1' }); const sa = small.hi('alice', 'ta');
  small.sy(sa, { t: 'keys_publish', ...mkList('alice', ikA, 1, [dkA, dkA2]) });
  check('keys_publish honours the configured device cap', last(sa, 'error')?.code === 'too_many_devices');
  W.sy(a, { t: 'keys_publish', ...mkList('alice', ikA, 2, [dkA, dkA2]) });
  check('a newer list from the same identity key replaces it without confirmation', last(a, 'keys_published')?.version === 2 && W.k.get('keys:alice').list.devices.length === 2);
  const mkey = { v: 1, user: 'alice', ik: ikA.pub, version: 3, issuedAt: t, devices: [{ keyId: 'AAAAAAAAAAAAAAAA', pub: dkA.pub, label: 'x', addedAt: t }] };
  W.sy(a, { t: 'keys_publish', list: mkey, sig: signDeviceList(mkey, ikA.priv) });
  check('keys_publish rejects a keyId that does not match its key', last(a, 'error')?.code === 'bad_signature');

  // identity change: no confirmation on a relay without GitHub, browser confirmation on one with
  const ikA2 = generateIdentity();
  W.sy(a, { t: 'keys_publish', ...mkList('alice', ikA2, 3, [dkA]) });
  check('an identity change on a relay without confirmation goes through (and is audited)', last(a, 'keys_published')?.version === 3 && W.k.audit.some(e => e.ev === 'keys_reset' && e.user === 'alice'));
  const C = mk({ PUBLIC_URL: 'https://r.test', GITHUB_CLIENT_ID: 'c', GITHUB_CLIENT_SECRET: 's' });
  C.k.put('account:alice', { name: 'alice', ghId: 21, ghLogin: 'alice', createdAt: t, ghCreatedAt: null }); C.k.put('gh:21', 'alice');
  C.k.put('device:' + sha('sst_alice'), { id: 'dev-a', user: 'alice', label: 'x', createdAt: t, lastSeenAt: t });
  const ca = C.hi('alice', 'sst_alice');
  C.sy(ca, { t: 'keys_publish', ...mkList('alice', ikA, 1, [dkA]) });
  check('the first publish needs no confirmation', last(ca, 'keys_published')?.version === 1);
  C.sy(ca, { t: 'keys_publish', ...mkList('alice', ikA2, 2, [dkA]) });
  const cr = last(ca, 'confirm_required');
  check('identity change needs browser confirmation', !!cr && cr.action === 'reset_keys' && C.k.get('keys:alice').list.ik === ikA.pub);
  const sess = C.c2.signSession({ u: 'alice', gh: 21, exp: t + 1e6 });
  const pg = await C.c2.handleHttp({ method: 'GET', path: '/c/' + cr.id, headers: { cookie: 'ss_web=' + sess }, body: '', ip: '' });
  check('the confirm page says what replacing keys does', pg.status === 200 && /Replace your Slopstream security keys/.test(pg.body));
  const csrf = C.k.get('confirm:' + cr.id).csrf;
  await C.c2.handleHttp({ method: 'POST', path: '/c/' + cr.id, headers: { cookie: 'ss_web=' + sess }, body: `csrf=${csrf}&decision=approve`, ip: '' });
  check('...and after Approve the new list is stored', C.k.get('keys:alice').list.ik === ikA2.pub && !!last(ca, 'keys_published'));
  C.sy(ca, { t: 'keys_publish', ...mkList('alice', ikA, 3, [dkA]) });
  const cr2 = last(ca, 'confirm_required');
  await C.c2.handleHttp({ method: 'POST', path: '/c/' + cr2.id, headers: { cookie: 'ss_web=' + sess }, body: `csrf=${C.k.get('confirm:' + cr2.id).csrf}&decision=deny`, ip: '' });
  check('...and after Deny the stored list is unchanged', C.k.get('keys:alice').list.ik === ikA2.pub && !!last(ca, 'confirm_declined'));

  // keys_get access rules
  const G = mk();
  const ikB = generateIdentity(), dkB = generateDevice(), ikC = generateIdentity(), dkC = generateDevice();
  const ga = G.hi('alice', 'ta'), gb = G.hi('bob', 'tb'), gc = G.hi('carol', 'tc');
  G.sy(ga, { t: 'keys_publish', ...mkList('alice', ikA, 1, [dkA]) });
  G.sy(gb, { t: 'keys_publish', ...mkList('bob', ikB, 1, [dkB]) });
  G.sy(gc, { t: 'keys_publish', ...mkList('carol', ikC, 1, [dkC]) });
  const got = (c, user, code) => { G.sy(c, { t: 'keys_get', user, ...(code ? { code } : {}) }); return [...c.sent].reverse().find(m => m.t === 'keys' && m.user === user); };
  check('keys_get: a stranger gets null', got(gb, 'alice').list === null);
  check('keys_get: a name nobody uses gets the same null', got(gb, 'nobody-here').list === null);
  check('keys_get: you get your own', got(ga, 'alice').list?.ik === ikA.pub);
  G.sy(ga, { t: 'pair_create', chat: 'web' });
  const gcode = last(ga, 'pair_code').code;
  check('keys_get: the holder of an open invite code gets the inviter\'s keys', got(gb, 'alice', gcode).list?.ik === ikA.pub);
  check('...but not someone else\'s keys with it', got(gb, 'carol', gcode).list === null);
  G.sy(gb, { t: 'pair_accept', code: gcode, chat: 'api' });
  check('keys_get: the inviter gets the joiner\'s keys while the request is pending', got(ga, 'bob').list?.ik === ikB.pub);
  check('...and the joiner still gets the inviter\'s', got(gb, 'alice').list?.ik === ikA.pub);
  check('...a third person gets nothing', got(gc, 'alice').list === null && got(gc, 'bob').list === null);
  G.sy(ga, { t: 'pair_decision', code: gcode, ok: true });
  check('keys_get: linked peers get each other\'s', got(ga, 'bob').list?.ik === ikB.pub && got(gb, 'alice').list?.ik === ikA.pub);
  check('...still nothing for carol, who shares no link', got(gc, 'alice').list === null);
  G.sy(ga, { t: 'block', user: 'bob' });
  check('keys_get: after a block you get nothing', got(gb, 'alice').list === null);

  // members carry keyId
  const H = mk();
  const ha = H.hi('alice', 'ta'), hb = H.hi('bob', 'tb');
  H.sy(ha, { t: 'pair_create', chat: 'web' }); const hc = last(ha, 'pair_code').code;
  H.sy(hb, { t: 'pair_accept', code: hc, chat: 'api' }); H.sy(ha, { t: 'pair_decision', code: hc, ok: true });
  const kid = keyId(dkB.pub);
  const sa2 = H.hi('alice', 'ta', 'web', { keyId: keyId(dkA.pub) });
  const sb2 = H.hi('bob', 'tb', 'api', { keyId: kid });
  check('members carry keyId', last(sa2, 'members')?.members[0].keyId === kid && last(sb2, 'welcome').members[0].keyId === keyId(dkA.pub));
  sb2.close(1000, 'x'); H.c2.onClose(sb2);
  const sb3 = H.hi('bob', 'tb', 'api', { keyId: 'not a key id' });
  check('a malformed keyId is ignored, not trusted', sb3.meta.keyId === null && last(sa2, 'members')?.members[0].keyId === null);
}

// ---- T14: encrypted frames at the relay ----
{
  const mkw = (env = {}) => {
    const k = new MemKV({ users: { alice: sha('ta'), bob: sha('tb') } });
    const c2 = new RelayCore({ kv: k, config: configFromEnv({ IP_CONN_MAX: '1000', ...env }), now: () => clock });
    const hi = (u, tok, chat, extra = {}) => { const c = new FakeConn(); c2.openConn(c, { ip: '4.4.4.4' }); c2.onMessage(c, JSON.stringify({ t: 'hello', v: 5, user: u, token: tok, ...(chat ? { chat } : {}), ...extra })); return c; };
    const sy = (c, o) => c2.onMessage(c, JSON.stringify(o));
    const a = hi('alice', 'ta'), b = hi('bob', 'tb');
    sy(a, { t: 'pair_create', chat: 'web' }); const code = last(a, 'pair_code').code;
    sy(b, { t: 'pair_accept', code, chat: 'api' }); sy(a, { t: 'pair_decision', code, ok: true });
    return { c2, k, hi, sy };
  };
  const b64 = (n) => crypto.randomBytes(n).toString('base64url');
  const W = mkw();
  const sa = W.hi('alice', 'ta', 'web', { keyId: 'AAAAAAAAAAAAAAAA' }), sb = W.hi('bob', 'tb', 'api', { keyId: 'BBBBBBBBBBBBBBBB' });
  const enc = (o = {}) => ({ t: 'msg', id: 'e1', toKey: 'BBBBBBBBBBBBBBBB', contextId: 'e1', sentAt: clock, enc: b64(32), ct: b64(300), ...o });
  const f = enc(); W.sy(sa, f);
  const got = last(sb, 'msg');
  check('encrypted msg is forwarded with fromKey, toKey, sentAt, enc, ct and no parts', got?.fromKey === 'AAAAAAAAAAAAAAAA' && got.toKey === 'BBBBBBBBBBBBBBBB' && got.enc === f.enc && got.ct === f.ct && got.sentAt === f.sentAt && !got.parts && last(sa, 'ack')?.delivered === true);
  const ev = W.k.audit.filter(e => e.ev === 'msg').pop();
  check('audit has metadata only for an encrypted message', ev.encrypted === true && ev.bytes === f.ct.length && !('ct' in ev) && !('enc' in ev) && !('text' in ev));
  W.sy(sa, enc({ id: 'e2', toKey: 'CCCCCCCCCCCCCCCC' }));
  const nk = last(sa, 'ack');
  check('toKey that is not the online device -> device_changed with the fresh members', nk.delivered === false && nk.reason === 'device_changed' && nk.members?.[0]?.keyId === 'BBBBBBBBBBBBBBBB');
  for (const [name, o] of [['short enc', { enc: b64(16) }], ['non-b64u ct', { ct: 'not base64 !!' }], ['empty ct', { ct: '' }], ['oversized ct', { ct: b64(8000 * 3 + 4096) }], ['bad toKey', { toKey: 'x' }], ['non-integer sentAt', { sentAt: 'now' }]]) {
    W.sy(sa, enc({ id: 'x-' + name, ...o }));
    check(`bad envelope (${name}) -> nack bad_message`, last(sa, 'ack')?.reason === 'bad_message');
  }
  const E = mkw({ REQUIRE_E2E: '1' });
  const ea = E.hi('alice', 'ta', 'web', { keyId: 'AAAAAAAAAAAAAAAA' }), eb = E.hi('bob', 'tb', 'api', { keyId: 'BBBBBBBBBBBBBBBB' });
  E.sy(ea, { t: 'msg', id: 'p1', parts: [{ kind: 'text', text: 'plain' }] });
  check('REQUIRE_E2E refuses plaintext with encryption_required, and delivers nothing', last(ea, 'ack')?.reason === 'encryption_required' && !last(eb, 'msg'));
  E.sy(ea, enc({ id: 'p2' }));
  check('REQUIRE_E2E still routes encrypted messages', last(ea, 'ack')?.delivered === true && !!last(eb, 'msg'));
  const info = JSON.parse((await E.c2.handleHttp({ method: 'GET', path: '/v1/info', body: '', ip: '' })).body);
  check('/v1/info reports requireE2E true when set', info.requireE2E === true);
}


// ---- Phase 4a T3: protocol 6 (capabilities, bigger encrypted frames, a byte budget) ----
{
  const mk = (env = {}) => {
    const k = new MemKV({ users: { alice: sha('ta'), bob: sha('tb') } });
    const c2 = new RelayCore({ kv: k, config: configFromEnv({ IP_CONN_MAX: '1000', ...env }), now: () => clock });
    const hi = (u, tok, chat, extra = {}) => { const c = new FakeConn(); c2.openConn(c, { ip: '5.5.5.5' }); c2.onMessage(c, JSON.stringify({ t: 'hello', v: 6, user: u, token: tok, ...(chat ? { chat } : {}), ...extra })); return c; };
    const sy = (c, o) => c2.onMessage(c, JSON.stringify(o));
    const a = hi('alice', 'ta'), b = hi('bob', 'tb');
    sy(a, { t: 'pair_create', chat: 'web' }); const code = last(a, 'pair_code').code;
    sy(b, { t: 'pair_accept', code, chat: 'api' }); sy(a, { t: 'pair_decision', code, ok: true });
    return { c2, k, hi, sy };
  };
  const b64 = (n) => crypto.randomBytes(n).toString('base64url');
  const frame = (o = {}) => ({ t: 'msg', id: 'big1', toKey: 'BBBBBBBBBBBBBBBB', contextId: 'big1', sentAt: clock, enc: b64(32), ct: b64(150 * 1024), ...o });
  const W = mk();
  const sa = W.hi('alice', 'ta', 'web', { keyId: 'AAAAAAAAAAAAAAAA', caps: ['att1', 'patch1'] });
  const sb = W.hi('bob', 'tb', 'api', { keyId: 'BBBBBBBBBBBBBBBB', caps: ['att1', 'x'.repeat(20)] }); // invalid caps are dropped whole
  check('caps validated and forwarded in members', JSON.stringify(last(sb, 'members')?.members?.[0]?.caps) === '["att1","patch1"]' && JSON.stringify(last(sa, 'welcome')?.members?.[0]?.caps) === '[]' && sb.meta.caps.length === 0, JSON.stringify(last(sb, 'members')));
  W.sy(sa, frame());
  check('v6 sender: 200 KiB encrypted frame delivered to a v6 peer', last(sa, 'ack')?.delivered === true && !!last(sb, 'msg'), JSON.stringify(last(sa, 'ack')));
  const info = JSON.parse((await W.c2.handleHttp({ method: 'GET', path: '/v1/info', body: '', ip: '' })).body);
  check('/v1/info has maxPayloadBytes', info.maxPayloadBytes === 262144 && last(sa, 'welcome')?.maxPayloadBytes === 262144);
  const old = mk();
  const oa = old.hi('alice', 'ta', 'web', { keyId: 'AAAAAAAAAAAAAAAA' }), ob = old.hi('bob', 'tb', 'api', { keyId: 'BBBBBBBBBBBBBBBB', v: 5 });
  old.sy(oa, frame());
  check('same frame to a v5 peer -> nack peer_too_old', last(oa, 'ack')?.reason === 'peer_too_old' && !last(ob, 'msg'), JSON.stringify(last(oa, 'ack')));
  const v5 = old.hi('alice', 'ta', 'web2', { v: 5 }); // a v5 connection still gets the old limits
  const big = new FakeConn(); old.c2.openConn(big, { ip: '6.6.6.6' }); old.c2.onMessage(big, JSON.stringify({ t: 'hello', v: 5, user: 'alice', token: 'ta' }));
  old.c2.onMessage(big, JSON.stringify({ t: 'ping', pad: 'x'.repeat(70000) }));
  check('v5 connection still closed above 65536', big.closed?.c === 1009);
  const huge = new FakeConn(); old.c2.openConn(huge, { ip: '6.6.6.7' }); old.c2.onMessage(huge, JSON.stringify({ t: 'hello', v: 6, user: 'alice', token: 'ta' }));
  old.c2.onMessage(huge, JSON.stringify({ t: 'ping', pad: 'x'.repeat(400000) }));
  check('a v6 connection is closed above MAX_FRAME_BYTES', huge.closed?.c === 1009);
  const B = mk({ RATE_BYTES_MAX: '300000', RATE_MAX: '100' });
  const ba = B.hi('alice', 'ta', 'web', { keyId: 'AAAAAAAAAAAAAAAA' }); B.hi('bob', 'tb', 'api', { keyId: 'BBBBBBBBBBBBBBBB' });
  B.sy(ba, frame({ id: 'b1', ct: b64(150 * 1024) })); const first = last(ba, 'ack');
  B.sy(ba, frame({ id: 'b2', ct: b64(150 * 1024) }));
  check('byte budget -> rate_limited_bytes (and the first one went through)', first.delivered === true && last(ba, 'ack')?.reason === 'rate_limited_bytes', JSON.stringify(last(ba, 'ack')));
  const tooBig = mk({ MAX_PAYLOAD_BYTES: '1000' }); const ta = tooBig.hi('alice', 'ta', 'web', { keyId: 'AAAAAAAAAAAAAAAA' }); tooBig.hi('bob', 'tb', 'api', { keyId: 'BBBBBBBBBBBBBBBB' });
  tooBig.sy(ta, frame({ ct: b64(9000) }));
  check('a ciphertext over the payload cap is bad_message', last(ta, 'ack')?.reason === 'bad_message');
}

// ---- Phase 2.5: device versions and /v1/stats versions ----
{
  const T0 = Date.UTC(2026, 10, 30, 12, 0, 0);
  let t = T0;
  const kvV = new MemKV();
  const mk = (n, id, tok, extra = {}) => { kvV.put('account:' + n, { name: n, ghId: id, ghLogin: 'gh-' + n, createdAt: T0 - 86400000 * 40 }); kvV.put('device:' + sha(tok), { id: 'devid-' + n + tok, user: n, label: 'laptop-of-' + n, createdAt: T0 - 86400000 * 40, lastSeenAt: T0 - 5000, ...extra }); };
  mk('vera', 1, 'sst_v1'); mk('wade', 2, 'sst_w1');
  const coreV = new RelayCore({ kv: kvV, config: configFromEnv({}), now: () => t });
  const hi = (u, tok, cv) => { const c = new FakeConn(); coreV.openConn(c, { ip: '1.1.1.1' }); coreV.onMessage(c, JSON.stringify({ t: 'hello', v: 3, user: u, token: tok, ...(cv ? { clientVersion: cv } : {}) })); return c; };
  const dkey = (tok) => 'device:' + sha(tok);
  hi('vera', 'sst_v1', '0.6.0');
  check('hello stores clientVersion on the device', kvV.get(dkey('sst_v1')).clientVersion === '0.6.0');
  const seen = kvV.get(dkey('sst_v1')).lastSeenAt;
  t += 60000; hi('vera', 'sst_v1', '0.6.0');
  check('same version within the hour is not rewritten', kvV.get(dkey('sst_v1')).lastSeenAt === seen);
  hi('vera', 'sst_v1', '0.7.0');
  check('a version change is written even within the hour', kvV.get(dkey('sst_v1')).clientVersion === '0.7.0' && kvV.get(dkey('sst_v1')).lastSeenAt === t);

  // windows: wade 0.6.0 (seen now-ish), extra devices for vera and others
  kvV.put(dkey('sst_w1'), { ...kvV.get(dkey('sst_w1')), clientVersion: '0.6.0', lastSeenAt: t - 86400000 });
  mk('xena', 3, 'sst_x1', { clientVersion: '0.6.0', lastSeenAt: t - 2 * 86400000 });
  mk('xena', 3, 'sst_x2', { clientVersion: '0.6.0', lastSeenAt: t - 3 * 86400000 });
  mk('yuri', 4, 'sst_y1', { clientVersion: '0.5.0', lastSeenAt: t - 20 * 86400000 });
  mk('zed', 5, 'sst_z1', { clientVersion: '0.4.0', lastSeenAt: t - 60 * 86400000 });
  mk('quin', 6, 'sst_q1', { lastSeenAt: t - 86400000 });
  mk('quin', 6, 'sst_q2', { lastSeenAt: t - 20 * 86400000 });
  const rep = statsReport(kvV, t);
  const find = (arr, v) => arr.find(x => x.version === v);
  check('stats versions: counts devices and people per version in 7 and 30 days',
    find(rep.versions.last7d, '0.6.0')?.devices === 3 && find(rep.versions.last7d, '0.6.0')?.people === 2 && find(rep.versions.last7d, '0.7.0')?.people === 1 && !find(rep.versions.last7d, '0.5.0') && find(rep.versions.last30d, '0.5.0')?.people === 1 && rep.versions.last7d[0].version === '0.7.0', JSON.stringify(rep.versions));
  check('stats versions: devices with no version are unknown, old devices fall out of the window', rep.versions.unknown7d === 1 && !find(rep.versions.last30d, '0.4.0') && rep.versions.last7d.length === 2, JSON.stringify(rep.versions));
  const flat = JSON.stringify(rep);
  check('stats report contains no username, GitHub login, device label or device id', !/vera|wade|xena|yuri|zed|quin|gh-|laptop-of|devid-/.test(flat), flat);
}

// ---- Phase 2.5: /v1/admin/accounts ----
{
  const T0 = Date.UTC(2026, 10, 30, 12, 0, 0), D = 86400000;
  const kvQ = new MemKV({ users: { legacy_lou: sha('ll') } });
  const mkA = (n, id, extra = {}) => kvQ.put('account:' + n, { name: n, ghId: id, ghLogin: 'login-' + n, createdAt: T0 - 40 * D, lastActiveAt: T0 - 40 * D, ...extra });
  const mkD = (n, tag, extra = {}) => kvQ.put('device:' + sha('tokenfor' + tag), { id: 'DEVID-' + tag, user: n, label: 'LABEL-' + tag, createdAt: T0 - 40 * D, lastSeenAt: T0 - 40 * D, ...extra });
  mkA('amy', 111111, { lastActiveAt: T0 - 3 * D, firstMsgAt: T0 - 30 * D });
  mkD('amy', 'a1', { lastSeenAt: T0 - 2 * 3600000, clientVersion: '0.6.0' });
  mkD('amy', 'a2', { lastSeenAt: T0 - 10 * D, clientVersion: '0.5.0' });
  mkA('ben', 222222, { lastActiveAt: T0 - 15 * D });
  mkD('ben', 'b1', { lastSeenAt: T0 - 3 * D, clientVersion: '0.5.0' });
  mkA('cat', 333333, { lastActiveAt: T0 - 60 * D });
  kvQ.put('suspended:cat', { at: T0 });
  kvQ.put('links', [
    { id: 'LINKID-SECRET-1', members: [{ user: 'amy', chat: 'CHATLABEL-1' }, { user: 'ben', chat: 'CHATLABEL-2' }], createdAt: 1 },
    { id: 'LINKID-SECRET-2', members: [{ user: 'amy', chat: 'CHATLABEL-3' }, { user: 'legacy_lou', chat: 'CHATLABEL-4' }], createdAt: 1 },
  ]);
  const coreQ = new RelayCore({ kv: kvQ, config: configFromEnv({ ADMIN_TOKEN: 'adm' }), now: () => T0 });
  const coreQoff = new RelayCore({ kv: new MemKV(), config: configFromEnv({}), now: () => T0 });
  const get = (c, path, query = '', headers = { authorization: 'Bearer adm' }) => c.handleHttp({ method: 'GET', path, query, headers, body: '', ip: '8.8.8.8' });
  check('accounts: 404 when ADMIN_TOKEN is unset, 401 with a wrong token', (await get(coreQoff, '/v1/admin/accounts')).status === 404 && (await get(coreQ, '/v1/admin/accounts', '', { authorization: 'Bearer no' })).status === 401);
  const r = await get(coreQ, '/v1/admin/accounts');
  const body = JSON.parse(r.body);
  const amy = body.accounts.find(a => a.user === 'amy'), ben = body.accounts.find(a => a.user === 'ben');
  check('accounts: rows have the right counts, version and lastSeenAt',
    r.status === 200 && amy.devices === 2 && amy.links === 2 && amy.version === '0.6.0' && amy.lastSeenAt === T0 - 2 * 3600000 && amy.github === 'login-amy' && amy.firstMessageAt === T0 - 30 * D && ben.firstMessageAt === null && ben.lastSeenAt === T0 - 3 * D && ben.links === 1, r.body);
  check('accounts: sorted by last seen, limit applies, summary counts',
    body.accounts.map(a => a.user).join() === 'amy,ben,cat,legacy_lou' && body.summary.total === 4 && body.summary.active7d === 2 && body.summary.active30d === 2 && body.summary.suspended === 1 &&
    JSON.parse((await get(coreQ, '/v1/admin/accounts', 'limit=1')).body).accounts.length === 1 && body.accounts.find(a => a.user === 'cat').suspended === true, r.body);
  const lou = body.accounts.find(a => a.user === 'legacy_lou');
  check('accounts: legacy token users listed with kind token', lou.kind === 'token' && lou.github === null && lou.createdAt === null && lou.version === null && lou.links === 1 && lou.lastSeenAt === null);
  check('accounts: output never contains device labels, device ids, token hashes, chat labels or ghId', !/LABEL|DEVID|CHATLABEL|LINKID|111111|222222|333333|tokenfor/.test(r.body) && !new RegExp(sha('tokenfor' + 'a1')).test(r.body) && !new RegExp(sha('ll')).test(r.body), r.body);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
