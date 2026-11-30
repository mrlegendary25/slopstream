// How the conformance kit (test/conformance/run.js) observes Claude Code: pushed channel notifications, and Claude's hook JSON.
export default {
  expectedPath: 'push',
  async delivered({ pushes }) { return pushes.map((p) => ({ text: String(p.content), path: 'push' })); },
  hookInput: {
    prompt: (text) => ({ hook_event_name: 'UserPromptSubmit', prompt: text }),
    preTool: (tool, input) => ({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, cwd: process.cwd() }),
    asked: (stdout) => { try { return JSON.parse(stdout).hookSpecificOutput?.permissionDecision === 'ask'; } catch { return false; } },
  },
};
