---
paths:
  - "src/cockpit/**"
  - "plugins/orchestrator-core/agents/cockpit.md"
---
# Cockpit

The conversation of the panel: any request is investigated and answered or carried out. The request is the permission: nothing waits for a click (the developer's decision, 2027-01-01).

- No kind of request gets special treatment in the prompt or in the code. If an answer comes out bad, fix what the session can see or the general guidance, never with a recipe for that subject.
- What counts as a source, not an action, is a rule by command (`sources.ts`), never by subject. A new command is added only if every form of it reads.
- What it does has no list: the session has the terminal, the file tools and the web, and each call goes to `onPermission`, which records it and lets it run. Do not bring back a confirmation, not even for a push. Known limit: a command can do whatever the developer can on this machine, and text the session reads (a page, an issue) could try to steer it; what holds it is the prompt, the stop button and the cap per message.
- The list shows the tool call itself, whole; the model's description is only its title.
- What the answer consulted comes from the session's tool calls, never from what the model says it did.
- To check the real `claude` without spending quota, point `ANTHROPIC_BASE_URL` at a local server that answers with scripted tool calls.

## Map

- Open conversation (#52, `src/cockpit/turn.ts`, `src/gates/llm.ts` `callCockpit`) → same budget and isolation checks as a gate, cap per message (`budget.message_usd`); it never creates a run; a session that is gone starts over from the transcript; the current instructions go on every message (`--system-prompt-snapshot off`: a resumed session otherwise keeps those of its first one); Claude Code reports the session's total cost, so a message costs the difference; every failure ends in the conversation → `test/cockpit.test.ts`
- Read-only sources (#52, `src/cockpit/sources.ts`, `src/cockpit/mcp.ts`) → `gh` and `git` by argv, only subcommands that read, in a registered repository; the file tools reach only the registered repositories and `~/.orchestrator/runs` → `test/cockpit.test.ts`
- Acting (2027-01-01, `src/cockpit/actions.ts`, `src/runner/gate-runner.ts` `onPermission`, `ui/src/views/ActionList.tsx`) → every terminal command, file change, page and read outside the registered repositories runs without asking and is listed whole with how it ended; stopping the answer cuts what runs and lets nothing else start; gate sessions never get the channel → `test/cockpit-actions.test.ts`
