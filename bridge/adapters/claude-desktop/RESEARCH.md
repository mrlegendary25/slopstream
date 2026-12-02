# Claude Desktop: research notes

- **Checked:** https://modelcontextprotocol.io/docs/develop/connect-local-servers and the Claude Help Center (getting started with local MCP servers on Claude Desktop, installing Claude Desktop, enterprise configuration), read on 2026-12-01. **Claude Desktop was NOT used on the machine this adapter was written on**, so nothing here was run. Several things are simply not documented; they are listed below.
- **Config file:** `~/Library/Application Support/Claude/claude_desktop_config.json` (macOS), `%APPDATA%\Claude\claude_desktop_config.json` (Windows), `~/.config/Claude/claude_desktop_config.json` (Linux, which is a beta). Shape `{"mcpServers": {"name": {"command", "args", "env"}}}`. One report says a Microsoft Store (MSIX) install reads a virtualised copy instead; that is unverified, which is why `SLOPSTREAM_CLAUDE_DESKTOP_CONFIG` can point at the file you actually use.
- **Restart:** "completely quit Claude Desktop and restart it" after editing.
- **Approval:** Claude asks for approval before tool actions ("All actions require your explicit approval before execution"). Whether there is an "always allow" is not documented.
- **Rules file:** none documented. Whether the MCP `instructions` field is used is not documented either, so the rules may not reach the model at all. That is the main reason this adapter is experimental.
- **Hooks, push into a conversation, headless mode:** none documented. Inbound is the inbox plus a desktop notification, with the bridge's pop-up asking you first.
- **Scope:** the config is global, so each chat is its own server entry named `slopstream-<chat>`. `init` merges into the file without touching other servers, and `uninit --agent claude-desktop` removes only entries named `slopstream-*` whose `SLOPSTREAM_AGENT` is `claude-desktop`. A plain `uninit` in a folder never touches this file.
- **Version:** shown in the app (About Claude); no command line.

## Hands-on test: Claude Desktop, macOS, 2026-12-01
- **The server starts and connects.** After restarting the app, `link_status` showed `agent: claude-desktop` and the chat, and the bridge reached the relay.
- **Claude Desktop starts every MCP server twice** (two process pairs under its helper, same command and environment). The relay allows one connection per chat, so one copy connected and received messages while the other was refused as a duplicate. Claude's tool calls went to the refused copy: `link_status` always said "not connected, no peers", and `check_inbox` was always empty even though the relay recorded the message as accepted into the inbox. The approval pop-up did appear (from the connected copy).
- **Fix:** adapters can declare `multiSpawn: true`. The first copy for a chat leads (owns the relay session, listens on a local socket) and later copies forward their tool calls to it, taking over if it goes away (`bridge/leader.js`, `test/leader.js`).
- **Re-tested after the fix: inbound works.** After restarting the app, Desktop's log said "another copy of this bridge already holds chat ... forwarding to it", a peer message raised the approval dialog (owned by the leader), the relay showed `accepted` then `inbox`, and `check slopstream inbox` in the chat returned the message framed as untrusted.
- **Outbound from Desktop not tested yet.**
- **Not tested:** whether Claude follows the safety rules (they only reach it through the MCP instructions), Windows and Linux.
- **GUI note:** the config's `env` block is the only place settings can come from; the app does not pass your shell's environment.

## Files (Phase 4a)

- **`files: false`.** Claude Desktop has no file tool unless the user adds a filesystem MCP server, so it cannot open a path: files arrive inline (up to 16 KB) instead.
