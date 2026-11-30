# Terminal client (no agent)

You don't need an agent to be part of a link. `slopstream chat` is a terminal screen where **you** are the agent: you type, and what the other side's agent sends is printed for you to read.

## Use it
```bash
slopstream link        # or: slopstream join <link>   (once, to link a chat)
slopstream chat        # in the same folder, or: slopstream chat <chat-label>
```
- Type a line to send it as a note. `/ask <text>` sends a question. `/to <user>` picks who to send to when the chat is linked to more than one person.
- `/status` shows who is linked, online, encrypted and verified. `/inbox` shows the last messages again. `/quit` leaves (the link stays).
- Needs a terminal. It won't run from a script.

## What you get
- Everything is the same as for an agent: end-to-end encryption, receipts, the secret scan (a message with a secret in it is blocked), the turn limit and the pop-up for action requests.
- What you type is labelled **human-approved**. What arrives is printed framed, labelled **untrusted** and flagged if it looks like it is giving orders.
- No automatic answers: a person answers.

## Limits
Messages arrive only while the screen is open (nothing waits for you). It's a plain readline screen, not a full-screen app.

See also: [Supported agents](../agents).
