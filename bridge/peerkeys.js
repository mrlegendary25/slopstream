// What a bridge knows about each peer's keys: fetched from the relay, verified against the pin, and cached.
// Decision E7: a key change blocks that person until the human runs `slopstream verify`. There is no "send anyway".
//   status 'ok'          verified list under the pinned identity key
//   status 'blocked'     key_changed, rollback or a list that doesn't verify (reason says which)
//   status 'unavailable' we pinned this person before, but the relay now has no list for them
//   status 'none'        never published keys (an older slopstream)
import { verifyDeviceList } from './crypto/keys.js';
import { getPin, pin as setPin, recordChange } from './peers.js';

export const RECHECK_BLOCKED_MS = 5000; // a blocked peer is looked at again when it matters, at most this often
export const REFRESH_MS = Number(process.env.SLOPSTREAM_KEY_REFRESH_MS) || 10 * 60 * 1000; // the env knob is for tests

export function makePeerKeys({ host, home, fetchList, alert = () => {}, log = () => {}, now = () => Date.now() }) {
  const state = new Map();  // user -> { status, reason?, list?, devices?, checkedAt }
  const alerted = new Set(); // `${user}:${ik}` we already told the human about
  const inflight = new Map();

  async function run(user) {
    let r;
    try { r = await fetchList(user); } catch (e) { log({ ev: 'peer_keys_unreachable', user, why: e.message }); return state.get(user) || { status: 'unknown', checkedAt: now() }; }
    const cur = getPin(host, user, home);
    let st;
    if (!r || !r.list) {
      st = { status: cur?.ik ? 'unavailable' : 'none', checkedAt: now() };
    } else {
      const p = cur ? { ik: cur.ik, dlVersion: cur.dlVersion } : null;
      const v = verifyDeviceList(r.list, r.sig, user, p);
      if (!v.ok) {
        if (v.reason === 'key_changed') {
          recordChange(host, user, r.list.ik, home);
          const key = `${user}:${r.list.ik}`;
          if (!alerted.has(key)) { alerted.add(key); alert({ user, reason: 'key_changed' }); }
        } else {
          const key = `${user}:${v.reason}:${r.list.version}`;
          if (!alerted.has(key)) { alerted.add(key); alert({ user, reason: v.reason }); }
        }
        log({ ev: 'peer_blocked', user, reason: v.reason });
        st = { status: 'blocked', reason: v.reason, checkedAt: now() };
      } else {
        const res = setPin(host, user, { ik: r.list.ik, verified: false, via: 'tofu', dlVersion: r.list.version }, home);
        const devices = new Map(r.list.devices.map((d) => [d.keyId, d.pub]));
        st = { status: 'ok', list: r.list, devices, verified: !!res.pin.verified, checkedAt: now() };
      }
    }
    state.set(user, st);
    return st;
  }

  // Looks the person up now (one lookup at a time per person).
  const check = (user) => {
    if (!inflight.has(user)) inflight.set(user, run(user).finally(() => inflight.delete(user)));
    return inflight.get(user);
  };
  // The cached answer; a blocked or not-yet-seen peer is re-checked first, because the human may just have run `verify`.
  async function current(user) {
    const st = state.get(user);
    if (!st || (st.status !== 'ok' && now() - st.checkedAt >= RECHECK_BLOCKED_MS)) return check(user);
    return st;
  }
  const peek = (user) => state.get(user) || null;
  return { check, current, peek, refreshAll: (users) => Promise.all([...new Set(users)].map(check)) };
}
