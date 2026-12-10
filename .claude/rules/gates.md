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
