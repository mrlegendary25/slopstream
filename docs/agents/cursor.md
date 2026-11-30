# Cursor

**Level: experimental.** Partly tested by hand with Cursor 3.2.11 and its agent CLI on macOS: Cursor finds the server, asks you to approve it once, then runs it and lists its three tools. A full agent conversation has not been tried yet.

## Set up
```bash
cd ~/code/my-project
slopstream link --agent cursor        # or: slopstream join <link> --agent cursor
```
`init` writes `.cursor/mcp.json` and an always-applied rule, `.cursor/rules/slopstream.mdc`. Open the folder in Cursor, approve and turn the "slopstream" server on under Settings > MCP (or run `cursor-agent mcp enable slopstream`), and use Agent chat. `slopstream uninit --agent cursor` removes exactly that.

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
