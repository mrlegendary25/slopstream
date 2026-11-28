// Replay protection (design 4.3): message ids seen in the last 15 minutes, kept on disk so a restart doesn't forget them.
// <home>/seen/<chat>.json = { "<id>": <ms> }. One bridge per chat writes it, so atomic temp+rename is enough.
import fs from 'node:fs';
import path from 'node:path';
import { defaultHome } from './config.js';

export const SEEN_TTL_MS = 15 * 60 * 1000;
export const seenFile = (chat, home = defaultHome()) => path.join(home, 'seen', `${chat}.json`);

export function makeSeen({ chat, home = defaultHome(), now = () => Date.now() }) {
  let ids = {};
  try { ids = JSON.parse(fs.readFileSync(seenFile(chat, home), 'utf8')) || {}; } catch { ids = {}; }
  const prune = () => { const t = now(); for (const [k, v] of Object.entries(ids)) if (!(t - v < SEEN_TTL_MS)) delete ids[k]; };
  const save = () => {
    try {
      fs.mkdirSync(path.dirname(seenFile(chat, home)), { recursive: true, mode: 0o700 });
      const tmp = `${seenFile(chat, home)}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(ids), { mode: 0o600 });
      fs.renameSync(tmp, seenFile(chat, home));
    } catch { /* the in-memory set still protects this run */ }
  };
  prune();
  return {
    has(id) { prune(); return Object.hasOwn(ids, id); },
    add(id) { prune(); ids[id] = now(); save(); },
    size: () => Object.keys(ids).length,
  };
}
