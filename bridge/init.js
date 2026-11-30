// `slopstream init <chat> [--agent <id>]`: wire a project folder up to slopstream through the agent's adapter (bridge/adapters/<id>).
// Safe to run again: each adapter replaces its own entry and its own marked rules block, and leaves everything else alone.
// `slopstream uninit` is the reverse: it removes exactly what init wrote.

import path from 'node:path';
import { requireAdapter, adapterIds } from './adapters/index.js';
import { SERVER_PATH, CLI_PATH, HOOK_PATH, removeTomlTables } from './adapters/util.js';
import { installClaudeHooks } from './adapters/claude/index.js';

export const NAME_RE = /^[a-zA-Z0-9._-]{1,40}$/;
export { SERVER_PATH, CLI_PATH, HOOK_PATH, removeTomlTables, installClaudeHooks };

function homeEnv({ homeDir, env }) {
  const hd = homeDir || env.SLOPSTREAM_HOME;
  // An explicit home (the demo) is a throwaway identity: keep it out of the real keychain too.
  return hd ? { SLOPSTREAM_HOME: path.resolve(hd), ...(homeDir ? { SLOPSTREAM_KEYCHAIN: 'off' } : {}) } : {};
}

export function runInit({ chat, agent = 'claude', cwd = process.cwd(), env = process.env, home: homeDir }) {
  if (!NAME_RE.test(chat || '')) throw new Error('chat label must be 1-40 characters: letters, digits, . _ -');
  agent = String(agent).toLowerCase();
  const adapter = requireAdapter(agent);
  const warnings = [];
  if (SERVER_PATH.includes(`${path.sep}_npx${path.sep}`)) {
    warnings.push("You're running slopstream through npx, so .mcp.json points into npx's temporary cache, which can be deleted. Install it permanently with: npm install -g slopstream, then run this again.");
  }
  const r = adapter.install({ chat, cwd, home: homeEnv({ homeDir, env }), env });
  return { agent, written: r.written, warnings, next: r.next };
}

export function runUninit({ agent, cwd = process.cwd() }) {
  // A plain `uninit` cleans this folder. An adapter with one global config (Claude Desktop) is only touched when asked for by name.
  const ids = agent ? [String(agent).toLowerCase()] : adapterIds().filter((id) => requireAdapter(id).manifest.scope !== 'global');
  const removed = [];
  for (const id of ids) for (const f of requireAdapter(id).uninstall({ cwd }).removed) removed.push(f);
  return { removed: [...new Set(removed)] };
}
