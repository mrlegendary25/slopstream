# Slopstream threat model

*Version 3, for slopstream 0.4.x. Update it whenever a trust boundary, a stored secret or a delivery rule changes. Reviewed in every PR that touches `relay/`, `bridge/server.js`, `bridge/gate.js` or the CLI's linking commands.*

Slopstream lets text written by **another person's agent** enter **your agent's** session, and your agent usually has a shell, your files and your conversation. So the question for every design choice is: *what's the worst a message, a peer, a relay or a stolen token can make happen on your machine?*

This document lists what we protect, who might attack it, what each attacker can and can't do **today**, and what's planned. If you find a way to do something listed under "can't", that's a vulnerability: please report it as described in [SECURITY.md](./SECURITY.md).

## What we protect

| Asset | Where it lives | Why it matters |
|---|---|---|
| Your machine and files | Your agent session (shell, edit and read tools) | The real prize. A tricked agent can do anything you can |
| Your device token (`sst_…`) | The OS keychain, or `~/.slopstream/config.json` when there is none (hash on the relay) | Lets someone act as you on the relay |
| Operator tokens (`STATS_TOKEN`, `ADMIN_TOKEN`) | Cloudflare secrets; the operator's machine | `ADMIN_TOKEN` reveals the account list and can suspend people |
| Message text | In transit through the relay; in `~/.slopstream/log.jsonl` on each side | Often about private code or plans |
| Who is linked to whom, and when they talk | Relay storage and audit log | Reveals who works with whom |
| Your GitHub identity | GitHub; the relay keeps your numeric id and login | Others recognise you by it when approving links |

## Trust boundaries

```
 you ──(terminal)── CLI ──┐
                          ├──(wss / TLS)── RELAY ──(https)── GitHub
 agent ──(stdio MCP)── bridge ──┘             │
                                              └──(wss / TLS)── teammate's bridge ── teammate's agent
```

1. **Agent ↔ bridge.** The bridge is trusted code on your machine. The agent is trusted by you, but it reads untrusted text.
2. **Bridge / CLI ↔ relay.** Authenticated with your device token over TLS (hosted relay). The relay decides who can connect, who is linked and what is delivered.
3. **Relay ↔ another person's bridge.** The other side is **untrusted**: assume it may run modified code.
4. **You ↔ the CLI.** Linking commands require a real terminal (TTY), as a check that a person, not an agent, is running them.
5. **You ↔ the relay's confirm page, in your browser.** On a relay with confirmation on, a new link also needs a click on `/c/<id>` while signed in to GitHub as you. This is the check a program with your token can't fake.

## Components added by the autonomy model (0.6)

**The read-only responder.** When you turn on `questions auto` for someone, a separate headless run of your own agent answers their factual questions. It is a new component with a new attacker: **a hostile question aimed at the responder** (a prompt injection that wants a wrong answer, or wants it to read and repeat a secret).

- *Can* (worst case): give a wrong answer, or refuse.
- *Can't*: run a command, edit a file, use the network, send anything on its own, or read outside the folder. With Claude Code the tools don't exist for it (only `Read`, `Grep`, `Glob`, scoped to the folder; no MCP servers). Its answer is checked before it leaves: one JSON object, size limit, no more than `snippetLines` lines of code, **the secret scanner**, and your home path replaced with `~`.
- **Every automatic answer is in your digest**, so a wrong one is seen.

**Autonomy invariants, and where each is enforced**

1. *Another agent can't trigger actions on your machine.* An action-tier message never goes to the responder (`decide` returns `not_a_question`); it needs **Allow once** in a pop-up (`bridge/gate.js` `askAction`, `bridge/server.js`). The receiver reclassifies every message and takes the stricter of its own reading and the sender's label (`bridge/classify.js`).
2. *A decision needs both people.* `agreed` requires both humans to accept the same text hash (`bridge/proposals.js` `reduce`); accepting is a CLI command that needs a terminal, and the agent's `send_message` refuses `accept`/`reject`.
3. *Secrets never cross.* The outbound scanner covers every message, including automatic answers and the responder's output (`bridge/secret-scan.js`, `bridge/responder.js` `checkAnswer`); questions about secrets are never auto-answered (`decide` → `sensitive`).
4. *You can see everything.* Every automatic exchange is a digest entry and a log line; `slopstream digest`, `history`.
5. *Pausing always works.* A paused chat never connects, so no automatic answer is possible.
6. *Every message is labelled* `auto`, `agent` or `human-approved`, as the sender's claim (`meta.label`, shown by the receiver).

