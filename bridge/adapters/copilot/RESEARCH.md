# GitHub Copilot in VS Code: research notes

- **Checked:** the VS Code docs (mcp-servers, mcp-configuration, custom-instructions, hooks, approvals, tools, command-line) and the GitHub Copilot CLI docs, read on 2026-12-01. **VS Code with Copilot was NOT used on the machine this adapter was written on**, so nothing here was run. The hooks page was truncated in the reading.
- **MCP config:** the Copilot agent harness reads native files, not `.vscode/mcp.json` ("For new Copilot configurations, use these native destinations, not `.vscode/mcp.json`"): a workspace-root `.mcp.json` and `~/.copilot/mcp-config.json`, both with a top-level `mcpServers`. The field table lists `type`, `command`, `args`, `env`, `tools`. `.vscode/mcp.json` (with `servers`) belongs to the deprecated Local harness. **The root `.mcp.json` is the same file Claude Code uses**, so the adapter adds a separate `slopstream-copilot` entry and never edits the `slopstream` one.
- **Trust:** a workspace `.mcp.json` inherits Workspace Trust; in a trusted workspace servers start "without a separate MCP trust prompt".
- **Approval:** "Manual permissions (default)": each MCP tool call offers Allow Once or Skip, with "In this Session" and "Always Allow" scopes. A global "Allow all" (`chat.tools.global.autoApprove`) and org policy can remove approvals; a per-tool opt-out is not documented. So the bridge's pop-up stays on.
- **Instructions:** `.github/copilot-instructions.md` or `AGENTS.md`, plus `.github/instructions/*.instructions.md`. The adapter uses `.github/copilot-instructions.md`.
- **Hooks (preview):** `.github/hooks/*.json`, events including `userPromptSubmitted` and `preToolUse`. `preToolUse` supports `deny` and `ask`, but the docs warn `ask` may not pause an unattended session. Context injection is documented only on `postToolUse`. **No hooks installed**, `guard: null`.
- **Push into a running chat:** not documented (`vscode://agents/new?prompt=...` only prepares a draft).
- **Copilot CLI** uses `~/.copilot/mcp-config.json`, the same instruction files and hooks; it is a separate adapter that is not built yet.
- **Version:** `code --version`; `code --list-extensions --show-versions` lists the Copilot extension. On macOS the `code` command must be installed from VS Code.

## Hands-on test: VS Code 1.148.0 with built-in Copilot Chat, macOS, 2026-12-01
- **The server starts and works in Agent mode.** From a folder set up by `slopstream init --agent copilot` (trusted in VS Code), Copilot Chat in Agent mode called `link_status` and returned `{"chat":"demo","agent":"copilot","approvalPopups":"native","connectedToRelay":true,...,"peers":[{"user":"peer","online":true}],"problem":null}`.
- Copilot Chat is built into this VS Code (no separate extension is listed by `code --list-extensions`).
- **Inbound works.** A peer message raised the bridge's macOS approval dialog before Copilot saw anything; after approval the relay showed `accepted`, `inbox`, and then `read` when Copilot called `check_inbox`.
- **Outbound works.** Copilot's `send_message` was delivered and the peer received it.
- **Not tested:** the instructions file being followed (whether the model obeys the rules), Windows and Linux, the Copilot CLI.
- **One connection per chat.** The VS Code bridge stayed connected after the test, and another agent using the same chat label was then refused as a duplicate. Use one chat per agent, and close VS Code (or stop the server) before using the chat elsewhere.

## Files (Phase 4a)

- **`files: false`.** Not verified that the agent can open a path outside the workspace, so the manifest does not claim it: files arrive inline (up to 16 KB) instead.
