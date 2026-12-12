---
name: new-gate
description: Add a new gate to the Orchestrator pipeline (handler, schema, pipeline wiring, tests).
disable-model-invocation: true
argument-hint: "<gate-id> <what it does>"
---

Add the gate described here: $ARGUMENTS

1. Confirm with the user: deterministic or LLM? which artifact does it read and write? which transitions (`ok`/`pass`/`fail`) lead in and out? Stop if any answer is unclear.
2. Add the id to `GateIdSchema` and, if it produces output, its Zod schema in `src/config/schemas.ts`. LLM-facing schemas follow `.claude/rules/schemas.md`. Run `npm run schemas`.
3. LLM gate only: add the id to `llmGates` and a model default in `src/config/config.ts`, a profile in `PROFILES` (`src/config/assembler.ts`) with the minimum tools, a budget in `gate_usd`, and an agent prompt in `plugins/orchestrator-core/agents/`.
4. Write the handler in `src/gates/<id>.ts` following `.claude/rules/gates.md`, and register it in `src/gates/index.ts`.
5. Wire it in `pipelines/feature.yaml` (gates + transitions).
6. Tests: engine path in `test/engine.test.ts`, end to end in `test/pipeline.test.ts` with the fake Claude, helpers in `test/gates-units.test.ts`.
7. Run typecheck, lint and tests; check off the task in the GitHub issue.
