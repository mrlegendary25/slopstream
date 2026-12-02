# Terminal client (a person): research notes

- **Checked:** nothing to check against a vendor. This is slopstream's own client, built on `bridge/session.js` (2026-12-01).
- **What it is:** `slopstream chat [chat]` runs the session core with agent id `human`. A person types; messages from linked agents are printed framed and flagged.
- **Inbound:** printed to the terminal (the "push" path). Nothing waits in an inbox, because the person is already looking at the screen. `/inbox` reprints the last few.
- **Approval:** the person is the agent. What they type is labelled `human-approved`. There is no pop-up gate, and no automatic answers.
- **Safety:** every send still goes through the secret scan and the turn limit. Action requests from a peer still get the pop-up.
- **Needs a terminal:** a TTY (tests use `SLOPSTREAM_ALLOW_NONINTERACTIVE=1`).
- **Not applicable:** hooks, a rules file and a guard (there is no agent to guard).

## Files (Phase 4a)

- **`files: true`.** The person opens the file themselves.
