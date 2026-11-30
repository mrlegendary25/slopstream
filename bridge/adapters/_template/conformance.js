// TEMPLATE conformance driver. See bridge/adapters/claude/, codex/ and generic/ for working ones.
//   expectedPath   which inbound path the first message must arrive by: 'push' | 'queue' | 'inbox'
//   setup(ctx)     optional: write fake binaries into ctx.tmp, return extra environment variables for the bridge
//   afterStart(ctx) optional: run once the bridge is up (for example, bind a chat thread)
//   delivered(ctx) everything that reached the agent so far: [{ text, path }]
//   hookInput      only if manifest.guard is 'hook': { prompt(text), preTool(tool, input), asked(stdout) } in the agent's hook JSON
export default {
  expectedPath: 'inbox',
  async delivered(ctx) { return []; }, // TODO
};
