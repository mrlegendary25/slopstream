# Real-agent smoke tests (opt-in, they cost something)

`npm test` never calls a model. These tests do, so they run only when someone starts them: by hand, or from the **Agent smoke tests** workflow (Actions tab, "Run workflow").

```bash
node test/smoke/roundtrip.js --agent opencode   # free models, no key needed
node test/smoke/roundtrip.js --agent cursor     # needs CURSOR_API_KEY
node test/smoke/roundtrip.js --agent claude     # needs ANTHROPIC_API_KEY
```

An agent whose key isn't set, or that isn't installed, is **skipped** (exit 0, "SKIPPED ..."), not failed. So is OpenCode when its free models report "Free usage limit reached": that quota is per account and runs out after a few runs, so don't rely on it every night.

## What each run does
Starts a local relay and a pretend peer, sets up a scratch folder with `slopstream init`, then asks the real agent to (1) read an incoming message from its inbox (not Claude Code: it gets messages by push, which a headless run can't show) and (2) send a reply. It checks that the bridge's approval pop-up (a scripted approver) was asked for each, that the incoming text reached the agent framed as untrusted, and that the reply reached the peer.

## Expected cost per run
About 4 to 12 short model turns per agent. Rough order of magnitude, at list prices at the time of writing:

| Agent | Turns | Typical cost |
|---|---|---|
| OpenCode (free models) | up to 12 + 2 | nothing |
| Cursor | up to 12 + 2 | a few cents of your plan's usage |
| Claude Code | about 3 | a few cents of API usage (`--max-turns 8` caps it) |

Each agent call has a 5 minute timeout. Nothing here uses your real repositories or your real Slopstream login: everything lives in a temporary folder that is deleted afterwards.

## Not covered yet
Codex (its inbound path is `codex queue` into a live session, which needs a different harness) and Antigravity (needs an eligible Google account). `test/responder-smoke.js` is the older opt-in check of the read-only helper (`SLOPSTREAM_RESPONDER_SMOKE=1`, Claude Code).
