# Generic MCP agent: research notes

- **What it is:** any agent that can run a stdio MCP server and call its tools. Nothing vendor-specific is assumed, so nothing is claimed.
- **Checked:** by design there is no version to check.
- **Inbound:** messages go to the inbox (`check_inbox`), with an OS notification. No push, no hook, no guard.
- **Approval:** the bridge's own pop-up gate is on by default (decision G7), because the agent's UI is unknown.
- **Rules:** the safety rules travel in the MCP `instructions` only; no rules file is written.
- **Level:** `experimental`: part of the safety bar depends on the model following its instructions.

## Files (Phase 4a)

- **`files: false`.** Unknown agent, so no claim: files arrive inline (up to 16 KB) instead.
