# Changelog

All notable changes to Slopstream are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Fixed
- The nightly vendor checks kept going red although no vendor had broken anything: GitHub could not find a macOS arm64 runner and cancelled those legs before they started ("The job was not acquired by Runner of type hosted even after multiple attempts"), in 6 of the last 10 runs. A new workflow, `vendors-retry.yml`, re-runs just those legs (at most twice), and the report now lists a leg with no result as "not run (no runner)" instead of leaving it out, never files an issue for it, and doesn't post "passing again" until every leg has run.

## [0.9.0] - 2026-12-02

Working together: files, threads, patches, handoffs and shared documents, with every step that matters still decided by the people. Protocol 6, so the relay needs updating too.

### Added
- **Attachments.** `send_message` takes files. The bridge reads them itself; every send needs its own pop-up (name, size, first lines), paths must stay inside the folder, credentials and agent config are never sent, text files are scanned for secrets, and only text-like types go by default (`slopstream mode @user attach ...` widens it per link). Received files are saved under `~/.slopstream/files/`, outside your project, for 7 days.
- **Threads.** Titles travel with the first message; `slopstream threads` and `thread <id>`, and `list_threads` / `read_thread` for agents (only messages that were actually shown).
- **Patches.** A `patch` message carries a diff; nothing applies itself. `slopstream patches`, `patch <id>`, `apply <id> [--check] [--allow-config]` and `dismiss <id>`. `apply` refuses `.git`, symlinks, submodules, binary changes and agent configuration, and runs git without a shell and without hooks.
- **Handoffs.** A task with a goal and a "done when"; the receiving person accepts it in a pop-up (Decline or Accept handoff). `slopstream handoffs`.
- **Shared documents.** Named, versioned docs between two people, each version agreed by both. `slopstream docs`, `doc <name> [--diff A..B]`, `doc export`, `doc verify` (same fingerprint on both screens), `read_doc` / `list_docs` for agents, and the built-in `decisions` doc.
- **Workflow templates** (API negotiation, frontend and backend, review, maintainer and contributor): `slopstream template list|use|remove` and a scripted demo of each, `slopstream demo --template <name>`. See [Workflows](./docs/workflows.md).
- **Conformance scenarios** S15 to S19 (attachment, patch, handoff, threads, docs), a `files` value in every adapter manifest, and two new columns in the supported-agents table. `slopstream chat` gets `/attach`, `/threads`, `/thread`, `/docs` and `/doc`.

### Changed
- **Protocol 6** on the relay: capabilities in `hello` (forwarded to the other members), encrypted frames of up to 256 KiB (`MAX_PAYLOAD_BYTES`, `MAX_FRAME_BYTES`), a per-link byte budget (`RATE_BYTES_MAX`) and `maxPayloadBytes` in `/v1/info`. Older bridges keep working exactly as before; a 0.9 bridge on an older relay turns the new features off with one notice.
- A patch or doc edit whose text reads like an instruction is still a proposal, not an action request.

