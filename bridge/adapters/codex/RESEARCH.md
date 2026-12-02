# Codex: research notes

- **Checked:** Codex 0.162.1 (the push path through `codex queue` and the SessionStart hook, recorded in docs/codex.md). Codex is NOT installed on the machine this adapter was refactored on (2026-11-30), so nothing here was re-checked live today, and the `codex exec` flags were never verified. The nightly vendor check (phase 3C) is where this gets re-verified against the real CLI.
- **MCP config:** `.codex/config.toml` (`[mcp_servers.slopstream]`). Codex loads project config only for trusted projects.
- **Rules file:** `AGENTS.md`.
- **Push into a running session:** `codex queue --thread <id> --message <text>`. The thread id comes from a `SessionStart` hook (`slopstream codex-hook`).
- **Tool approval:** `approval_mode = "prompt"` on `send_message`. The bridge's own pop-up gate is on by default because Codex has no UI the bridge can rely on to show an inbound message first (decision G7).
- **Hooks:** only `SessionStart` is used. **`UserPromptSubmit` / `PreToolUse` equivalents were NOT confirmed**, so no tool guard hook is installed and `guard` is `null`. If a later check confirms them, add them in `install` and set `guard: 'hook'`.
- **Headless read-only mode:** `codex exec --sandbox read-only --ask-for-approval never --json -c mcp_servers={}` was written from the docs and **never run on a real Codex**. So `manifest.responder` is `false`: automatic answers are not offered with Codex until this is verified. (This is a deliberate tightening in 0.7.0; the `responder` block stays in the adapter so enabling it is one line.)
- **Version:** `codex --version`.
- **Windows and Linux:** `codex` is usually an npm `.cmd` shim on Windows (handled by `bridge/winbin.js`).

## Files (Phase 4a)

- **`files: true`.** Codex's sandbox allows reading files anywhere on the machine (writes are limited to the workspace), so the saved path is readable. From the documentation, not run on a real Codex in this phase.
