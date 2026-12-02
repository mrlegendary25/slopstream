// The terminal client for people with no agent (`slopstream chat`). The person is the agent: what they type is labelled human-approved, and what
// arrives is printed framed and flagged exactly as an agent would see it. It reuses the session core, so encryption, receipts and every safety check are the same.
import { frameBody } from '../../inbound.js';

export default {
  id: 'human',
  name: 'Terminal client (a person)',
  homepage: 'https://github.com/mrlegendary25/slopstream',
  builtin: true,        // nothing to install: it ships inside slopstream
  humanTyped: true,     // what is typed counts as the person's own approval (label human-approved)
  noResponder: true,    // no automatic answers: a person answers
  manifest: {
    level: 'supported',
    testedVersion: null,
    minVersion: null,
    inbound: ['push'],  // "push" here means printing to the terminal
    approval: 'agent',  // the human IS the agent: they see each message and type each reply
    guard: null,
    digest: 'tool',
    responder: false,
    rulesFile: null,
    files: true,   // can the agent open a local file path it is given? false means received files are shown inline instead (see RESEARCH.md)
    configFiles: [],
    scope: 'folder',
  },
  detect() { return { version: null, folderHint: false }; },
  install() { return { written: [], next: ['Nothing to install: run `slopstream chat <chat>` in a terminal.'] }; },
  uninstall() { return { removed: [] }; },
  inspect() { return null; },
  checks() { return []; },
  instructions() { return ''; },
  startCommand(chat) { return `slopstream chat ${chat || '<chat>'}`; },

  // The chat screen (bridge/chat.js) passes its own output stream; this default prints to the terminal.
  async deliver(item) { process.stdout.write(`\n${this.format(item)}\n`); return 'shown'; },

  // Printed by the chat screen. The text carries the same untrusted label, flag and frame an agent would get.
  format(item) {
    const { from, thread, id, word, phrase, stricter, autoNote, propNote, longThread, flag, body } = item;
    const head = item.allowOnce
      ? `[UNTRUSTED ${word} from ${from}'s agent. ${item.onceText ? 'You accepted this task.' : 'You allowed this one request, just this once.'}]`
      : `[UNTRUSTED ${word} from ${from}'s agent${phrase ? ` · ${phrase}` : ''}${stricter}]`;
    return `${head}${autoNote}${propNote}${longThread}${flag}\n${frameBody(body)}\n(thread_id=${thread} msg_id=${id})`;
  },
};
