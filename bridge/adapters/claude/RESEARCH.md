# Claude Code: research notes

- **Checked:** Claude Code 2.1.326 on macOS, 2026-11-27 to 2026-11-29 (phase 2 verification); the docs at https://docs.claude.com/en/docs/claude-code.
- **MCP config:** `.mcp.json` in the project folder (`mcpServers`). Project servers need the user's approval the first time.
- **Rules file:** `CLAUDE.md`, read at session start.
- **Push into a running session:** the experimental `claude/channel` MCP capability. Needs `claude --dangerously-load-development-channels server:slopstream` until Slopstream is on the channel allowlist (P3.9). Needs Claude Code 2.1.80 or newer.
- **Tool approval:** Claude Code asks before MCP tool calls; "always allow" exists (so the guard hook, not the approval, is what stops a peer's message from leading to an unasked tool call).
- **Hooks (verified):** `UserPromptSubmit` stdin has `{session_id, transcript_path, cwd, prompt_id, permission_mode, hook_event_name, prompt}`. `PreToolUse` stdin adds `{tool_name, tool_input, effort}`. Output `{hookSpecificOutput:{hookEventName:'UserPromptSubmit', additionalContext}, systemMessage}` reaches the model and the person. Output `{hookSpecificOutput:{hookEventName:'PreToolUse', permissionDecision:'ask', permissionDecisionReason}}` forces a prompt (it overrides `--allowedTools`).
- **Not verified:** whether a channel push fires `UserPromptSubmit` (the prompt hook ignores prompts that look like our own push); `--dangerously-skip-permissions` (documented as a residual risk).
- **Headless read-only mode (verified):** `claude -p --tools Read,Grep,Glob --allowedTools 'Read(//abs/**)' ... --permission-mode dontAsk --strict-mcp-config --mcp-config '{"mcpServers":{}}'`. JSON output `{is_error, subtype, result, total_cost_usd}`.
- **Version:** `claude --version`.
- **Windows and Linux:** `claude` can be an npm `.cmd` shim on Windows (handled by `bridge/winbin.js`). Hook commands are quoted for a POSIX shell; Windows hook quoting is covered by the CI tests.

## Files (Phase 4a)

- **`files: true`.** Claude Code's Read tool opens any absolute path (it asks permission outside the project), so a received file's path is enough. From the documentation; the path flow was not run on a real Claude Code in this phase.
