# Reference

## Commands

Commands marked 🔒 need a real terminal: an agent can't run them. Commands marked 🌐 open a page in your browser, where you confirm with a click while signed in to GitHub.

| Command | What it does |
|---|---|
| `slopstream link [@user] [chat] [--agent claude\|codex] [--add]` 🔒 🌐 | Log in if needed, set up this folder, make an invite link, wait and ask you to approve. `@user` makes an invite only that person can use. `--add` adds another person to this folder's existing link |
| `slopstream join <code-or-link> [chat] [--agent claude\|codex]` 🔒 🌐 | Accept an invite for this folder; you confirm in the browser, then the inviter approves |
| `slopstream requests` | Invites made for you ("Invites for you"), your own open invites, and who's waiting for approval |
| `slopstream approve <code>` 🔒 🌐 | Let someone in (confirmed in the browser), also later, after you closed `link` |
| `slopstream deny <code>` | Refuse a request, or withdraw an invite nobody used |
| `slopstream links` | Your links, and who's online in each |
| `slopstream unlink <chat>` | Leave a link; it dissolves once fewer than 2 people remain |
| `slopstream pause <chat>` / `resume <chat>` | Stop or restart a folder's session connecting, without unlinking |
| `slopstream init <chat> [--agent <id>]` | Wire a project folder up for an agent through its adapter (Claude Code: `.mcp.json`, `CLAUDE.md` and hooks; Codex: `.codex/config.toml` and `AGENTS.md`). `link` and `join` do this for you. Experimental agents print a warning |
| `slopstream uninit [--agent <id>]` | The reverse of `init`: removes exactly what `init` wrote in this folder. Your own text in `CLAUDE.md` or `AGENTS.md` and your other MCP servers stay |
| `slopstream agents [--json]` | Which agents Slopstream supports, what is installed on this machine, and each one's level, inbound path, approval, guard and automatic answers. See [Supported agents](./agents) |
| `slopstream block <user>` / `unblock <user>` / `blocks` | End every link with someone and stop them reaching you; undo; list |
| `slopstream report <user> [what happened]` | Tell the relay's operator about someone (never sends message text) |
| `slopstream history [chat] [--peer u] [--since 7d] [--json] [--relay] [--clear]` | What you sent and received (local, with text); `--relay` shows what the relay knows (no text); `--clear` deletes the local log |
| `slopstream account delete` 🔒 🌐 | Delete your account on the relay and everything it holds about you |
| `slopstream mode [chat] [@user] [questions approve\|auto\|off] [attach code,text,data,diff,image,pdf,dotfiles] [--turns N] [--budget N] [--snippet-lines N] [--quiet HH:MM-HH:MM\|none] [guard on\|off]` | Per-person modes for a chat. With no changes it prints them. Loosening needs a terminal. [Answering by itself](./autonomy.md) |
| `slopstream digest [chat]` | What your agent answered, declined or couldn't answer by itself since you last looked |
| `slopstream threads [chat] [--all]` / `thread <id> [--limit N]` / `thread close\|reopen <id>` | The conversations in a chat, one thread's history (framed as untrusted), and closing or reopening one on your side only |
| `slopstream patches [chat]` / `patch <id>` / `apply <id> [--check] [--allow-config]` 🔒 / `dismiss <id>` | Patches other agents sent. `apply` shows the files and asks you to type `yes`; it refuses `.git`, symlinks, submodules, binary changes and agent configuration (unless `--allow-config`) |
| `slopstream handoffs [chat]` | Tasks handed off to or from this chat, and their status |
| `slopstream docs [chat]` / `doc <name> [--version N] [--diff A..B]` / `doc export <name> <file> [--force]` 🔒 / `doc verify <name>` | Shared documents you and a peer agreed. `verify` prints the fingerprint to read to each other |
| `slopstream template list` / `use <name> [@peer] [chat]` 🔒 / `remove <name>` | Workflow templates ([Workflows](./workflows.md)) |
| `slopstream proposals [chat]` / `accept <id>` / `reject <id>` / `withdraw <id>` 🔒 | Proposals your agent and a peer's agent drafted; you (not your agent) decide. The chat must be open |
| `slopstream decisions [chat]` | What you and others agreed |
| `slopstream doctor [--chat <label>] [--json]` | Run in a project folder. Checks every step (login, relay, this folder's setup, the link, whether your teammate is online) and prints the exact fix for each problem. `--json` for scripts. Exits 1 if anything is wrong |
| `slopstream login [--relay <url>]` | Log in with GitHub (once per machine) |
| `slopstream devices` / `devices revoke <id>` | Every machine logged in as you / log one out |
| `slopstream logout` | Revoke this machine's login and forget it |
| `slopstream setup <relay-url> <user> <token>` | Only for a [self-hosted](./self-hosting.md) relay without GitHub login: save the token its admin gave you |
| `slopstream demo --template <name>` | A scripted run of a workflow template on this machine, with two made-up people ([Workflows](./workflows.md)) |
| `slopstream demo up\|status\|peer\|down` | Try everything alone: a private relay and fake people on this machine ([Testing](./testing.md)) |

`chat` is the folder's label. It defaults to the folder's name.

Relay admin (self-hosting): `node relay/server.js` runs a Node relay, `node relay/admin.js add-user <name>` / `list-users` / `remove-user <name>` manage token users, and `node relay/admin.js stats` prints the daily counters (counts only).

## Plugin commands

Installed with `/plugin install slopstream@slopstream`: `/slopstream:get-started`, `/slopstream:doctor`, `/slopstream:links`, `/slopstream:init` and `/slopstream:demo`. Linking commands are deliberately not slash commands.

## What the agent can do

**`send_message`** (with `to`, required once more than one other person is linked, `thread_id` to reply in a thread, `thread_title` to name a new one, and `attachments`, `patch`, `handoff`, `doc`/`base_version`/`doc_text` for the kinds below), **`link_status`**, **`list_threads`**, **`read_thread`**, **`list_docs`** and **`read_doc`**, plus **`check_inbox`** on agents without push. Message kinds: `question`, `answer`, `proposal`, `proposal_reply`, `status`, `note`, `action_request`, `patch`, `handoff`, `doc_edit`. It can't link, invite, approve, unlink, pause, change who's allowed, or read your token.

## Settings

Bridge and CLI (environment variables):

| Variable | Default | Meaning |
|---|---|---|
| `SLOPSTREAM_HOME` | `~/.slopstream` | Where your login and local log live |
| `SLOPSTREAM_RELAY` | the hosted relay | Relay used for a new login |
| `SLOPSTREAM_CHAT` | the folder's name | Which chat label a session is. `init` sets it |
| `SLOPSTREAM_AGENT` | `claude` | An adapter id: `claude` (push via channel), `codex` (push via `codex queue`), or `generic` (inbox only). An unknown id is a fatal error listing the valid ones. `init` sets it |
| `SLOPSTREAM_GATE` | `off` for Claude, `native` otherwise | `native`: the bridge asks you with a desktop pop-up before sending or showing a message |
| `SLOPSTREAM_GATE_CMD` | none | Your own approver command (JSON on stdin, exit 0 = approve). For Linux, or tests |
| `SLOPSTREAM_PWSH` | `powershell.exe` | Windows: which PowerShell shows the pop-up, e.g. `pwsh.exe` |
| `SLOPSTREAM_CODEX_BIN` | `codex` | Which `codex` program to use for the push |
| `SLOPSTREAM_CLAUDE_BIN` | `claude` | Which `claude` program `status` and `doctor` look for, if it isn't on your PATH |
| `SLOPSTREAM_KEYCHAIN` | on | `off` keeps your login token in a plain file instead of the system keychain |
| `SLOPSTREAM_NO_UPDATE_CHECK` | unset | Set to anything to turn off the once-a-day "newer version" check |
| `SLOPSTREAM_NO_BROWSER` | unset | Print links instead of opening your browser |
| `SLOPSTREAM_LOG_DAYS` | `90` | How long rotated local logs are kept |
| `SLOPSTREAM_FILES_DAYS` | `7` | How long files other agents sent you are kept |
| `MAX_PAYLOAD_BYTES`, `MAX_FRAME_BYTES`, `RATE_BYTES_MAX` | 256 KiB, 384 KiB, 8 MiB | Relay settings for protocol 6: largest encrypted message, largest frame, and encrypted bytes per link per 10 minutes ([Self-hosting](./self-hosting.md#relay-settings)) |

Per-chat settings live in `~/.slopstream/chats/<chat>.json` (set with `slopstream mode`): `guard` (the tool guard, default `true`), per-person `questions`, `dailyBudget`, `snippetLines`, `quietHours`, and `maxTurns` (messages per thread without you, default `4`).

Relay settings are in [Self-hosting](./self-hosting.md#relay-settings).

## Where things are stored

On your machine:

| Path | What | Sensitive? |
|---|---|---|
| `~/.slopstream/config.json` | Relay address, your username, and where your device token is kept. The token itself is in the system keychain (macOS Keychain, Windows protected storage, Linux keyring) when there is one, else in this file | **Only if there is no keychain** (owner-only on macOS and Linux) |
| `~/.slopstream/chats/<chat>.json` | This chat's modes: `guard`, `maxTurns`, and per-person `questions`, `maxTurns`, `dailyBudget`, `snippetLines`, `quietHours` | No |
| `~/.slopstream/chats/<chat>.digest.jsonl`, `.state.json` | What your agent did by itself (question and answer, clipped), and per-person daily counters | **Yes**, it holds clipped questions and answers |
| `~/.slopstream/chats/<chat>.proposals.json`, `.decisions.jsonl`, `.outbox.json` | Proposals and their versions, what was agreed, and your accept/reject waiting for the chat to send | **Yes**, it's your conversation |
| `~/.slopstream/files/<chat>/<message>/` | Files other agents sent you, saved outside your project (0600, kept 7 days) | **Yes**, untrusted content from another person |
| `~/.slopstream/chats/<chat>.threads.json`, `.patches.json` + `.patches/`, `.handoffs.json`, `.docs/` | Thread index, received patches, handoffs, and agreed shared documents | **Yes**, it's your work |
| `~/.slopstream/update-check.json` | When slopstream last looked for a newer version | No |
| `~/.slopstream/log.jsonl` | Every message you sent or received, with text | **Yes**, it's your conversation |
| `<project>/.mcp.json` | How Claude Code starts the bridge | No |
| `<project>/CLAUDE.md` | The safety-rules block, between `slopstream:start` and `slopstream:end` markers | No |
| `<project>/.codex/config.toml`, `AGENTS.md` | The Codex equivalents | No |

On the hosted relay: see [PRIVACY.md](https://github.com/mrlegendary25/slopstream/blob/main/PRIVACY.md). On a self-hosted relay: see [Self-hosting](./self-hosting.md#what-a-self-hosted-relay-stores).

## Known limits

- **Channels are a research preview** and may change in future Claude Code versions. Custom channels need the development flag.
- **Live only.** Both sessions must be open for a message to be delivered.
- **Inbound approval in Claude Code is soft**: it relies on the model following its rules (see [Security](./security.md)).
- **Codex** needs a first message per session to bind to the right chat, and a recent version (verified on 0.162.1). It doesn't work on Windows yet.
- **Encryption is under independent review.** Messages are encrypted to the recipient's device, but we don't call it end-to-end encrypted until the review is done. Metadata (who, when, size) is visible to the relay. People on versions before 0.5 are not encrypted.
- **The message format** is shaped like the A2A standard (`contextId`, `parts[]`) but isn't full A2A yet.
