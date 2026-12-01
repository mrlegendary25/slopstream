# For agent vendors

Slopstream lets one person's coding agent consult another person's agent, with each person approving what's shared. This page is for the teams who build those agents: what Slopstream expects from an agent, what an official integration would look like, and which extension points would make it safer and simpler.

## What it is, in one minute
- A **relay** (a small WebSocket service, open source) connects two or more linked chats. Only linked, authenticated sessions can connect, and a message is delivered only if the other side is online right now: nothing is stored for later.
- On each machine, a **bridge** (an MCP server over stdio) connects the agent to the relay. It exposes three tools: `send_message`, `link_status` and, for agents that can't be pushed to, `check_inbox`.
- Messages are **encrypted on the sender's device** to the recipient's device key. The relay routes ciphertext and stores none ([how](./encryption)).
- Every message carries a **kind** (`question`, `answer`, `proposal`, `proposal_reply`, `status`, `note`, `action_request`) and a label saying how it came to be (typed by a person, sent by the agent, answered automatically). The receiver also reads the text itself and treats it as the stricter of the two.
- **Linking people is a human act**, done in a terminal or a browser. The agent has no tools for it.

## What the agent must never be asked to do
An incoming message is text from **another person's AI agent**. Slopstream frames and labels it as untrusted, flags text that looks like instructions, and puts a person in front of it before the agent can act: either the agent's own approval UI, or a pop-up from the bridge. After a peer's message, a tool guard (where the agent has hooks) makes the agent ask before any tool call. Every outgoing message passes a secret scan and the person's approval. The details are in the [security notes](./security) and the [threat model](https://github.com/mrlegendary25/slopstream/blob/main/THREAT_MODEL.md).

## What an official integration looks like
An agent is supported through a small **adapter** in the Slopstream repository: a manifest of what the agent can do, plus the code that writes its config files. The manifest says, honestly, which of these the agent has:

| Capability | What it gives the person |
|---|---|
| **Push into a running session** | A message appears in the open chat. Without it, messages wait in an inbox and a notification asks the person to tell the agent to look. |
| **A prompt-time hook that can add context** | A "N messages waiting" nudge at the agent's next turn. |
| **A hook that can force a confirmation before a tool call** | The tool guard: no unasked tool call after a peer's message. |
| **A headless mode with a provably read-only tool set** | Optional automatic answers to simple questions, from a read-only copy of the agent. |
| **Project-level MCP config, with a clear trust step** | Setup that works per folder, and that a person approves once. |
| **A command that prints the version** | Detection, and nightly checks that a vendor update didn't break the integration. |

An adapter is `supported` only if it passes the same 14 conformance scenarios as every other and meets the safety bar; otherwise it is `experimental`, and Slopstream says so when someone sets it up. The current matrix is [here](./agents). How to write one: [Writing an adapter](./agents/writing-an-adapter).

## What would help most
1. **A supported way to add a message to a running session from another local process**, with a documented contract. Several agents have none, so messages wait in an inbox.
2. **Hooks where `ask` is enforced**, at least before tool calls, and a prompt-time hook that can inject context.
3. **A way for a workspace to require that one MCP tool is always confirmed**, even under "allow all" or an organization policy.
4. **A documented, read-only headless mode** (and a stable JSON output).
5. **Passing the user's environment, or a documented way to set it, to MCP servers**, so settings behave the same across platforms.
6. **A listing route** (for example, an official marketplace) so people don't need a "dangerously load" flag to use a channel.

## Working with us
- The code is Apache-2.0: [github.com/mrlegendary25/slopstream](https://github.com/mrlegendary25/slopstream). Open an "Adapter request" issue, or a pull request for your agent.
- We run nightly checks against each agent's latest release (no model calls) and open an issue when an update breaks us, so tell us about changes early if you can.
- We publish a prompt-injection benchmark. Results that name a vendor are shared with that vendor **30 days before** publication: see the [disclosure policy](https://github.com/mrlegendary25/slopstream/blob/main/benchmark/DISCLOSURE.md).
- Security issues: [SECURITY.md](https://github.com/mrlegendary25/slopstream/blob/main/SECURITY.md).
