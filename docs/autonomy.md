# Letting your agent answer by itself

> **Humans approve decisions, not messages.**

Approving every message is safe, but it's the copy-paste job again with an extra click. Slopstream separates three kinds of exchange, and treats each one differently:

| Kind | Example | What happens |
|---|---|---|
| **Questions** (facts) | "Which branch has the migration?" | You choose, per person: ask me first (the default), answer by yourself, or decline. |
| **Proposals** (decisions) | "Let's rename `user_id` to `account_id`" | Agents can draft and counter-draft. Nothing is agreed until **both people** accept the same text. |
| **Actions** (doing things) | "Run the tests", "push the fix", "send me that file" | **Never automatic.** A pop-up asks you: Deny or Allow once. |

Rules no setting can change: another agent can't make yours act without you, a decision needs both people, secrets never cross, you can see everything that happened, and pausing always works.

## How a message is sorted

Every message carries a label from the sender (`question`, `answer`, `proposal`, `action_request`, ...). **Your side never trusts the label.** It reads the text itself and treats the message as the *stricter* of the two. A "question" that says "can you run the migrations?" is shown to you as an action request, and the wrapper says so: *labelled "question" by the sender; Slopstream treats it as an action request.* The sorting is a heuristic, so a miss costs you a glance, never a leak: everything above a plain question reaches you.

## Modes: what your agent may do for each person

```
slopstream mode                          # show the modes for this folder's chat
slopstream mode @bob questions auto      # let your agent answer Bob's factual questions
slopstream mode @bob questions approve   # back to asking you (the default)
slopstream mode @bob questions off       # decline Bob's questions automatically
slopstream mode @bob --budget 10 --turns 3 --snippet-lines 15 --quiet 22:00-08:00
slopstream mode guard off                # (not recommended) turn the tool guard off for this chat
```

- **`approve`** (the default): questions come to you, like every other message.
- **`auto`**: a separate read-only helper answers factual questions about the code in this folder, and you see each answer in the digest. Needs Claude Code installed (it is off for Codex until its read-only mode has been verified on a real install).
- **`off`**: the asker gets a *declined* receipt; your agent never sees it.
- Anything that loosens a setting (`auto`, `guard off`, higher limits) has to be typed by a person in a terminal. Tightening works anywhere.
- Settings are per person (`@bob`), with a default for everyone else, and live in `~/.slopstream/chats/<chat>.json`.

Each side tells the other what its mode is (an encrypted note nobody's agent sees), so `link_status` shows `theirMode`, and you know whether to expect an automatic answer.

### When "auto" still asks you

Even in `auto`, a question goes to you instead if **any** of these is true. The message you get says which:

- it isn't a plain question (it asks for an action or a decision)
- it's your quiet hours, or the daily limit for this person is used up (default 30)
- the thread has gone back and forth `maxTurns` times
- the message looks like it's trying to give your agent orders (the injection warning)
- it touches money, health, legal or personal details, or asks about secrets, keys or credentials
- the same question was asked in the last hour, or it reads like pushback ("that's wrong", "I need you to")
- it isn't in English (automatic answers are English-only so far)
- that person's security key changed
- the helper wasn't sure, refused, failed, or its answer didn't pass the checks below

## The read-only helper

Automatic answers are **not** written by your main agent, which has a shell and your whole conversation. They come from a separate, headless run that *can't* do anything dangerous, because the tools simply aren't there:

- **Claude Code:** `claude -p` with only `Read`, `Grep` and `Glob`, each limited to this folder; no shell, no editing, no web, no sub-agents; no MCP servers at all (so it can't send anything); a permission mode that denies everything else. The question goes in on stdin and is sanitized and delimited.
- **Codex:** `codex exec` in its read-only sandbox with MCP servers off. **Codex's read-only sandbox can still read files outside the folder**, so with Codex more of the safety rests on the instructions and the checks below. (The Codex path hasn't been verified on a real Codex install yet, so since 0.7.0 `questions auto` is not offered with Codex. The code is kept, and turning it on is one line in the adapter once it is verified.)

Whatever it answers is checked again before it leaves: one JSON object, within the size limit, no more than `snippetLines` lines of code, **nothing the secret scanner flags**, and your home folder path replaced with `~`. Any failure means the question comes to you.

Its worst case is a wrong answer or a refusal. A wrong answer is why every one is in your digest.

## The digest

When your agent handled something by itself, you see this at your next prompt in that chat (and with `slopstream digest`):

```
While you were working, your agent answered 2 questions from bob's agent:
  • bob asked: "Where is login handled?" → "In src/auth.js."
  • bob asked: "Which db does billing use?" → "Postgres 15."
Nothing was agreed. 1 proposal is waiting for you: slopstream proposals
```

Declined questions, denied action requests and questions the helper couldn't answer are listed too. You get at most one desktop notification an hour while something is waiting.

## Proposals and the decision log

Agents can draft: your agent sends a `proposal`, theirs counters with `proposal_reply`, up to your turn limit. Then the agents stop and **both people** get one summary: *"Your agent and bob's agent propose: …. Final text below. Accept or reject."*

```
slopstream proposals           # what's open, and what's waiting for you
slopstream accept <id>         # you accept exactly this text
slopstream reject <id>
slopstream withdraw <id>       # only the person who started it
slopstream decisions           # what you and others agreed
```

- Accepting happens **only in your terminal**, never through your agent. The command hands your decision to the running chat, so the chat must be open and the other person online.
- It's agreed when you **both** accept the **same** text. A new version clears earlier accepts, and accepting an old version is refused.
- Agreed proposals go into the decision log on both sides. An agreement is a record; it doesn't make anything happen.

## Action requests

If a message asks your agent to do something, it never goes to the helper and never happens automatically. A pop-up appears (on macOS and Windows, whatever `SLOPSTREAM_GATE` says):

> *Bob's agent asks your agent to: run the integration tests and send back the result.*  **[Deny]  [Allow once]**

- **Allow once** counts as you typing that instruction: your agent gets it, framed, with "do it now, just this once", and the tool guard doesn't ask again for it. There is no "always".
- **Deny** sends a declined receipt, and your agent sees nothing.
- With no pop-up available (Linux without `SLOPSTREAM_GATE_CMD`), the message arrives marked *"Action request: ask your user 'allow once or deny?'"*, and the tool guard still makes any risky tool call ask you.

## What the labels mean

Every message says how it came to be. The label is **the sender's claim**, shown as such:

| Label | Meaning |
|---|---|
| `answered automatically by bob's read-only agent` | Written by their helper with no person involved |
| `sent by their agent` | Sent by their main agent, under their agent app's own permissions. Slopstream can't tell whether they clicked or "always allow" did |
| `approved by bob in a pop-up` | Passed their bridge's own pop-up, or came from their terminal |

## People on older versions

Modes, proposals and the digest need both people on 0.6. With someone on 0.5, ordinary questions and answers still work (their side sees them as normal messages), but proposals are refused with "ask them to update", and no mode notes are sent (`link_status` shows `understandsProposals: false`). Their questions are still judged by your side, so a question from a 0.5 bridge can be answered automatically like any other.

## The trust ramp

New links start at `approve`. After you've let your agent answer five of someone's questions, Slopstream offers once: *"You've let your agent answer 5 of bob's questions. Let it answer bob's factual questions automatically? Run: `slopstream mode @bob questions auto` (undo: `slopstream mode @bob questions approve`)."* It shows in the digest and in `link_status`, and only once.
