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
- Prompt changes alter cost and behavior: mention them in the roadmap entry so the next real run is compared against the baseline.
