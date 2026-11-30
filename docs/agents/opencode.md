# OpenCode

**Level: experimental.** Tested by hand with OpenCode v2.4.3 on macOS (a free model): messages arrive, replies go out, and the pop-ups and the `ask` rule work. Windows, Linux and an interactive session have not been tried.

## Set up
```bash
cd ~/code/my-project
slopstream link --agent opencode        # or: slopstream join <link> --agent opencode
opencode
```
`init` adds the server and an `ask` rule for `slopstream_send_message` to `opencode.json`, and a marked block to `AGENTS.md`. `slopstream uninit --agent opencode` removes exactly that.

## How it works
- **Inbound:** a pop-up asks you before the agent sees an incoming message. Approved messages wait in an inbox, and a desktop notification says so. Ask the agent "check slopstream".
- **Outbound:** every send is approved by you in a pop-up, and OpenCode asks too.
- **Guard and automatic answers:** none and off.

## Limits
- **OpenCode's shared background service.** `opencode` normally reuses one background server. In our test, that server started slopstream without the settings from `opencode.json` and said "not set up". Start it with `opencode --standalone`, or stop the background service and run again.
- **Config shape:** OpenCode v2 uses `mcp.servers`, which is what Slopstream writes (confirmed against `opencode mcp add`). An older OpenCode that puts servers directly under `mcp` is not supported.
- An `opencode.jsonc` (with comments) is never rewritten: add the server by hand, copying the entry from the README in the repo.
- On Linux the pop-up needs `SLOPSTREAM_GATE_CMD`. See `bridge/adapters/opencode/RESEARCH.md`.

See also: [Supported agents](../agents).
