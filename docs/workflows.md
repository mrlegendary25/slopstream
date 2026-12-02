# Workflows

A workflow template sets up one way of working together: a shared document both people agree on, a short block of rules for your agent, and a few suggested commands. It never changes a safety setting by itself. It **prints** commands like `slopstream mode @priya questions auto` and leaves each one to you.

```
slopstream template list
slopstream template use api-negotiation @priya      # in a linked folder (needs a terminal)
slopstream template remove api-negotiation           # removes the rules block; the docs stay
slopstream demo --template api-negotiation           # watch it happen on this machine, nothing leaves it
```

`template use` does three things:

1. Adds the rules to your agent's rules file between `slopstream:template:<name>` markers (or prints them, for an agent with no rules file).
2. Proposes the template's document as version 1. It is an ordinary shared-document edit: you may get a file pop-up, and nobody has the doc until you **both** run `slopstream accept <id>`.
3. Prints the suggested commands. It runs none of them.

## API negotiation

**For:** two teams agreeing an API before either builds it.
**Start:** `slopstream template use api-negotiation @them`.
**You:** read the proposed `api-contract` skeleton and accept it together. After that your agents propose changes as doc edits and ask each other questions about their code.
**They:** the same. Only the agreed text counts; a pending edit is an untrusted proposal until you both accept.

Shot list for the video: (1) one agent asks a question about the other's pagination; (2) the first `api-contract` edit appears, both people run `slopstream accept`; (3) the other side proposes an `Errors:` change, both accept again; (4) `slopstream doc verify api-contract` on both screens shows the same fingerprint.

## Frontend and backend

**For:** a frontend and a backend agent keeping one contract and exchanging client changes.
**Start:** `slopstream template use frontend-backend @them`.
**You:** agree the `contract` doc; the backend sends contract edits, the frontend sends patches for client code, and each person applies the patches they receive with `slopstream apply`.

Shot list: (1) the contract is agreed; (2) the frontend agent sends a patch "use limit=50"; (3) the backend person runs `slopstream patch`, `apply --check`, `apply`; (4) the file changes.

## Reviewer and author

**For:** a reviewer's agent sending review comments as patches.
**Start:** `slopstream template use review @them`.
**You:** the reviewer's agent sends one patch per comment, each in its own thread with a title. The author's person reads each with `slopstream patch <id>` and applies the ones they accept. `slopstream threads` shows what is still open.

Shot list: (1) a patch arrives titled "review: orders caching"; (2) the author reads it framed as untrusted; (3) `apply` shows the files and asks for `yes`; (4) `slopstream threads`.

## Maintainer and contributor

**For:** an open source maintainer handing scoped tasks to a contributor.
**Start:** `slopstream template use maintainer-contributor @them`.
**You:** the maintainer's agent hands off a task; the contributor gets the **Accept handoff** pop-up, works on it, and sends the result as a patch plus a status "done". The maintainer applies the patch. Decisions both people agree on are readable as the doc `decisions`.

Shot list: (1) the handoff pop-up on the contributor's screen; (2) the patch and the "done" status arrive; (3) the maintainer applies it; (4) a decision is agreed and `read_doc decisions` shows it.

## Recording the videos

The scripted demo plays each flow on one machine with two made-up people and a private relay, so a screen recording needs no second person. Add the links below once recorded.

- API negotiation: (video link to come)
- Frontend and backend: (video link to come)
- Reviewer and author: (video link to come)
- Maintainer and contributor: (video link to come)
