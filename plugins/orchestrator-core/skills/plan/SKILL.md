---
name: plan
description: Plan a change the way the Orchestrator plan gate does, without executing it. Ad hoc, no run is recorded.
disable-model-invocation: true
argument-hint: <what to change>
---

Plan this request: $ARGUMENTS

Read `${CLAUDE_SKILL_DIR}/../../agents/planner.md` and follow its method, fields and rules exactly, with two differences:

- Present the plan as Markdown in your reply (summary, acceptance criteria AC-n, subtasks S-n with every field, risks) instead of calling a StructuredOutput tool.
- Do not edit any file. Stop after the plan and ask whether to implement it.

To get a recorded run with cost tracking instead, the user can run `orc plan "<request>" --repo <path>`.