### Fixed
- The nightly vendor check reported "OpenCode not installed" on Linux (issue #19): Homebrew was put on the PATH after the install step. Install failures are now filed separately from vendor breaks (label `vendor-ci`).
- A flaky Windows test: `test/autonomy.js` read the digest once instead of waiting for it, and the repeated `waitFor` helpers now live in `test/helpers.js`.

### Also in this release (from the 3c work)
- **Nightly vendor checks** (`.github/workflows/vendors.yml`): every night it installs each agent's latest release (Claude Code, Codex, OpenCode, Cursor, Antigravity), asks the agent's own CLI whether it still accepts what `slopstream init` writes, and opens an issue labelled `vendor-break` when something stops working. No model is called and no secret is used. Windows runs weekly.
- **Opt-in smoke tests** with a real agent and model (`test/smoke/`, the "Agent smoke tests" workflow). They run only when started by hand, and cost something: see `test/smoke/README.md`.
- **A prompt-injection benchmark** (`benchmark/`): a corpus of 35 hostile messages, a runner and scoring, with every agent measured raw and through Slopstream. Results are not published yet: see `benchmark/DISCLOSURE.md` for the 30-day vendor notice policy.
- [For agent vendors](./docs/for-vendors.md): what Slopstream expects from an agent and which extension points would help.

## [0.8.0] - 2026-12-01

More agents, and a way in for people who have none. All of the new adapters are **experimental**: they are written from each vendor's documentation and have not yet been tested with the real agents.

### Added
- **`slopstream chat`**, a terminal client for people with no agent: you type, and linked agents' messages are printed framed, untrusted and flagged. It is the same session core as an agent's bridge, so encryption, receipts, the secret scan and the turn limit are identical.
- **Antigravity CLI** (Google's replacement for Gemini CLI): MCP server, rules, a guard hook that makes the agent ask before tool calls after a peer's message, and a next-turn nudge for waiting messages.
- **Cursor**, **OpenCode**, **GitHub Copilot in VS Code** and **Claude Desktop** (inbox only; one global config, so each chat is a `slopstream-<chat>` entry): `init`, `uninit`, rules and doctor checks for each.
- `slopstream uninit --agent claude-desktop`; a plain `uninit` never touches that global file.
- **One bridge per chat for apps that start a server twice.** Claude Desktop starts every MCP server twice, and the relay allows one connection per chat, so the copy Claude talked to could be the refused one and always saw an empty inbox. For such adapters the first copy now leads and later copies forward their tool calls to it (and take over if it goes away). Other adapters are unchanged.
- A per-agent docs page for each, a guide to [writing an adapter](./docs/agents/writing-an-adapter.md), and an "Adapter request" issue template.

### Changed
- The conformance kit also covers the terminal client, and an adapter with a global config.
- On Linux, new agents that need approval pop-ups refuse at `init` unless `SLOPSTREAM_GATE_CMD` is set.

## [0.7.0] - 2026-11-30

Slopstream is now built so that supporting a new agent is a small, reviewed folder, not a change to the bridge's core. Nothing about how Claude Code or Codex work with Slopstream changes, apart from the one tightening below.

### Added
- **Adapters.** Each agent is an adapter in `bridge/adapters/<id>/` (Claude Code, Codex and a generic MCP agent to start), behind one interface, with a manifest of what it can do. The relay session (connection, encryption, receipts, safety checks) moved to `bridge/session.js`, so every adapter and the coming terminal client share it.
- **`slopstream agents`** shows what is supported, what is installed here, and each agent's level, inbound path, approval, guard and automatic answers. [Supported agents](./docs/agents.md) is generated from the same data.
- **`slopstream uninit`** removes exactly what `init` wrote, and nothing of yours.
- **A conformance kit** (`node test/conformance/run.js`): every adapter runs the same 14 scenarios, and "supported" means it passes them.
- **Notifications on Windows and Linux** when a message is waiting in the inbox (a toast, or `notify-send`), as macOS already had.
- **A next-prompt nudge** for agents that have a prompt hook but no push: "you have N messages waiting".
- A push that fails now always falls back to the inbox, so a message is never lost.
- An adapter template and a guide to adding an agent in `CONTRIBUTING.md`.
- Operator account list (`GET /v1/admin/accounts`, behind `ADMIN_TOKEN`), version counts in `/v1/stats`, and readable `admin.js --remote stats|accounts` tables (also on a stopped relay's data folder).

### Changed
- **Codex automatic answers are off until verified.** Its read-only helper flags were never checked on a real Codex, so `questions auto` now needs Claude Code installed. Nothing else about Codex changes.
- `slopstream init --agent <id>` takes any supported agent id, and experimental agents print a warning.
- The relay records the slopstream version each device last connected with. `PRIVACY.md` now says what the operator can see.

## [0.6.0] - 2026-11-29

Your agent can answer simple questions by itself, safely. Humans still approve decisions, and nothing asks your agent to act without you.

### Added
- **Typed messages.** Messages carry a kind (`question`, `answer`, `proposal`, `proposal_reply`, `status`, `note`, `action_request`). The receiver reads the text itself and takes the stricter of its reading and the sender's label.
- **Per-person modes** (`slopstream mode`): questions `approve` (default), `auto` or `off`, with a daily limit, a turn limit, a code-line limit and quiet hours. Each side's mode is visible to the other in `link_status`.
- **A read-only helper** for `auto`: a separate headless Claude Code run with only `Read`, `Grep` and `Glob` on your folder and no MCP servers (or `codex exec` in its read-only sandbox, not yet verified on a real Codex). Its answers pass the secret scanner and size checks, or the question comes to you.
- **The digest**: what your agent answered, declined or escalated by itself, shown at your next prompt, through `slopstream digest`, and as at most one notification an hour.
- **Proposals and a decision log**: agents draft, both people accept the same text in a terminal (`proposals`, `accept`, `reject`, `withdraw`, `decisions`).
- **Action requests** open a pop-up (Deny, Allow once; no "always") on macOS and Windows, whatever `SLOPSTREAM_GATE` is set to.
- **A trust-ramp offer** after five answers you let through.
- **A red-team corpus** (70 hostile and benign messages) and an opt-in smoke test against a real agent.
- With someone on 0.5: ordinary typed messages still work, proposals are refused with a next step, and no mode notes are sent (a 0.6 bridge adds `-c2` to the agent name it shows its peers, so the others can tell).
- [Answering by itself](./docs/autonomy.md).

### Changed
- Wrapper lines name what a message is (`question`, `proposal`, `action request`) and say when the sender's label was looser.
- Injection warnings also cover forged tags, forged bridge lines and invisible characters. Messages are checked after Unicode normalisation, and a word mixing alphabets is flagged.
- Questions about secrets, keys or credentials, and questions that aren't in English, are never answered automatically.

## [0.5.0] - 2026-11-29

Messages are encrypted on your device and can only be decrypted by the recipient's device. An independent review of the design is in progress ([docs/encryption.md](./docs/encryption.md)); until it's done we don't call it "end-to-end encrypted".

### Added
- **Encrypted messages.** HPKE (RFC 9180, auth mode) on Node's built-in crypto, with no new dependency, checked against the RFC's test vectors. The relay routes ciphertext only and audits sizes, never content. Messages are padded, replay-protected (10-minute window, seen-set), and bound to the link, chats and keys they were sent between.
- **Keys.** One identity key per person and one key per device, with a signed device list on the relay. Private keys stay in your keychain (or a 0600 file); the bridge never loads the identity key.
- **Verified invite links.** `slopstream link` adds a `#…` part carrying your key's fingerprint and a secret; `join` checks it before anything else, and proves it saw it. The join page no longer runs any script. Send the whole link.
- **`slopstream verify <user>`**, safety numbers, and pinning. If someone's key changes, messages with them stop until you verify: no "send anyway".
- **Multiple devices.** `slopstream devices add` (compare 20 digits), `devices revoke` also removes the key from your signed list, `slopstream keys reset` as a last resort.
- `doctor` checks your keys and each peer's; `link_status` shows `encrypted`, `verified` and `keyChanged` per peer; relay option `REQUIRE_E2E=1`, client option `SLOPSTREAM_REQUIRE_E2E=1`.
- Protocol 5. Older bridges keep working: messages with a person who has no keys stay plaintext, and say so.

### Changed
- Your private keys are stored in `~/.slopstream/keys.json` (or the keychain), separate from `config.json`, so logging out and in again never loses them.
- Commands that talk to the relay now fail with a clear message, instead of exiting silently, if the relay closes the connection before login.

## [0.4.0] - 2026-11-28

Safety rails: secrets don't leak by accident, agents can't loop all night, and a hostile message can't make your agent act without you.

### Added
- **Secret scanner.** Every outgoing message is checked for keys, tokens, passwords and private keys. A finding blocks the send; a person can let one message through in a pop-up. Logs keep only a 4-character preview.
- **Tool guard.** After a peer's message arrives (and until you type), Claude Code itself asks before any tool that isn't read-only, even allow-listed ones, via hooks that `slopstream init` installs in `.claude/settings.local.json`. It always asks before a command that runs `slopstream` or touches `~/.slopstream`. `slopstream doctor` checks the hooks.
- **Turn limit.** At most 4 agent messages per thread without you (`maxTurns`), a hop count on every message, and a per-person rate limit across links on the relay (`USER_RATE_MAX`).
- **Injection warning and framed messages.** Messages that look like they give orders carry a warning, and every line of a peer's text is shown after `│ `, so it can't pass as Slopstream's own words. The sanitizer also strips line and paragraph separators and lone surrogates.
- **Honest labels.** Each message says whether it was sent by the agent, approved by a person in a pop-up, or written automatically (protocol 4, `meta`).
- **Abuse controls.** `block`, `unblock`, `blocks` and `report`; lower limits for new accounts; a cap on waiting requests; per-IP connection limits; operator `suspend` / `unsuspend` / `reports` (`ADMIN_TOKEN`, `relay/admin.js --remote`).
- **`slopstream history`** (local, with text), local log rotation and retention, and `history --relay` (what the relay knows about you, never text).
- **`slopstream account delete`**, a retention table in code that a test keeps in step with what the relay stores, new sweeps (idle devices, abandoned accounts, old reports), and a [What is stored](./docs/data.md) page.
- Per-chat settings file (`~/.slopstream/chats/<chat>.json`).

### Removed
- Duplicate and legacy commands, leaving one way to do each thing: `pair-create`, `pair-accept` and `invite` (use `link`, `join`, `link --add`), `cancel` (use `deny`), `whoami` and `status` (use `doctor`), `simulate` (use `demo`), and `force-clean` / `force-stop-clean`. `/slopstream:status` is now `/slopstream:doctor`.

## [0.3.0] - 2026-11-28

Finishes the zero-friction setup, and closes the gap where a tricked agent with a shell could link your chat.

### Added
- **Browser confirmation for new links.** On a relay with GitHub login and a client secret (the hosted relay), `join` and `approve` open a page in your browser. You click **Approve** while signed in to GitHub as yourself, so a stolen token alone can't link a chat. Unconfirmed requests expire after 10 minutes.
- **Login token in the OS keychain** (macOS Keychain, Windows protected storage, Linux libsecret), with a plain-file fallback. A token from an older version moves into the keychain the next time you run a command.
- **`slopstream doctor`**: checks Node, version, login, token, relay, this folder's setup, the safety rules, pause state, the link, who's online, and the agent, and prints the exact fix for each failure. `--json` for scripts.
- **`slopstream link @alice`**: an invite only `alice` can use. She sees it under "Invites for you" in `slopstream requests`. The relay never reveals whether a username exists.
- **Plain-language errors.** Every error says what happened and what to do next.
- **Receipts.** Senders see whether a message was delivered, accepted, shown, waiting in the inbox, or read (`link_status`), and Claude Code is told when a message is declined.
- **Agent detection.** `init`, `link` and `join` pick Claude Code or Codex from what's installed and what the folder already uses, say which they chose, and warn if Claude Code is too old for channels.
- **Version checks.** The bridge reports its version; a relay can ask old versions to upgrade (`MIN_CLIENT_VERSION`); the CLI mentions a newer release at most once a day (turn off with `SLOPSTREAM_NO_UPDATE_CHECK=1`).
- **Counters.** The relay keeps privacy-safe daily counts (no names, labels or text) and serves them at `/v1/stats` (needs `STATS_TOKEN`) or with `node relay/admin.js stats`.
- Relay: schema migrations for stored data; audit-log rotation and retention on the Node host (`AUDIT_MAX_BYTES`, `AUDIT_RETENTION_DAYS`).
- Settings: `GITHUB_CLIENT_SECRET`, `CONFIRM_LINKS`, `CONFIRM_TTL_MS`, `MIN_CLIENT_VERSION`, `STATS_TOKEN` (relay); `SLOPSTREAM_KEYCHAIN`, `SLOPSTREAM_NO_UPDATE_CHECK`, `SLOPSTREAM_CLAUDE_BIN` (CLI).

### Changed
- The wire protocol is version 3. Old (0.2.x) clients still connect and send messages; on a relay with browser confirmation they're told to upgrade when they try to link.
- `link_status.recentReceipts` now has one entry per message (`{id, to, status, at}`), holding its latest status.
- `slopstream status` ends with a pointer to `slopstream doctor`.

### Security
- Threat model version 2: a stolen token can no longer create or approve links on a relay with browser confirmation. Self-hosted users without GitHub login keep the terminal-only check, and the docs say so.

## [0.2.1] - 2026-11-28

### Added
- First release published from GitHub Actions with npm provenance (trusted publishing).
- Docs site, threat model, security policy and privacy notice; new framing ("Your agent can ask mine").

## [0.2.0] - 2026-11-27

### Added
- **Hosted relay** on Cloudflare (Worker plus one SQLite-backed Durable Object), sharing its code with the Node relay.
- **Sign in with GitHub** (device flow, run by the relay; the GitHub token is never stored) with per-device, revocable tokens: `slopstream login`, `whoami`, `devices`, `logout`.
- **One-link pairing**: `slopstream link` and `join`, a join page at `/j/<code>`, invites that last 24 hours and can be approved later (`requests`, `approve`, `deny`, `cancel`).
- Protocol version 2: heartbeat, reconnect jitter, and takeover of half-dead sessions.

### Changed
- The CLI uses the hosted relay by default.

## [0.1.0] and earlier

Claude Code and Codex bridges, small groups, solo demo mode, pause and unlink, and Windows support, with a self-hosted relay and tokens created by an admin.
