# Claude Desktop: research notes

- **Checked:** https://modelcontextprotocol.io/docs/develop/connect-local-servers and the Claude Help Center (getting started with local MCP servers on Claude Desktop, installing Claude Desktop, enterprise configuration), read on 2026-12-01. **Claude Desktop was NOT used on the machine this adapter was written on**, so nothing here was run. Several things are simply not documented; they are listed below.
- **Config file:** `~/Library/Application Support/Claude/claude_desktop_config.json` (macOS), `%APPDATA%\Claude\claude_desktop_config.json` (Windows), `~/.config/Claude/claude_desktop_config.json` (Linux, which is a beta). Shape `{"mcpServers": {"name": {"command", "args", "env"}}}`. One report says a Microsoft Store (MSIX) install reads a virtualised copy instead; that is unverified, which is why `SLOPSTREAM_CLAUDE_DESKTOP_CONFIG` can point at the file you actually use.
- **Restart:** "completely quit Claude Desktop and restart it" after editing.
- **Approval:** Claude asks for approval before tool actions ("All actions require your explicit approval before execution"). Whether there is an "always allow" is not documented.
- **Rules file:** none documented. Whether the MCP `instructions` field is used is not documented either, so the rules may not reach the model at all. That is the main reason this adapter is experimental.
- **Hooks, push into a conversation, headless mode:** none documented. Inbound is the inbox plus a desktop notification, with the bridge's pop-up asking you first.
- **Scope:** the config is global, so each chat is its own server entry named `slopstream-<chat>`. `init` merges into the file without touching other servers, and `uninit --agent claude-desktop` removes only entries named `slopstream-*` whose `SLOPSTREAM_AGENT` is `claude-desktop`. A plain `uninit` in a folder never touches this file.
- **Version:** shown in the app (About Claude); no command line.
