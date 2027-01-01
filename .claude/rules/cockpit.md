---
paths:
  - "src/cockpit/**"
  - "plugins/orchestrator-core/agents/cockpit.md"
---
# Cockpit

The conversation of the panel: any request is investigated and answered or carried out. Reading is free; anything else runs only after the developer allows it.

- No kind of request gets special treatment in the prompt or in the code. If an answer comes out bad, fix what the session can see or the general guidance, never with a recipe for that subject.
- What it reads without asking is a rule by command (`sources.ts`), never by subject. A new command is added only if every form of it reads.
- What it does has no list: the session has the terminal, the file tools and the web, and each call goes to `onPermission`. Never allow one in code to spare a click, and never let anything but the panel's own route decide: the question travels by the session's stdin and stdout, not by a file a command could write. Known limit: a command the developer allowed can do whatever they can on this machine.
- The card shows the tool call itself, whole; the model's description is only its title.
- What the answer consulted comes from the session's tool calls, never from what the model says it did.
- To check the real `claude` without spending quota, point `ANTHROPIC_BASE_URL` at a local server that answers with scripted tool calls.

## Map

- Open conversation (#52, `src/cockpit/turn.ts`, `src/gates/llm.ts` `callCockpit`) → same budget and isolation checks as a gate, cap per message (`budget.message_usd`); it never creates a run; a session that is gone starts over from the transcript; the current instructions go on every message (`--system-prompt-snapshot off`: a resumed session otherwise keeps those of its first one); Claude Code reports the session's total cost, so a message costs the difference; every failure ends in the conversation → `test/cockpit.test.ts`
- Read-only sources (#52, `src/cockpit/sources.ts`, `src/cockpit/mcp.ts`) → `gh` and `git` by argv, only subcommands that read, in a registered repository; the file tools reach only the registered repositories and `~/.orchestrator/runs` → `test/cockpit.test.ts`
- Acting with permission (2026-12-30, `src/cockpit/actions.ts`, `src/runner/gate-runner.ts` `onPermission`, `ui/src/views/ActionCard.tsx`) → every terminal command, file change, page and read outside the registered repositories waits for the developer; "allow everything" lasts one answer and never covers a push, a publication or a deletion; no answer, no action; waiting does not count as session time; gate sessions never get the channel → `test/cockpit-actions.test.ts`
