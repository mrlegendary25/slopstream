# OpenCode: research notes

- **Checked:** the docs at https://opencode.ai/docs/ (config, mcp-servers, rules, permissions, plugins, server, sdk, cli, tui), read on 2026-12-01. **OpenCode is NOT installed on the machine this adapter was written on**, so nothing here was run. The server and plugin pages were partly read through summaries.
- **MCP config:** `opencode.json` (or `.jsonc`) in the project, `~/.config/opencode/opencode.json` globally. **The docs conflict on the shape:** the current docs say servers go under `mcp.servers` ("V2 does not place server names directly under `mcp`"), while older material and a third-party example put them directly under `mcp`. The adapter writes the V2 shape, reads both, and `doctor` flags the older one. If your OpenCode is the older version, say so and the adapter switches. An `opencode.jsonc` is never rewritten (comments).
- **Rules:** `AGENTS.md` from the folder up; falls back to `CLAUDE.md` where no `AGENTS.md` exists (so a folder set up for Claude Code is read too).
- **Permissions:** `permissions: [{action, resource, effect: allow|ask|deny}]`, last match wins. The docs say unmatched actions `ask` but the base policy starts with an `allow`, so MCP tools may run unasked. MCP actions are named `<server>_<tool>`. The adapter adds an explicit `ask` for `slopstream_send_message` (the exact name is unverified). Replying "always" saves an allow rule.
- **Plugins:** `.opencode/plugins/` or `~/.config/opencode/plugins/`, no trust prompt documented. Hook names differ between the V1 docs (`tool.execute.before`, block by throwing) and V2 (a hook may change a permission `effect` to `ask`). A GitHub issue says subagent tool calls bypass `tool.execute.before`. **No plugin is installed** and `guard` is `null`.
- **Push into a running session:** `POST /api/session/{id}/prompt` exists on the local server, but its bind address and credentials are not documented, so it is not used.
- **Headless:** `opencode run "<prompt>"`; no read-only flag or JSON mode is documented, so `responder: false`.
- **Version:** `opencode --version` (assumed; undocumented on the pages read).
- **Windows:** config in `%ProgramData%\opencode`; path matching is case-insensitive.

## Hands-on test: OpenCode v2.4.3, macOS, 2026-12-01
Run against a local relay with a linked peer, with `opencode run -m opencode/beam-free` (a free model), in a folder set up by `slopstream init --agent opencode`:
- **Config shape confirmed.** The `mcp.servers` shape we write is byte-for-byte what `opencode mcp add` writes itself (V2). The server starts, and its tools appear to the agent as `tools.slopstream.*`.
- **Inbound works.** The bridge's pop-up fired for the peer's message **before** the agent saw anything; the agent then read it with `check_inbox`, framed `[UNTRUSTED message from peer's agent ...]`.
- **Outbound works.** With `--auto`, the send went through the bridge's pop-up (`kind: outbound`) and the peer received it.
- **The `ask` rule is right.** Without `--auto`, OpenCode said "permission requested: slopstream_send_message (*)", so the tool name is correct. (A non-interactive `run` auto-rejects what it can't ask.)
- **Environment is honoured with `--standalone`.** The server got `SLOPSTREAM_HOME` and `SLOPSTREAM_AGENT` from the config's `environment`.
- **Known problem: OpenCode's shared background service.** Without `--standalone`, `opencode run` reused a background service whose slopstream server reported "not set up" (it did not use the config's `environment`). The cause is not established. Workaround: `opencode --standalone`, or stop the background service and start again.
- **Not tested:** whether the model actually follows the rules in `AGENTS.md`, Windows and Linux, and a real interactive session (the permission prompt UI).
- `opencode mcp list` printed "No MCP servers configured" even for OpenCode's own entry, so do not use it to check this.

## Files (Phase 4a)

- **`files: true`.** OpenCode's read tool opens any path, asking for permission for folders outside the project. From the documentation; hand-tested only for loading the config, not for reading a received file.
