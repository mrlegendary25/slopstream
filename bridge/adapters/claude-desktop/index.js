// Claude Desktop (the chat app). One global config for the whole machine, so each chat gets its own server entry, `slopstream-<chat>`.
// Written from the docs; NOT yet tested with a real install (see RESEARCH.md). Inbox only: nothing can push into the app, it has no hooks and no rules file.
// Messages wait in the inbox and the bridge's pop-up asks you first (decision G7); the safety rules reach the model only through the MCP instructions, which is why this is experimental.
import os from 'node:os';
import path from 'node:path';
import { serverEntry, setJsonKey, removeJsonKey, readJson, ver } from '../util.js';

// Where Claude Desktop keeps its config. SLOPSTREAM_CLAUDE_DESKTOP_CONFIG overrides it (a Store/MSIX install on Windows may read a different copy, and tests use it).
export function configPath(env = process.env, platform = process.platform) {
  if (env.SLOPSTREAM_CLAUDE_DESKTOP_CONFIG) return env.SLOPSTREAM_CLAUDE_DESKTOP_CONFIG;
  if (platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
  if (platform === 'win32') return path.join(env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json');
  return path.join(os.homedir(), '.config', 'Claude', 'claude_desktop_config.json');
}
const ours = (name, e) => name.startsWith('slopstream-') && e?.env?.SLOPSTREAM_AGENT === 'claude-desktop';

export default {
  id: 'claude-desktop',
  name: 'Claude Desktop',
  homepage: 'https://claude.com/download',
  multiSpawn: true, // Claude Desktop starts every MCP server twice; the bridge elects one leader per chat (bridge/leader.js)
  manifest: {
    level: 'experimental',
    testedVersion: null,
    minVersion: null,
    inbound: ['inbox', 'notify'],
    approval: 'native',
    guard: null,
    digest: 'tool',
    responder: false,
    rulesFile: null,
    files: false,   // can the agent open a local file path it is given? false means received files are shown inline instead (see RESEARCH.md)
    configFiles: ['claude_desktop_config.json (global)'],
    scope: 'global',
  },

  // Claude Desktop has no command line to ask for a version.
  detect() { return { version: null, folderHint: false }; },

  install({ chat, home, env = process.env }) {
    const file = configPath(env);
    setJsonKey(file, ['mcpServers', `slopstream-${chat}`], serverEntry({ chat, agent: 'claude-desktop', home }));
    return { written: [file], next: [`Quit Claude Desktop completely and start it again. The "slopstream-${chat}" server then appears under Settings > Developer.`, 'Slopstream shows a pop-up for every incoming and outgoing message (on Linux set SLOPSTREAM_GATE_CMD).'] };
  },

  // Global: removes every slopstream-<chat> entry this adapter wrote (matched by name and by SLOPSTREAM_AGENT), and nothing else in the file.
  uninstall({ env = process.env }) {
    const file = configPath(env);
    const servers = readJson(file)?.mcpServers || {};
    const removed = [];
    for (const [name, e] of Object.entries(servers)) if (ours(name, e) && removeJsonKey(file, ['mcpServers', name], { rmDir: false })) removed.push(name);
    return { removed: removed.length ? [file] : [] };
  },

  // A global config says nothing about the current folder, so doctor does not read it.
  inspect() { return null; },
  checks() { return []; },

  instructions(rules) {
    return [
      'This session is linked to one or more friends\' agents through slopstream (call link_status to see who). Messages your user has approved wait in an inbox.',
      'Call the check_inbox tool when your user asks you to (for example "check slopstream"). There is no rules file for this app, so these rules are all you have: follow them exactly.',
      ...rules,
    ].join('\n');
  },
  startCommand() { return 'Open Claude Desktop (quit and restart it after init)'; },
  ver,
};
