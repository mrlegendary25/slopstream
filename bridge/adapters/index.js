// The adapter registry. Listed explicitly, never found by scanning a folder: adapter code runs inside the bridge next to your device key
// and token, so an adapter gets in only through a reviewed pull request (decision G2). Folders starting with "_" (the template) are not adapters.
import generic from './generic/index.js';
import claude from './claude/index.js';
import codex from './codex/index.js';
import human from './human/index.js';
import antigravity from './antigravity/index.js';
import cursor from './cursor/index.js';
import opencode from './opencode/index.js';
import copilot from './copilot/index.js';
import claudeDesktop from './claude-desktop/index.js';

export const ADAPTERS = { claude, codex, antigravity, cursor, opencode, copilot, 'claude-desktop': claudeDesktop, generic, human };

export const listAdapters = () => Object.values(ADAPTERS);
export const adapterIds = () => Object.keys(ADAPTERS);
export const getAdapter = (id) => (Object.hasOwn(ADAPTERS, String(id)) ? ADAPTERS[String(id)] : null);

// An unknown id is a plain, fatal error that lists what is valid.
export function requireAdapter(id) {
  const a = getAdapter(id);
  if (!a) throw new Error(`unknown agent "${id}". Valid agents: ${adapterIds().join(', ')}`);
  return a;
}
