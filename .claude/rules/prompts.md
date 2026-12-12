---
paths:
  - "plugins/**"
---
# Agent prompts

- Prompts are in English. Keep each opening sentence stable: `test/pipeline.test.ts` identifies the agent by it.
- They describe the contract of one gate only: inputs, output fields, prohibitions. No general coding advice.
- The output always goes through the StructuredOutput tool; the last line says so and that the tool is always available.
- The executor never commits, pushes, installs dependencies or edits existing tests; it answers `blocked` when the plan does not fit the code.
- Field names in a prompt must match the Zod schema exactly; change both together.
- Prompt changes alter cost and behavior: mention them in the issue or PR so the next real run is compared against the baseline.

## Map

- Agents identified by their opening sentence (f158167, `plugins/orchestrator-core/agents/`) → each prompt keeps its first sentence → `test/pipeline.test.ts`
- The developer's entry skill never reaches a gate (b887b15, `plugins/orchestrator/skills/harness/SKILL.md`) → a gate session that loads it fails the isolation check → `test/assembler.test.ts`
- The cockpit never writes in a registered repository (#43, `plugins/orchestrator/hooks/pre-tool-use.mjs`) → Edit, Write, MultiEdit and NotebookEdit inside a registered repository other than the session's project are denied; gate and baseline sessions untouched; writes through Bash are not covered → `test/pre-tool-use.test.ts`
- The cockpit takes any request from the harness (#45, `plugins/orchestrator/skills/harness/SKILL.md`) → code changes only through `orc ask` with evidence of the repository and the developer's confirmation; questions are answered by reading, never by a run → `test/assembler.test.ts`
