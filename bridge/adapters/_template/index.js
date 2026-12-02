// TEMPLATE: copy this folder to bridge/adapters/<id>/ and fill in every TODO. The registry ignores folders that start with "_".
// Read docs/agents/writing-an-adapter.md first. Never claim a capability RESEARCH.md doesn't back up (decision G5).
// Not registered: after copying, add it to ADAPTERS in bridge/adapters/index.js and a line to .github/CODEOWNERS.
import { ver, binFor, has } from '../util.js';

export default {
  id: 'TODO-id',                    // 1-17 characters of [a-z0-9-]; sent to the relay as the agent name
  name: 'TODO Name',
  homepage: 'https://TODO',
  manifest: {
    level: 'experimental',          // 'supported' only if the conformance kit passes AND the safety bar holds (see docs/agents.md)
    testedVersion: null,            // the version RESEARCH.md and the conformance run were checked against
    minVersion: null,
    inbound: ['inbox', 'notify'],   // in the order to try: 'push' | 'queue' | 'hook' | 'inbox' | 'notify'
    approval: 'native',             // 'agent' (its own permission prompt shows each send and message) | 'native' (Slopstream's pop-up)
    guard: null,                    // 'hook' only if a hook can force "ask" before a tool call
    digest: 'tool',                 // 'hook' (shown at the next prompt) | 'tool'
    responder: false,               // true only with a headless mode whose tool set is provably read-only
    rulesFile: null,                // e.g. 'GEMINI.md': where the safety rules block goes
    files: false,                   // can the agent open a local file path it is given? Only claim true if RESEARCH.md backs it up
    configFiles: [],                // what install writes, relative to the folder
    scope: 'folder',                // 'global' if there is one config for the whole machine
  },

  detect({ run, env = process.env, cwd = process.cwd() }) {
    return { version: ver(binFor('TODO-id', env), run), folderHint: has(cwd, 'TODO-config-file') };
  },
  // Idempotent: running it twice gives the same files. Use the marked-block helpers in ../util.js so uninstall can remove exactly what was written.
  install({ chat, cwd, home }) { return { written: [], next: ['TODO: how to start the agent'] }; },
  // Removes only what install wrote, and leaves a folder byte-identical to before (the conformance kit checks this).
  uninstall({ cwd }) { return { removed: [] }; },
  // What this folder is wired to, read back from the agent's config: { chat, server, home, hooks } or null.
  inspect({ cwd }) { return null; },
  // Extra doctor rows: [{ id, ok: true | false | null, msg, fix }]. Every failing row needs a fix.
  checks({ cwd, env, folder, chat }) { return []; },
  instructions(rules) { return ['TODO: one sentence on how messages arrive for this agent.', ...rules].join('\n'); },
  startCommand(chat) { return 'TODO'; },

  // Optional, only if RESEARCH.md confirms it is possible:
  // deliver: async (item, ctx) => 'shown' | false,   // push or queue; false falls through to the inbox
  // hooks: { parsePrompt, formatPrompt, parsePreTool, formatPreTool, safeTools },
  // responder: { available, args, parse },
};
