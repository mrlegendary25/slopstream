# Antigravity CLI

Antigravity CLI (`agy`) is Google's terminal agent, the replacement for Gemini CLI. **Level: experimental. Not tested with a model.** The adapter is written from the docs. We confirmed that `agy` loads our `.agents/hooks.json`, but Antigravity needs an eligible (in practice paid) Google account, and our test account was rejected, so the MCP server, the guard and the rest have not run for real. If you have access and try it, please tell us what happens.

## Set up
```bash
cd ~/code/my-project
slopstream link --agent antigravity        # or: slopstream join <link> --agent antigravity
agy
```
`init` writes `.agents/mcp_config.json` (the server), `.agents/hooks.json` (the guard and next-turn hooks) and a marked block in `AGENTS.md`. The first time, trust the folder when `agy` asks. `slopstream uninit --agent antigravity` removes exactly that.

## How it works
- **Inbound:** a pop-up asks you before the agent sees an incoming message. Approved messages wait in an inbox, and at the agent's next turn it is told how many are waiting so it can call `check_inbox`. You also get a desktop notification.
- **Outbound:** every send is approved by you in a pop-up (and Antigravity asks before MCP tools by default).
- **Guard:** after a peer's message, a `PreToolUse` hook makes the agent ask you before any tool call, until you type again.
- **Automatic answers:** off (no verified read-only mode).

## Limits
- On Linux the pop-up needs `SLOPSTREAM_GATE_CMD` (your own approver).
- Written from the docs: unconfirmed are `matcher: "*"`, the names of read-only tools, and whether project servers wait for the folder to be trusted. See `bridge/adapters/antigravity/RESEARCH.md`.
- Gemini CLI was replaced by Antigravity CLI, so there is no Gemini adapter.

See also: [Supported agents](../agents).
