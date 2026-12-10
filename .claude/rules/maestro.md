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
