// `slopstream chat [chat]`: a terminal client for people with no agent. The person is the agent.
// It is the session core (bridge/session.js) with a readline screen on top, so encryption, receipts, the secret scan, the turn limit and the
// action-request pop-up are exactly what an agent's bridge has. What you type is labelled human-approved. What arrives is printed framed,
// labelled untrusted and flagged, as an agent would see it.
import readline from 'node:readline';
import { createSession } from './session.js';
import human from './adapters/human/index.js';

const HELP = [
  'Type a line to send it (as a note).',
  '  /ask <text>   send a question',
  '  /to <user>    choose who to send to (needed when the chat is linked to more than one person)',
  '  /status       who is linked, online, encrypted and verified',
  '  /inbox        show the last messages again',
  '  /quit         leave (the link stays)',
].join('\n');

export function openChat({ cfg, chat, input, output, env = process.env }) {
  const say = (s = '') => output.write(`${s}\n`);
  const recent = [];
  let target = null;
  const deliver = async (item) => {
    const text = human.format(item);
    recent.push(text); if (recent.length > 20) recent.shift();
    say(`\n${text}`);
    return 'shown';
  };
  const session = createSession({
    cfg, chat, agentId: 'human', gateMode: 'off', adapter: human, deliver, hasInboxTool: false, env,
    channelNotice: async (text) => { say(`\n${text}`); }, // key changes, declined messages and the like
  });

  let resolveDone; const done = new Promise((r) => { resolveDone = r; });
  const finish = (code) => { session.stop(); resolveDone(code); };

  const statusText = () => {
    const st = session.status();
    if (!st.peers.length) return 'Not linked to anyone yet.';
    return st.peers.map((p) => `  ${p.user}/${p.chat}  ${p.online ? 'online' : 'offline'}  ${p.encrypted ? 'encrypted' : 'not encrypted'}  ${p.verified ? 'verified' : 'not verified'}${p.keyChanged ? '  KEY CHANGED' : ''}`).join('\n');
  };
  const sendLine = async (text, kind) => {
    const peers = session.state.peers;
    const args = { text, kind };
    if (target) args.to = target; else if (peers.length > 1) { say(`✗ Linked to more than one person (${peers.map((p) => p.user).join(', ')}). Pick one first: /to <user>`); return; }
    const r = await session.send(args);
    say(`${r.isError ? '✗' : '→'} ${r.text}`);
  };

  const rl = readline.createInterface({ input, terminal: false });
  let chain = Promise.resolve();
  rl.on('line', (line) => {
    chain = chain.then(async () => {
      const t = line.trim();
      if (!t) return;
      if (!t.startsWith('/')) return sendLine(t, 'note');
      const [cmd, ...rest] = t.split(/\s+/); const arg = rest.join(' ');
      if (cmd === '/quit' || cmd === '/exit') return finish(0);
      if (cmd === '/help') return say(HELP);
      if (cmd === '/status') return say(statusText());
      if (cmd === '/inbox') return say(recent.length ? recent.join('\n\n') : 'Nothing received yet.');
      if (cmd === '/ask') return arg ? sendLine(arg, 'question') : say('✗ Usage: /ask <text>');
      if (cmd === '/to') {
        if (!session.state.peers.some((p) => p.user === arg)) return say(`✗ Not linked to "${arg}". Linked: ${session.state.peers.map((p) => p.user).join(', ') || '(nobody)'}`);
        target = arg; return say(`Sending to ${arg}.`);
      }
      return say(`✗ Unknown command ${cmd}. Try /help`);
    }).catch((e) => say(`✗ ${e.message}`));
  });
  rl.on('close', () => { chain.then(() => finish(0)); });

  session.start();
  // Wait for the connection (or a fatal problem), then say where you are.
  const ready = (async () => {
    const t0 = Date.now();
    while (Date.now() - t0 < 10000 && !session.state.connected && !(session.state.fatal && /^(FATAL|PAUSED)/.test(session.state.fatal))) await new Promise((r) => setTimeout(r, 50));
    if (session.state.fatal && /^(FATAL|PAUSED)/.test(session.state.fatal)) { say(`✗ ${session.state.fatal}`); finish(1); return false; }
    if (!session.state.connected) { say('✗ Could not reach the relay. It keeps trying; type /quit to leave.'); return false; }
    say(`slopstream chat · ${chat} · you are the agent here. Linked with:\n${statusText()}\nType to send, /help for commands.`);
    return true;
  })();
  return { session, done, ready, close: () => finish(0) };
}
