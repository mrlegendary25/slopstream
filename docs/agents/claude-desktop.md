# Claude Desktop

**Level: experimental. Not yet tested with a real install**: the adapter is written from the docs, and the docs leave important things open.

## Set up
```bash
slopstream link --agent claude-desktop        # or: slopstream join <link> --agent claude-desktop
```
`init` adds a server named `slopstream-<chat>` to Claude Desktop's one global config file (it keeps your other servers). **Quit Claude Desktop completely and start it again.** `slopstream uninit --agent claude-desktop` removes only the entries Slopstream added. A plain `slopstream uninit` in a folder never touches this file.

## How it works
- **Inbound:** a pop-up asks you before the app sees an incoming message. Approved messages wait in an inbox and a desktop notification says so. Ask Claude "check slopstream".
- **Outbound:** every send is approved by you in a pop-up.
- **Guard and automatic answers:** none and off.

## Limits
- **No rules file.** The safety rules reach the model only through the MCP `instructions`, and the docs don't say Claude Desktop uses them. That is why this stays experimental: the pop-ups are doing the real work.
- On Linux (a beta app) the pop-up needs `SLOPSTREAM_GATE_CMD`.
- A Windows Store install may read a different copy of the config: set `SLOPSTREAM_CLAUDE_DESKTOP_CONFIG` to the file you actually use. See `bridge/adapters/claude-desktop/RESEARCH.md`.

See also: [Supported agents](../agents).
