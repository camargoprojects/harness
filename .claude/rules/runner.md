---
paths:
  - "src/runner/**"
---
# Runner

The `claude -p` process and the parsing of its stream.

## Map

- Invariant 2: only the runner spawns Claude (f158167, `src/runner/gate-runner.ts`) → the only `spawn` of `claude`; gates receive it as the `claude` dependency → `test/architecture.test.ts`
- Subprocesses without a shell (f158167, `src/`) → `execFile`/`execFileSync`/`spawn` with argv arrays → `test/architecture.test.ts`
