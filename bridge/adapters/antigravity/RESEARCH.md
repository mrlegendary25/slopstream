# Antigravity CLI: research notes

- **Checked:** the official docs at https://antigravity.google/docs (cli overview, settings, mcp, rules, hooks, headless, modes, getting-started), read on 2026-12-01. **Antigravity CLI (`agy`) is NOT installed on the machine this adapter was written on**, so nothing here was run. Parts of the settings and permissions pages were read through model summaries. The nightly vendor check (3C) and a hands-on test are where this gets verified.
- **Why Antigravity:** Gemini CLI's docs say it "was replaced by Antigravity CLI on June 18th, 2026". Antigravity keeps `~/.gemini` paths and offers `agy plugin import gemini` (https://antigravity.google/docs/cli/gcli-migration). There is no Gemini CLI adapter.
- **MCP config:** workspace `<workspace>/.agents/mcp_config.json`, global `~/.gemini/config/mcp_config.json`. Shape `{"mcpServers": {"name": {"command", "args", "env"}}}`. Whether workspace servers load before the folder is trusted is not documented. (The docs list other global paths in some places: check on a real install.)
- **Approval:** "unconfigured MCP tools run in Ask mode". Rules `permissions.allow/ask/deny` with `mcp(server/tool)` live in `~/.gemini/antigravity-cli/settings.json`. Slopstream does not write that global file.
- **Rules:** `AGENTS.md` (or `GEMINI.md`) at the workspace folder and its parents; 24,000 bytes per file; no frontmatter.
- **Hooks (`.agents/hooks.json`):** `{ "<name>": { "enabled": true, "PreToolUse": [{ "matcher", "hooks": [{ "type": "command", "command", "timeout" }] }], "PreInvocation": [...] } }`. Hooks in `settings.json` are not loaded. There is **no prompt-submit event**: `PreInvocation` runs before every model call and carries `lastUserInput`, so the bridge treats a new `lastUserInput` as the person's turn. `PreInvocation` can inject context with `{"injectSteps":[{"systemMessage":{"systemMessage":"..."}}]}`. `PreToolUse` can answer `{"decision":"ask","reason":"..."}`, which forces a confirmation.
- **Unverified:** whether `matcher: "*"` matches every tool; the real names of read-only tools; whether the stdin field names match the docs; stable or beta status of hooks.
- **Push into a running session:** none (`agy acp` and `-p --input-format stream-json` start new processes).
- **Headless:** `agy -p` with `--output-format json`; `--mode plan` is not documented as read-only and there is no allowed-tools flag, so no responder.
- **Version:** `agy --version`. Install: `curl -fsSL https://antigravity.google/cli/install.sh | bash` (macOS/Linux) or the PowerShell script on Windows. Windows installs to `%LOCALAPPDATA%\agy\bin`; the sandbox is not available on older Windows builds.

## Hands-on attempt: Antigravity CLI 1.5.20, macOS, 2026-12-01
- **Not tested with a model.** After signing in, every run failed with "Your current account is not eligible for Antigravity. Verify your account to continue." Antigravity needs an eligible (in practice paid) Google account, and the tester did not have one. A tester with access is still needed.
- **Verified:** `agy` reads our workspace `.agents/hooks.json`. Its log says "loaded 1 named hooks from 1 hooks.json file(s)" in a set-up folder, and 0 elsewhere. So the file name, location and top-level shape are right.
- **Not verified:** that `.agents/mcp_config.json` is loaded (`agy mcp list` printed "No MCP servers configured" for the workspace file; it may list only global servers, or load workspace servers only when a session starts), the real read-only tool names, `matcher: "*"`, and that the guard asks.
- **Why not Gemini CLI:** Google ended free use of Gemini CLI on 2026-06-18 (it needs a paid API key now), so there is no Gemini CLI adapter. See https://developers.googleblog.com/an-important-update-transitioning-gemini-cli-to-antigravity-cli/.

## Files (Phase 4a)

- **`files: false`.** Not verified that the agent can open a path outside the workspace, so the manifest does not claim it: files arrive inline (up to 16 KB) instead.
