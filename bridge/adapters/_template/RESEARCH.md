# TODO Agent: research notes

Checked: TODO version, TODO date. Links: TODO. (If the agent isn't installed on your machine, say so here: the nightly vendor check is where it gets verified.)

Answer every item with what the docs or the installed CLI show, never from memory:

- [ ] Where are MCP servers configured (per folder or global)? Is project config loaded without asking the user?
- [ ] Where are rules or instructions files read?
- [ ] Does the agent show MCP tool calls for approval? Does "always allow" exist?
- [ ] Hooks: which events, what input and output format, can they inject context, can they force "ask"?
- [ ] Is there any way to push text into a running session?
- [ ] Is there a headless mode with a provably read-only tool set?
- [ ] How do you detect the version?
- [ ] What differs on Windows and Linux?

- [ ] **Files.** Can the agent open a file at an absolute path outside the project (where received files are saved)? Say how you know. If not, set `files: false` in the manifest: received files are shown inline instead.
