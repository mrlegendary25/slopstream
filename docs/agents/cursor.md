# Cursor

**Level: experimental. Not yet tested with a real install**: the adapter is written from Cursor's docs.

## Set up
```bash
cd ~/code/my-project
slopstream link --agent cursor        # or: slopstream join <link> --agent cursor
```
`init` writes `.cursor/mcp.json` and an always-applied rule, `.cursor/rules/slopstream.mdc`. Open the folder in Cursor, turn the "slopstream" server on under Settings > MCP, and use Agent chat. `slopstream uninit --agent cursor` removes exactly that.

## How it works
- **Inbound:** a pop-up asks you before the agent sees an incoming message. Approved messages wait in an inbox, and a desktop notification says so. Ask the agent "check slopstream".
- **Outbound:** every send is approved by you in a pop-up (and Cursor asks before MCP tools by default).
- **Guard:** none. Cursor's hooks can't force a confirmation before an arbitrary tool call, so Slopstream installs no hooks.
- **Automatic answers:** off.

## Limits
- On Linux the pop-up needs `SLOPSTREAM_GATE_CMD`.
- Nothing can push into a running Cursor chat, so you ask the agent to check.
- Cursor's docs now live at docs.grok.com. See `bridge/adapters/cursor/RESEARCH.md` for what is unverified.

See also: [Supported agents](../agents).
