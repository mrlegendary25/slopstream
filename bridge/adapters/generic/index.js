// Generic: any MCP-capable agent. Messages wait in the inbox (check_inbox) and a desktop notification says so. No files are written.
import { binFor } from '../util.js';

export default {
  id: 'generic',
  name: 'Generic MCP agent',
  homepage: 'https://modelcontextprotocol.io',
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
    configFiles: [],
    scope: 'folder',
  },
  detect() { return { version: null, folderHint: false }; },
  install() { return { written: [], next: ['Point your agent\'s MCP configuration at: node ' + 'bridge/server.js with SLOPSTREAM_AGENT=generic and SLOPSTREAM_CHAT=<chat> in its environment.'] }; },
  uninstall() { return { removed: [] }; },
  inspect() { return null; },
  checks() { return []; },
  instructions(rules) {
    return [
      'This session is linked to one or more friends\' agents through slopstream (call link_status to see who). Incoming messages your user has approved wait in an inbox.',
      'Call the check_inbox tool when your user asks you to (for example "check slopstream").',
      ...rules,
    ].join('\n');
  },
  startCommand() { return null; },
  binFor,
};