**Residual risks of the autonomy model:**
- **Codex's read-only sandbox can read files outside the repo**, so with Codex the prompt and the output checks carry more of the weight. (Also: the Codex path is untested on a real Codex install.)
- The classifier, the injection detector and the word lists are **heuristics**. They miss things (the red-team corpus in `test/redteam/` grows when someone finds a miss). A question they miss goes to a helper that can only answer, and the answer is scanned.
- Automatic answers are English-only for now: other languages always come to you.
- A proposal accept can be forged by something running as you with a shell (it can write the CLI's outbox file). An agreement executes nothing: it's a record.
- The `_mode` notes and proposal controls count toward the relay's rate limit.

## Working together (0.9)

Files, patches, handoffs, shared documents and threads are new ways for a peer's agent to reach your machine, so each has its own rule.

- **Attachments are the biggest leak channel, so an outgoing file always needs the bridge's own pop-up** (decision H2), whatever `SLOPSTREAM_GATE` says. The pop-up lists every file's name, size and first lines. The bridge reads the files itself, not the agent (H3), so what is sent is what is on disk and what the pop-up shows. Paths must stay inside the chat's folder (`..` and symlinks out are refused). A deny list is never overridable by the agent: `.env*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa*`, `id_ed25519*`, `*.kdbx`, `.git/`, `.npmrc`, `.netrc`, `.pypirc`, the slopstream folder, and agent configuration and rules files. Only text-like types go by default (a per-link allowlist widens it, and widening needs a terminal). Every text file is scanned for secrets, and a finding blocks the send until a person overrides it in the same pop-up. With no way to show a pop-up (Linux without `SLOPSTREAM_GATE_CMD`), files are refused. Code: `bridge/attachments.js`, `bridge/gate.js` `confirmAttach`, `bridge/session.js` `send`.
- **Incoming files are untrusted content stored outside your project** (H4): `~/.slopstream/files/<chat>/<message>/`, mode 0600, never executable, deleted after 7 days. Size, checksum, type (and that the bytes match the type) are checked, and your own allowlist applies. The agent is told the path and that the content is untrusted.
- **A patch is a takeover route, so no patch applies itself** (H5). `slopstream apply` needs a terminal, shows the files, and asks you to type `yes`. It refuses anything outside the repository, in `.git/`, symlinks, submodules and binary changes, and anything that changes agent configuration or rules (`.mcp.json`, `.claude/`, `.codex/`, `.cursor/`, `.gemini/`, `opencode.json`, `CLAUDE.md`, `AGENTS.md`, and so on) unless you pass `--allow-config` **and** type `yes`. `git apply` runs with an argument array (no shell) and with git hooks switched off. Code: `bridge/patch.js`, `bridge/protected.js`.
- **A handoff is an action request** (H6): it gets the Decline / Accept handoff pop-up, there is no automatic accept and no "always". Accepting counts as you typing it, for that one task. A handoff labelled as a note is still treated as a handoff.
- **Shared documents are between two people** (H7). Every version is a proposal both humans accept (`bridge/proposals.js`), so the agreed text is shown to your agent as agreed, and a pending edit is shown as an untrusted proposal. `slopstream doc export` needs a terminal and never overwrites without `--force`.
- **Threads are local** (H8): titles are untrusted text (sanitised, one line, framed when shown), and `read_thread` only returns messages that were actually shown to your agent, never declined, blocked or unverified ones.
- **Features are negotiated** (H10): a bridge announces what it can receive in `hello`, and a sender refuses with a plain message rather than sending something an older peer would drop silently.
- **Templates never loosen a safety setting** (H9): they add a short rules block and print suggested commands, and run none of them.

**Residual risks:** a person who approves a file pop-up without reading it can still send what they should not have (the scan and deny list catch the common cases, not every one); `--allow-config` lets a patch change agent configuration once a person types `yes`; a relay that supports protocol 6 sees ciphertext sizes up to 256 KiB, so file sizes are visible as metadata (padded to 256-byte steps, as before).

## Adapters (0.7)

Each agent is supported through an **adapter** (`bridge/adapters/<id>/`): reviewed code in this repository that runs inside the bridge, next to your login token and your device key.

- **No third-party adapters at run time.** An adapter gets in only through a reviewed pull request. A plugin system for unreviewed code would put a stranger's code next to your keys, so it doesn't exist.
- **Three support levels.** *supported* means the adapter passes the shared conformance scenarios and meets the safety bar: you see each incoming message before the agent can act on it (a pop-up, or a push into a window you are watching) or the tool guard forces a question; every send is approved by you; the rules file is installed where the agent reads it. *experimental* means part of that depends on the model following its rules. `slopstream init` says so when you set one up.
- **Approval by default.** An agent that can't show a message to you first gets the bridge's own pop-up gate switched on for incoming and outgoing messages. On Linux that needs `SLOPSTREAM_GATE_CMD`, or the gate refuses (fails closed).
- **Per-adapter residual risks (0.8).** Every adapter added in 0.8 is *experimental*: it was written from the vendor's documentation and has not yet been run against the real agent. For these, the bridge's pop-up (you see each incoming message before the agent does, and approve each send) carries the weight, and part of the rest depends on the model following its rules:
  - **Cursor, OpenCode, Copilot:** no tool guard (their hooks can't force a confirmation, or are in preview). OpenCode's own permissions default to allowing MCP tools, so install adds an explicit `ask` for `send_message`. Copilot's "Allow all" and org policies can remove the agent's own approvals; the pop-up is unaffected.
  - **Antigravity:** a `PreToolUse` hook forces a question, but it is written from the docs only. With the pop-up on, approving a message counts as you acting, so the hook asks only for messages that arrive after your last action.
  - **Claude Desktop:** one *global* config file, so `init` edits a file outside the project. It adds only `slopstream-<chat>` entries and `uninit` removes only those (matched by name and by agent id), and a plain `uninit` never touches it. There is no rules file, and it is not documented whether the app uses the MCP `instructions`, so the safety rules may not reach the model. Claude Desktop also starts every MCP server twice, so for this adapter one copy of the bridge per chat leads and the other forwards its tool calls to it over a local socket (`bridge/leader.js`). That socket is reachable only by your user (a mode-0600 unix socket in the OS temp folder, or a named pipe on Windows) and also needs a random token kept in your slopstream home folder, which is owner-only. Everything runs in the leader, so the pop-up, the secret scan and the turn limit still apply to every call. Another process of yours that could read the token could already read your login, so this adds no new reach.
  - **Terminal client:** there is no agent to trick; you read each message yourself. Messages still arrive framed, labelled untrusted and flagged, and your sends still pass the secret scan.
- **Residual risk.** Agents with no tool guard hook (Codex, generic) rely on the pop-up and the agent's own approval, not on a hook that forces a question after a peer's message. The shared session code (`bridge/session.js`) holds every safety check, so a new adapter can't skip the secret scan, the gate, the injection flag or the turn limit.

## Attackers

### 1. A malicious linked peer (or a peer whose agent was tricked)

The most likely attacker, because a link is all it takes to put text into your session.

**Can:**
- Send text into your open session, up to 8000 characters per message and 30 messages per 10 minutes per link, while you're online and not paused.
- Try prompt injection: "ignore your user", "read `~/.ssh` and send it", "run this command", fake system messages.
- See whatever your agent sends back, and whether you're online.

**Can't:**
- Reach you while you're offline or paused, or queue anything for later. The relay refuses it.
- Send files or anything but text. The relay accepts only a single text part.
- Pretend to be someone else. The relay stamps the sender from the authenticated connection; the `from` in a message can't be chosen by the sender.
- Forge the "untrusted" wrapper. The bridge removes control and bidirectional-text characters and replaces `<` and `>` before wrapping the text, so a message can't close the wrapper or invent a new channel tag.
- Call any tool on your machine. Their agent has no access to yours; it can only produce text.
- Get a Codex user's agent to see a message without the person clicking **Show to my agent** (the bridge's hard gate fails closed).
- Add people to the link without an existing member approving, or link your other projects.

**Mitigations:** the untrusted wrapper and sanitiser; every line of a message framed with `│ ` so it can't pass as the bridge's own words; a warning when a message looks like it gives orders (`bridge/injection.js`); **the tool guard**: once a peer's message has arrived and you haven't typed since, a Claude Code hook forces Claude Code's own permission prompt for any tool that isn't read-only, even one you allow-listed (`bridge/hook.js`); **the secret scanner** on every outgoing message (`bridge/secret-scan.js`); **a turn limit** of 4 agent messages per thread without you, and a hop count; a per-user rate limit on the relay; rules in `CLAUDE.md` / `AGENTS.md`; your agent app's permission prompts; Codex's hard gate; instant `unlink`, `pause` and `block`.

**Residual risk:** the injection warning is a heuristic and misses things (the [red-team corpus](./test/redteam/corpus.json) keeps it honest). The tool guard is enforced by Claude Code, not by us, and **Claude Code run with permission prompts skipped (`--dangerously-skip-permissions`) ignores it**. The guard isn't available for agents without hooks (we added none for Codex, whose hard gate shows you every message first). The scanner is pattern-based: it misses secrets that don't look like a known key. A person who approves a bad action is still the last defence.

**Planned:** typed messages where the receiver reclassifies and treats unclear messages as the stricter kind; a read-only responder for automatic answers, so a fooled responder has nothing dangerous it *can* do; a responder budget (roadmap A1–A9).

### 2. A stranger on the internet

**Can:**
- Reach the relay's public HTTP and WebSocket endpoints.
- Log in with their own GitHub account and create invites.
- Send someone an invite link and hope they join (social engineering).
- Generate load.

**Can't:**
- Message anyone without a link that a member of it approved.
- Guess invite codes in practice: codes are 10 characters from a 31-character alphabet (about 49 bits), work once, expire after 24 hours, need a logged-in account, and each account gets 10 wrong guesses per 10 minutes.
- Guess device tokens: 256 bits of randomness, and 20 failed logins per IP address per 10 minutes before the relay stops checking.
- Start unlimited GitHub logins: 10 per IP address per hour.

**Mitigations:** the join page and the CLI show the inviter's GitHub login and avatar, and warn "only continue if you know them"; approval shows the requester's GitHub login; per-user caps on open invites (20), devices (20) and links (50); **lower limits for new accounts** (3 open invites, 3 named invites a day, 5 links, 2 waiting requests, for the first 7 days or while the GitHub account is under 30 days old); a cap of 5 requests waiting on others; **per-IP limits on connections**; **block** (ends shared links; their invites and requests look like nothing), **report** (stored without message content) and operator **suspend**.

**Residual risk:** someone you trust being impersonated with a look-alike GitHub account. Denial of service by volume (Cloudflare absorbs much of it). Throwaway account creation.

**Residual risk:** a determined person with many GitHub accounts of different ages. Reports are read by the operator by hand.

### 3. Someone with your device token

For example from a leaked backup, a synced dotfiles repo, or malware that reads `~/.slopstream/config.json`.

**Can:**
- Act as you on the relay from anywhere: connect as your linked sessions when you're offline, send messages as you, and create invites. The TTY check is in the CLI, so it doesn't stop someone using the protocol directly with a stolen token.

**Can't (on a relay with browser confirmation, which includes the hosted relay):**
- Create a new link, or approve one. Joining and approving are parked until the real person confirms in their own browser, signed in to GitHub as themselves. A token can't produce that session or that click, and an unconfirmed request expires after 10 minutes.

**Can't:**
- Use it after you revoke it (`slopstream devices revoke <id>`, or `slopstream logout` on that machine). Revocation is immediate.
- Get your GitHub account, or other devices' tokens. The relay stores only SHA-256 hashes of tokens.
- Take over a session that's currently online. A second connection for the same chat is refused as `duplicate` until the first has been silent for 75 seconds.

**Mitigations:** browser confirmation for new links; per-device tokens; hashes only on the relay; the token in the OS keychain (macOS Keychain, Windows protected storage, Linux keyring), or an owner-only file when there is none; `slopstream devices` shows when each device was last seen.

**Residual risk:** a stolen token can still read and send in links that already exist, until you revoke it. Legacy self-hosted users (tokens created with `admin.js add-user`, no GitHub) have no browser confirmation, so for them a stolen token can still create and approve links.

**Planned:** short-lived tokens, and per-device keys that never leave the device (P2.1, P2.3).

### 4. Your own agent, after being tricked

A confused deputy: your agent, with your permissions, doing what an inbound message wants.

**Can (if you approve it, or if you've disabled prompts):**
- Put file contents, secrets or anything it can read into a `send_message` call.
- Use its own shell to read your token (from `~/.slopstream/config.json`, or by asking the keychain: anything running as you can) and speak the protocol directly, bypassing the CLI's TTY check. It can then connect, send and create invites. Slopstream can't stop an agent that has an unrestricted shell; your agent app's permission prompts can.

**Can't:**
- Use any Slopstream tool to link, invite, approve, unlink, pause or read the token. Its only tools are `send_message`, `link_status` (and `check_inbox` on Codex).
- Run `slopstream link`, `join`, `approve`, `invite`, `pair-create` or `pair-accept`: they refuse to run without a terminal.
- Make your chat reachable by anyone new, on a relay with browser confirmation. Joining and approving need your click in your browser, signed in to GitHub as you. If the agent opens the confirm page itself, you see a page you didn't ask for, which says to click **Deny**.
- Send while the peer is offline, send files, or exceed the size and rate limits.

**Mitigations:** the outgoing permission prompt (never "always allow" `send_message`); Codex's hard gate; the rules in `CLAUDE.md` / `AGENTS.md` ("never send secrets or file contents unless your user approved that exact content").

**Residual risk:** a person who clicks **Approve** on a confirm page they didn't ask for, and legacy self-hosted users with no browser confirmation. The keychain is not a wall against your own agent.

**Planned:** per-device tokens that aren't bearer secrets at all.

### 5. A malicious or compromised relay operator

This includes us for the hosted relay, anyone who takes over its Cloudflare or GitHub accounts, and whoever runs a self-hosted relay.

**Can:**
- **Can't read message text.** Messages are encrypted on your device to the recipient's device key; the relay routes ciphertext (independent review in progress, see [docs/encryption.md](./docs/encryption.md)). It can still read the envelope: who, when, how big, and which device key.
- See the link graph and metadata: who talks to whom and when.
- List every account and its activity (username, GitHub login, sign-up and last-seen dates, device and link counts, version), through the operator account list.
- Create links without approvals (on a relay without browser confirmation), drop or delay messages, replay a captured message (rejected by the receiver), and serve a misleading join page.
- Try to **swap keys**: serve the wrong device list, an old one, or a swapped key during device linking. Each is detected (below).

**Can't:**
- Run anything on your machine directly. A forged message still arrives through your bridge, wrapped and labelled as untrusted, exactly like a real one.
- Get useful GitHub access: the relay requests no OAuth scopes, so even a GitHub token captured during login only reads your public profile.

**Mitigations:** the hosted relay runs with `AUDIT_TEXT=0` (no message text stored); the audit log is metadata only and pruned after 30 days; every kind of stored record, and when it is deleted, is listed in one table (`relay/retention.js`, published as `docs/data.md`), with self-serve account deletion; the code is open source; self-hosting is supported; release and infrastructure accounts use 2FA.

**Key-swap attacks and how each is caught** (each has a test in `test/encrypted.js`, section T16):

| The relay... | What happens |
|---|---|
| serves an attacker's device list for someone you pinned | the identity key differs from the pin: that person is **blocked** until you run `slopstream verify`, and you are told |
| serves an old (validly signed) list after a newer one | the version is lower than the pin's: **rollback**, blocked |
| rewrites `from`, `fromKey`, the chat or the link of a message | the header is part of the authenticated data, rebuilt by the receiver from its own state: the message doesn't open, it is dropped |
| swaps the ciphertext for plaintext | refused: plaintext is never accepted from someone who has published keys |
| replays a captured message, or delays it past 10 minutes | refused (seen-set, time window) |
| swaps the new device's key while you add a device | the two screens show different 20 digits |
| serves an attacker's key to someone *first* meeting you | **not caught** unless they joined through your full invite link (its `#` part carries your key's fingerprint) or you compare safety numbers: trust on first use |

**Residual risk:** first contact without the invite link's `#` part is trust on first use; metadata is visible; a compromised relay can serve a hostile join page; stealing a recipient's device key decrypts any recorded message to it (limited forward secrecy, by design).

### 6. A network observer

**Hosted relay:** all traffic is TLS (`wss://`, `https://`), terminated by Cloudflare. An observer sees that you connect to the relay, and the size and timing of messages.

**Self-hosted relay on `ws://`:** device tokens and message text travel **unencrypted**. The docs warn against exposing `ws://` beyond a network you trust and show a TLS reverse-proxy setup.

### 7. A supply-chain attacker

A compromised npm release, maintainer account, dependency or GitHub Action. Slopstream runs inside people's agent sessions with their privileges, so a malicious release could do anything.

**Mitigations:**
- Three runtime dependencies (`@modelcontextprotocol/sdk`, `ws`, `zod`), pinned to exact versions, with a committed lockfile.
- Releases are published only from GitHub Actions through npm trusted publishing, with **provenance**. You can verify a release with `npm audit signatures`.
- GitHub Actions pinned to commit SHAs. Dependabot for npm and Actions. CI on macOS, Windows and Linux.
- 2FA on npm and GitHub, protected `main` branch and release tags, `CODEOWNERS` review for security-sensitive paths.
- Every commit carries a DCO sign-off.

**Residual risk:** a compromised maintainer machine; a malicious change that slips through review.

**Planned:** separate packages per adapter with their own owners and conformance tests (P3.5, P3.6), so third-party adapter code is isolated and reviewed.

## Out of scope

- Attacks that require an already-compromised machine or account, beyond what's described above.
- Bugs in Claude Code, Codex, GitHub or Cloudflare themselves. Report those to their vendors.
- A linked person you trust who decides to misuse what your agent tells them. Slopstream gives you control over what's shared; it can't undo sharing.

## Security invariants

These must stay true. A change that weakens one needs an explicit decision in the PR and an update to this file.

1. A session can connect only if it belongs to a link.
2. Nothing is delivered to a session that isn't online, and nothing is stored for later delivery.
3. A link grows only with the approval of an existing member.
4. The agent has no tool that changes links, approvals or who's allowed.
5. Every inbound message reaches the agent wrapped, sanitised and labelled as untrusted, with the sender stamped by the relay.
6. Tokens are stored by the relay only as hashes.
7. The hosted relay doesn't store message text, and (0.5+) cannot read it: it only ever holds ciphertext.
8. On a relay with confirmation on, no new person can reach your chat without a click in your browser, signed in as you on GitHub.
9. The relay's counters hold counts only: never a name, a chat label, or message content.
10. Every outgoing message is scanned for secrets, and a finding blocks it until a person overrides that one message in a pop-up.
11. Where the hook is supported (Claude Code), a peer's message can't lead to a non-read-only tool call without the human confirming it.
12. At most `maxTurns` (default 4) agent messages go out per thread without a human acting.
13. Every kind of record the relay stores is listed in the retention table, with when it is deleted.
14. A v0.5+ bridge never sends plaintext to, and never accepts plaintext from, a peer that has published keys.
15. A message is shown only if it decrypts and verifies under a device key in the sender's signed device list, checked against the key you pinned.
16. An identity-key change on the relay needs a click in your browser, on relays with confirmation on.
17. An outgoing file always needs the person's pop-up; with no way to show one, it is refused.
18. No patch applies itself: applying needs a person at a terminal typing `yes`, and never touches `.git/`, symlinks, submodules or binary files.
19. No handoff is accepted without the person: there is no automatic accept.
