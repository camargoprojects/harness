---
paths:
  - "src/gates/**"
---
# Gates

- A handler returns a `GateOutcome`; it throws only for bugs or environment failures (that fails the run).
- Use `result: 'blocked'` with a concrete reason when a person must decide (invalid plan after one correction, budget reached, executor blocked).
- LLM gates call Claude only through `callClaude` and report cost/tokens with `callOutcome`, adding the cost of earlier calls in the same gate.
- Read inputs with `parseArtifact(Schema, store.readArtifact(...))`; write outputs with `store.writeArtifact` plus an `artifact.written` event.
- Prompts sent to a gate carry only what that gate needs: the reviewer never sees the executor's transcript or self-assessment.
- Git and other tools run through `execFile`/`execFileSync` with argv arrays and the run's worktree as `cwd`.
- Test a new gate end to end in `test/pipeline.test.ts` (real git, fake Claude); pure helpers in `test/gates-units.test.ts`.

## Map

- Invariant 3: gates talk only through artifacts (f158167, `src/gates/`) → each artifact is parsed with its Zod schema and written with `store.writeArtifact`, never passed through conversation or globals → `test/schemas.test.ts`
- Invariant 4: pass/fail is computed in code (f158167, `src/gates/review.ts` `decide`, `src/gates/verify.ts` `all_green`) → a model's verdict is never the result → `test/gates-units.test.ts`, `test/schemas.test.ts`
- Invariant 6: every LLM call has a budget and an isolation check (f158167, `src/gates/llm.ts` `callClaude`) → gates never call the runner directly; a gate over budget pauses the run → `test/pipeline.test.ts`
- Invariant 7: the review runs in a fresh, read-only session (f158167, `src/gates/review.ts`) → never `--resume` of the executor's session; read-only tools → `test/pipeline.test.ts`, `test/assembler.test.ts`
- Planner's way out (#52, `src/gates/plan.ts`, `PlanOutputLlmSchema`) → a request that changes nothing in the repository stops the run with the reason (`pause.kind: not_a_change`) and no `plan.json`; it never gets an invented plan → `test/cockpit.test.ts`
- Test protection (f158167, 2dd9bb7, `src/gates/checks.ts` `modifiedExistingTests`) → changing or removing an existing test blocks the run; appended tests and a widened import are allowed → `test/gates-units.test.ts`
