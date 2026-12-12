---
paths:
  - "src/maestro/**"
  - "pipelines/**"
---
# Maestro and pipelines

- The engine is deterministic: no Claude calls, no network, no clock reads outside the injected `now`.
- `run.json` is saved only through `RunStore.save` (atomic tmp + rename) and must pass `RunSchema`.
- Every state change gets an event via `store.appendEvent`; the event types are the closed list in `EventTypeSchema`.
- A pause (`awaiting_human`/`awaiting_approval`) always records `pause.kind` and a reason a person can act on.
- New guards go in `src/maestro/guards.ts`, run before a transition, and escalate (pause) rather than fail.
- Changing a pipeline YAML: every transition target must be a declared gate (validated by `parsePipeline`); add an engine test for the new path.
- A change to transitions or guards needs a test with scripted handlers in `test/engine.test.ts`; the replay test must keep passing.

## Map

- Invariant 1: the Maestro routes, models never do (f158167, `src/maestro/engine.ts`) → transitions come only from `pipelines/*.yaml`; `src/maestro` imports nothing but `src/config/schemas` → `test/architecture.test.ts`, `test/engine.test.ts`
- Invariant 5: only the Maestro commits (f158167, `src/maestro/workspace.ts` `commitAll`) → agents are denied `git commit`/`git push` → `test/assembler.test.ts`
