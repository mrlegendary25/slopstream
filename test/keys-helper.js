// Gives a test identity its keys the way the CLI would on first use: made locally, published as a signed device list.
import { admin } from '../bridge/net.js';
import { ensureKeys } from '../bridge/keys-local.js';

export async function provision(cfg, home) {
  const ws = await admin(cfg);
  try { return await ensureKeys(cfg, ws, { home }); } finally { ws.close(); }
}
