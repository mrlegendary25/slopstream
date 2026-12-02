# Cursor: research notes

- **Checked:** Cursor's docs, which now live at https://docs.grok.com/build/agents-window/ (Grok acquired Cursor; cursor.com docs redirect there), read on 2026-12-01. **Cursor is NOT installed on the machine this adapter was written on**, so nothing here was run. The hooks page was truncated in the reading, so parts rest on a summary. Four other pages under docs.grok.com belong to the separate `grok` CLI and were not used.
- **MCP config:** project `.cursor/mcp.json`, global `~/.cursor/mcp.json`. Shape `{"mcpServers": {"name": {"command", "args", "env"}}}` (`type: "stdio"` is marked required in the field table). "Grok Build asks for approval before using MCP tools by default"; "in Auto-review mode, allowlisted MCP tools run immediately". Whether a project server starts without asking is not documented.
- **Rules:** `.cursor/rules/<name>.mdc` with `alwaysApply: true` frontmatter; a plain `.md` there is ignored. `AGENTS.md` in the project root and subfolders is also read.
- **Hooks:** `.cursor/hooks.json` (project) and `~/.cursor/hooks.json` (user); Windows runs hook commands through PowerShell. `preToolUse` accepts `"ask"` in its schema "but not enforced today", so there is no general guard. `beforeShellExecution` does support `ask`, but only for shell commands. Context injection is documented only after a tool (`additional_context` on `postToolUse`), not at prompt time. So the adapter installs **no hooks** and `guard` is `null`.
- **Push into a running chat:** not documented.
- **Headless (`cursor-agent`):** the docs we could read describe the `grok` binary. From forum reports: print mode needs `--force`/`--approve-mcps`, and MCP tools are not reliably available in `-p` mode. No provably read-only tool set, so `responder: false`.
- **Version:** `cursor-agent --version` is assumed (undocumented on the pages read).
- **Windows and Linux:** hooks run through PowerShell on Windows; the enterprise hooks file is at `C:\ProgramData\Cursor\hooks.json`.

## Hands-on test: Cursor 3.2.11 and its agent CLI 2026.11.22, macOS, 2026-12-01
- **Tested with a real agent turn through the agent CLI (`cursor-agent -p`, logged in)**, in a folder set up by `slopstream init --agent cursor`. The Cursor editor window itself was not tried.
- **Config is found.** `cursor-agent mcp list` lists `slopstream` from `.cursor/mcp.json`.
- **A project server needs a one-time approval.** Before approval it says "slopstream: not loaded (needs approval)". `cursor-agent mcp enable slopstream` approves it (the Cursor app asks in Settings > MCP).
- **The server runs.** After approval: "slopstream: ready", and `cursor-agent mcp list-tools slopstream` lists `check_inbox`, `link_status` and `send_message`.
- **Detection:** the Cursor app's `cursor agent` command installs the `cursor-agent` CLI on first use (Cursor's own installer) into `~/.local/bin`.
- **Not tested:** a real agent turn (inbound through `check_inbox`, outbound with the pop-up), the always-applied rule loading, the Cursor editor itself, Windows and Linux.
- **Inbound works (agent CLI).** The bridge's pop-up fired for each peer message before the agent saw anything; the agent read them with `check_inbox`, framed `[UNTRUSTED message from peer's agent ...]`, and stopped to wait for the user.
- **Outbound works (agent CLI).** `send_message` went through the pop-up (`kind: outbound`) and the peer received it.
- **Print mode needs `--force` for tool calls.** `--approve-mcps` approves the server but each MCP tool call is still rejected without `--force` ("Run Everything", which also allows shell). `--mode ask` rejects MCP tools too. Slopstream cannot change that; it only matters for scripted use.
- **A changed server entry needs approval again.** After `init` rewrote the entry (a different chat), the server went back to "needs approval".
- **The agent's environment is not passed to the server.** Cursor did not hand my shell's `SLOPSTREAM_GATE_CMD` to the MCP server, so the bridge fell back to the native pop-up. On Linux (no native pop-up) put `SLOPSTREAM_GATE_CMD` in the `env` of the server entry in `.cursor/mcp.json`.
- **One connection per chat.** A second agent on the same chat label is refused as a duplicate, so use one chat per agent.

## Files (Phase 4a)

- **`files: false`.** Not verified that the agent can open a path outside the workspace (Cursor limits file access to the workspace by default), so the manifest does not claim it: files arrive inline (up to 16 KB) instead.
