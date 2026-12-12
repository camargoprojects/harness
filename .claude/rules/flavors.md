---
paths:
  - "flavors/**"
  - "src/config/flavor.ts"
---
# Flavors

- A flavor is data: `flavor.yaml`, `rubric.yaml`, a plugin manifest and optional knowledge files. No code.
- Commands are argv arrays (`[npx, tsc, --noEmit]`), never shell strings. `{report}` is replaced with a temp file path.
- Vitest 5's JSON reporter only writes to a file: the check passes `--outputFile={report}`.
- A check's `parser` must be one of the parsers in `src/gates/checks.ts`; a new parser is a core change (`/new-check-parser`).
- `permissions.allow` lists only commands the executor needs; secrets and publishing stay in `permissions.deny`.
- Rubric items have stable ids (`R-01`...) because review findings cite them.

## Map

- Invariant 8: flavors are data (f158167, `src/config/schemas.ts` `CHECK_PARSERS`, `src/gates/checks.ts`) → a check's parser comes from the closed list; a flavor cannot add code → `test/project.test.ts`
