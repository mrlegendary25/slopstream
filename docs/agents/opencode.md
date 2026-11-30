# OpenCode

**Level: experimental. Not yet tested with a real install**: the adapter is written from OpenCode's docs.

## Set up
```bash
cd ~/code/my-project
slopstream link --agent opencode        # or: slopstream join <link> --agent opencode
opencode
```
`init` adds the server and an `ask` rule for `slopstream_send_message` to `opencode.json`, and a marked block to `AGENTS.md`. `slopstream uninit --agent opencode` removes exactly that.

## How it works
- **Inbound:** a pop-up asks you before the agent sees an incoming message. Approved messages wait in an inbox, and a desktop notification says so. Ask the agent "check slopstream".
- **Outbound:** every send is approved by you in a pop-up, and OpenCode asks too.
- **Guard and automatic answers:** none and off.

## Limits
- **Config shape:** OpenCode's docs describe two shapes for MCP servers (`mcp.servers`, and servers directly under `mcp`). Slopstream writes the current one (`mcp.servers`). If `slopstream doctor` or OpenCode complains, tell us which version you run.
- An `opencode.jsonc` (with comments) is never rewritten: add the server by hand, copying the entry from the README in the repo.
- On Linux the pop-up needs `SLOPSTREAM_GATE_CMD`. See `bridge/adapters/opencode/RESEARCH.md`.

See also: [Supported agents](../agents).
