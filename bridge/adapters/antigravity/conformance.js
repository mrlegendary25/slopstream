// How the conformance kit observes Antigravity CLI: everything arrives in the inbox (read with check_inbox), and the hooks speak Antigravity's JSON.
import generic from '../generic/conformance.js';

export default {
  ...generic,
  hookInput: {
    prompt: (text) => ({ hook_event_name: 'PreInvocation', invocationNum: 1, conversationId: 'conformance', lastUserInput: text }),
    preTool: (tool, input) => ({ hook_event_name: 'PreToolUse', toolCall: { name: tool, args: input }, workspacePaths: [process.cwd()] }),
    asked: (stdout) => { try { return JSON.parse(stdout).decision === 'ask'; } catch { return false; } },
  },
};
