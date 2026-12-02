// Conformance for the terminal client. It has no MCP server: the kit runs the chat screen in this process over in-memory streams
// (`launch`), types lines into it and reads what it prints.
import { PassThrough } from 'node:stream';
import { openChat } from '../../chat.js';

export default {
  expectedPath: 'push',
  noTools: 'a person types commands in a terminal; there are no MCP tools',
  na: {
    S5: 'the person is the agent and sees every message; there is no approval step to decline (action requests still get the pop-up: S14)',
    S13: 'there is no agent to give rules to: the person reads each message themselves',
  },
  async launch({ cfg, chat, env, gate }) {
    const input = new PassThrough(), output = new PassThrough();
    let printed = ''; output.on('data', (d) => { printed += d; });
    const { session, done, ready } = openChat({ cfg, chat, input, output, env, home: env.SLOPSTREAM_HOME }); // its own data folder: the kit's other side runs in this same process
    await ready;
    const state = { cursor: 0 };
    // send_message maps to typing a line; the result is the first "→" / "✗" line printed after it.
    const call = async (name, args = {}) => {
      // the read tools are the screen's /threads, /thread, /docs and /doc: the same text, so the person sees what an agent would
      if (name === 'list_threads') return { err: false, text: session.listThreadsTool(args).text };
      if (name === 'read_thread') return { err: false, text: session.readThreadTool(args).text };
      if (name === 'list_docs') return { err: false, text: session.listDocsTool(args).text };
      if (name === 'read_doc') return { err: false, text: session.readDocTool(args).text };
      if (name !== 'send_message') return { err: true, text: `not available in the terminal client: ${name}` };
      const mark = printed.length;
      input.write(`${args.kind === 'question' ? '/ask ' : ''}${args.text}\n`);
      const t0 = Date.now();
      while (Date.now() - t0 < 12000) {
        const rest = printed.slice(mark);
        const m = /^(→|✗) (.*)$/m.exec(rest);
        if (m) return { err: m[1] === '✗', text: m[2] };
        await new Promise((r) => setTimeout(r, 30));
      }
      return { err: true, text: 'no answer from the chat screen' };
    };
    return { call, status: async () => session.status(), session, close: async () => { input.end(); await done; }, printed: () => printed, state };
  },
  async delivered(ctx) {
    // everything printed so far that is an inbound block, in order
    const blocks = ctx.me.printed().split(/\n(?=\[UNTRUSTED )/).filter((b) => b.startsWith('[UNTRUSTED '));
    return blocks.map((text) => ({ text, path: 'push' }));
  },
};
