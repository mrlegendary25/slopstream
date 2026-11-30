# Writing an adapter

An adapter teaches Slopstream one agent: where its MCP config goes, where its rules file is, how a message gets in front of it, and how its hooks work. Adapters live in this repository, in `bridge/adapters/<id>/`, and ship in the one `slopstream` package.

## Why there are no plugins
An adapter runs inside the bridge, next to your login token and your device key. So an adapter gets in only through a reviewed pull request. There is deliberately no way to load an adapter from somewhere else at run time: that would let a stranger's code sit next to your keys.

## The folder
Copy `bridge/adapters/_template/` and fill in every TODO. Each adapter has four files:
- `index.js`: the adapter itself (below).
- `RESEARCH.md`: what you checked, with the agent's **version and the date**, and links. If the agent isn't installed on your machine, say so. Never claim a capability the research doesn't back up.
- `conformance.js`: how the conformance kit sees this agent (below).
- `test.js`: unit tests. At least: install twice gives the same files, and uninstall leaves the folder byte-identical.

Then add the adapter to `ADAPTERS` in `bridge/adapters/index.js` (listed explicitly, never found by scanning), a line to `.github/CODEOWNERS`, and a docs page `docs/agents/<id>.md`.

## The interface
```js
export default {
  id, name, homepage,
  manifest: { level, testedVersion, minVersion, inbound, approval, guard, digest, responder, rulesFile, configFiles, scope },
  detect({ run, env, cwd }),          // { version, folderHint }
  install({ chat, cwd, home, env }),  // idempotent; returns { written, next }
  uninstall({ cwd }),                 // removes only what install wrote
  inspect({ cwd }),                   // what a folder is wired to, for `slopstream doctor`
  checks({ cwd, env, folder, chat }), // extra doctor rows: { id, ok, msg, fix }
  instructions(rules),                // the MCP instructions text
  startCommand(chat),
  // optional: mcpCapabilities(), deliver(item, ctx), hooks, responder
};
```
The manifest is the truth, and `docs/agents.md` is generated from it:
- `inbound`: the paths a message can take, in the order to try: `push` (into the open session), `queue`, `hook` (a nudge at the next prompt), `inbox` (the agent calls `check_inbox`), `notify`. It always ends at the inbox, so a failed push never loses a message.
- `approval`: `agent` if the agent's own prompt shows each message and send; `native` if Slopstream's pop-up has to (the default when the agent can't show a message to you first).
- `guard`: `hook` only if a hook can force a confirmation before a tool call.
- `responder`: `true` only with a headless mode whose tool set is provably read-only.
- `scope`: `global` when the agent has one config for the whole machine.

## The conformance kit
`node test/conformance/run.js --adapter <id>` runs 14 scenarios (tools listed, send, receive, offline peer, declined, injection, oversized, reconnect, secret, guard, install, doctor, rules, action request) against a local relay, with a plain session as the other side. A scenario that doesn't apply is `n/a` with a stated reason. Your `conformance.js` says how to see what reached the agent: for an inbox-only agent, re-export the generic driver.

## Levels
- **supported:** passes every applicable scenario **and** meets the safety bar: you see each incoming message before the agent can act on it (or the tool guard forces a question), every send is approved by you, and the rules are installed where the agent reads them.
- **experimental:** passes, but part of the safety depends on the model following its rules. Slopstream says so at `init`.

Start at `experimental`. It becomes `supported` after the adapter has been run for real with the actual agent.

## Becoming an owner
Open an "Adapter request" issue for an agent that isn't listed, or send a pull request. Contributors who maintain an adapter are added to `.github/CODEOWNERS` for its folder.
