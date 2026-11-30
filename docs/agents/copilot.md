# GitHub Copilot in VS Code

**Level: experimental.** Tested by hand with VS Code 1.148 on macOS: Copilot Chat in Agent mode started the server, an incoming message went through the approval pop-up into the inbox and Copilot read it, and a reply sent from Copilot reached the other side. Windows and Linux have not been tried.

## Set up
```bash
cd ~/code/my-project
slopstream link --agent copilot        # or: slopstream join <link> --agent copilot
```
`init` adds a `slopstream-copilot` server to the root `.mcp.json` and a marked block to `.github/copilot-instructions.md`. Open the folder in VS Code, trust the workspace, use Copilot Chat in **Agent mode**, and start the server when it asks. `slopstream uninit --agent copilot` removes exactly that.

## How it works
- **Inbound:** a pop-up asks you before the agent sees an incoming message. Approved messages wait in an inbox, and a desktop notification says so. Ask the agent "check slopstream".
- **Outbound:** every send is approved by you in a pop-up (and Copilot asks before MCP tools by default, unless you turned on "Allow all").
- **Guard and automatic answers:** none and off. Copilot's agent hooks are still in preview.

## Limits
- **One agent per chat:** the server stays connected while VS Code is open, and a second agent on the same chat is refused as a duplicate.
- **Linux:** put `SLOPSTREAM_GATE_CMD` in the `env` block of the `slopstream-copilot` entry in `.mcp.json`, because VS Code does not pass your shell's environment.
- The root `.mcp.json` is also what Claude Code reads. Slopstream uses a separate entry name, but don't set up the **same chat** for both agents in one folder: the second connection is refused as a duplicate.
- On Linux the pop-up needs `SLOPSTREAM_GATE_CMD`.
- The Copilot CLI is a different adapter that isn't built yet. See `bridge/adapters/copilot/RESEARCH.md`.

See also: [Supported agents](../agents).
